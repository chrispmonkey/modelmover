// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The end-to-end encrypted envelope of the phone remote (docs/remote-protocol.md, "Envelope").
//
// On the Wi-Fi, the phone talks to the computer over TLS pinned to the computer's certificate, so
// nothing else is needed there. A relay (for when the phone isn't on the same network) would sit in
// the middle and must not see what passes: each message then travels sealed in an envelope that only
// the paired phone and this computer can open.
//
//   Keys      At pairing, the phone sends an X25519 public key and the computer answers with its own
//             (one per paired phone). Both compute the X25519 shared secret and derive two keys with
//             HKDF-SHA256, one per direction:
//               salt = SHA-256("modelmover-remote/1 pairing" ‖ 0x00 ‖ pairing code, as UTF-8)
//               info = "modelmover-remote/1 envelope " ‖ dir ‖ 0x00 ‖ device id ‖ 0x00
//                      ‖ computer public key (32 bytes) ‖ phone public key (32 bytes)
//             dir is "d2p" (computer → phone) or "p2d" (phone → computer). The pairing code in the
//             salt means only the two ends of that pairing (who saw the QR code) derive the keys.
//   Cipher    AES-256-GCM, a random 96-bit nonce per message, a 128-bit tag.
//   Header    { v: 1, kid: device id, dir, seq } is authenticated as additional data:
//               "modelmover-remote/1\n" + kid + "\n" + dir + "\n" + seq
//             so a relay can't move a message to another device, turn it around, or renumber it.
//   Replays   seq starts at 1 and goes up by one for each message a side sends; a receiver drops any
//             seq not above the last it accepted in that direction.
//
// Only node:crypto is used. The relay itself is not built yet.

import { createCipheriv, createDecipheriv, createHash, createPublicKey, createPrivateKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';

export const ENVELOPE_PROTOCOL = 'modelmover-remote/1';
export const ENVELOPE_ALG = 'X25519-HKDF-SHA256-A256GCM';
const DIRS = ['d2p', 'p2d'];
// The fixed DER prefixes of X25519 keys, so a raw 32-byte key can be handed to node:crypto.
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export class EnvelopeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
function unb64(text, length, what) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) throw new EnvelopeError('BAD_ENVELOPE', `${what} is not base64url.`);
  const bytes = Buffer.from(text, 'base64url');
  if (length !== undefined && bytes.length !== length) throw new EnvelopeError('BAD_ENVELOPE', `${what} must be ${length} bytes.`);
  return bytes;
}

/** A new X25519 key pair, as raw 32-byte keys in base64url: { publicKey, privateKey }. */
export function newKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { publicKey: b64(publicKey.export({ type: 'spki', format: 'der' }).subarray(SPKI_PREFIX.length)), privateKey: b64(privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(PKCS8_PREFIX.length)) };
}

const publicKeyObject = (raw) => createPublicKey({ key: Buffer.concat([SPKI_PREFIX, unb64(raw, 32, 'The public key')]), format: 'der', type: 'spki' });
const privateKeyObject = (raw) => createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, unb64(raw, 32, 'The private key')]), format: 'der', type: 'pkcs8' });

