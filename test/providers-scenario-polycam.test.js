// Scenario and Polycam adapters against fake API servers: list, download, upload, collections, errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../src/providers/index.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { sideConfig } from '../src/cli.js';

const GLB = Buffer.from('glTF-fake-binary-model');
const KEY = 'scenario-key';
const SECRET = 'scenario-secret';
const BASIC = `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString('base64')}`;
const POLY = `poly_${'a'.repeat(64)}`;

let server;
let base;
let dir;
const state = { sc: { uploads: {}, parts: [], updates: [], tags: [], collections: [{ id: 'col_1', name: 'Props' }], added: [], projectQueries: new Set() }, pc: { exports: 0, polls: 0 } };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

function asset(id, extra = {}) {
  return { id, kind: '3d', status: 'success', ownerId: 'proj_A', mimeType: 'model/gltf-binary', url: `${base}/files/${id}.glb?sig=1`, metadata: { name: `${id}-model.glb`, fileName: `${id}-model.glb` }, properties: { size: GLB.length }, tags: [], collectionIds: [], createdAt: '2026-01-02T00:00:00.000Z', thumbnail: { assetId: 't', url: `${base}/files/thumb.png` }, ...extra };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-scpc-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const body = await readBody(req);
    const p = url.pathname;
    if (p.startsWith('/files/')) return res.end(p.endsWith('.png') ? Buffer.from('png') : GLB);
    if (p.startsWith('/put/')) { state.sc.parts.push({ path: p, bytes: body.length, auth: req.headers.authorization ?? null }); res.writeHead(200, { etag: '"x"' }); return res.end(); }

    if (p.startsWith('/sc/')) {
      if (req.headers.authorization !== BASIC) return json(401, { error: 'Unauthorized' });
      const sc = p.slice(3);
      state.sc.projectQueries.add(url.searchParams.get('projectId'));
      if (sc === '/projects') return json(200, { projects: [{ id: 'proj_A', name: 'Game props' }] });
      if (sc === '/collections' && req.method === 'GET') return json(200, { collections: state.sc.collections });
      if (sc === '/collections' && req.method === 'POST') { const c = { id: `col_${state.sc.collections.length + 1}`, name: JSON.parse(body).name }; state.sc.collections.push(c); return json(200, { collection: c }); }
      let m;
      if ((m = sc.match(/^\/collections\/(col_\d+)\/assets$/))) { state.sc.added.push({ id: m[1], ...JSON.parse(body) }); return json(200, {}); }
      if (sc === '/assets' && req.method === 'GET') {
        if (url.searchParams.get('pageSize') === '1') return json(200, { assets: [] });
        if (url.searchParams.get('type') === 'uploaded-3d') return json(200, { assets: state.sc.foundAsset ? [state.sc.foundAsset] : [] });
        if (!url.searchParams.get('paginationToken')) {
          return json(200, { assets: [asset('asset_1', { collectionIds: ['col_1'], tags: ['rock'], description: 'A mossy rock.' }), { ...asset('img_1'), kind: 'image' }, asset('asset_other', { ownerId: 'proj_B' })], nextPaginationToken: 'p2' });
        }
        return json(200, { assets: [asset('asset_2', { status: 'pending' }), asset('asset_3', { mimeType: 'model/obj', metadata: { name: 'Tree' } })] });
      }
      if ((m = sc.match(/^\/assets\/(asset_\w+)$/)) && req.method === 'GET') return json(200, { asset: asset(m[1]) });
      if ((m = sc.match(/^\/assets\/(asset_\w+)$/)) && req.method === 'PUT') { state.sc.updates.push({ id: m[1], ...JSON.parse(body) }); return json(200, {}); }
      if ((m = sc.match(/^\/assets\/(asset_\w+)\/tags$/))) { state.sc.tags.push({ id: m[1], ...JSON.parse(body) }); return json(200, {}); }
      if (sc === '/uploads') {
        const b = JSON.parse(body);
        const id = `up_${Object.keys(state.sc.uploads).length + 1}`;
        state.sc.uploads[id] = { ...b, polls: 0 };
        return json(200, { upload: { id, status: 'pending', parts: Array.from({ length: b.parts }, (_, i) => ({ number: i + 1, url: `${base}/put/${id}/${i + 1}`, expires: '' })) } });
      }
      if ((m = sc.match(/^\/uploads\/(up_\d+)\/action$/))) { state.sc.uploads[m[1]].completed = JSON.parse(body).action; return json(200, {}); }
      if ((m = sc.match(/^\/uploads\/(up_\d+)$/))) {
        const u = state.sc.uploads[m[1]];
        return json(200, { upload: ++u.polls < 2 ? { status: 'validating' } : { status: 'imported', entityId: 'asset_new' } });
      }
      return json(404, { error: 'not found' });
    }

    if (p.startsWith('/pc/')) {
      if (req.headers.authorization !== `Bearer ${POLY}`) return json(401, { error: 'Invalid API token' });
      const pc = p.slice(3);
      if (pc === '/captures') {
        if (url.searchParams.get('limit') === '1') return json(200, { captures: [] });
        if (!url.searchParams.get('cursor')) return json(200, { captures: [{ id: 'cap1', name: 'Statue', description: 'Marble', tags: ['museum'], createdAt: 1767225600000, visibility: 'private', processing: { status: 'completed' }, mesh: { faceCount: 10, vertexCount: 8 }, thumbnail: `${base}/files/thumb.png` }, { id: 'cap2', name: 'Plan', processing: { status: 'completed' } }], cursor: 'c2' });
        return json(200, { captures: [{ id: 'cap3', name: 'Busy', processing: { status: 'pending' }, mesh: {} }] });
      }
      let m;
      if ((m = pc.match(/^\/captures\/(cap\d)\/export$/)) && req.method === 'POST') { state.pc.exports++; const { format } = JSON.parse(body); return json(202, { jobId: `job_${format}`, status: 'pending' }); }
      if ((m = pc.match(/^\/exports\/job_(\w+)$/))) {
        if (m[1] === 'fbx') return json(200, { status: 'failed', error: 'no fbx' });
        return json(200, ++state.pc.polls % 2 ? { status: 'running' } : { status: 'complete', outputUrl: `${base}/files/out.${m[1]}?sig=1` });
      }
      return json(404, { error: 'not found' });
    }
    json(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const scenario = (extra = {}) => createProvider('scenario', { apiKey: KEY, apiSecret: SECRET, base: `${base}/sc`, pollMs: 1, ...extra });

test('Scenario source: finds its one project, lists only finished 3D assets of it, with collections', async () => {
  const sc = scenario();
  const account = await sc.connect();
  assert.equal(account.name, 'Game props');
  assert.equal(sc.scope, 'proj_A');
  const models = await sc.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['asset_1', 'asset_3'], 'no images, no other project, nothing pending');
  assert.equal(models[0].name, 'asset_1-model', 'the file extension is not part of the name');
  assert.equal(models[0].description, 'A mossy rock.');
  assert.deepEqual(models[0].tags, ['rock']);
  assert.deepEqual(models[0].collections, ['Props']);
  assert.equal(models[1].formats.original.extension, '.obj');
  assert.deepEqual(await sc.collections(), [{ id: 'col_1', name: 'Props', description: '', modelIds: ['asset_1'] }]);
  assert.ok(state.sc.projectQueries.has('proj_A'), 'calls name the project');
});

test('Scenario download: a fresh signed link, the original file and its thumbnail', async () => {
  const sc = scenario();
  const [rock] = await sc.listModels();
  const pkg = await sc.download(rock, { dir: join(dir, 'rock') });
  assert.equal(pkg.main, 'asset_1-model.glb');
  assert.deepEqual(await readFile(pkg.files[0].path), GLB);
  assert.ok(pkg.thumbnail);
});

test('Scenario destination: multipart upload, import, then name, description, tags and collections', async () => {
  const sc = scenario({ projectId: 'proj_A' });
  await sc.connect();
  const file = join(dir, 'boat.glb');
  await writeFile(file, Buffer.alloc(1234, 7));
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea'], license: 'by', url: 'https://sketchfab.com/3d-models/m1' });
  const result = await sc.upload({ files: [{ path: file, name: 'boat.glb', sizeBytes: 1234 }], main: 'boat.glb' }, model, { workDir: dir });
  assert.deepEqual(result, { id: 'asset_new', url: 'https://app.scenario.com/assets/asset_new', pending: false, sizeBytes: 1234, fileName: 'Boat.glb' });
  const upload = state.sc.uploads.up_1;
  assert.deepEqual({ kind: upload.kind, contentType: upload.contentType, parts: upload.parts, fileSize: upload.fileSize, fileName: upload.fileName }, { kind: '3d', contentType: 'model/gltf-binary', parts: 1, fileSize: 1234, fileName: 'Boat.glb' });
  assert.equal(upload.completed, 'complete');
  assert.deepEqual(state.sc.parts.at(-1), { path: '/put/up_1/1', bytes: 1234, auth: null }, 'presigned parts carry no credentials');
  const update = state.sc.updates.at(-1);
  assert.equal(update.name, 'Boat');
  assert.match(update.description, /^A boat\n\n\*Imported from \[Sketchfab\]\(https:\/\/sketchfab.com\/3d-models\/m1\) · License: CC Attribution\*$/);
  assert.deepEqual(state.sc.tags.at(-1), { id: 'asset_new', add: ['sea'], strict: false });

  const { made } = await sc.ensureCollections([{ name: 'Props', destIds: ['asset_new'] }, { name: 'Boats', destIds: ['asset_new'] }]);
  assert.deepEqual(made.map((m) => m.id), ['col_1', 'col_2'], 'reuses one of the same name, makes the other');
  assert.equal(state.sc.added.length, 2);
});

test('Scenario: an upload found on a later run (its answer lost, or its import slow) gets its name, description and tags then', async () => {
  state.sc.foundAsset = asset('asset_found', { metadata: { name: 'Drum.glb', fileName: 'Drum.glb' }, createdAt: new Date().toISOString() });
  const sc = scenario({ projectId: 'proj_A' });
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'd1', name: 'Drum', description: 'A drum', tags: ['music'] });
  const found = await sc.findUploaded(model, { since: new Date(Date.now() - 1000).toISOString() });
  state.sc.foundAsset = null;
  assert.equal(found?.id, 'asset_found');
  const update = state.sc.updates.findLast((u) => u.id === 'asset_found');
  assert.equal(update?.name, 'Drum', 'named as the model, not after its file');
  assert.match(update.description, /^A drum\n\n\*Imported from/);
  assert.deepEqual(state.sc.tags.findLast((t) => t.id === 'asset_found'), { id: 'asset_found', add: ['music'], strict: false });
});

