// The phone remote (src/remote.js) end to end: the app with a Local → S3 pair against the fakes, its
// Phone remote turned on, and test/remote-phone.js acting as the phone over real TLS on an ephemeral
// port. Pairing (happy path, expired, used, wrong code, too many tries), the pin, the API and its
// schemas, routes the remote must never reach, revoking (here and from another process), and no key
// material in anything the phone receives or the remote writes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { RemoteStore, revokeDevice, parsePairingUri, makeOffer, pairingUri, isLanAddress, lanAddresses, isPrivateIPv4, OFFER_TTL_MS } from '../src/remote.js';
import { SCHEMAS, ENDPOINTS, PROTOCOL } from '../src/remote-schema.js';
import { schemaProblems } from '../src/json-schema.js';
import { EnvelopeChannel } from '../src/remote-envelope.js';
import { AUTH, S3_KEYS, SESSION, startFakes } from './fakes.js';
import { pairFrom, phoneEvents, phoneRequest, pinnedSocket } from './remote-phone.js';

// Every secret the app holds in these tests: none may reach the phone, a remote file or the log.
const SECRETS = [S3_KEYS.secretAccessKey, S3_KEYS.accessKeyId, SESSION];
let fakes;
let root;
let port;
let server;
let app;
let skew = 0; // moves the remote's clock (expiry, rate-limit windows)
const phoneSaw = []; // every body and event text the phone received

