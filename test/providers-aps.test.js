// APS (Autodesk Platform Services) OSS adapter against a fake API: the client-credentials token,
// paged object listings, signed S3 downloads (with no credentials sent to S3), multipart signed
// uploads with completion, model.json written last, stale objects removed, and errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APSProvider, APS_SCOPES } from '../src/providers/aps.js';
import { canonicalModel } from '../src/providers/metadata.js';

const BUCKET = 'my-models';
const CLIENT = `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`;
const MiB = 1024 ** 2;

let server;
let base;
let dir;
const store = new Map(); // objectKey → Buffer (assembled)
const uploads = new Map(); // uploadKey → { key, parts: Map }
const state = { tokens: 0, scopes: [], s3Auth: [], completes: [], listCalls: 0, revokeFirst: false, expireFirstPut: false, policyKey: 'persistent', chunkedOnce: new Set(), created: [] };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-aps-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };

    // The fake S3 behind the signed links.
    if (url.pathname.startsWith('/s3/')) {
      state.s3Auth.push(req.headers.authorization ?? null);
      const [, , kind, id, part] = url.pathname.split('/');
      if (kind === 'get') return store.has(decodeURIComponent(id)) ? res.end(store.get(decodeURIComponent(id))) : json(404, {});
      if (kind === 'put' && req.method === 'PUT') {
        if (state.expireFirstPut) { state.expireFirstPut = false; res.writeHead(403); return res.end('<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>'); }
        const up = uploads.get(id);
        up.parts.set(Number(part), body);
        res.writeHead(200, { etag: `"etag-${part}"` });
        return res.end();
      }
      return json(400, {});
    }

    if (url.pathname === '/authentication/v2/token') {
      const form = new URLSearchParams(body.toString());
      if (req.headers.authorization !== CLIENT || form.get('grant_type') !== 'client_credentials') return json(401, { developerMessage: 'The client credentials are invalid.', errorCode: 'AUTH-003' });
      state.scopes.push(form.get('scope'));
      state.tokens++;
      return json(200, { access_token: `tok${state.tokens}`, token_type: 'Bearer', expires_in: 3599 });
    }
    if (!/^Bearer tok\d+$/.test(req.headers.authorization ?? '')) return json(401, { developerMessage: 'The token is not provided in the request.' });
    if (state.revokeFirst && req.headers.authorization === 'Bearer tok1') return json(401, { developerMessage: 'Token is not valid' });

    const m = /^\/oss\/v2\/buckets(?:\/([^/]+))?(?:\/(details|objects))?(?:\/([^/]+))?(?:\/(signeds3download|signeds3upload))?$/.exec(url.pathname);
    if (!m) return json(404, { reason: 'No route' });
    const [, bucketRaw, section, objectRaw, op] = m;
    const bucket = bucketRaw && decodeURIComponent(bucketRaw);
    if (!bucket && req.method === 'POST') {
      const wanted = JSON.parse(body.toString());
      state.created.push({ ...wanted, region: req.headers['x-ads-region'] ?? null });
      return json(200, { bucketKey: wanted.bucketKey, bucketOwner: 'client-id', policyKey: wanted.policyKey, permissions: [] });
    }
    if (bucket === 'someone-elses') return json(403, { reason: 'Only the bucket creator is allowed to access this api.' });
    if (bucket !== BUCKET && !state.created.some((c) => c.bucketKey === bucket)) return json(404, { reason: 'Bucket not found' });
    if (section === 'details') return json(200, { bucketKey: bucket, bucketOwner: 'client-id', createdDate: 1767225600000, permissions: [{ authId: 'client-id', access: 'full' }], policyKey: state.policyKey });
    const key = objectRaw && decodeURIComponent(objectRaw);
    if (section === 'objects' && !key && req.method === 'GET') {
      state.listCalls++;
      const prefix = url.searchParams.get('beginsWith') ?? '';
      const limit = Number(url.searchParams.get('limit') ?? 10);
      const startAt = url.searchParams.get('startAt');
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = startAt ? keys.indexOf(startAt) + 1 : 0;
      const page = keys.slice(from, from + Math.min(limit, 2)); // two a page, to exercise paging
      const more = from + page.length < keys.length;
      return json(200, {
        items: page.map((k) => ({ bucketKey: bucket, objectKey: k, objectId: `urn:adsk.objects:os.object:${bucket}/${k}`, size: store.get(k).length, sha1: 'x', contentType: 'application/octet-stream' })),
        // `next` points at another host: the client must only take its startAt.
        ...(more ? { next: `https://elsewhere.example/oss/v2/buckets/${bucket}/objects?startAt=${encodeURIComponent(page.at(-1))}&limit=${limit}` } : {}),
      });
    }
    if (op === 'signeds3download') {
      if (!store.has(key)) return json(404, { reason: 'Object not found' });
      if (key.endsWith('.glb') && !state.chunkedOnce.has(key)) { state.chunkedOnce.add(key); return json(200, { status: 'chunked', urls: {}, size: store.get(key).length }); }
      return json(200, { status: 'complete', url: `${base}/s3/get/${encodeURIComponent(key)}`, size: store.get(key).length, sha1: 'x', params: {} });
    }
    if (op === 'signeds3upload' && req.method === 'GET') {
      const uploadKey = url.searchParams.get('uploadKey') ?? `up${uploads.size + 1}`;
      if (!uploads.has(uploadKey)) uploads.set(uploadKey, { key, parts: new Map() });
      const parts = Number(url.searchParams.get('parts') ?? 1);
      const first = Number(url.searchParams.get('firstPart') ?? 1);
      assert.ok(parts <= 25, 'at most 25 links a call');
      assert.equal(url.searchParams.get('minutesExpiration'), '60');
      return json(200, { uploadKey, urls: Array.from({ length: parts }, (_, i) => `${base}/s3/put/${uploadKey}/${first + i}`), urlExpiration: 'later', uploadExpiration: 'tomorrow' });
    }
    if (op === 'signeds3upload' && req.method === 'POST') {
      const { uploadKey } = JSON.parse(body.toString());
      const up = uploads.get(uploadKey);
      const numbers = [...up.parts.keys()].sort((a, b) => a - b);
      const data = Buffer.concat(numbers.map((n) => up.parts.get(n)));
      state.completes.push({ key, parts: numbers.length, contentType: req.headers['x-ads-meta-content-type'], at: Date.now() });
      store.set(key, data);
      uploads.delete(uploadKey);
      return json(200, { bucketKey: bucket, objectId: `urn:adsk.objects:os.object:${bucket}/${key}`, objectKey: key, size: data.length, contentType: req.headers['x-ads-meta-content-type'], location: 'x' });
    }
    if (section === 'objects' && key && req.method === 'DELETE') {
      if (!store.has(key)) return json(404, { reason: 'Object not found' });
      store.delete(key);
      return json(200, {});
    }
    json(404, { reason: 'No route' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  // A model folder written by this app, a hand-made one, and loose files.
  store.set('models/Oak-chair/chair.glb', Buffer.from('glTF-oak'));
  store.set('models/Oak-chair/thumbnail.png', Buffer.from('png'));
  store.set('models/Oak-chair/model.json', Buffer.from(JSON.stringify({ schema: 'sketchfab-to-lepoly/model@1', name: 'Oak chair', tags: ['wood'], collections: ['Furniture'], main: 'chair.glb', thumbnail: 'thumbnail.png', source: { provider: 'sketchfab', id: 'abc', url: 'https://sketchfab.com/3d-models/abc' } })));
  store.set('models/Lamp/lamp.obj', Buffer.from('o lamp'));
  store.set('models/Lamp/lamp.mtl', Buffer.from('newmtl x'));
  store.set('models/Lamp/model.json', Buffer.from(JSON.stringify({ title: 'Desk lamp', tags: 'metal, light' })));
  store.set('models/loose_boat.stl', Buffer.from('solid boat'));
  store.set('models/loose_boat.stl.json', Buffer.from(JSON.stringify({ description: 'A boat' })));
  store.set('models/readme.txt', Buffer.from('not a model'));
  store.set('elsewhere/skip.glb', Buffer.from('outside the prefix'));
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const aps = (extra = {}) => new APSProvider({ clientId: 'client-id', clientSecret: 'client-secret', bucket: BUCKET, prefix: 'models', base, ...extra });

test('APS connect: one two-legged token with the OSS scopes; bucket and policy', async () => {
  const p = aps();
  const account = await p.connect();
  assert.deepEqual(account, { id: 'my-models/models/', name: 'my-models', policyKey: 'persistent', owner: 'client-id' });
  assert.equal(p.scope, 'my-models/models/');
  assert.equal(state.scopes.at(-1), APS_SCOPES);
  assert.equal(state.scopes.at(-1), 'bucket:read bucket:create data:read data:write data:create');
  assert.equal(state.tokens, 1, 'the token is reused');
});

test('APS source: model folders and loose files under the prefix, through every page', async () => {
  const p = aps();
  const models = await p.listModels();
  assert.deepEqual(models.map((m) => m.sourceId).sort(), ['Lamp', 'Oak-chair', 'loose_boat.stl']);
  const chair = models.find((m) => m.sourceId === 'Oak-chair');
  assert.equal(chair.name, 'Oak chair');
  assert.equal(chair.sourceProvider, 'aps');
  assert.deepEqual(chair.collections, ['Furniture']);
  assert.equal(chair.url, 'https://sketchfab.com/3d-models/abc');
  assert.equal(chair.thumbnail, 'oss://my-models/models/Oak-chair/thumbnail.png');
  const lamp = models.find((m) => m.sourceId === 'Lamp');
  assert.equal(lamp.name, 'Desk lamp');
  assert.deepEqual(lamp.tags, ['metal', 'light']);
  const boat = models.find((m) => m.sourceId === 'loose_boat.stl');
  assert.equal(boat.name, 'loose boat');
  assert.equal(boat.description, 'A boat');
  assert.deepEqual((await p.collections()).map((c) => [c.name, c.modelIds]), [['Furniture', ['Oak-chair']]]);
});

test('APS download: signed S3 links, no credentials sent to S3, a still-assembling object retried', async () => {
  const p = aps();
  const [chair] = (await p.listModels()).filter((m) => m.sourceId === 'Oak-chair');
  state.s3Auth.length = 0;
  const pkg = await p.download(chair, { dir: join(dir, 'chair') });
  assert.equal(pkg.main, 'chair.glb');
  assert.deepEqual(pkg.files.map((f) => f.name), ['chair.glb']);
  assert.deepEqual(await readFile(pkg.files[0].path), Buffer.from('glTF-oak'));
  assert.ok(pkg.thumbnail, 'the thumbnail comes too');
  assert.ok(state.s3Auth.length >= 2 && state.s3Auth.every((a) => a === null), 'the bearer token never goes to S3');

  const lamp = (await p.listModels()).find((m) => m.sourceId === 'Lamp');
  const lampPkg = await p.download(lamp, { dir: join(dir, 'lamp') });
  assert.deepEqual(lampPkg.files.map((f) => f.name).sort(), ['lamp.mtl', 'lamp.obj']);
  assert.equal(lampPkg.main, 'lamp.obj');
});

test('APS destination: a folder per model, multipart signed upload in 5 MiB+ parts, model.json last, stale files removed', async () => {
  const p = aps({ partSizeBytes: 1 }); // asks for tiny parts: OSS's 5 MiB floor wins
  await p.connect();
  const big = join(dir, 'big.glb');
  const bytes = Buffer.alloc(11 * MiB, 7);
  await writeFile(big, bytes);
  const tex = join(dir, 'tex.png');
  await writeFile(tex, 'png');
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 's1', name: 'Ship', description: 'A ship', tags: ['sea'], license: 'by', url: 'https://sketchfab.com/3d-models/s1' });
  const { warnings } = p.mapFields(model);
  assert.deepEqual(warnings, []);
  state.completes.length = 0;
  let progress = 0;
  const result = await p.upload({ files: [{ path: big, name: 'ship.glb', sizeBytes: bytes.length }, { path: tex, name: 'textures/tex.png', sizeBytes: 3 }], main: 'ship.glb' }, model, { onProgress: (d) => (progress = d) });
  assert.deepEqual(result, { id: 'Ship', url: 'oss://my-models/models/Ship/', pending: false, sizeBytes: bytes.length + 3, fileName: 'ship.glb' });
  assert.equal(progress, bytes.length + 3);
  assert.deepEqual(store.get('models/Ship/ship.glb'), bytes);
  assert.deepEqual(state.completes.map((c) => [c.key, c.parts, c.contentType]), [
    ['models/Ship/ship.glb', 3, 'model/gltf-binary'],
    ['models/Ship/textures/tex.png', 1, 'image/png'],
    ['models/Ship/model.json', 1, 'application/json'],
  ]);
  const json = JSON.parse(store.get('models/Ship/model.json').toString());
  assert.equal(json.name, 'Ship');
  assert.equal(json.main, 'ship.glb');
  assert.deepEqual(json.source, { provider: 'sketchfab', id: 's1', url: 'https://sketchfab.com/3d-models/s1' });
  assert.equal(await p.exists('Ship'), true);

  // The same model again keeps its folder and drops what the new copy no longer has.
  store.set('models/Ship/old.bin', Buffer.from('from an earlier copy'));
  const again = await p.upload({ files: [{ path: tex, name: 'ship.glb', sizeBytes: 3 }], main: 'ship.glb' }, model, {});
  assert.equal(again.id, 'Ship');
  assert.equal(store.has('models/Ship/old.bin'), false, 'the stale object is deleted');
  assert.equal(store.has('models/Ship/textures/tex.png'), false);
  // Another model of the same name gets a hashed folder.
  const other = await p.upload({ files: [{ path: tex, name: 'ship.glb', sizeBytes: 3 }], main: 'ship.glb' }, canonicalModel({ sourceProvider: 'local', sourceId: 'x', name: 'Ship' }), {});
  assert.match(other.id, /^Ship-[0-9a-f]{8}$/);

  await p.ensureCollections([{ name: 'Boats', description: '', destIds: ['Ship'] }]);
  assert.deepEqual(JSON.parse(store.get('models/collections.json').toString()), [{ name: 'Boats', description: '', models: ['Ship'] }]);
  await p.removeModel(other.id);
  assert.equal(await p.exists(other.id), false);
});

