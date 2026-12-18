// Cesium ion adapter against a fake API and a fake S3 bucket: scopes, paged listing of the
// account's own glTF assets, GLB download through the asset endpoint, the four-step upload
// (create, S3 with temporary credentials, onComplete, tiling status), and failures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CesiumProvider, CESIUM_CAPABILITIES, nextLink } from '../src/providers/cesium.js';
import { canonicalModel } from '../src/providers/metadata.js';

const TOKEN = 'eyJ-ion-token';
const ME = 422;
const GLB = Buffer.from('glTF-from-ion');
const ALL_SCOPES = ['assets:list', 'assets:read', 'assets:write', 'geocode'];

let server;
let base;
let dir;
const state = { scopes: ALL_SCOPES, endpointCalls: 0, expireFirstEndpoint: false, created: [], puts: [], completed: [], deleted: [], polls: {}, finalStatus: 'COMPLETE', failS3: false, glbAuth: [] };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

const asset = (id, extra) => ({ id, name: `Asset ${id}`, description: '', attribution: '', bytes: 100, dateAdded: '2026-11-01T10:00:00.000Z', status: 'COMPLETE', percentComplete: 100, archivable: true, exportable: true, ...extra });
const PAGE1 = [
  asset(1, { type: 'TERRAIN', name: 'Cesium World Terrain', bytes: 0 }), // Asset Depot: no creatorId
  asset(10, { type: 'GLTF', name: 'Robot', description: 'A robot.\n\n*Imported from [Sketchfab](https://sketchfab.com/3d-models/r1) · License: CC Attribution*', attribution: 'Ann', bytes: GLB.length, creatorId: ME, labels: [{ id: 1, name: 'toys', color: '#f00' }] }),
  asset(11, { type: '3DTILES', name: 'Scan', creatorId: ME }),
  asset(12, { type: 'GLTF', name: 'Teammate thing', creatorId: 999 }),
  asset(13, { type: 'GLTF', name: 'Busy', creatorId: ME, status: 'IN_PROGRESS', percentComplete: 40 }),
];
const PAGE2 = [asset(14, { type: 'GLTF', name: 'Lamp', creatorId: ME })];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-cesium-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(v)); };

    // The fake S3 bucket (path style: /<bucket>/<key>).
    if (url.pathname.startsWith('/assets.cesium.com/')) {
      if (state.failS3) { res.writeHead(403, { 'content-type': 'application/xml' }); return res.end('<Error><Code>AccessDenied</Code><Message>Denied</Message></Error>'); }
      state.puts.push({ method: req.method, key: decodeURIComponent(url.pathname.slice('/assets.cesium.com/'.length)), bytes: body.length, auth: req.headers.authorization, token: req.headers['x-amz-security-token'], type: req.headers['content-type'] });
      res.writeHead(200, { etag: '"e"' });
      return res.end();
    }
    // The model file behind an endpoint: only with the endpoint's own token.
    if (url.pathname === '/files/10/model.glb') {
      state.glbAuth.push(req.headers.authorization);
      if (req.headers.authorization !== 'Bearer endpoint-ok') return json(401, { code: 'Unauthorized', message: 'expired' });
      res.writeHead(200, { 'content-length': GLB.length });
      return res.end(GLB);
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { code: 'InvalidCredentials', message: 'Invalid access token' });

    if (url.pathname === '/v1/me') return json(200, { id: ME, scopes: state.scopes, username: 'ann' });
    if (url.pathname === '/v1/assets' && req.method === 'GET') {
      if (url.searchParams.get('sortBy') === 'DATE_ADDED') {
        const recent = state.created.map((c) => ({ id: c.id, name: c.body.name, creatorId: ME, dateAdded: new Date().toISOString(), status: c.status ?? 'IN_PROGRESS', type: c.body.type }));
        return json(200, { items: recent.reverse() });
      }
      if (url.searchParams.get('page') === '2') return json(200, { items: PAGE2 }, { link: `<${base}/v1/assets?page=1&limit=1000>; rel="prev"` });
      assert.equal(url.searchParams.get('limit'), '1000');
      return json(200, { items: PAGE1 }, { link: `<${base}/v1/assets?page=2&limit=1000>; rel="next"` });
    }
    if (url.pathname === '/v1/assets' && req.method === 'POST') {
      const parsed = JSON.parse(body.toString());
      const id = 500 + state.created.length;
      state.created.push({ id, body: parsed });
      return json(200, {
        assetMetadata: { id, type: parsed.type, name: parsed.name, status: 'AWAITING_FILES', percentComplete: 0, creatorId: ME },
        uploadLocation: { endpoint: base, bucket: 'assets.cesium.com', prefix: `sources/${id}/`, accessKey: 'ASIAEXAMPLE', secretAccessKey: 'secret', sessionToken: 'session-tok' },
        onComplete: { method: 'POST', url: `${base}/v1/assets/${id}/uploadComplete`, fields: { hello: 'ion' } },
      });
    }
    let m = /^\/v1\/assets\/(\d+)\/endpoint$/.exec(url.pathname);
    if (m) {
      state.endpointCalls++;
      const tok = state.expireFirstEndpoint && state.endpointCalls === 1 ? 'endpoint-stale' : 'endpoint-ok';
      if (m[1] === '11') return json(200, { type: '3DTILES', url: `${base}/files/11/tileset.json`, accessToken: tok });
      return json(200, { type: 'GLTF', url: `${base}/files/${m[1]}/model.glb`, accessToken: tok });
    }
    m = /^\/v1\/assets\/(\d+)\/uploadComplete$/.exec(url.pathname);
    if (m && req.method === 'POST') { state.completed.push({ id: Number(m[1]), body: JSON.parse(body.toString() || '{}') }); res.writeHead(204); return res.end(); }
    m = /^\/v1\/assets\/(\d+)$/.exec(url.pathname);
    if (m && req.method === 'DELETE') { state.deleted.push(Number(m[1])); res.writeHead(204); return res.end(); }
    if (m && req.method === 'GET') {
      const id = Number(m[1]);
      if (id === 404) return json(404, { code: 'ResourceNotFound', message: 'No asset' });
      const n = (state.polls[id] = (state.polls[id] ?? 0) + 1);
      const status = n === 1 ? 'NOT_STARTED' : n === 2 ? 'IN_PROGRESS' : state.finalStatus;
      return json(200, asset(id, { type: '3DTILES', status, percentComplete: n === 2 ? 50 : 100, creatorId: ME }));
    }
    json(404, { code: 'ResourceNotFound', message: 'Not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const ion = (extra = {}) => new CesiumProvider({ token: TOKEN, base, pollMs: 1, ...extra });
const boat = () => canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea'], license: 'by', attribution: 'Bob', url: 'https://sketchfab.com/3d-models/m1' });

test('Cesium ion: capabilities and the Link header', () => {
  assert.deepEqual(CESIUM_CAPABILITIES.formats.out, ['glb']);
  assert.ok(CESIUM_CAPABILITIES.formats.in.includes('.obj') && CESIUM_CAPABILITIES.formats.in.includes('.fbx'));
  assert.equal(nextLink('<https://api.cesium.com/v1/assets?page=1>; rel="prev", <https://api.cesium.com/v1/assets?page=3>; rel="next"'), 'https://api.cesium.com/v1/assets?page=3');
  assert.equal(nextLink('<https://a/b>; rel="prev"'), null);
  assert.equal(nextLink(null), null);
});

test('Cesium ion source: every page, only the account’s own finished glTF assets', async () => {
  const c = ion();
  const account = await c.connect();
  assert.deepEqual({ id: account.id, name: account.name, canWrite: account.canWrite }, { id: '422', name: 'ann', canWrite: true });
  const models = await c.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['10', '14'], 'no Asset Depot, tiled, teammate or unfinished assets; page 2 followed');
  assert.deepEqual(c.skipped, { tiled: 1, other: 0, notReady: 1, notOwn: 1 });
  const [robot] = models;
  assert.equal(robot.name, 'Robot');
  assert.equal(robot.description, 'A robot.', 'a footer this app wrote is parsed out');
  assert.equal(robot.license?.id, 'CC-BY-4.0');
  assert.deepEqual(robot.tags, ['toys'], 'labels become tags');
  assert.equal(robot.attribution, 'Ann');
  assert.equal(robot.url, 'https://ion.cesium.com/assets/10');
  assert.equal(robot.ownerId, '422');
  assert.equal(robot.createdAt, '2026-11-01T10:00:00.000Z');
});

test('Cesium ion download: model.glb with the endpoint’s own token, renewed once when stale', async () => {
  state.expireFirstEndpoint = true;
  state.endpointCalls = 0;
  const c = ion();
  await c.connect();
  const [robot] = await c.listModels();
  const pkg = await c.download(robot, { dir: join(dir, 'robot'), accept: ['.glb'] });
  assert.equal(pkg.main, 'Robot.glb');
  assert.equal(pkg.format, 'glb');
  assert.deepEqual(await readFile(pkg.files[0].path), GLB);
  assert.equal(state.endpointCalls, 2, 'a stale endpoint token → the endpoint is asked again');
  assert.ok(!state.glbAuth.includes(`Bearer ${TOKEN}`), 'the account token never goes to the asset host');
  state.expireFirstEndpoint = false;

  await assert.rejects(c.download(robot, { dir: join(dir, 'x'), accept: ['.usdz'] }), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(c.download(canonicalModel({ sourceProvider: 'cesium', sourceId: '11', name: 'Scan' }), { dir: join(dir, 'scan') }), { code: 'NO_MODEL' });
});

test('Cesium ion destination: create as 3D_MODEL, files to S3 with the temporary credentials, onComplete, then tiling', async () => {
  const c = ion();
  await c.connect();
  const obj = join(dir, 'boat.obj');
  const mtl = join(dir, 'boat.mtl');
  const png = join(dir, 'wood grain.png');
  await writeFile(obj, Buffer.alloc(300, 1));
  await writeFile(mtl, 'newmtl wood\nmap_Kd textures/wood grain.png');
  await writeFile(png, Buffer.alloc(20, 2));
  const pkg = { files: [{ path: obj, name: 'boat.obj', sizeBytes: 300 }, { path: mtl, name: 'boat.mtl' }, { path: png, name: 'textures/wood grain.png', sizeBytes: 20 }], main: 'boat.obj' };

  const { fields, payload } = c.mapFields(boat());
  assert.equal(fields.find((f) => f.field === 'attribution').how, 'kept');
  assert.deepEqual(payload.options, { sourceType: '3D_MODEL' });

  const progress = [];
  const result = await c.upload(pkg, boat(), { workDir: dir, onProgress: (done, total) => progress.push([done, total]) });
  const { id, body } = state.created.at(-1);
  assert.deepEqual(result, { id: String(id), url: `https://ion.cesium.com/assets/${id}`, pending: true, sizeBytes: 300 + (await readFile(mtl)).length + 20, fileName: 'boat.obj' });
  assert.equal(body.type, '3DTILES');
  assert.equal(body.name, 'Boat');
  assert.equal(body.attribution, 'Bob');
  assert.match(body.description, /^A boat\n\n\*Imported from \[Sketchfab\]\(https:\/\/sketchfab\.com\/3d-models\/m1\) · Tags: sea · License: CC Attribution/);
  assert.doesNotMatch(body.description, /By Bob/, 'attribution has a field of its own');

  const puts = state.puts.filter((p) => p.key.startsWith(`sources/${id}/`));
  assert.deepEqual(puts.map((p) => p.key), [`sources/${id}/boat.obj`, `sources/${id}/boat.mtl`, `sources/${id}/textures/wood grain.png`], 'names kept, so the MTL still finds its texture');
  for (const p of puts) {
    assert.equal(p.method, 'PUT');
    assert.match(p.auth, /^AWS4-HMAC-SHA256 Credential=ASIAEXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request, /);
    assert.equal(p.token, 'session-tok');
  }
  assert.equal(puts[0].type, 'model/obj');
  assert.deepEqual(progress.at(-1), [result.sizeBytes, result.sizeBytes]);
  assert.deepEqual(state.completed.at(-1), { id, body: { hello: 'ion' } }, 'onComplete with its fields');

  const ticks = [];
  const ready = await c.waitReady(result, { onTick: (t) => ticks.push(t.processing) });
  assert.deepEqual(ready, { id: String(id), url: `https://ion.cesium.com/assets/${id}` });
  assert.deepEqual(ticks, ['not_started', 'in_progress', 'succeeded']);
});

test('Cesium ion destination: a glTF asset when asked; tiling errors; a failed S3 upload leaves no asset behind', async () => {
  const g = ion({ keepGltf: true });
  await g.connect();
  const glb = join(dir, 'kite.glb');
  await writeFile(glb, Buffer.alloc(10, 1));
  const kite = canonicalModel({ sourceProvider: 'local', sourceId: 'k', name: 'Kite' });
  const r = await g.upload({ files: [{ path: glb, name: 'kite.glb', sizeBytes: 10 }], main: 'kite.glb' }, kite, { workDir: dir });
  assert.equal(state.created.at(-1).body.type, 'GLTF');
  assert.equal(state.puts.at(-1).type, 'model/gltf-binary');

  state.finalStatus = 'DATA_ERROR';
  await assert.rejects(g.waitReady(r), { code: 'DATA_ERROR', status: 422 });
  state.finalStatus = 'COMPLETE';

  state.failS3 = true;
  await assert.rejects(g.upload({ files: [{ path: glb, name: 'kite.glb', sizeBytes: 10 }], main: 'kite.glb' }, kite, { workDir: dir }), { code: 'AccessDenied' });
  assert.equal(state.deleted.at(-1), state.created.at(-1).id, 'the asset waiting for files is deleted');
  state.failS3 = false;

  const blend = join(dir, 'a.blend');
  await writeFile(blend, 'x');
  const before = state.created.length;
  await assert.rejects(g.upload({ files: [{ path: blend, name: 'a.blend', sizeBytes: 1 }], main: 'a.blend' }, kite, { workDir: dir }), { code: 'UNSUPPORTED_FORMAT' });
  assert.equal(state.created.length, before, 'nothing is created for a file ion can’t take');
});

test('Cesium ion: exists, findUploaded skips uploads that never finished', async () => {
  const c = ion();
  await c.connect();
  assert.equal(await c.exists('404'), false);
  assert.equal(await c.exists('10'), true);

  state.created.push({ id: 900, body: { name: 'Ghost', type: '3DTILES' }, status: 'AWAITING_FILES' });
  assert.equal(await c.findUploaded(canonicalModel({ sourceProvider: 'local', sourceId: 'g', name: 'Ghost' }), { since: new Date().toISOString() }), null);
  state.created.push({ id: 901, body: { name: 'Ghost', type: '3DTILES' }, status: 'IN_PROGRESS' });
  assert.deepEqual(await c.findUploaded(canonicalModel({ sourceProvider: 'local', sourceId: 'g', name: 'Ghost' }), { since: new Date().toISOString() }), { id: '901', url: 'https://ion.cesium.com/assets/901', pending: true });
});

test('Cesium ion: a wrong token, a token without list scope, and one that can’t write', async () => {
  await assert.rejects(ion({ token: 'nope' }).connect(), { status: 401, message: /did not accept this access token/ });
  await assert.rejects(ion({ token: '' }).connect(), { code: 'UNAUTHORIZED' });

  state.scopes = ['assets:read', 'geocode']; // the Default Token
  await assert.rejects(ion().connect(), { code: 'MISSING_SCOPE', message: /assets:list/ });

  state.scopes = ['assets:list', 'assets:read'];
  const c = ion();
  const account = await c.connect();
  assert.equal(account.canWrite, false);
  assert.deepEqual(c.mapFields(boat()).warnings.map((w) => w.code), ['NO_WRITE_SCOPE']);
  const before = state.created.length;
  await assert.rejects(c.upload({ files: [], main: 'x.glb' }, boat(), { workDir: dir }), { code: 'MISSING_SCOPE' });
  assert.equal(state.created.length, before);
  state.scopes = ALL_SCOPES;
});
