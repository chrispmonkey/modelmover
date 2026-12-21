// The phone remote's self-signed certificate (src/x509.js): DER pieces against known encodings, and a
// certificate that Node, TLS and (when installed) openssl read as intended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bitString, boolean, derLength, integer, oid, pinOf, pinOfPem, selfSignedCertificate, sequence, time, utf8String } from '../src/x509.js';

const hex = (b) => Buffer.from(b).toString('hex');

test('DER: lengths, integers, OIDs, strings, times (known encodings from X.690 and RFC 5280)', () => {
  assert.equal(hex(derLength(0)), '00');
  assert.equal(hex(derLength(127)), '7f');
  assert.equal(hex(derLength(128)), '8180');
  assert.equal(hex(derLength(255)), '81ff');
  assert.equal(hex(derLength(256)), '820100');
  assert.equal(hex(derLength(65536)), '83010000');
  assert.equal(hex(integer(0)), '020100');
  assert.equal(hex(integer(2)), '020102');
  assert.equal(hex(integer(127)), '02017f');
  assert.equal(hex(integer(128)), '02020080', 'a leading zero keeps it positive');
  assert.equal(hex(integer(256)), '02020100');
  assert.equal(hex(integer(Buffer.from([0, 0, 1]))), '020101', 'leading zeros dropped');
  assert.equal(hex(integer(Buffer.from([0xff]))), '020200ff');
  assert.equal(hex(oid('1.2.840.10045.4.3.2')), '06082a8648ce3d040302', 'ecdsa-with-SHA256');
  assert.equal(hex(oid('1.2.840.10045.2.1')), '06072a8648ce3d0201', 'id-ecPublicKey');
  assert.equal(hex(oid('2.5.4.3')), '0603550403', 'commonName');
  assert.equal(hex(oid('1.3.6.1.5.5.7.3.1')), '06082b06010505070301', 'serverAuth');
  assert.throws(() => oid('1'));
  assert.equal(hex(boolean(true)), '0101ff');
  assert.equal(hex(utf8String('é')), '0c02c3a9');
  assert.equal(hex(bitString(Buffer.from([0x80]), 7)), '03020780', 'keyUsage digitalSignature');
  assert.equal(hex(sequence()), '3000');
  assert.equal(time(new Date(Date.UTC(2026, 11, 21, 10, 5, 9))).toString('latin1'), '\x17\x0d261221100509Z', 'UTCTime before 2050');
  assert.equal(time(new Date(Date.UTC(2050, 0, 1, 0, 0, 0))).toString('latin1'), '\x18\x0f20500101000000Z', 'GeneralizedTime from 2050');
  const long = sequence(Buffer.alloc(300, 1));
  assert.equal(hex(long.subarray(0, 4)), '3082012c');
});

test('the certificate: ECDSA P-256, self-signed, v3, CA:FALSE, server auth; its key matches; ten years', () => {
  const now = new Date(Date.UTC(2026, 11, 21, 12, 0, 0));
  const made = selfSignedCertificate({ now });
  const cert = new X509Certificate(made.certPem);
  assert.equal(cert.subject, 'CN=Model Mover remote');
  assert.equal(cert.issuer, cert.subject);
  assert.equal(cert.ca, false);
  assert.deepEqual(cert.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  assert.equal(cert.publicKey.asymmetricKeyType, 'ec');
  assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1');
  assert.ok(cert.verify(cert.publicKey), 'self-signed');
  assert.equal(new Date(cert.validFrom).toISOString(), '2026-12-20T12:00:00.000Z', 'a day back, for a phone clock behind');
  assert.equal(new Date(cert.validTo).toISOString(), '2036-12-18T12:00:00.000Z');
  assert.equal(made.fingerprint256, cert.fingerprint256);
  assert.equal(made.pin, createHash('sha256').update(cert.raw).digest('base64url'));
  assert.equal(made.pin, pinOf(made.certDer));
  assert.equal(made.pin, pinOfPem(made.certPem));
  assert.match(made.pin, /^[A-Za-z0-9_-]{43}$/);
  assert.match(made.keyPem, /^-----BEGIN PRIVATE KEY-----\n/);
  assert.match(cert.serialNumber, /^[0-9A-F]{32}$/, '16 random bytes');
  // Two certificates never share a key or a serial.
  const other = selfSignedCertificate({ now });
  assert.notEqual(other.pin, made.pin);
  assert.notEqual(new X509Certificate(other.certPem).serialNumber, cert.serialNumber);
});

test('a TLS 1.3 server runs on it, and a client pinning its SHA-256 accepts exactly it', async () => {
  const made = selfSignedCertificate();
  const server = createServer({ key: made.keyPem, cert: made.certPem, minVersion: 'TLSv1.3' }, (socket) => socket.end('hello'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const reply = await new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
      const pin = createHash('sha256').update(socket.getPeerCertificate().raw).digest('base64url');
      assert.equal(pin, made.pin);
      assert.equal(socket.getProtocol(), 'TLSv1.3');
      let text = '';
      socket.on('data', (d) => (text += d));
      socket.on('end', () => resolve(text));
    });
    socket.on('error', reject);
  });
  assert.equal(reply, 'hello');
  // A client that trusts only the usual authorities refuses it (the pin is the only trust).
  await assert.rejects(
    new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port }, resolve);
      socket.on('error', reject);
    }),
    /self[- ]signed/i,
  );
  server.close();
});

test('openssl, when installed, reads the certificate as intended', async (t) => {
  let version;
  try {
    version = execFileSync('openssl', ['version'], { encoding: 'utf8' });
  } catch {
    return t.skip('openssl is not installed');
  }
  const dir = await mkdtemp(join(tmpdir(), 'mm-x509-'));
  try {
    const made = selfSignedCertificate();
    await writeFile(join(dir, 'cert.pem'), made.certPem);
    const text = execFileSync('openssl', ['x509', '-in', join(dir, 'cert.pem'), '-noout', '-text'], { encoding: 'utf8' });
    for (const expected of [/Version: 3/, /Signature Algorithm: ecdsa-with-SHA256/, /Subject: CN\s*=\s*Model Mover remote/, /prime256v1|P-256/, /Basic Constraints: critical\s+CA:FALSE/, /Key Usage: critical\s+Digital Signature/, /TLS Web Server Authentication/, /Subject Key Identifier/]) {
      assert.match(text, expected, `${version.trim()}: ${expected}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
