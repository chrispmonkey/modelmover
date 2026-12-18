// Unity Asset Manager adapter against a fake Asset Manager: connect, list, collections, download,
// upload through signed URLs, finalize, submit, collections by path, errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnityProvider, pickSourceDataset } from '../src/providers/unity.js';
import { canonicalModel } from '../src/providers/metadata.js';

const KEY_ID = 'sa-key-id';
const SECRET = 'sa-secret-key';
const BASIC = `Basic ${Buffer.from(`${KEY_ID}:${SECRET}`).toString('base64')}`;
const ORG = '5772925064011';
const PROJECT = 'e5a3ca16-13c7-4f2d-a5bb-984e349911df';
const BYTES = { 'tree.gltf': Buffer.from('{"asset":{"version":"2.0"}}'), 'tree.bin': Buffer.from('binary-buffer'), 'bark.png': Buffer.from('png-bytes'), 'chair.fbx': Buffer.from('fbx-bytes') };

let server;
let base;
let dir;
const state = { searches: [], rawUrls: [], files: [], puts: [], finalized: [], submitted: [], createdAssets: [], createdCollections: [], linked: [], downloads: {}, existing: [{ name: 'Main', description: 'Top', parentPath: '' }, { name: 'Trees', description: '', parentPath: 'Main' }] };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