before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-remote-'));
  await mkdir(join(root, 'models', 'table'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(120, 7));
  await writeFile(join(root, 'models', 'chair.glb.json'), JSON.stringify({ name: 'Chair' }));
  await writeFile(join(root, 'models', 'table', 'table.glb'), Buffer.alloc(80, 3));
  await writeFile(join(root, 'models', 'table', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Table', main: 'table.glb' }));
  app = createApp({
    sessionToken: SESSION,
    outDir: join(root, 'state'),
    env: {},
    remote: { dir: join(root, 'remote'), hosts: ['127.0.0.1'], port: 0, now: () => Date.now() + skew, name: 'Test computer' },
  });
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
  let r = await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: { ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket', prefix: 'remote/' } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
});

after(async () => {
  await app.remote.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

/** The app's own API on 127.0.0.1, with the session secret. */
function call(method, path, body = method === 'POST' ? {} : undefined) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, data: JSON.parse(text || 'null'), text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

let target; // { host, port, pin } of the remote
let token; // the paired phone's token

/** A request from the phone; its text is kept for the secret scan. Checks the answer's schema. */
async function phone(method, path, { body, raw, headers, auth = token, expect } = {}) {
  const r = await phoneRequest({ ...target, method, path, body, raw, headers, token: auth });
  phoneSaw.push(r.text);
  if (expect !== undefined) assert.equal(r.status, expect, `${method} ${path}: ${r.text}`);
  const endpoint = ENDPOINTS.find((e) => e.method === method && e.path === path.split('?')[0]);
  const schema = r.status >= 400 ? SCHEMAS.errorResponse : endpoint?.response ? SCHEMAS[endpoint.response] : null;
  if (schema && r.headers['content-type']?.startsWith('application/json')) assert.deepEqual(schemaProblems(schema, r.data), [], `${method} ${path} matches its schema: ${r.text}`);
  return r;
}

const until = async (check, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (await check()) return true;
  return false;
};
const mode = async (path) => (await stat(path)).mode & 0o777;

test('off by default; turning it on makes a pinned certificate in the state folder, user-only', async () => {
  let r = await call('GET', '/api/remote');
  assert.deepEqual([r.data.available, r.data.enabled, r.data.listening, r.data.devices], [true, false, false, []]);
  await assert.rejects(stat(join(root, 'remote', 'key.pem')), 'no key until it is turned on');

  r = await call('POST', '/api/remote/enable', { on: true });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.enabled, r.data.listening, r.data.addresses], [true, true, ['127.0.0.1']]);
  assert.ok(r.data.port > 0);
  assert.match(r.data.fingerprint, /^([0-9A-F]{2}:){7}[0-9A-F]{2}$/);
  const dir = join(root, 'remote');
  if (process.platform !== 'win32') {
    assert.equal(await mode(dir), 0o700);
    for (const f of ['key.pem', 'cert.pem', 'config.json', 'listener.json']) assert.equal(await mode(join(dir, f)), 0o600, f);
  }
  const cert = new X509Certificate(await readFile(join(dir, 'cert.pem')));
  assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1');
  const pin = createHash('sha256').update(cert.raw).digest('base64url');
  target = { host: '127.0.0.1', port: r.data.port, pin };
  assert.equal(app.remote.pin, pin);
  const listener = JSON.parse(await readFile(join(dir, 'listener.json'), 'utf8'));
  assert.deepEqual([listener.pid, listener.port, listener.pin], [process.pid, r.data.port, pin]);
  const config = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
  assert.equal(config.enabled, true);

  // Unauthenticated: only hello (the protocol), and TLS 1.3 only.
  r = await phone('GET', '/v1/hello', { expect: 200 });
  assert.deepEqual(r.data, { protocol: PROTOCOL, protocols: [PROTOCOL], app: 'Model Mover' });
  const socket = await pinnedSocket(target);
  assert.equal(socket.getProtocol(), 'TLSv1.3');
  socket.destroy();
});

test('the phone checks the pin before sending anything: a wrong pin never reaches the computer', async () => {
  const { data: offered } = await call('POST', '/api/remote/offer');
  const q = parsePairingUri(offered.offer.uri);
  const wrongPin = createHash('sha256').update('another certificate').digest('base64url');
  const paired = pairFrom(offered.offer.uri.replace(`fp=${q.fp}`, `fp=${wrongPin}`));
  await assert.rejects(paired, (error) => error.code === 'PIN_MISMATCH');
  const store = new RemoteStore(join(root, 'remote'));
  const offer = store.offers().find((o) => o.id === q.o);
  assert.deepEqual([offer.usedAt, offer.failures], [null, 0], 'the code was never sent');
  await call('POST', '/api/remote/offer/cancel');
});

test('pairing: the QR code’s offer, the code over pinned TLS, a device id and a token stored only as a hash; single use', async () => {
  const before = Date.now();
  let r = await call('POST', '/api/remote/offer');
  assert.equal(r.status, 200);
  const { uri, expiresAt } = r.data.offer;
  const expiry = Date.parse(expiresAt);
  assert.ok(expiry - before >= OFFER_TTL_MS - 1000 && expiry - before <= OFFER_TTL_MS + 1000, 'two minutes');
  assert.match(uri, /^modelmover:\/\/pair\?v=1&h=127\.0\.0\.1&p=\d+&fp=[A-Za-z0-9_-]{43}&c=[A-Za-z0-9_-]{43}&o=[A-Za-z0-9_-]{22}&e=\d+&n=Test\+computer$/);
  const q = parsePairingUri(uri);
  assert.deepEqual(schemaProblems(SCHEMAS.pairingUri, q), []);
  assert.deepEqual([q.h, q.p, q.fp, q.e, q.n], [['127.0.0.1'], target.port, target.pin, Math.floor(expiry / 1000), 'Test computer']);
  // Only a hash of the code is kept.
  const offers = await readFile(join(root, 'remote', 'offers.json'), 'utf8');
  assert.equal(offers.includes(q.c), false);
  assert.ok(offers.includes(createHash('sha256').update(q.c).digest('hex')));

  const paired = await pairFrom(uri, { name: 'Chris’s iPhone' });
  phoneSaw.push(paired.text);
  assert.equal(paired.status, 201, paired.text);
  assert.deepEqual(schemaProblems(SCHEMAS.pairResponse, paired.data), []);
  assert.equal(paired.data.device.name, 'Chris’s iPhone');
  assert.equal(paired.data.computer.name, 'Test computer');
  token = paired.token;

  const devices = await readFile(join(root, 'remote', 'devices.json'), 'utf8');
  assert.equal(devices.includes(token), false, 'the token itself is not kept');
  assert.equal(devices.includes(token.split('.')[2]), false);
  assert.ok(devices.includes(createHash('sha256').update(token).digest('hex')));
  if (process.platform !== 'win32') assert.equal(await mode(join(root, 'remote', 'devices.json')), 0o600);
  r = await call('GET', '/api/remote');
  assert.deepEqual(r.data.devices.map((d) => [d.id, d.name, d.platform]), [[paired.data.device.id, 'Chris’s iPhone', 'ios']]);
  assert.equal(r.data.offer, null, 'the offer is used up');
  assert.equal(JSON.stringify(r.data.devices).includes('tokenHash'), false);

  // The envelope keys agree on both ends: a message sealed by the computer opens on the phone.
  const stored = JSON.parse(devices).devices[0].envelope;
  const computer = new EnvelopeChannel({ side: 'computer', kid: paired.data.device.id, keys: { d2p: Buffer.from(stored.d2p, 'base64url'), p2d: Buffer.from(stored.p2d, 'base64url') } });
  const phoneSide = new EnvelopeChannel({ side: 'phone', kid: paired.data.device.id, keys: paired.envelopeKeys });
  assert.deepEqual(phoneSide.open(computer.seal({ type: 'event', event: 'run', data: null })), { type: 'event', event: 'run', data: null });
  assert.deepEqual(computer.open(phoneSide.seal({ type: 'request', id: '1', method: 'GET', path: '/v1/status' })).path, '/v1/status');

  // The same code again: used.
  const again = await pairFrom(uri, { name: 'Second phone' });
  assert.deepEqual([again.status, again.data.error.code], [410, 'PAIRING_USED']);
  assert.deepEqual(schemaProblems(SCHEMAS.errorResponse, again.data), []);
});

test('pairing: expired, wrong code, three wrong codes cancel the offer, and a protocol it doesn’t speak', async () => {
  // Expired: the code is right, but two minutes have passed.
  let { data } = await call('POST', '/api/remote/offer');
  skew = OFFER_TTL_MS + 1000;
  let r = await pairFrom(data.offer.uri);
  assert.deepEqual([r.status, r.data.error.code], [410, 'PAIRING_EXPIRED']);
  skew = 0;

  // Wrong code: refused the same way whether the offer exists or not (no hint which part was wrong).
  ({ data } = await call('POST', '/api/remote/offer'));
  const wrong = 'A'.repeat(42) + 'B';
  r = await pairFrom(data.offer.uri, { code: wrong });
  assert.deepEqual([r.status, r.data.error.code], [403, 'PAIRING_FAILED']);
  r = await pairFrom(data.offer.uri, { code: wrong, offer: 'x'.repeat(22) });
  assert.deepEqual([r.status, r.data.error.code], [403, 'PAIRING_FAILED']);
  r = await pairFrom(data.offer.uri, { code: wrong });
  r = await pairFrom(data.offer.uri, { code: wrong });
  assert.equal(r.data.error.code, 'PAIRING_FAILED');
  // Three wrong codes for this offer: it is cancelled, so even the right code no longer works.
  r = await pairFrom(data.offer.uri);
  assert.deepEqual([r.status, r.data.error.code], [410, 'PAIRING_EXPIRED']);
  assert.equal((await call('GET', '/api/remote')).data.offer, null);

  // Another protocol version, or a malformed request.
  skew += 61_000; // a fresh rate-limit window
  ({ data } = await call('POST', '/api/remote/offer'));
  const q = parsePairingUri(data.offer.uri);
  r = await phone('POST', '/v1/pair', { auth: null, body: { protocol: 'modelmover-remote/9', offer: q.o, code: q.c, device: { name: 'x', platform: 'ios' }, publicKey: 'A'.repeat(43) }, expect: 400 });
  assert.equal(r.data.error.code, 'UNSUPPORTED_PROTOCOL');
  r = await phone('POST', '/v1/pair', { auth: null, body: { protocol: PROTOCOL, offer: q.o, code: q.c, device: { name: 'x', platform: 'ios' }, publicKey: 'A'.repeat(43), extra: 1 }, expect: 400 });
  assert.equal(r.data.error.code, 'BAD_REQUEST');
  // An all-zero (low-order) X25519 key is refused, and doesn't use the offer up.
  r = await phone('POST', '/v1/pair', { auth: null, body: { protocol: PROTOCOL, offer: q.o, code: q.c, device: { name: 'x', platform: 'ios' }, publicKey: 'A'.repeat(43) }, expect: 400 });
  assert.equal(new RemoteStore(join(root, 'remote')).offers().find((o) => o.id === q.o).usedAt, null);
  await call('POST', '/api/remote/offer/cancel');
  skew += 61_000;
});

test('brute force: wrong codes are rate-limited per address (429 with Retry-After), and audited', async () => {
  const { data } = await call('POST', '/api/remote/offer');
  const statuses = [];
  for (let i = 0; i < 8; i++) {
    // A new offer id each try: the per-offer limit isn't what stops this, the per-address one is.
    const r = await pairFrom(data.offer.uri, { code: `${String(i).padStart(2, '0')}${'C'.repeat(41)}`, offer: `${String(i).padStart(2, '0')}${'o'.repeat(20)}` });
    statuses.push(r.status);
    if (r.status === 429) {
      assert.equal(r.data.error.code, 'RATE_LIMITED');
      assert.ok(Number(r.headers['retry-after']) >= 1 && r.data.error.retryAfter >= 1);
    }
  }
  assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429, 429, 429]);
  // While limited, even the right code waits.
  const right = await pairFrom(data.offer.uri);
  assert.equal(right.status, 429);
  const audit = new RemoteStore(join(root, 'remote')).auditLines();
  assert.ok(audit.some((l) => l.event === 'pair-failed' && l.reason === 'wrong-code'));
  assert.ok(audit.some((l) => l.event === 'rate-limited' && l.what === 'pairing'));
  skew += 61_000;
  await call('POST', '/api/remote/offer/cancel');
});

