// Regression tests for the phone remote's security review: one or more per finding. Saved keys stay
// with their endpoint, a sidecar can't name a file outside its folder, turning the remote off cancels
// the pairing code, the listener can't be held open or locked, and what a phone sends can't break
// answers. Everything runs against fakes on 127.0.0.1; no keychain.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { LIMITS, RemoteStore, createRemote } from '../src/remote.js';
import { createProvider } from '../src/providers/index.js';
import { useSavedAccounts, UsageError } from '../src/cli.js';
import { createMcpServer } from '../src/mcp.js';
import { schemaProblems } from '../src/json-schema.js';
import { AUTH, S3_KEYS, SESSION, startFakes } from './fakes.js';
import { pairFrom, phoneEvents, phoneRequest, pinnedSocket } from './remote-phone.js';

let fakes;
let root;
let port;
let server;
let app;
let skew = 0;
let other; // a second server, standing for wherever a hostile phone would point an account
let otherBase;
const otherSaw = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

let storage; // the computer's own storage: MinIO-like, http, on 127.0.0.1

before(async () => {
  fakes = await startFakes();
  other = createServer((req, res) => {
    otherSaw.push({ url: req.url, authorization: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end('<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  otherBase = `http://127.0.0.1:${other.address().port}`;
  root = await mkdtemp(join(tmpdir(), 'mm-hardening-'));
  await mkdir(join(root, 'models'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(120, 7));
  app = createApp({
    sessionToken: SESSION,
    outDir: join(root, 'state'),
    env: {},
    remote: { dir: join(root, 'remote'), hosts: ['127.0.0.1'], port: 0, now: () => Date.now() + skew, name: 'Test computer' },
  });
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
  storage = { ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket' };
  assert.equal((await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } })).data.ok, true);
  assert.equal((await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: storage })).data.ok, true);
  await call('POST', '/api/remote/enable', { on: true });
});

after(async () => {
  await app.remote.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  other.closeAllConnections?.();
  await new Promise((resolve) => other.close(resolve));
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

/** A paired phone with the accounts scope. */
async function phone(name = 'Phone') {
  const { data } = await call('POST', '/api/remote/offer');
  const paired = await pairFrom(data.offer.uri, { name });
  assert.equal(paired.status, 201, paired.text);
  await call('POST', '/api/remote/scope', { device: paired.data.device.id, scope: 'accounts', on: true });
  const target = { host: paired.host, port: paired.port, pin: paired.pin, token: paired.token };
  return { target, id: paired.data.device.id, send: (method, path, body) => phoneRequest({ ...target, method, path, body }) };
}
const s3Account = async (p) => (await p.send('GET', '/v1/accounts')).data.accounts.find((a) => a.provider === 's3');

// ---- 1. a saved key goes only to the endpoint it was typed for --------------------------------------

test('1: a phone can’t move a saved S3 account to another endpoint without the secret, or to a plain or local one', async () => {
  const p = await phone();
  const account = (await s3Account(p)).id;
  const update = async (credentials) => (await p.send('POST', '/v1/accounts/update', { account, credentials })).data;

  let r = await update({ endpoint: otherBase });
  assert.equal(r.ok, false);
  assert.match(r.errors.endpoint, /https/);
  for (const endpoint of ['https://127.0.0.1:9', 'https://192.168.1.5', 'https://[::1]:9', 'https://nas.local', 'https://2130706433']) {
    r = await update({ endpoint, secretAccessKey: 'a-secret-typed-on-the-phone' });
    assert.equal(r.ok, false, endpoint);
    assert.match(r.errors.endpoint, /on the computer/, endpoint);
  }
  r = await update({ endpoint: 'https://storage.invalid' });
  assert.equal(r.ok, false);
  assert.match(r.errors.secretAccessKey, /again/);
  r = (await p.send('POST', '/v1/accounts/add', { provider: 's3', credentials: { ...S3_KEYS, bucket: 'models-bucket', endpoint: otherBase } })).data;
  assert.equal(r.ok, false);
  assert.match(r.errors.endpoint, /https/);
  assert.equal(otherSaw.length, 0, 'nothing was sent anywhere else');

  // The computer's own http endpoint, sent again unchanged, is no move.
  r = await update({ endpoint: storage.endpoint, secretAccessKey: S3_KEYS.secretAccessKey });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('1: on the computer too, a new endpoint needs the secret typed again; local http storage still works', async () => {
  const account = (await call('GET', '/api/accounts')).data.accounts.find((a) => a.provider === 's3').id;
  otherSaw.length = 0;
  for (const [path, body] of [
    ['/api/accounts/update', { account, credentials: { endpoint: otherBase } }],
    ['/api/connections', { side: 'destination', provider: 's3', account, credentials: { endpoint: otherBase } }],
  ]) {
    const r = (await call('POST', path, body)).data;
    assert.equal(r.ok, false, path);
    assert.match(r.errors.secretAccessKey, /again/, path);
  }
  assert.equal(otherSaw.length, 0);
  // With the secret typed again it moves: plain http on this computer, as with MinIO.
  let r = (await call('POST', '/api/accounts/update', { account, credentials: { endpoint: otherBase, secretAccessKey: S3_KEYS.secretAccessKey } })).data;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(otherSaw.length > 0);
  r = (await call('POST', '/api/accounts/update', { account, credentials: { endpoint: storage.endpoint, secretAccessKey: S3_KEYS.secretAccessKey } })).data;
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('1: a bucket or a region can’t rewrite the host an S3 request goes to', () => {
  const make = (extra) => () => createProvider('s3', { ...S3_KEYS, bucket: 'models', ...extra });
  assert.throws(make({ bucket: '134744072/' }), (e) => e.code === 'BAD_BUCKET');
  assert.throws(make({ bucket: 'localhost#' }), (e) => e.code === 'BAD_BUCKET');
  assert.throws(make({ region: 'x.example.com/' }), (e) => e.code === 'BAD_REGION');
  assert.doesNotThrow(make({ region: 'us-west-004', bucket: 'My_old.bucket' }));
});

test('1: the MCP server and saved accounts: a tool’s endpoint can’t take the saved keys elsewhere', () => {
  const saved = { env: {}, sources: { s3: 'keychain' }, choices: { s3: [{ id: 'acct-1', label: null, credentials: { ...S3_KEYS, bucket: 'b', endpoint: 'http://127.0.0.1:9000' } }] } };
  const pair = { from: 'local', to: 's3' };
  const names = { s3: { accessKeyId: ['S3_ACCESS_KEY_ID'], secretAccessKey: ['S3_SECRET_ACCESS_KEY'] } };
  const use = (args) => useSavedAccounts(pair, args, saved, names, { pinEndpoint: true });
  assert.throws(() => use({ 's3-endpoint': otherBase }), (e) => e instanceof UsageError && /s3-endpoint/.test(e.message));
  assert.equal(use({ 's3-endpoint': 'http://127.0.0.1:9000/' }).args['s3-endpoint'], 'http://127.0.0.1:9000/');
  assert.equal(use({}).args['s3-endpoint'], 'http://127.0.0.1:9000');
  // At the command line the person typed it: an option given still wins.
  assert.equal(useSavedAccounts(pair, { 's3-endpoint': otherBase }, saved, names).args['s3-endpoint'], otherBase);
});

test('1: an MCP tool call with another endpoint is refused before anything is sent', async () => {
  otherSaw.length = 0;
  const waiting = new Map();
  const mcp = createMcpServer({
    env: {},
    outDir: join(root, 'mcp-out'),
    log: () => {},
    send: (m) => waiting.get(m.id)?.(m),
    loadKeys: async () => ({ env: {}, sources: { s3: 'keychain' }, accounts: {}, errors: {}, choices: { s3: [{ id: 'acct-1', label: null, savedAt: '2026-12-01T00:00:00Z', credentials: { ...storage } }] } }),
  });
  const request = (id, method, params) => new Promise((resolve) => (waiting.set(id, resolve), mcp.handle({ jsonrpc: '2.0', id, method, params })));
  await request(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {} });
  const { result } = await request(2, 'tools/call', { name: 'plan_copy', arguments: { from: 'local', to: 's3', settings: { 'from-dir': join(root, 'models'), 's3-endpoint': otherBase } } });
  assert.equal(result.isError, true, JSON.stringify(result));
  assert.match(result.content[0].text, /s3-endpoint/);
  assert.equal(otherSaw.length, 0);
});

// ---- 2. a sidecar's thumbnail stays in its folder ---------------------------------------------------

test('2: model.json and a file’s sidecar can’t name a thumbnail outside their folder', async () => {
  const lib = join(root, 'thumbs', 'lib');
  await mkdir(join(lib, 'folder'), { recursive: true });
  await mkdir(join(lib, 'loose'), { recursive: true });
  await mkdir(join(lib, 'good'), { recursive: true });
  await writeFile(join(root, 'thumbs', 'outside.png'), 'private');
  await writeFile(join(lib, 'folder', 'a.glb'), 'GLB');
  await writeFile(join(lib, 'folder', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Folder', main: 'a.glb', thumbnail: '../../outside.png' }));
  await writeFile(join(lib, 'loose', 'b.glb'), 'GLB');
  await symlink(join(root, 'thumbs', 'outside.png'), join(lib, 'loose', 'link.png'));
  await writeFile(join(lib, 'loose', 'b.glb.json'), JSON.stringify({ thumbnail: 'link.png' }));
  await writeFile(join(lib, 'good', 'c.glb'), 'GLB');
  await writeFile(join(lib, 'good', 'c.png'), 'PNG');
  await writeFile(join(lib, 'good', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Good', main: 'c.glb', thumbnail: 'c.png' }));
  const provider = createProvider('local', { path: lib });
  await provider.connect();
  const models = await provider.listModels();
  const by = Object.fromEntries(models.map((m) => [m.sourceId.split('/')[0], m]));
  for (const name of ['folder', 'loose']) {
    assert.equal(by[name].thumbnail, null, name);
    assert.equal((await provider.download(by[name], join(root, 'thumbs', 'tmp'))).thumbnail, null, name);
  }
  assert.equal(by.good.thumbnail, join(lib, 'good', 'c.png'));
});

// ---- 3. turning the remote off cancels the pairing code ---------------------------------------------

test('3: a code made before the remote was turned off doesn’t pair after it is on again', async () => {
  for (const off of [() => call('POST', '/api/remote/enable', { on: false }), async () => (new RemoteStore(join(root, 'remote')).setConfig({ enabled: false }), await sleep(1800))]) {
    const uri = (await call('POST', '/api/remote/offer')).data.offer.uri;
    await off();
    const on = (await call('POST', '/api/remote/enable', { on: true })).data;
    const r = await pairFrom(uri.replace(/&p=\d+/, `&p=${on.port}`), { name: 'Late' });
    assert.equal(r.status, 410, r.text);
    assert.equal(r.data.error.code, 'PAIRING_EXPIRED');
  }
});

// ---- 4. the listener can't be held open -------------------------------------------------------------

test('4: one address gets a limited number of connections, and one that never starts TLS is dropped', async () => {
  const remote = createRemote({ dir: join(root, 'remote-flood'), hosts: ['127.0.0.1'], port: 0, watch: false, handshakeMs: 500 });
  await remote.enable();
  const open = [];
  let closed = 0;
  for (let i = 0; i < 40; i++) {
    const socket = connect(remote.listening.port, '127.0.0.1');
    socket.on('error', () => {});
    socket.on('close', () => closed++);
    socket.resume();
    open.push(socket);
    await new Promise((r) => socket.once('connect', r));
  }
  await sleep(150);
  assert.equal(closed, 40 - 16, 'over 16 from one address are closed at once');
  await sleep(1200);
  assert.equal(closed, 40, 'and the idle ones once the handshake time is up');
  const tls = await pinnedSocket({ host: '127.0.0.1', port: remote.listening.port, pin: remote.pin });
  tls.destroy();
  for (const socket of open) socket.destroy();
  await remote.close();
});

// ---- 5. what a phone sends as keys can't break the answers ------------------------------------------

test('5: made-up fields and odd “keys” from a phone don’t rewrite answers', async () => {
  const p = await phone('Poisoner');
  await p.send('POST', '/v1/accounts/add', { provider: 's3', credentials: { made: 'protocol', up: 'computer', and: '":"x', more: '","pair' } });
  let status = await p.send('GET', '/v1/status');
  assert.equal(status.data?.protocol, 'modelmover-remote/1', status.text);
  assert.equal(status.data.computer.name, 'Test computer');
  assert.ok(!status.text.includes('[hidden]'), status.text);
  // A declared secret field is still hidden wherever it shows up as a value, never in the structure.
  await p.send('POST', '/v1/accounts/add', { provider: 's3', credentials: { secretAccessKey: 'protocol' } });
  await p.send('POST', '/v1/accounts/add', { provider: 's3', credentials: { secretAccessKey: '":"modelmover' } });
  status = await p.send('GET', '/v1/status');
  assert.ok(status.data && 'protocol' in status.data && 'computer' in status.data && 'pair' in status.data, status.text);
  const local = await call('GET', '/api/session');
  assert.ok(local.data && 'connected' in local.data);
});

// ---- 6. wrong codes from others don't lock the real phone out ---------------------------------------

test('6: the right code still pairs when the limit on wrong codes from anywhere is used up', async () => {
  const was = LIMITS.pairFailures;
  LIMITS.pairFailures = [2, 60_000];
  try {
    skew += 120_000; // past the earlier tests' windows
    const uri = (await call('POST', '/api/remote/offer')).data.offer.uri;
    for (let i = 0; i < 2; i++) assert.equal((await pairFrom(uri, { code: 'A'.repeat(43), offer: 'B'.repeat(22) })).status, 403);
    assert.equal((await pairFrom(uri, { code: 'A'.repeat(43), offer: 'B'.repeat(22) })).status, 429, 'wrong codes are still limited');
    const r = await pairFrom(uri, { name: 'Owner' });
    assert.equal(r.status, 201, r.text);
  } finally {
    LIMITS.pairFailures = was;
  }
});

// ---- minor ------------------------------------------------------------------------------------------

test('minor: an event stream that isn’t read is dropped instead of piling up', async () => {
  let emit;
  const remote = createRemote({ dir: join(root, 'remote-slow'), hosts: ['127.0.0.1'], port: 0, watch: false, bridge: { subscribe: (fn) => ((emit = fn), () => {}) } });
  await remote.enable();
  const { uri } = remote.createOffer();
  const paired = await pairFrom(uri);
  const socket = await pinnedSocket({ host: '127.0.0.1', port: paired.port, pin: paired.pin });
  socket.on('error', () => {});
  socket.write(`GET /v1/events HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${paired.token}\r\n\r\n`);
  await new Promise((r) => socket.once('data', r));
  socket.pause();
  const items = Array.from({ length: 2000 }, (_, i) => ({ uid: `m${i}`, name: 'x'.repeat(300), stage: 'queued' }));
  for (let i = 0; i < 60; i++) {
    emit('items', items);
    await new Promise((r) => setImmediate(r));
  }
  const ended = new Promise((r) => socket.once('close', () => r(true)));
  socket.resume();
  assert.equal(await Promise.race([ended, sleep(4000).then(() => false)]), true);
  socket.destroy();
  await remote.close();
});

test('minor: keys that are on Object.prototype are not allowed by a closed schema', () => {
  const schema = { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false };
  assert.equal(schemaProblems(schema, JSON.parse('{"constructor":1,"toString":2,"__proto__":{"x":1}}')).length, 3);
});

test('minor: a phone’s name keeps no control or direction characters, old records included', async () => {
  const dirty = 'Ann\u009b31m\u202egnp.\u2028x\u007f';
  const { data } = await call('POST', '/api/remote/offer');
  const r = await pairFrom(data.offer.uri, { name: dirty });
  assert.equal(r.status, 201, r.text);
  const store = new RemoteStore(join(root, 'remote'));
  const unsafe = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;
  assert.ok(!unsafe.test(r.data.device.name), JSON.stringify(r.data.device.name));
  store.changeDevices((list) => list.map((d) => (d.id === r.data.device.id ? { ...d, name: dirty } : d)));
  assert.ok(!unsafe.test(store.devices().find((d) => d.id === r.data.device.id).name));
});

test('minor: a thumbnail redirect is followed only to https', async () => {
  const fetched = [];
  const answer = (url) => {
    fetched.push(url);
    if (url === 'https://img.invalid/a.png') return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin.png' } });
    return new Response('PNG', { status: 200, headers: { 'content-type': 'image/png' } });
  };
  const fetch = async (url, options = {}) => {
    const res = answer(String(url));
    // As fetch does when left to follow redirects itself.
    return options.redirect !== 'manual' && res.status === 302 ? answer(res.headers.get('location')) : res;
  };
  const bridge = { status: () => ({ pair: { source: {}, destination: {} } }), modelThumbnail: async (id) => ({ kind: 'url', url: id === 'ok' ? 'https://img.invalid/ok.png' : 'https://img.invalid/a.png' }) };
  const remote = createRemote({ dir: join(root, 'remote-thumb'), hosts: ['127.0.0.1'], port: 0, watch: false, bridge, fetch });
  await remote.enable();
  const paired = await pairFrom(remote.createOffer().uri);
  const get = (id) => phoneRequest({ host: '127.0.0.1', port: paired.port, pin: paired.pin, token: paired.token, path: `/v1/model/thumbnail?id=${id}` });
  assert.equal((await get('ok')).status, 200);
  assert.equal((await get('moved')).status, 502);
  assert.ok(!fetched.some((u) => u.startsWith('http://')), fetched.join(', '));
  await remote.close();
});