/** Whether `text` is a usable X25519 public key (32 bytes, base64url, not all zero). */
export function isPublicKey(text) {
  try {
    const bytes = unb64(text, 32, 'The public key');
    if (bytes.every((b) => b === 0)) return false;
    publicKeyObject(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The two envelope keys of a pairing, from one side's private key and the other side's public key.
 * `computerPublicKey` and `phonePublicKey` are both given (base64url), whichever side computes.
 * Returns { d2p, p2d } as 32-byte Buffers.
 */
export function deriveKeys({ privateKey, peerPublicKey, code, deviceId, computerPublicKey, phonePublicKey }) {
  let shared;
  try {
    shared = diffieHellman({ privateKey: privateKeyObject(privateKey), publicKey: publicKeyObject(peerPublicKey) });
  } catch {
    shared = Buffer.alloc(32); // OpenSSL refuses a low-order key itself; treated as below
  }
  // An all-zero shared secret means a low-order public key: refuse it (RFC 7748 §6.1).
  if (shared.every((b) => b === 0)) throw new EnvelopeError('BAD_KEY', 'That public key cannot be used.');
  const salt = createHash('sha256').update(`${ENVELOPE_PROTOCOL} pairing`).update(Buffer.from([0])).update(String(code), 'utf8').digest();
  const keys = {};
  for (const dir of DIRS) {
    const info = Buffer.concat([Buffer.from(`${ENVELOPE_PROTOCOL} envelope ${dir}`), Buffer.from([0]), Buffer.from(String(deviceId), 'utf8'), Buffer.from([0]), unb64(computerPublicKey, 32, 'The computer key'), unb64(phonePublicKey, 32, 'The phone key')]);
    keys[dir] = Buffer.from(hkdfSync('sha256', shared, salt, info, 32));
  }
  return keys;
}

const aad = ({ kid, dir, seq }) => Buffer.from(`${ENVELOPE_PROTOCOL}\n${kid}\n${dir}\n${seq}`, 'utf8');

function checkHeader({ kid, dir, seq }) {
  if (typeof kid !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(kid)) throw new EnvelopeError('BAD_ENVELOPE', 'kid is not a device id.');
  if (!DIRS.includes(dir)) throw new EnvelopeError('BAD_ENVELOPE', 'dir is d2p or p2d.');
  if (!Number.isSafeInteger(seq) || seq < 1) throw new EnvelopeError('BAD_ENVELOPE', 'seq is a whole number from 1.');
}

/** Seals `message` (any JSON value) for `dir`, with the key of that direction. Returns the envelope. */
export function seal(key, { kid, dir, seq }, message) {
  checkHeader({ kid, dir, seq });
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new EnvelopeError('BAD_KEY', 'The key must be 32 bytes.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad({ kid, dir, seq }));
  const ct = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, kid, dir, seq, iv: b64(iv), ct: b64(ct) };
}

/**
 * Opens an envelope with the key of its direction. `expect` may name the dir and kid it must have,
 * and `after` the last seq accepted (it must be greater). Throws EnvelopeError (code BAD_ENVELOPE,
 * WRONG_DIRECTION, WRONG_DEVICE, REPLAY or TAMPERED); returns the message.
 */
export function open(key, envelope, { dir: expectDir, kid: expectKid, after = 0 } = {}) {
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 1) throw new EnvelopeError('BAD_ENVELOPE', 'Not a version 1 envelope.');
  const { kid, dir, seq } = envelope;
  checkHeader({ kid, dir, seq });
  if (expectDir && dir !== expectDir) throw new EnvelopeError('WRONG_DIRECTION', 'The envelope goes the other way.');
  if (expectKid && kid !== expectKid) throw new EnvelopeError('WRONG_DEVICE', 'The envelope is for another device.');
  if (seq <= after) throw new EnvelopeError('REPLAY', 'The envelope was seen before, or is out of order.');
  const iv = unb64(envelope.iv, 12, 'iv');
  const ct = unb64(envelope.ct, undefined, 'ct');
  if (ct.length < 16) throw new EnvelopeError('BAD_ENVELOPE', 'ct is too short.');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad({ kid, dir, seq }));
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new EnvelopeError('TAMPERED', 'The envelope was changed, or sealed with another key.');
  }
}

/**
 * One side of a pairing's sealed channel: numbers what it sends, and refuses what it has seen.
 * `side` is 'computer' or 'phone'; `keys` is deriveKeys()'s result.
 */
export class EnvelopeChannel {
  constructor({ side, kid, keys, sent = 0, received = 0 }) {
    if (!['computer', 'phone'].includes(side)) throw new Error('side is computer or phone');
    this.kid = kid;
    this.keys = keys;
    this.sendDir = side === 'computer' ? 'd2p' : 'p2d';
    this.receiveDir = side === 'computer' ? 'p2d' : 'd2p';
    this.sent = sent;
    this.received = received;
  }

  seal(message) {
    this.sent += 1;
    return seal(this.keys[this.sendDir], { kid: this.kid, dir: this.sendDir, seq: this.sent }, message);
  }

  open(envelope) {
    const message = open(this.keys[this.receiveDir], envelope, { dir: this.receiveDir, kid: this.kid, after: this.received });
    this.received = envelope.seq;
    return message;
  }
}