test('the remote API: status by platform name, catalog in pages, start / pause / resume / stop, progress events, recent runs', async () => {
  let r = await phone('GET', '/v1/status', { expect: 200 });
  assert.deepEqual(r.data.pair.source, { provider: 'local', name: 'Local folder' });
  assert.deepEqual(r.data.pair.destination, { provider: 's3', name: 'S3-compatible storage' });
  assert.equal(r.data.pair.kind, 'transfer');
  assert.equal(r.data.device.name, 'Chris’s iPhone');

  r = await phone('GET', '/v1/catalog?perPage=1', { expect: 200 });
  assert.deepEqual([r.data.total, r.data.pages, r.data.page, r.data.models.length], [2, 2, 1, 1]);
  const page2 = await phone('GET', '/v1/catalog?perPage=1&page=2', { expect: 200 });
  const models = [...r.data.models, ...page2.data.models];
  assert.deepEqual(models.map((m) => m.name).sort(), ['Chair', 'Table']);
  assert.ok(models.every((m) => m.thumbnail === null), 'local thumbnails are not offered to the phone');

  const events = await phoneEvents({ ...target, token });
  await events.waitFor((e) => e.event === 'hello');
  r = await phone('POST', '/v1/copy/start', { body: { ids: models.map((m) => m.id), options: { mapCollections: false } }, expect: 200 });
  assert.equal(r.data.items.length, 2);
  await events.waitFor((e) => e.event === 'run' && e.data.status === 'done', 10_000);
  await events.waitFor((e) => e.event === 'items');
  for (const e of events.events) {
    const schema = { hello: SCHEMAS.helloEvent, run: SCHEMAS.runEvent, items: SCHEMAS.itemsEvent }[e.event];
    assert.deepEqual(schemaProblems(schema, e.data), [], `${e.event} event matches its schema`);
  }
  r = await phone('GET', '/v1/copy', { expect: 200 });
  assert.equal(r.data.run.status, 'done');
  assert.deepEqual(r.data.run.counts.done, 2);
  assert.deepEqual(r.data.run.source, { provider: 'local', name: 'Local folder' });
  for (const action of ['pause', 'resume', 'stop']) await phone('POST', `/v1/copy/${action}`, { expect: 200 });
  r = await phone('GET', '/v1/runs', { expect: 200 });
  assert.ok(r.data.runs.length >= 1);
  assert.equal(r.data.runs[0].status, 'done');
  phoneSaw.push(events.text);
  events.close();

  // Each action is in the audit log, with the device, never a token.
  const audit = new RemoteStore(join(root, 'remote')).auditLines();
  for (const event of ['copy-start', 'copy-pause', 'copy-resume', 'copy-stop']) assert.ok(audit.some((l) => l.event === event && l.name === 'Chris’s iPhone'), event);

  // Options the app doesn't have are refused, not ignored.
  r = await phone('POST', '/v1/copy/start', { body: { ids: ['x'], options: { makeDownloadable: true } }, expect: 400 });
  assert.equal(r.data.error.code, 'BAD_REQUEST');
  r = await phone('POST', '/v1/copy/start', { body: { ids: ['no-such-model'] }, expect: 400 });
  assert.equal(r.data.error.code, 'NOTHING_SELECTED');
});