test('Scenario: a collection name over 100 characters is found again rather than made twice', async () => {
  const sc = scenario({ projectId: 'proj_A' });
  const long = 'L'.repeat(120);
  const before = state.sc.collections.length;
  await sc.ensureCollections([{ name: long, destIds: ['asset_new'] }]);
  await sc.ensureCollections([{ name: long, destIds: ['asset_new'] }]);
  assert.equal(state.sc.collections.length, before + 1, 'one collection, not one per run');
});

test('Scenario: a file it can’t take is refused before anything is sent; wrong keys say so', async () => {
  const sc = scenario({ projectId: 'proj_A' });
  const file = join(dir, 'a.usdz');
  await writeFile(file, 'x');
  await assert.rejects(sc.upload({ files: [{ path: file, name: 'a.usdz', sizeBytes: 1 }], main: 'a.usdz' }, canonicalModel({ sourceProvider: 'local', sourceId: 'a', name: 'A' }), { workDir: dir }), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(createProvider('scenario', { apiKey: 'nope', apiSecret: 'nope', base: `${base}/sc` }).connect(), { status: 401, message: /did not accept/ });
});

const polycam = () => createProvider('polycam', { token: POLY, base: `${base}/pc`, pollMs: 1 });

test('Polycam source: captures with a mesh over pages, dates and tags read', async () => {
  const pc = polycam();
  await pc.connect();
  const models = await pc.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['cap1'], 'no floor plan without a mesh, nothing still processing');
  assert.equal(models[0].createdAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(models[0].tags, ['museum']);
  assert.equal(models[0].extra.faceCount, 10);
  assert.equal(pc.capabilities.destination, false);
});

test('Polycam download: an export job polled to its file; a format the destination takes; a failed one falls through', async () => {
  const pc = polycam();
  const [statue] = await pc.listModels();
  const a = await pc.download(statue, { dir: join(dir, 'statue') });
  assert.equal(a.main, 'Statue.glb');
  assert.equal(a.format, 'glb');
  assert.deepEqual(await readFile(a.files[0].path), GLB);
  assert.ok(a.thumbnail);

  const b = await pc.download(statue, { dir: join(dir, 'statue2'), format: 'fbx', accept: ['.fbx', '.obj'] });
  assert.equal(b.format, 'obj', 'fbx failed; obj is the next the destination takes');
  assert.match(b.note, /sent obj instead/);

  await assert.rejects(pc.download(statue, { dir: join(dir, 's3'), accept: ['.blend'] }), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(createProvider('polycam', { token: 'poly_bad', base: `${base}/pc` }).connect(), { status: 401 });
});

test('CLI: Scenario and Polycam credentials come from the environment', () => {
  assert.deepEqual(sideConfig('source', 'scenario', { 'scenario-project': 'proj_A' }, { SCENARIO_API_KEY: 'k', SCENARIO_API_SECRET: 's' }), { apiKey: 'k', apiSecret: 's', projectId: 'proj_A' });
  assert.throws(() => sideConfig('source', 'scenario', {}, {}), /SCENARIO_API_KEY/);
  assert.deepEqual(sideConfig('source', 'polycam', {}, { POLYCAM_API_TOKEN: POLY }), { token: POLY });
  assert.throws(() => sideConfig('source', 'polycam', {}, {}), /POLYCAM_API_TOKEN/);
});
