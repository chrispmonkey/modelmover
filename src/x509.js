// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A self-signed TLS certificate for the phone remote (./remote.js), made with Node's own crypto.
//
// Node can read X.509 certificates (crypto.X509Certificate) but has no API to make one, and Model
// Mover has no dependencies. Shelling out to `openssl` would work only where it is installed (not on
// a stock Windows) and would put the key on a command line or in a temporary file. So this file writes
// the few DER (ASN.1) structures a certificate needs and signs them with crypto.sign():
//
//   Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue BIT STRING }
//   TBSCertificate ::= SEQUENCE {
//     [0] version v3, serialNumber (16 random bytes), signature ecdsa-with-SHA256,
//     issuer = subject = CN=<commonName>, validity, subjectPublicKeyInfo (EC P-256, from Node),
//     [3] extensions: basicConstraints CA:FALSE (critical), keyUsage digitalSignature (critical),
//         extKeyUsage serverAuth, subjectKeyIdentifier }
//
// The phone never trusts this certificate through a certificate authority: it pins the SHA-256 of
// the certificate (DER), which the pairing QR code carries. Validity is long (10 years) because the
// pin, not the dates, is what is checked; a new certificate means pairing again.

import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';

// ---- DER ------------------------------------------------------------------------------------------

/** A DER length: one byte up to 127, else 0x80 | the number of bytes that follow, then those bytes. */
export function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** A tag, its length and its contents. */
export const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
};

export const sequence = (...parts) => der(0x30, ...parts);
export const set = (...parts) => der(0x31, ...parts);
export const octetString = (bytes) => der(0x04, bytes);
export const utf8String = (text) => der(0x0c, Buffer.from(String(text), 'utf8'));
export const boolean = (value) => der(0x01, [value ? 0xff : 0x00]);
/** A BIT STRING: the number of unused bits in the last byte, then the bytes. */
export const bitString = (bytes, unusedBits = 0) => der(0x03, [unusedBits], bytes);
/** [n] EXPLICIT: a context-specific, constructed tag around one value. */
export const explicit = (n, value) => der(0xa0 | n, value);

/** A non-negative INTEGER from big-endian bytes: leading zeros dropped, one 0x00 added when the top bit is set. */
export function integer(value) {
  let bytes;
  if (typeof value === 'number') {
    const hex = value.toString(16);
    bytes = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
  } else bytes = Buffer.from(value);
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  bytes = bytes.subarray(start);
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return der(0x02, bytes);
}

/** An OBJECT IDENTIFIER from its dotted form: the first two arcs in one byte, the rest in base 128. */
export function oid(dotted) {
  const arcs = dotted.split('.').map(Number);
  if (arcs.length < 2 || arcs.some((a) => !Number.isInteger(a) || a < 0)) throw new Error(`Not an OID: ${dotted}`);
  const bytes = [];
  const base128 = (n) => {
    const out = [n & 0x7f];
    for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) out.unshift((n & 0x7f) | 0x80);
    return out;
  };
  bytes.push(...base128(arcs[0] * 40 + arcs[1]));
  for (const arc of arcs.slice(2)) bytes.push(...base128(arc));
  return der(0x06, bytes);
}

/** UTCTime for 1950–2049, GeneralizedTime after (RFC 5280 §4.1.2.5), to the second, in UTC. */
export function time(date) {
  const iso = new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString(); // 2026-12-21T10:00:00.000Z
  const digits = iso.replace(/[-:T]/g, '').slice(0, 14); // 20261221100000
  const year = date.getUTCFullYear();
  return year >= 1950 && year < 2050 ? der(0x17, Buffer.from(`${digits.slice(2)}Z`)) : der(0x18, Buffer.from(`${digits}Z`));
}

// ---- the certificate -----------------------------------------------------------------------------

const OID = {
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  subjectKeyIdentifier: '2.5.29.14',
  serverAuth: '1.3.6.1.5.5.7.3.1',
};

const extension = (id, critical, value) => sequence(oid(id), ...(critical ? [boolean(true)] : []), octetString(value));

/**
 * Makes an ECDSA P-256 key and a self-signed certificate for it.
 * Resolves with { keyPem, certPem, certDer, fingerprint256 (hex with colons, as X509Certificate says),
 * pin (the SHA-256 of the DER, base64url: what the QR code carries) }.
 */
export function selfSignedCertificate({ commonName = 'Model Mover remote', days = 3650, now = new Date() } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  // The key's identifier: SHA-1 of the public key's bits (RFC 5280 §4.2.1.2, method 1). Only a label.
  const keyBits = spki.subarray(spki.length - 65);
  const keyId = createHash('sha1').update(keyBits).digest();
  const serial = randomBytes(16);
  serial[0] &= 0x7f; // positive
  serial[0] |= 0x01; // and no leading zero byte to drop
  const name = sequence(set(sequence(oid(OID.commonName), utf8String(commonName))));
  const algorithm = sequence(oid(OID.ecdsaWithSha256));
  const notBefore = new Date(now.getTime() - 24 * 3600 * 1000); // a phone whose clock is a little behind
  const notAfter = new Date(now.getTime() + days * 24 * 3600 * 1000);
  const tbs = sequence(
    explicit(0, integer(2)), // v3
    integer(serial),
    algorithm,
    name,
    sequence(time(notBefore), time(notAfter)),
    name,
    spki,
    explicit(
      3,
      sequence(
        extension(OID.basicConstraints, true, sequence()),
        extension(OID.keyUsage, true, bitString(Buffer.from([0x80]), 7)), // digitalSignature
        extension(OID.extKeyUsage, false, sequence(oid(OID.serverAuth))),
        extension(OID.subjectKeyIdentifier, false, octetString(keyId)),
      ),
    ),
  );
  const signature = sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const certDer = sequence(tbs, algorithm, bitString(signature));
  const certPem = toPem(certDer, 'CERTIFICATE');
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  // Read back by Node, so a mistake here fails now, not on the phone.
  const parsed = new X509Certificate(certPem);
  if (!parsed.verify(publicKey) || !parsed.checkPrivateKey(privateKey)) throw new Error('The new certificate does not verify.');
  return { keyPem, certPem, certDer, fingerprint256: parsed.fingerprint256, pin: pinOf(certDer) };
}

export const toPem = (derBytes, label) => `-----BEGIN ${label}-----\n${derBytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

/** The pin of a certificate: SHA-256 of its DER, base64url (43 characters). */
export const pinOf = (certDer) => createHash('sha256').update(certDer).digest('base64url');

/** The pin of a PEM certificate. */
export const pinOfPem = (certPem) => pinOf(Buffer.from(new X509Certificate(certPem).raw));