test('APS: an expired upload link is renewed; a revoked token is renewed once', async () => {
  const p = aps();
  const file = join(dir, 'kite.glb');
  await writeFile(file, 'kite');
  state.expireFirstPut = true;
  const result = await p.upload({ files: [{ path: file, name: 'kite.glb', sizeBytes: 4 }], main: 'kite.glb' }, canonicalModel({ sourceProvider: 'local', sourceId: 'k', name: 'Kite' }), {});
  assert.equal(result.id, 'Kite');
  assert.deepEqual(store.get('models/Kite/kite.glb'), Buffer.from('kite'));

  state.revokeFirst = true;
  state.tokens = 0;
  await aps().connect();
  assert.equal(state.tokens, 2, 'a 401 → a new token, then the call succeeds');
  state.revokeFirst = false;
});

test('APS: wrong secret, a missing bucket, another app’s bucket, and short-lived buckets say which', async () => {
  await assert.rejects(aps({ clientSecret: 'wrong' }).connect(), { code: 'INVALID_CLIENT' });
  await assert.rejects(aps({ bucket: 'no-such-bucket' }).connect(), { code: 'NO_SUCH_BUCKET' });
  await assert.rejects(aps({ bucket: 'someone-elses' }).connect(), { code: 'NOT_OWNER' });
  assert.throws(() => aps({ bucket: 'Bad Bucket!' }), { code: 'BAD_BUCKET' });

  const made = aps({ bucket: 'new-bucket', createBucket: true, region: 'emea' });
  await made.connect();
  assert.deepEqual(state.created.at(-1), { bucketKey: 'new-bucket', policyKey: 'persistent', region: 'EMEA' });

  state.policyKey = 'transient';
  const p = aps();
  await p.connect();
  assert.deepEqual(p.mapFields(canonicalModel({ sourceProvider: 'local', sourceId: 'a', name: 'A' })).warnings.map((w) => w.code), ['BUCKET_EXPIRES']);
  state.policyKey = 'persistent';
});