const assetA1 = (extra = {}) => ({ assetId: 'a1', assetVersion: 'v1', name: 'Oak tree', description: 'A tall oak.\n\n*Imported from [Sketchfab](https://sketchfab.com/3d-models/x) · License: CC Attribution*', tags: ['tree'], primaryType: '3D Model', created: '2026-03-01T00:00:00Z', previewFileUrl: `${base}/files/preview.png?sig=1`, sourceProjectId: PROJECT, isFrozen: true, versionNumber: 2, ...extra });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-unity-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const body = await readBody(req);
    const p = url.pathname;
    state.rawUrls.push(req.url);

    if (p.startsWith('/files/')) {
      const name = p.slice(7);
      state.downloads[name] = (state.downloads[name] ?? 0) + 1;
      if (name === 'bark.png' && state.downloads[name] === 1) { res.writeHead(403); return res.end('expired'); } // an expired link once
      return res.end(BYTES[name] ?? Buffer.from('img'));
    }
    if (p.startsWith('/blob/')) { state.puts.push({ path: p, bytes: body.length, type: req.headers['x-ms-blob-type'], auth: req.headers.authorization ?? null }); res.writeHead(201); return res.end(); }
    if (!p.startsWith('/u/')) return json(404, {});
    if (req.headers.authorization !== BASIC) return json(401, { title: 'Unauthorized', status: 401, detail: 'Invalid credentials' });
    const u = p.slice(2);
    const parsed = body.length ? JSON.parse(body) : {};
    let m;

    if ((m = u.match(/^\/organizations\/([^/]+)\/projects$/))) {
      if (m[1] === ORG) return json(200, { projects: [{ organizationId: ORG, id: PROJECT, name: 'Game props' }] });
      if (m[1] === 'org-two') return json(200, { projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }] });
      return json(404, { code: 'NotFound', message: 'Organization not found' });
    }
    if (!u.startsWith(`/projects/${PROJECT}/`)) return json(404, { message: 'no project' });
    const pu = u.slice(`/projects/${PROJECT}`.length);

    if (pu === '/assets/search') {
      state.searches.push(parsed);
      assert.ok(parsed.pagination.sortingField, 'sortingField is required');
      const f = parsed.filter ?? {};
      if (parsed.pagination.limit === 1) return json(200, { assets: [] });
      if (f.collections) return json(200, { assets: f.collections[0] === 'Main/Trees' ? [assetA1(), assetA1({ isFrozen: false, assetVersion: 'v2' })] : [] });
      if (f.includeQuery?.assetId) return json(200, { assets: f.includeQuery.assetId === 'a1' ? [assetA1()] : [] });
      if (f.includeQuery?.name) return json(200, { assets: f.includeQuery.name.value === 'Boat' ? [{ assetId: 'old', name: 'Boat', created: '2020-01-01T00:00:00Z' }, { assetId: 'new1', name: 'Boat', created: new Date().toISOString() }] : [] });
      if (!parsed.pagination.token) {
        return json(200, {
          next: 'p2',
          assets: [
            assetA1({ isFrozen: false, assetVersion: 'v2' }), // the pending version first
            assetA1(),
            { assetId: 'au1', assetVersion: 'v1', name: 'Wind', primaryType: 'Audio', sourceProjectId: PROJECT },
            { assetId: 'linked', assetVersion: 'v1', name: 'Borrowed', primaryType: '3D Model', sourceProjectId: 'other-project' },
          ],
        });
      }
      if (parsed.pagination.token === 'p3') return json(200, { next: 'p4', assets: [] }); // an empty page ends the list
      return json(200, { next: 'p3', assets: [{ assetId: 'a2', assetVersion: 'v1', name: 'Chair', primaryType: 'Other', files: [{ filePath: 'chair.fbx', fileSize: 9 }], sourceProjectId: PROJECT }] });
    }
    if (pu === '/collections' && req.method === 'GET') return json(200, state.existing);
    if (pu === '/collections' && req.method === 'POST') { state.createdCollections.push(parsed); state.existing.push({ name: parsed.name, parentPath: parsed.parentPath ?? '' }); return json(200, { path: parsed.parentPath ? `${parsed.parentPath}/${parsed.name}` : parsed.name }); }
    if ((m = pu.match(/^\/collections\/([^/]+)\/assets$/))) { state.linked.push({ raw: m[1], ...parsed }); return json(200, { addedAssetIds: parsed.assetIds }); }

    if (pu === '/assets' && req.method === 'POST') {
      state.createdAssets.push(parsed);
      return json(200, { assetId: 'new1', assetVersion: 'v-new', datasets: [{ datasetId: 'd-prev', name: 'Preview', systemTags: ['Preview'] }, { datasetId: 'd-src', name: 'Sources', systemTags: ['Source'] }] });
    }
    if (pu === '/assets/a1/versions/v1/datasets') return json(200, { results: [{ datasetId: 'ds-prev', name: 'Preview', systemTags: ['Preview'] }, { datasetId: 'ds-src', name: 'Sources', systemTags: ['Source'] }] });
    if (pu === '/assets/a1/versions/v1/datasets/ds-src/files') {
      if (!url.searchParams.get('token')) return json(200, { next: 'f2', results: [{ filePath: 'scene/tree.gltf', fileSize: BYTES['tree.gltf'].length, status: 'Uploaded' }, { filePath: 'scene/tree.bin', fileSize: BYTES['tree.bin'].length, status: 'Uploaded' }, { filePath: 'scene/never.obj', status: 'Draft' }] });
      return json(200, { results: [{ filePath: 'textures/bark.png', fileSize: BYTES['bark.png'].length, status: 'Uploaded' }] });
    }
    if ((m = pu.match(/^\/assets\/a1\/versions\/v1\/datasets\/ds-src\/files\/(.+)\/download-url$/))) {
      const filePath = decodeURIComponent(decodeURIComponent(m[1]));
      return json(200, { url: `${base}/files/${filePath.split('/').pop()}?sig=1` });
    }
    if (pu === '/assets/new1/versions/v-new/datasets/d-src/files' && req.method === 'POST') {
      state.files.push(parsed);
      if (state.files.length === 2) return json(206, {}); // made, but no link: the app asks for one
      return json(200, { uploadUrl: `${base}/blob/${state.files.length}?sig=1` });
    }
    if ((m = pu.match(/^\/assets\/new1\/versions\/v-new\/datasets\/d-src\/files\/(.+)\/upload-url$/))) return json(200, { url: `${base}/blob/fresh-${m[1]}?sig=1` });
    if ((m = pu.match(/^\/assets\/new1\/versions\/v-new\/datasets\/d-src\/files\/(.+)\/finalize$/))) { state.finalized.push(m[1]); res.writeHead(200); return res.end(); }
    if (pu === '/assets/new1/versions/v-new/autosubmit') { state.submitted.push(parsed); return json(200, { versionNumber: 1 }); }
    json(404, { message: `no route ${req.method} ${pu}` });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const unity = (extra = {}) => new UnityProvider({ keyId: KEY_ID, secretKey: SECRET, organizationId: ORG, base: `${base}/u`, ...extra });

