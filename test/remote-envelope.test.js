// The end-to-end envelope a relay would carry (src/remote-envelope.js): both ends derive the same
// keys, messages round-trip, and any change, replay, reversal or other device's key is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveKeys, EnvelopeChannel, EnvelopeError, isPublicKey, newKeyPair, open, seal } from '../src/remote-envelope.js';
import { SCHEMAS } from '../src/remote-schema.js';
import { schemaProblems } from '../src/json-schema.js';

const KID = 'AbCdEfGhIjKlMnOpQrStUv';
const CODE = 'c'.repeat(43);

function pairing({ code = CODE, kid = KID } = {}) {
  const computer = newKeyPair();
  const phone = newKeyPair();
  const common = { code, deviceId: kid, computerPublicKey: computer.publicKey, phonePublicKey: phone.publicKey };
  return {
    computer,
    phone,
    computerKeys: deriveKeys({ privateKey: computer.privateKey, peerPublicKey: phone.publicKey, ...common }),
    phoneKeys: deriveKeys({ privateKey: phone.privateKey, peerPublicKey: computer.publicKey, ...common }),
  };
}

const flip = (b64, at = 0) => {
  const bytes = Buffer.from(b64, 'base64url');
  bytes[at] ^= 1;
  return bytes.toString('base64url');
};
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof EnvelopeError, error.message);
    return error.code;
  }
  return 'no error';
};