test('nothing else is reachable: the app’s routes 404 even with a valid token; browsers 403; limits on bodies', async () => {
  for (const [method, path] of [
    ['GET', '/api/session'],
    ['GET', '/api/accounts'],
    ['POST', '/api/accounts/add'],
    ['GET', '/api/remote'],
    ['POST', '/api/remote/enable'],
    ['GET', '/api/lepoly/key'],
    ['GET', '/api/events'],
    ['POST', '/api/connections'],
    ['GET', '/api/transfer/records.csv'],
    ['GET', '/'],
    ['GET', '/app.js'],
    ['GET', '/v1/keys'],
    ['GET', '/v1/accounts/keys'],
    ['POST', '/v1/accounts/save'],
    ['POST', '/v1/accounts/forget-all'],
    ['POST', '/v1/settings'],
    ['GET', '/v1/../api/session'],
    ['GET', '/v1/status/../../api/accounts'],
  ]) {
    const r = await phone(method, path, { body: method === 'POST' ? {} : undefined });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  // Accounts need the scope the person gives on the computer.
  let r = await phone('GET', '/v1/accounts', { expect: 403 });
  assert.equal(r.data.error.code, 'SCOPE_REQUIRED');
  r = await phone('DELETE', '/v1/status', { expect: 405 });
  assert.equal(r.headers.allow, 'GET');
  // Without a token, or with a wrong one: 401, and nothing else said.
  r = await phone('GET', '/v1/status', { auth: null, expect: 401 });
  assert.equal(r.data.error.code, 'UNAUTHORIZED');
  r = await phone('GET', '/v1/status', { auth: `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`, expect: 401 });
  // A browser (any Origin or Sec-Fetch-* header): refused before anything else.
  r = await phone('GET', '/v1/status', { headers: { origin: 'http://192.168.1.50' }, expect: 403 });
  assert.equal(r.data.error.code, 'FORBIDDEN');
  r = await phone('GET', '/v1/hello', { headers: { 'sec-fetch-site': 'cross-site' }, expect: 403 });
  // Bodies: JSON only, 16 KiB at most, matching the schema.
  r = await phone('POST', '/v1/copy/start', { raw: '{"ids": [', expect: 400 });
  r = await phone('POST', '/v1/copy/start', { raw: JSON.stringify({ ids: ['x'.repeat(200)], pad: 'y'.repeat(17 * 1024) }), expect: 413 });
  assert.equal(r.data.error.code, 'TOO_LARGE');
  r = await phone('POST', '/v1/copy/pause', { raw: 'pause', headers: { 'content-type': 'text/plain' }, expect: 415 });
  r = await phone('POST', '/v1/copy/pause', { body: { force: true }, expect: 400 });
});

test('no key material in anything the phone received, the remote’s files or its audit log', async () => {
  const files = [];
  for (const f of await readdir(join(root, 'remote'))) if (!f.endsWith('.pem')) files.push(await readFile(join(root, 'remote', f), 'utf8'));
  const everything = [...phoneSaw, ...files];
  assert.ok(phoneSaw.length > 30);
  for (const text of everything) for (const secret of SECRETS) assert.equal(text.includes(secret), false, `"${secret}" leaked into: ${text.slice(0, 200)}`);
  // Nor the names of key fields, or where keys are kept.
  for (const text of phoneSaw) assert.doesNotMatch(text, /secretAccessKey|accessKeyId|credentials|keychain|envVars|"origin"/);
  // The token and pairing codes are not in the audit log.
  const audit = await readFile(join(root, 'remote', 'audit.log'), 'utf8');
  assert.equal(audit.includes(token), false);
  assert.equal(audit.includes(token.split('.')[2]), false);
});

test('revoking closes the phone’s connections at once; so does a revoke from another process (the CLI)', async () => {
  // A second phone, revoked from the app.
  let { data } = await call('POST', '/api/remote/offer');
  const second = await pairFrom(data.offer.uri, { name: 'Tablet', platform: 'android' });
  assert.equal(second.status, 201);
  let events = await phoneEvents({ ...target, token: second.token });
  await events.waitFor((e) => e.event === 'hello');
  let r = await call('POST', '/api/remote/revoke', { device: second.data.device.id });
  assert.equal(r.data.devices.some((d) => d.id === second.data.device.id), false);
  await events.waitFor((e) => e.event === 'revoked' && e.data.reason === 'revoked');
  await events.closed;
  r = await phoneRequest({ ...target, path: '/v1/status', token: second.token });
  assert.equal(r.status, 401);

  // A third, revoked by another process writing the same folder (as `modelmover remote revoke` does).
  ({ data } = await call('POST', '/api/remote/offer'));
  const third = await pairFrom(data.offer.uri, { name: 'Old phone' });
  events = await phoneEvents({ ...target, token: third.token });
  await events.waitFor((e) => e.event === 'hello');
  const other = new RemoteStore(join(root, 'remote'));
  assert.equal(revokeDevice(other, 'Old phone', { by: 'cli' })?.id, third.data.device.id);
  // The very next request is refused (the file is read again when it changed)…
  r = await phoneRequest({ ...target, path: '/v1/status', token: third.token });
  assert.equal(r.status, 401);
  // …and the open stream is closed by the watcher.
  assert.ok(await until(() => events.events.some((e) => e.event === 'revoked'), 5000), 'the stream is told and closed');
  await events.closed;
  const audit = other.auditLines();
  assert.ok(audit.some((l) => l.event === 'revoked' && l.by === 'cli' && l.name === 'Old phone'));

  // The phone can unpair itself.
  ({ data } = await call('POST', '/api/remote/offer'));
  const fourth = await pairFrom(data.offer.uri, { name: 'Leaving phone' });
  r = await phoneRequest({ ...target, method: 'POST', path: '/v1/unpair', token: fourth.token });
  assert.deepEqual([r.status, JSON.parse(r.text)], [200, { ok: true }]);
  assert.equal((await phoneRequest({ ...target, path: '/v1/status', token: fourth.token })).status, 401);

  // The first phone still works.
  await phone('GET', '/v1/status', { expect: 200 });
});

test('wrong device tokens are rate-limited per address', async () => {
  skew += 61_000;
  const statuses = [];
  for (let i = 0; i < 22; i++) statuses.push((await phoneRequest({ ...target, path: '/v1/status', token: `mmr1.${'z'.repeat(22)}.${'q'.repeat(43)}` })).status);
  assert.deepEqual([...new Set(statuses.slice(0, 20))], [401]);
  assert.equal(statuses[20], 429);
  // The real phone, from the same address, waits too (a person on the LAN guessing tokens blocks it for a minute).
  assert.equal((await phoneRequest({ ...target, path: '/v1/status', token })).status, 429);
  skew += 61_000;
  assert.equal((await phoneRequest({ ...target, path: '/v1/status', token })).status, 200);
});

test('turning it off closes the listener and every connection; on again, the same certificate (phones stay paired)', async () => {
  const events = await phoneEvents({ ...target, token });
  await events.waitFor((e) => e.event === 'hello');
  let r = await call('POST', '/api/remote/enable', { on: false });
  assert.deepEqual([r.data.enabled, r.data.listening], [false, false]);
  await events.waitFor((e) => e.event === 'revoked' && e.data.reason === 'remote-off');
  await assert.rejects(pinnedSocket(target), /ECONNREFUSED/);
  await assert.rejects(stat(join(root, 'remote', 'listener.json')));
  assert.equal(JSON.parse(await readFile(join(root, 'remote', 'config.json'), 'utf8')).enabled, false);
  // An offer needs it on.
  r = await call('POST', '/api/remote/offer');
  assert.equal(r.data.ok, false);
  assert.match(r.data.error, /Turn Phone remote on/);

  r = await call('POST', '/api/remote/enable', { on: true });
  target.port = r.data.port;
  assert.equal(app.remote.pin, target.pin, 'the same certificate');
  await phone('GET', '/v1/status', { expect: 200 });
});

test('the CLI turning it off in the config file stops the running app’s listener', async () => {
  const store = new RemoteStore(join(root, 'remote'));
  store.setConfig({ enabled: false });
  assert.ok(await until(async () => !(await call('GET', '/api/remote')).data.listening, 5000));
  store.setConfig({ enabled: true });
  assert.ok(await until(async () => (await call('GET', '/api/remote')).data.listening, 5000));
});

test('an app made without a remote folder says the section is not available', async () => {
  const other = createApp({ sessionToken: SESSION, outDir: join(root, 'state2'), env: {} });
  const listening = await other.listen(40000 + Math.floor(Math.random() * 20000));
  const r = await new Promise((resolve) =>
    request({ host: '127.0.0.1', port: listening.port, path: '/api/remote', headers: { host: `127.0.0.1:${listening.port}`, ...AUTH } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve(JSON.parse(text)));
    }).end(),
  );
  assert.equal(r.available, false);
  assert.equal(other.remote, null);
  listening.server.close();
});