test('Unity connect: Basic auth with the service account; finds its one project; asks to choose among several', async () => {
  const u = unity();
  const account = await u.connect();
  assert.equal(account.name, 'Game props');
  assert.equal(u.scope, PROJECT);
  await assert.rejects(unity({ organizationId: 'org-two' }).connect(), { code: 'CHOOSE_PROJECT', message: /2 projects.*One \(p1\)/ });
  await assert.rejects(unity({ organizationId: 'nope' }).connect(), { code: 'NO_ORGANIZATION' });
  await assert.rejects(unity({ projectId: 'missing' }).connect(), { code: 'NO_PROJECT' });
  await assert.rejects(unity({ organizationId: '' }).connect(), { code: 'NO_ORGANIZATION' });
  await assert.rejects(new UnityProvider({ keyId: 'x', secretKey: 'y', organizationId: ORG, base: `${base}/u` }).connect(), { status: 401, message: /did not accept/ });
});

test('Unity source: 3D models of the project over pages, one version each, with collection paths', async () => {
  const u = unity({ projectId: PROJECT });
  const models = await u.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['a1', 'a2'], 'no audio, nothing linked in from another project, one entry per asset');
  const [oak, chair] = models;
  assert.equal(oak.extra.assetVersion, 'v1', 'the submitted version over the pending one');
  assert.equal(oak.description, 'A tall oak.', 'the footer is read back out');
  assert.equal(oak.license?.id, 'CC-BY-4.0');
  assert.deepEqual(oak.tags, ['tree']);
  assert.deepEqual(oak.collections, ['Main/Trees']);
  assert.match(oak.url, new RegExp(`organizations/${ORG}/projects/${PROJECT}/assets\\?assetId=a1`));
  assert.equal(chair.sizeBytes, 9, 'an "Other" asset whose files hold a model');
  assert.deepEqual(await u.collections(), [{ id: 'Main/Trees', name: 'Main/Trees', description: '', modelIds: ['a1'] }]);
  const paged = state.searches.filter((s) => s.pagination.token === 'p2');
  assert.equal(paged.length, 1, 'the next token is followed');
});

test('Unity download: the source dataset’s files with folders, main file chosen, expired link renewed', async () => {
  const u = unity({ projectId: PROJECT });
  const [oak] = await u.listModels();
  const pkg = await u.download(oak, { dir: join(dir, 'oak') });
  assert.equal(pkg.main, 'scene/tree.gltf');
  assert.deepEqual(pkg.files.map((f) => f.name), ['scene/tree.gltf', 'scene/tree.bin', 'textures/bark.png'], 'a draft file is skipped');
  assert.deepEqual(await readFile(join(dir, 'oak', 'textures', 'bark.png')), BYTES['bark.png']);
  assert.equal(state.downloads['bark.png'], 2, 'a 403 from storage asks for a fresh link');
  assert.ok(state.rawUrls.some((r) => r.includes('/files/scene%252Ftree.gltf/download-url')), 'file paths are encoded as the reference shows');
  assert.ok(pkg.thumbnail?.endsWith('thumbnail.png'));
  assert.equal(pkg.format, 'original');
});