test('X25519 + HKDF: both ends derive the same two keys, one per direction', () => {
  const p = pairing();
  assert.ok(p.computerKeys.d2p.equals(p.phoneKeys.d2p));
  assert.ok(p.computerKeys.p2d.equals(p.phoneKeys.p2d));
  assert.ok(!p.computerKeys.d2p.equals(p.computerKeys.p2d), 'each direction has its own key');
  assert.equal(p.computerKeys.d2p.length, 32);
  assert.match(p.computer.publicKey, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(isPublicKey(p.computer.publicKey));
  // Another code, device or key: other keys.
  const common = { deviceId: KID, computerPublicKey: p.computer.publicKey, phonePublicKey: p.phone.publicKey };
  const otherCode = deriveKeys({ privateKey: p.computer.privateKey, peerPublicKey: p.phone.publicKey, ...common, code: 'd'.repeat(43) });
  assert.ok(!otherCode.d2p.equals(p.computerKeys.d2p), 'the pairing code is bound into the keys');
  const otherKid = deriveKeys({ privateKey: p.computer.privateKey, peerPublicKey: p.phone.publicKey, ...common, code: CODE, deviceId: 'ZZZZZZZZZZZZZZZZZZZZZZ' });
  assert.ok(!otherKid.d2p.equals(p.computerKeys.d2p), 'and the device id');
});

test('RFC 7748 §6.1: a low-order public key (all-zero shared secret) is refused', () => {
  const computer = newKeyPair();
  const zero = Buffer.alloc(32).toString('base64url');
  assert.equal(isPublicKey(zero), false);
  assert.equal(isPublicKey('short'), false);
  assert.equal(isPublicKey('!'.repeat(43)), false);
  // u = 1 is a low-order point: the shared secret is all zero.
  const one = Buffer.alloc(32);
  one[0] = 1;
  assert.equal(code(() => deriveKeys({ privateKey: computer.privateKey, peerPublicKey: one.toString('base64url'), code: CODE, deviceId: KID, computerPublicKey: computer.publicKey, phonePublicKey: one.toString('base64url') })), 'BAD_KEY');
});

test('round trip both ways, with the header authenticated and the schema met', () => {
  const p = pairing();
  const computer = new EnvelopeChannel({ side: 'computer', kid: KID, keys: p.computerKeys });
  const phone = new EnvelopeChannel({ side: 'phone', kid: KID, keys: p.phoneKeys });
  const request = { type: 'request', id: 'r1', method: 'POST', path: '/v1/copy/start', body: { ids: ['a', 'b'] } };
  const sealed = phone.seal(request);
  assert.deepEqual(schemaProblems(SCHEMAS.envelope, sealed), []);
  assert.deepEqual(schemaProblems(SCHEMAS.envelopeRequest, request), []);
  assert.deepEqual([sealed.v, sealed.kid, sealed.dir, sealed.seq], [1, KID, 'p2d', 1]);
  assert.equal(JSON.stringify(sealed).includes('copy/start'), false, 'nothing readable');
  assert.deepEqual(computer.open(sealed), request);
  const response = { type: 'response', id: 'r1', status: 200, body: { run: null, items: [] } };
  assert.deepEqual(schemaProblems(SCHEMAS.envelopeResponse, response), []);
  const back = computer.seal(response);
  assert.equal(back.dir, 'd2p');
  assert.deepEqual(phone.open(back), response);
  // Unicode and larger bodies survive; every nonce is new.
  const big = { type: 'event', event: 'items', data: Array.from({ length: 500 }, (_, i) => ({ id: String(i), name: `Modèle ✓ ${i}` })) };
  const e1 = computer.seal(big);
  const e2 = computer.seal(big);
  assert.notEqual(e1.iv, e2.iv);
  assert.deepEqual(phone.open(e1), big);
  assert.deepEqual(phone.open(e2), big);
});

test('tampering: any changed byte of ciphertext, tag or nonce, or any header field, is detected', () => {
  const p = pairing();
  const sealed = seal(p.computerKeys.d2p, { kid: KID, dir: 'd2p', seq: 5 }, { hello: 'phone' });
  const ctLength = Buffer.from(sealed.ct, 'base64url').length;
  const cases = {
    'first ciphertext byte': { ...sealed, ct: flip(sealed.ct, 0) },
    'last tag byte': { ...sealed, ct: flip(sealed.ct, ctLength - 1) },
    nonce: { ...sealed, iv: flip(sealed.iv, 3) },
    'seq renumbered': { ...sealed, seq: 6 },
    'another device': { ...sealed, kid: 'ZZZZZZZZZZZZZZZZZZZZZZ' },
  };
  for (const [what, envelope] of Object.entries(cases)) assert.equal(code(() => open(p.phoneKeys.d2p, envelope)), 'TAMPERED', what);
  // Turned around (d2p presented as p2d), opened with the other direction's key: refused.
  assert.equal(code(() => open(p.phoneKeys.p2d, { ...sealed, dir: 'p2d' })), 'TAMPERED');
  // Another pairing's key.
  assert.equal(code(() => open(pairing().phoneKeys.d2p, sealed)), 'TAMPERED');
  // Truncated, or not an envelope.
  assert.equal(code(() => open(p.phoneKeys.d2p, { ...sealed, ct: sealed.ct.slice(0, 10) })), 'BAD_ENVELOPE');
  assert.equal(code(() => open(p.phoneKeys.d2p, { ...sealed, v: 2 })), 'BAD_ENVELOPE');
  assert.equal(code(() => open(p.phoneKeys.d2p, { ...sealed, iv: 'not base64!' })), 'BAD_ENVELOPE');
  assert.equal(code(() => open(p.phoneKeys.d2p, null)), 'BAD_ENVELOPE');
  assert.deepEqual(open(p.phoneKeys.d2p, sealed), { hello: 'phone' }, 'the untouched one still opens');
});

test('replays, reordering, the wrong direction and the wrong device are refused by a channel', () => {
  const p = pairing();
  const computer = new EnvelopeChannel({ side: 'computer', kid: KID, keys: p.computerKeys });
  const phone = new EnvelopeChannel({ side: 'phone', kid: KID, keys: p.phoneKeys });
  const first = computer.seal({ n: 1 });
  const second = computer.seal({ n: 2 });
  assert.deepEqual(phone.open(second), { n: 2 });
  assert.equal(code(() => phone.open(first)), 'REPLAY', 'older than the last accepted');
  assert.equal(code(() => phone.open(second)), 'REPLAY', 'the same one again');
  // A message the phone sent, reflected back to it.
  const mine = phone.seal({ n: 'mine' });
  assert.equal(code(() => phone.open(mine)), 'WRONG_DIRECTION');
  // A message for another paired phone.
  const other = new EnvelopeChannel({ side: 'computer', kid: 'OtherDeviceIdAAAAAAAAA', keys: p.computerKeys });
  assert.equal(code(() => phone.open(other.seal({ n: 'x' }))), 'WRONG_DEVICE');
  // Counters can be restored after a restart.
  const resumed = new EnvelopeChannel({ side: 'phone', kid: KID, keys: p.phoneKeys, received: 2 });
  assert.equal(code(() => resumed.open(second)), 'REPLAY');
  assert.deepEqual(resumed.open(computer.seal({ n: 3 })), { n: 3 });
});

test('the derivation is the one the spec states (a fixed vector, so a phone implementation can check itself)', () => {
  // Fixed X25519 private keys (RFC 7748 §6.1's Alice and Bob), as raw base64url.
  const alicePriv = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex').toString('base64url');
  const alicePub = Buffer.from('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', 'hex').toString('base64url');
  const bobPriv = Buffer.from('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb', 'hex').toString('base64url');
  const bobPub = Buffer.from('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f', 'hex').toString('base64url');
  const common = { code: 'pairing-code', deviceId: 'device-id-0001', computerPublicKey: alicePub, phonePublicKey: bobPub };
  const fromAlice = deriveKeys({ privateKey: alicePriv, peerPublicKey: bobPub, ...common });
  const fromBob = deriveKeys({ privateKey: bobPriv, peerPublicKey: alicePub, ...common });
  assert.ok(fromAlice.d2p.equals(fromBob.d2p));
  // Shared secret (RFC 7748): 4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742.
  // HKDF-SHA256 as in docs/remote-protocol.md gives these (computed once, kept as the vector):
  assert.equal(fromAlice.d2p.toString('hex'), D2P_VECTOR);
  assert.equal(fromAlice.p2d.toString('hex'), P2D_VECTOR);
});

// Computed once with node:crypto's hkdfSync from the inputs the spec lists (shared secret from RFC 7748
// §6.1, salt 9844895129714114d90bc674b451c21575dd0328d19abd950e58d7d8fdfa6a10), independently of
// deriveKeys; docs/remote-protocol.md quotes the same numbers for phone implementations.
const D2P_VECTOR = '7bfecaca3ce51addbc903b3d4feea8cfdd586e77fd707b555ebc8ceab93c723c';
const P2D_VECTOR = '9597dedc867b6fc3717e49951636642630d1d4a510ddc15e5c5103fccd906ecf';