test('addresses: only the local network is listened on and let in', () => {
  for (const a of ['10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.20']) assert.ok(isPrivateIPv4(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '192.169.0.1', '127.0.0.1', '0.0.0.0', 'fe80::1']) assert.ok(!isPrivateIPv4(a), a);
  for (const a of ['192.168.1.2', '::ffff:10.1.2.3', '127.0.0.1', '::1', 'fe80::1', 'fd12:3456::1', '169.254.3.4']) assert.ok(isLanAddress(a), a);
  for (const a of ['8.8.8.8', '::ffff:8.8.8.8', '2001:db8::1', '100.64.1.1', '', undefined]) assert.ok(!isLanAddress(a), String(a));
  const interfaces = {
    lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    en0: [{ family: 'IPv4', address: '192.168.1.20', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
    utun3: [{ family: 'IPv4', address: '100.101.102.103', internal: false }],
    en5: [{ family: 'IPv4', address: '203.0.113.9', internal: false }],
  };
  assert.deepEqual(lanAddresses(interfaces), ['192.168.1.20']);
});

test('pairing URIs: round trip, and anything malformed is not one', async () => {
  const uri = pairingUri({ hosts: ['192.168.1.20', '10.0.0.5'], port: 47470, pin: 'p'.repeat(43), code: 'c'.repeat(43), offer: 'o'.repeat(22), expiresAt: 1_766_300_000_000, name: 'Studio Mac' });
  assert.deepEqual(parsePairingUri(uri), { v: '1', h: ['192.168.1.20', '10.0.0.5'], p: 47470, fp: 'p'.repeat(43), c: 'c'.repeat(43), o: 'o'.repeat(22), e: 1_766_300_000, n: 'Studio Mac' });
  for (const bad of ['https://pair?v=1', 'modelmover://pair?v=2&h=1.2.3.4&p=1&fp=x&c=y&o=z&e=1', uri.replace('&c=', '&c=short&x='), uri.replace('p=47470', 'p=99999'), uri.replace('v=1', 'v=1&v=1'), 'not a uri']) assert.equal(parsePairingUri(bad), null, bad);
  // makeOffer: one live offer at a time.
  const dir = await mkdtemp(join(tmpdir(), 'mm-offer-'));
  const store = new RemoteStore(dir);
  const a = makeOffer(store, { now: 1000 });
  const b = makeOffer(store, { now: 2000 });
  assert.deepEqual(store.offers().map((o) => [o.id, o.cancelled]), [[a.id, 'replaced'], [b.id, null]]);
  await rm(dir, { recursive: true, force: true });
});
