// The phone remote's model pages (src/remote.js): GET /v1/model (details), /v1/model/file (the 3D
// viewer's file, with byte ranges and a size cap) and /v1/model/thumbnail, over real pinned TLS against
// an app with a Local → Local pair, then a lepoly source (the fakes). Also POST /v1/copy/verify.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { parseRange } from '../src/remote.js';
import { SCHEMAS, ENDPOINTS } from '../src/remote-schema.js';
import { schemaProblems } from '../src/json-schema.js';
import { AUTH, SESSION, startFakes } from './fakes.js';
import { pairFrom, phoneRequest, phoneEvents } from './remote-phone.js';

const CAP = 1000; // the app below sends files up to 1000 bytes to the phone
const TABLE = Buffer.from(Array.from({ length: 80 }, (_, i) => i));
let fakes;
let root;
let port;
let server;
let app;
let target;
let token;
const phoneSaw = [];

before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-remote-model-'));
  const models = join(root, 'models');
  await mkdir(join(models, 'table'), { recursive: true });
  await mkdir(join(root, 'copies'), { recursive: true });
  await writeFile(join(models, 'chair.glb'), Buffer.alloc(120, 7));
  await writeFile(join(models, 'chair.glb.json'), JSON.stringify({ name: 'Chair', description: 'A wooden chair.', tags: ['wood', 'seat'], collections: ['Kitchen'], license: 'CC-BY-4.0', attribution: 'Ana (https://example.com/ana)' }));
  await writeFile(join(models, 'table', 'table.glb'), TABLE);
  await writeFile(join(models, 'table', 'thumb.png'), Buffer.from('PNG-TABLE'));
  await writeFile(join(models, 'table', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Table', main: 'table.glb', thumbnail: 'thumb.png' }));
  await writeFile(join(models, 'big.glb'), Buffer.alloc(3000, 1));
  await writeFile(join(models, 'mesh.obj'), 'v 0 0 0\n');
  app = createApp({
    sessionToken: SESSION,
    outDir: join(root, 'state'),
    env: {},
    bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` },
    remote: { dir: join(root, 'remote'), hosts: ['127.0.0.1'], port: 0, name: 'Test computer', maxFileBytes: CAP, allowHttpImages: true },
  });
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
  let r = await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: models } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'copies') } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await call('POST', '/api/remote/enable', { on: true });
  const { data } = await call('POST', '/api/remote/offer');
  const paired = await pairFrom(data.offer.uri, { name: 'Viewer phone' });
  assert.equal(paired.status, 201);
  token = paired.token;
  target = { host: paired.host, port: paired.port, pin: paired.pin };
});

after(async () => {
  await app.remote.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

function call(method, path, body = method === 'POST' ? {} : undefined) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function phone(method, path, { headers, auth = token, expect, body } = {}) {
  const r = await phoneRequest({ ...target, method, path, headers, token: auth, body });
  phoneSaw.push(r.text);
  if (expect !== undefined) assert.equal(r.status, expect, `${method} ${path}: ${r.text.slice(0, 300)}`);
  const endpoint = ENDPOINTS.find((e) => e.method === method && e.path === path.split('?')[0]);
  const schema = r.status >= 400 ? SCHEMAS.errorResponse : endpoint?.response ? SCHEMAS[endpoint.response] : null;
  if (schema && r.headers['content-type']?.startsWith('application/json')) assert.deepEqual(schemaProblems(schema, r.data), [], `${method} ${path} matches its schema: ${r.text}`);
  return r;
}

const ids = {};
const q = encodeURIComponent;

test('a catalog item’s id opens its details: metadata, files, thumbnails as remote paths, copy status, viewable files', async () => {
  const r = await phone('GET', '/v1/catalog?perPage=200', { expect: 200 });
  for (const m of r.data.models) ids[m.name] = m.id;
  assert.ok(ids.Chair && ids.Table && ids.big && ids.mesh, JSON.stringify(ids));
  // A local thumbnail isn't linked, but the catalog says there is one to fetch; nothing here is switchable.
  const byName = Object.fromEntries(r.data.models.map((m) => [m.name, m]));
  assert.equal(byName.Table.thumbnail, null);
  assert.equal(byName.Table.hasThumbnail, true);
  assert.equal(byName.Chair.hasThumbnail, false);
  assert.ok(r.data.models.every((m) => m.switchable === false));

  let d = (await phone('GET', `/v1/model?id=${q(ids.Chair)}`, { expect: 200 })).data.model;
  assert.equal(d.id, ids.Chair);
  assert.equal(d.kind, 'transfer');
  assert.deepEqual(d.source, { provider: 'local', name: 'Local folder' });
  assert.deepEqual(d.destination, { provider: 'local', name: 'Local folder' });
  assert.equal(d.description, 'A wooden chair.');
  assert.deepEqual(d.tags, ['wood', 'seat']);
  assert.deepEqual(d.collections, ['Kitchen']);
  assert.equal(d.author, 'Ana (https://example.com/ana)');
  assert.equal(d.license.label, 'CC Attribution');
  assert.match(d.license.url, /^https:\/\/creativecommons.org\//);
  assert.equal(d.url, null, 'a file:// link to this computer is never sent');
  assert.deepEqual(d.files, [{ format: 'glb', sizeBytes: 120, name: 'chair.glb' }]);
  assert.deepEqual(d.thumbnails, []);
  assert.deepEqual(d.copy, { status: 'not-copied', url: null, copiedAt: null, quality: null, markedByHand: false, error: null });
  assert.deepEqual(d.viewable, [{ id: 'original', label: 'Original', detail: 'In the source folder', format: 'glb', sizeBytes: 120, onComputer: true, version: null, url: `/v1/model/file?id=${q(ids.Chair)}&file=original`, scene: null }]);

  d = (await phone('GET', `/v1/model?id=${q(ids.Table)}`, { expect: 200 })).data.model;
  assert.deepEqual(d.thumbnails, [{ size: 'small', url: `/v1/model/thumbnail?id=${q(ids.Table)}` }]);
  assert.deepEqual(d.files, [{ format: 'glb', sizeBytes: 80, name: 'table.glb' }]);

  // Not a GLB or glTF: listed with its file, nothing to view.
  d = (await phone('GET', `/v1/model?id=${q(ids.mesh)}`, { expect: 200 })).data.model;
  assert.deepEqual(d.viewable, []);
  const r404 = await phone('GET', `/v1/model/file?id=${q(ids.mesh)}&file=original`, { expect: 404 });
  assert.equal(r404.data.error.code, 'NOT_FOUND');
});

test('every model endpoint needs the device token', async () => {
  for (const path of [`/v1/model?id=${q(ids.Table)}`, `/v1/model/file?id=${q(ids.Table)}&file=original`, `/v1/model/thumbnail?id=${q(ids.Table)}`]) {
    const r = await phone('GET', path, { auth: null, expect: 401 });
    assert.equal(r.data.error.code, 'UNAUTHORIZED');
    assert.equal(r.buffer.includes(TABLE.subarray(0, 16)), false);
  }
  assert.equal((await phone('POST', '/v1/model/file', { body: {} })).status, 405);
});

test('the model file: whole, one byte range (206), the last bytes, outside it (416), unchanged (304)', async () => {
  const path = `/v1/model/file?id=${q(ids.Table)}&file=original`;
  let r = await phone('GET', path, { expect: 200 });
  assert.equal(r.headers['content-type'], 'model/gltf-binary');
  assert.equal(r.headers['content-length'], '80');
  assert.equal(r.headers['accept-ranges'], 'bytes');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers.etag, /^"[0-9a-z]+-[0-9a-z]+"$/);
  assert.ok(r.headers['last-modified']);
  assert.deepEqual(r.buffer, TABLE);
  const etag = r.headers.etag;

  r = await phone('GET', path, { headers: { range: 'bytes=10-19' }, expect: 206 });
  assert.equal(r.headers['content-range'], 'bytes 10-19/80');
  assert.equal(r.headers['content-length'], '10');
  assert.deepEqual(r.buffer, TABLE.subarray(10, 20));
  r = await phone('GET', path, { headers: { range: 'bytes=70-' }, expect: 206 });
  assert.deepEqual(r.buffer, TABLE.subarray(70));
  r = await phone('GET', path, { headers: { range: 'bytes=-5' }, expect: 206 });
  assert.equal(r.headers['content-range'], 'bytes 75-79/80');
  assert.deepEqual(r.buffer, TABLE.subarray(75));
  r = await phone('GET', path, { headers: { range: 'bytes=60-500' }, expect: 206 });
  assert.equal(r.headers['content-range'], 'bytes 60-79/80');

  r = await phone('GET', path, { headers: { range: 'bytes=80-' }, expect: 416 });
  assert.equal(r.data.error.code, 'RANGE_NOT_SATISFIABLE');
  assert.equal(r.headers['content-range'], 'bytes */80');
  assert.equal(r.data.error.sizeBytes, 80);

  // Several ranges, or a malformed one: the whole file (HTTP lets a server ignore Range).
  r = await phone('GET', path, { headers: { range: 'bytes=0-1,5-6' }, expect: 200 });
  assert.equal(r.buffer.length, 80);
  // If-Range with another validator: the whole file again.
  r = await phone('GET', path, { headers: { range: 'bytes=0-1', 'if-range': '"other"' }, expect: 200 });

  r = await phone('GET', path, { headers: { 'if-none-match': etag }, expect: 304 });
  assert.equal(r.buffer.length, 0);
});

test('a file over the cap answers TOO_LARGE with its size and the cap', async () => {
  const d = (await phone('GET', `/v1/model?id=${q(ids.big)}`, { expect: 200 })).data.model;
  assert.equal(d.viewable[0].sizeBytes, 3000, 'the phone can tell before asking');
  const r = await phone('GET', `/v1/model/file?id=${q(ids.big)}&file=original`, { headers: { range: 'bytes=0-9' }, expect: 413 });
  assert.equal(r.data.error.code, 'TOO_LARGE');
  assert.deepEqual([r.data.error.sizeBytes, r.data.error.maxBytes], [3000, CAP]);
});

test('ids are looked up, never used as paths: traversal, odd ids and file ids are refused', async () => {
  for (const id of ['../../../../etc/passwd', '..%2F..%2Fstate', '/etc/hosts', `${root}/models/chair.glb`, 'table/../chair.glb', 'table/thumb.png']) {
    for (const path of [`/v1/model?id=${q(id)}`, `/v1/model/file?id=${q(id)}&file=original`, `/v1/model/thumbnail?id=${q(id)}`]) {
      const r = await phone('GET', path, { expect: 404 });
      assert.equal(r.data.error.code, 'NOT_FOUND', path);
    }
  }
  for (const path of ['/v1/model', '/v1/model?id=', `/v1/model?id=${q('a\u0000b')}`, `/v1/model?id=${'x'.repeat(257)}`, `/v1/model/file?id=${q(ids.Table)}`, `/v1/model/file?id=${q(ids.Table)}&file=..%2F..%2Fx`, `/v1/model/file?id=${q(ids.Table)}&file=ORIGINAL`, `/v1/model/thumbnail?id=${q(ids.Table)}&size=huge`]) {
    const r = await phone('GET', path, { expect: 400 });
    assert.equal(r.data.error.code, 'BAD_REQUEST', path);
  }
  for (const path of ['/v1/model/../../api/session', '/v1/model/file/../../../etc/passwd', '/v1/model/thumbnail/x']) assert.equal((await phone('GET', path)).status, 404, path);
  // A file id the model doesn't have.
  assert.equal((await phone('GET', `/v1/model/file?id=${q(ids.Table)}&file=held-back`, { expect: 404 })).data.error.code, 'NOT_FOUND');
});

test('the thumbnail: a local one streamed with an image type, none for a model without', async () => {
  let r = await phone('GET', `/v1/model/thumbnail?id=${q(ids.Table)}`, { expect: 200 });
  assert.equal(r.headers['content-type'], 'image/png');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['content-length'], '9');
  assert.equal(r.text, 'PNG-TABLE');
  r = await phone('GET', `/v1/model/thumbnail?id=${q(ids.Chair)}`, { expect: 404 });
  assert.equal(r.data.error.code, 'NOT_FOUND');
});

test('after a copy: its status, the copy as a viewable file, results with links, and Verify', async () => {
  const events = await phoneEvents({ ...target, token });
  await events.waitFor((e) => e.event === 'hello');
  await phone('POST', '/v1/copy/start', { body: { ids: [ids.Table] }, expect: 200 });
  await events.waitFor((e) => e.event === 'run' && e.data.status === 'done', 10_000);
  events.close();
  const d = (await phone('GET', `/v1/model?id=${q(ids.Table)}`, { expect: 200 })).data.model;
  assert.equal(d.copy.status, 'copied');
  assert.deepEqual(d.viewable.map((v) => [v.id, v.label, v.onComputer]), [
    ['original', 'Original', true],
    ['copy', 'The copy', true],
  ]);
  const r = await phone('GET', d.viewable[1].url, { expect: 200 });
  assert.deepEqual(r.buffer, TABLE);

  const copy = await phone('GET', '/v1/copy', { expect: 200 });
  assert.equal(copy.data.items[0].stage, 'done');
  assert.equal(copy.data.items[0].url, null, 'a local copy has no https page');

  const v = await phone('POST', '/v1/copy/verify', { expect: 200 });
  assert.deepEqual([v.data.total, v.data.landed, v.data.present, v.data.missing, v.data.failed], [1, 1, 1, [], []]);
});

test('a lepoly source: “On lepoly” streamed through the computer (stored compressed: sent whole); its thumbnail proxied', async () => {
  let r = await call('POST', '/api/connections', { side: 'source', provider: 'lepoly', credentials: { key: 'lp_fake-key-for-tests' } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  const list = (await phone('GET', '/v1/catalog?perPage=200&refresh=1', { expect: 200 })).data.models;
  const lamp = list.find((m) => m.name === 'Lamp');
  assert.ok(lamp, JSON.stringify(list));
  const d = (await phone('GET', `/v1/model?id=${q(lamp.id)}`, { expect: 200 })).data.model;
  assert.deepEqual(d.source, { provider: 'lepoly', name: 'lepoly' });
  const view = d.viewable.find((v) => v.id === 'original');
  assert.match(view.label, /^On lepoly/);
  assert.equal(view.onComputer, false);
  r = await phone('GET', view.url, { headers: { range: 'bytes=0-9' }, expect: 200 });
  assert.equal(r.headers['content-type'], 'model/gltf-binary');
  assert.equal(r.headers['accept-ranges'], 'none');
  assert.equal(r.text, `glTF-lamp-${'l'.repeat(300)}`);
  // Decoded on the way, so no Content-Length: the size lepoly listed instead, for the phone's progress bar.
  assert.equal(r.headers['content-length'], undefined);
  assert.equal(r.headers['x-expected-bytes'], String(r.buffer.length));
  assert.match(r.headers.etag, /^"lepoly-V\d-glb"$/);
  assert.equal((await phone('GET', view.url, { headers: { 'if-none-match': r.headers.etag }, expect: 304 })).buffer.length, 0);
  assert.equal(r.text.includes(fakes.base), false);

  // lepoly keeps an uploaded GLB as "chair.glb.zip": the phone gets the GLB inside, whole.
  const chair = list.find((m) => m.name === 'Chair');
  const c = (await phone('GET', `/v1/model?id=${q(chair.id)}`, { expect: 200 })).data.model;
  r = await phone('GET', c.viewable.find((v) => v.id === 'original').url, { headers: { range: 'bytes=0-9' }, expect: 200 });
  assert.equal(r.headers['content-type'], 'model/gltf-binary');
  assert.equal(r.headers['accept-ranges'], 'none');
  assert.equal(r.text, `glTF-chair-${'c'.repeat(200)}`);
  assert.match(r.headers.etag, /^"lepoly-V1-original"$/);

  if (d.thumbnails.length) {
    r = await phone('GET', d.thumbnails[0].url);
    // The fakes' thumbnail is served without an image type: refused rather than sniffed.
    assert.ok(r.status === 200 ? /^image\//.test(r.headers['content-type']) : r.data.error.code === 'BAD_GATEWAY', r.text);
  }
});

test('nothing the phone received names a folder on this computer or a key', () => {
  for (const text of phoneSaw) {
    assert.equal(text.includes(root), false, text.slice(0, 200));
    assert.equal(text.includes('lp_fake-key-for-tests'), false);
    assert.doesNotMatch(text, /file:\/\//);
  }
});

test('parseRange', () => {
  assert.deepEqual(parseRange('bytes=0-0', 10), { start: 0, end: 0 });
  assert.deepEqual(parseRange('bytes=5-', 10), { start: 5, end: 9 });
  assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepEqual(parseRange('bytes=-30', 10), { start: 0, end: 9 });
  assert.equal(parseRange('bytes=10-', 10), 'unsatisfiable');
  assert.equal(parseRange('bytes=-0', 10), 'unsatisfiable');
  for (const ignored of [undefined, 'bytes=', 'bytes=5-2', 'items=0-1', 'bytes=0-1,3-4', 'bytes=a-b']) assert.equal(parseRange(ignored, 10), null, String(ignored));
});
