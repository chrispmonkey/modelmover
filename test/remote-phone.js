// A stand-in for the phone app, for the tests and for trying the remote by hand: it speaks
// modelmover-remote/1 over real TLS, and pins the computer's certificate the way the phone must:
// the TLS handshake accepts any certificate, then the SHA-256 of the one presented is compared with
// the pin from the QR code BEFORE a single byte of the request is sent.
//
//   node test/remote-phone.js '<modelmover://pair?… URI>' [path]   pairs, then GETs path (default /v1/status)

import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { connect } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { newKeyPair, deriveKeys } from '../src/remote-envelope.js';
import { parsePairingUri } from '../src/remote.js';
import { PROTOCOL } from '../src/remote-schema.js';

export class PinMismatch extends Error {
  constructor(expected, got) {
    super(`The computer's certificate doesn't match the pin (expected ${expected}, got ${got}).`);
    this.code = 'PIN_MISMATCH';
  }
}

/** A TLS connection to host:port whose certificate has SHA-256 (base64url) `pin`, or a PinMismatch. */
export function pinnedSocket({ host, port, pin }) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, rejectUnauthorized: false, minVersion: 'TLSv1.3', ALPNProtocols: ['http/1.1'] });
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      const raw = socket.getPeerCertificate()?.raw;
      const got = raw ? createHash('sha256').update(raw).digest('base64url') : null;
      if (got !== pin) {
        socket.destroy();
        return reject(new PinMismatch(pin, got));
      }
      socket.off('error', reject);
      resolve(socket);
    });
  });
}

/**
 * One request to the remote. Resolves { status, headers, text, data, buffer } (data: the parsed JSON, if any;
 * buffer: the body's bytes).
 * `raw` sends the body as given (a string), for malformed-body tests.
 */
export async function phoneRequest({ host, port, pin, method = 'GET', path, token, body, raw, headers = {} }) {
  const socket = await pinnedSocket({ host, port, pin });
  const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method,
        path,
        createConnection: () => socket,
        headers: {
          host: `${host}:${port}`,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let data;
          try {
            data = JSON.parse(text);
          } catch {}
          socket.destroy();
          resolve({ status: res.statusCode, headers: res.headers, text, data, buffer });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/**
 * Follows GET /v1/events. Returns { events: [{ event, data }], text (everything received), closed
 * (a promise, resolved when the computer closes it), waitFor(predicate, ms), close() }.
 */
export async function phoneEvents({ host, port, pin, token }) {
  const socket = await pinnedSocket({ host, port, pin });
  const events = [];
  let text = '';
  let buffer = '';
  const waiters = new Set();
  let closedResolve;
  const closed = new Promise((r) => (closedResolve = r));
  const req = request({ method: 'GET', path: '/v1/events', createConnection: () => socket, headers: { host: `${host}:${port}`, authorization: `Bearer ${token}` } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      text += chunk;
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (event) events.push({ event, data: data ? JSON.parse(data) : null });
        for (const w of [...waiters]) w();
      }
    });
    res.on('close', () => closedResolve(res.statusCode));
    res.on('error', () => closedResolve(res.statusCode));
  });
  req.on('error', () => closedResolve(null));
  socket.on('close', () => closedResolve(null));
  req.end();
  const waitFor = (predicate, ms = 5000) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const found = events.find(predicate);
        if (found) {
          waiters.delete(check);
          clearTimeout(timer);
          resolve(found);
        }
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error(`No such event within ${ms} ms; got ${events.map((e) => e.event).join(', ')}`));
      }, ms);
      waiters.add(check);
      check();
    });
  return {
    events,
    get text() {
      return text;
    },
    closed,
    waitFor,
    close: () => socket.destroy(),
  };
}

/** Pairs from a pairing URI, as the phone app would. Resolves { status, data, keys, host, port, pin, token, envelopeKeys }. */
export async function pairFrom(uri, { name = 'Test phone', platform = 'ios', code, offer, host } = {}) {
  const q = parsePairingUri(uri);
  if (!q) throw new Error('Not a pairing URI.');
  const keys = newKeyPair();
  const target = { host: host ?? q.h[0], port: q.p, pin: q.fp };
  const body = { protocol: PROTOCOL, offer: offer ?? q.o, code: code ?? q.c, device: { name, platform, app: 'remote-phone test client' }, publicKey: keys.publicKey };
  const r = await phoneRequest({ ...target, method: 'POST', path: '/v1/pair', body });
  const result = { ...r, ...target, keys, token: r.data?.token ?? null };
  if (r.status === 201) {
    result.envelopeKeys = deriveKeys({ privateKey: keys.privateKey, peerPublicKey: r.data.envelope.publicKey, code: body.code, deviceId: r.data.device.id, computerPublicKey: r.data.envelope.publicKey, phonePublicKey: keys.publicKey });
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [uri, path = '/v1/status'] = process.argv.slice(2);
  const paired = await pairFrom(uri, { name: 'remote-phone.js' });
  console.log('pair:', paired.status, JSON.stringify({ ...paired.data, token: paired.data?.token ? '(received, not shown)' : undefined }));
  if (paired.status === 201) {
    const r = await phoneRequest({ host: paired.host, port: paired.port, pin: paired.pin, path, token: paired.token });
    console.log(`${path}:`, r.status, r.text);
  }
}