test('Unity destination: a 3D Model asset, files through signed URLs, finalized, submitted; collections by path', async () => {
  const u = unity({ projectId: PROJECT });
  const work = join(dir, 'up');
  await mkdir(join(work, 'tex'), { recursive: true });
  await writeFile(join(work, 'boat.gltf'), 'g'.repeat(100));
  await writeFile(join(work, 'tex', 'wood.png'), 'p'.repeat(50));
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea'], license: 'by', url: 'https://sketchfab.com/3d-models/m1', collections: ['Vehicles/Sea'] });
  const progress = [];
  const result = await u.upload({ files: [{ path: join(work, 'boat.gltf'), name: 'boat.gltf', sizeBytes: 100 }, { path: join(work, 'tex', 'wood.png'), name: 'tex/wood.png', sizeBytes: 50 }], main: 'boat.gltf' }, model, { workDir: work, onProgress: (d, t) => progress.push([d, t]) });
  assert.equal(result.id, 'new1');
  assert.equal(result.pending, false);
  assert.equal(result.sizeBytes, 150);

  const created = state.createdAssets.at(-1);
  assert.equal(created.name, 'Boat');
  assert.equal(created.primaryType, '3D Model');
  assert.deepEqual(created.tags, ['sea']);
  assert.match(created.description, /^A boat\n\n\*Imported from \[Sketchfab\]\(https:\/\/sketchfab.com\/3d-models\/m1\) · License: CC Attribution\*$/);

  assert.deepEqual(state.files.map((f) => [f.filePath, f.fileSize, f.mainFile]), [['boat.gltf', 100, true], ['tex/wood.png', 50, false]], 'into the source dataset, main flagged');
  assert.deepEqual(state.puts.map((p) => [p.path, p.bytes, p.type, p.auth]), [['/blob/1', 100, 'BlockBlob', null], ['/blob/fresh-tex%252Fwood.png', 50, 'BlockBlob', null]], 'a 206 asks for an upload URL; no credentials go to storage');
  assert.deepEqual(state.finalized, ['boat.gltf', 'tex%252Fwood.png']);
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(progress.at(-1), [150, 150]);

  const { made } = await u.ensureCollections([{ name: 'Main/Trees', destIds: ['new1'] }, { name: 'Vehicles/Sea', destIds: ['new1'] }, { name: 'Empty', destIds: [] }]);
  assert.deepEqual(made.map((m) => m.name), ['Main/Trees', 'Vehicles/Sea']);
  assert.deepEqual(state.createdCollections, [{ name: 'Vehicles' }, { name: 'Sea', parentPath: 'Vehicles' }], 'only the missing ones, parent first');
  assert.deepEqual(state.linked.map((l) => [l.raw, l.assetIds]), [['Main%252FTrees', ['new1']], ['Vehicles%252FSea', ['new1']]]);
});

test('Unity: exists, findUploaded after a lost answer, and the source dataset picked by tag or name', async () => {
  const u = unity({ projectId: PROJECT });
  assert.equal(await u.exists('a1'), true);
  assert.equal(await u.exists('gone'), false);
  const found = await u.findUploaded(canonicalModel({ sourceProvider: 'local', sourceId: 'b', name: 'Boat' }), { since: new Date(Date.now() - 1000).toISOString() });
  assert.equal(found.id, 'new1', 'only one made since the upload began');
  assert.equal(pickSourceDataset([{ datasetId: 'p', name: 'Preview' }, { datasetId: 's', name: 'Sources' }]).datasetId, 's');
  assert.equal(pickSourceDataset([{ datasetId: 'p', name: 'Thumbnails', systemTags: ['Preview'] }, { datasetId: 'x', name: 'Mine' }]).datasetId, 'x');
  assert.equal(pickSourceDataset([]), null);
});

test('Unity download: an asset with no 3D model file says so', async () => {
  const u = unity({ projectId: PROJECT });
  await u.connect();
  const model = canonicalModel({ sourceProvider: 'unity', sourceId: 'a1', name: 'X', extra: { assetVersion: 'none' } });
  await assert.rejects(u.download(model, { dir: join(dir, 'x') }), { status: 404 });
  await assert.rejects(u.download(canonicalModel({ sourceProvider: 'unity', sourceId: 'a1', name: 'X' }), { dir: join(dir, 'y') }), { code: 'NO_VERSION' });
});
