// Google Drive adapter against a fake Drive API: the refresh-token exchange, folder paths and links,
// the tree walk with paging, owned-only listing, downloads, resumable uploads that recover from a
// dropped chunk, replacing a model in place, the trash, and the errors connect reports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GoogleDriveProvider, driveFolderId } from '../src/providers/gdrive.js';
import { canonicalModel } from '../src/providers/metadata.js';

const FOLDER = 'application/vnd.google-apps.folder';
const GLTF = Buffer.from('{"asset":{"version":"2.0"}}');
const PNG = Buffer.from('png-bytes');
const ROBOT = Buffer.from('glTF-robot');

let server;
let base;
let dir;
const state = { tokens: 0, rejectToken: null, failChunk: 0, uploads: [], scopeError: false, ids: 0, sessions: new Map() };
const files = new Map();

const add = (f) => {
  const id = f.id ?? `F${++state.ids}`.padEnd(28, 'x');
  files.set(id, { trashed: false, ownedByMe: true, modifiedTime: '2026-01-01T00:00:00.000Z', content: null, ...f, id });
  return id;
};
const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });
const unquote = (s) => s.replace(/\\(.)/g, '$1');

function seed() {
  files.clear();
  add({ id: 'ROOT', name: 'My Drive', mimeType: FOLDER, parents: [] });
  const d3 = add({ name: '3D', mimeType: FOLDER, parents: ['ROOT'] });
  const models = add({ name: 'Models', mimeType: FOLDER, parents: [d3] });
  const chair = add({ name: 'Chair', mimeType: FOLDER, parents: [models] });
  add({ name: 'model.json', mimeType: 'application/json', parents: [chair], content: Buffer.from(JSON.stringify({ name: 'Oak Chair', tags: ['wood'], main: 'chair.gltf', thumbnail: 'thumbnail.png', collections: ['Furniture'] })) });
  add({ name: 'chair.gltf', mimeType: 'model/gltf+json', parents: [chair], content: GLTF });
  const tex = add({ name: 'textures', mimeType: FOLDER, parents: [chair] });
  add({ name: 'wood.png', mimeType: 'image/png', parents: [tex], content: PNG });
  add({ name: 'thumbnail.png', mimeType: 'image/png', parents: [chair], content: PNG });
  add({ name: 'Robot_Arm.glb', mimeType: 'model/gltf-binary', parents: [models], content: ROBOT });
  add({ name: 'Robot_Arm.glb.json', mimeType: 'application/json', parents: [models], content: Buffer.from('{"description":"An arm","license":"cc0"}') });
  add({ name: 'Notes', mimeType: 'application/vnd.google-apps.document', parents: [models] });
  add({ name: 'Shared.glb', mimeType: 'model/gltf-binary', parents: [models], content: ROBOT, ownedByMe: false });
  add({ name: 'Old.glb', mimeType: 'model/gltf-binary', parents: [models], content: ROBOT, trashed: true });
  for (let i = 0; i < 4; i++) add({ name: `notes-${i}.txt`, mimeType: 'text/plain', parents: [models], content: Buffer.from('x') });
}

const meta = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: f.trashed, ownedByMe: f.ownedByMe, modifiedTime: f.modifiedTime, createdTime: f.modifiedTime, ...(f.content ? { size: String(f.content.length) } : {}) });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-gdrive-'));
  seed();
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(v)); };
    if (url.pathname === '/token') {
      const form = Object.fromEntries(new URLSearchParams(body.toString()));
      if (form.client_id !== 'cid' || form.client_secret !== 'csecret') return json(401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
      if (form.refresh_token !== 'rtok' || form.grant_type !== 'refresh_token') return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      state.tokens++;
      return json(200, { access_token: `at${state.tokens}`, expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive', token_type: 'Bearer' });
    }
    const auth = req.headers.authorization ?? '';
    if (!/^Bearer at\d+$/.test(auth) || auth === state.rejectToken) return json(401, { error: { code: 401, message: 'Request had invalid authentication credentials.', errors: [{ reason: 'authError' }], status: 'UNAUTHENTICATED' } });
    if (state.scopeError) return json(403, { error: { code: 403, message: 'Request had insufficient authentication scopes.', errors: [{ reason: 'insufficientPermissions' }], status: 'PERMISSION_DENIED' } });

    if (url.pathname === '/drive/v3/about') return json(200, { user: { displayName: 'Ann', emailAddress: 'ann@example.com', permissionId: 'P123' } });
    if (url.pathname === '/drive/v3/files' && req.method === 'GET') {
      const q = url.searchParams.get('q');
      const parents = [...q.matchAll(/'((?:[^'\\]|\\.)*)' in parents/g)].map((m) => unquote(m[1]));
      const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q);
      const folderOnly = /mimeType = '/.test(q);
      const notFolder = /mimeType != '/.test(q);
      const all = [...files.values()].filter((f) => !f.trashed && f.parents.some((p) => parents.includes(p)) && (!name || f.name === unquote(name[1])) && (!folderOnly || f.mimeType === FOLDER) && (!notFolder || f.mimeType !== FOLDER));
      const start = Number(url.searchParams.get('pageToken') ?? 0);
      const page = all.slice(start, start + 5); // a small page, so paging is exercised
      return json(200, { files: page.map(meta), ...(start + 5 < all.length ? { nextPageToken: String(start + 5) } : {}) });
    }
    if (url.pathname === '/drive/v3/files' && req.method === 'POST') {
      const m = JSON.parse(body.toString());
      return json(200, { id: add({ name: m.name, mimeType: m.mimeType, parents: m.parents }), name: m.name });
    }
    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (fileMatch) {
      const f = files.get(fileMatch[1] === 'root' ? 'ROOT' : decodeURIComponent(fileMatch[1]));
      if (!f) return json(404, { error: { code: 404, message: 'File not found.', errors: [{ reason: 'notFound' }] } });
      if (req.method === 'PATCH') {
        Object.assign(f, JSON.parse(body.toString()));
        return json(200, { id: f.id });
      }
      if (url.searchParams.get('alt') === 'media') { res.writeHead(200, { 'content-length': f.content.length }); return res.end(f.content); }
      return json(200, meta(f));
    }
    const up = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(url.pathname);
    if (up && url.searchParams.get('uploadType') === 'resumable') {
      const n = state.sessions.size + 1;
      state.sessions.set(String(n), { fileId: up[1] ?? null, meta: JSON.parse(body.toString() || '{}'), total: Number(req.headers['x-upload-content-length']), type: req.headers['x-upload-content-type'], chunks: [] });
      res.writeHead(200, { location: `${base}/session/${n}` });
      return res.end();
    }
    const sess = /^\/session\/(\d+)$/.exec(url.pathname);
    if (sess && req.method === 'PUT') {
      const s = state.sessions.get(sess[1]);
      const have = Buffer.concat(s.chunks);
      const range = req.headers['content-range'];
      const finish = () => {
        let id = s.fileId;
        if (id) files.get(id).content = have.length === s.total ? Buffer.concat(s.chunks) : have;
        else id = add({ name: s.meta.name, parents: s.meta.parents, mimeType: s.type, content: Buffer.concat(s.chunks) });
        state.uploads.push({ id, name: files.get(id).name, bytes: s.total, replaced: Boolean(s.fileId), chunks: s.chunks.length });
        return json(200, { id, name: files.get(id).name, size: String(s.total) });
      };
      if (/^bytes \*\//.test(range)) {
        if (have.length === s.total && s.total > 0) return finish();
        if (s.total === 0) return finish();
        res.writeHead(308, have.length ? { range: `bytes=0-${have.length - 1}` } : {});
        return res.end();
      }
      const [, from] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (Number(from) !== have.length) return json(400, { error: { code: 400, message: 'bad offset' } });
      if (state.failChunk && s.chunks.length === 1) {
        // Takes the bytes, then fails the answer: the client must ask where it stands.
        state.failChunk--;
        s.chunks.push(body);
        return json(503, { error: { code: 503, message: 'Backend Error' } });
      }
      s.chunks.push(body);
      if (Buffer.concat(s.chunks).length < s.total) { res.writeHead(308, { range: `bytes=0-${Buffer.concat(s.chunks).length - 1}` }); return res.end(); }
      return finish();
    }
    json(404, { error: { code: 404, message: 'no route' } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const drive = (extra = {}) => new GoogleDriveProvider({ clientId: 'cid', clientSecret: 'csecret', refreshToken: 'rtok', base, tokenUrl: `${base}/token`, ...extra });
const childNamed = (parent, name) => [...files.values()].find((f) => !f.trashed && f.parents.includes(parent) && f.name === name);

test('Drive source: a path as root, model folders and loose files, only the user’s own, Docs skipped', async () => {
  const d = drive({ folder: '3D/Models' });
  const account = await d.connect();
  assert.deepEqual({ name: account.name, folder: account.folder, missing: account.folderMissing }, { name: 'ann@example.com', folder: '3D/Models', missing: false });
  assert.equal(d.scope, 'gdrive/P123/3D/Models');
  const models = await d.listModels();
  assert.deepEqual(models.map((m) => m.sourceId).sort(), ['Chair', 'Robot_Arm.glb'], 'no Doc, no file shared with the user, nothing trashed');
  const chair = models.find((m) => m.sourceId === 'Chair');
  assert.equal(chair.name, 'Oak Chair');
  assert.deepEqual(chair.tags, ['wood']);
  assert.equal(chair.sizeBytes, GLTF.length + PNG.length, 'thumbnail and model.json are not counted');
  assert.match(chair.thumbnail, /^gdrive:\/\//);
  const robot = models.find((m) => m.sourceId === 'Robot_Arm.glb');
  assert.equal(robot.name, 'Robot Arm');
  assert.equal(robot.description, 'An arm', 'from the <file>.json sidecar');
  assert.match(robot.url, /^https:\/\/drive\.google\.com\/file\/d\//);
  assert.equal(state.tokens, 1, 'one token for everything');
  const collections = await d.collections();
  assert.deepEqual(collections.map((c) => [c.name, c.modelIds]), [['Furniture', ['Chair']]]);
});

test('Drive download: every file of a folder model, in its subfolders, and the thumbnail', async () => {
  const d = drive({ folder: '3D/Models' });
  const [chair] = (await d.listModels()).filter((m) => m.sourceId === 'Chair');
  const seen = [];
  const pkg = await d.download(chair, { dir: join(dir, 'chair'), onProgress: (done, total) => seen.push([done, total]) });
  assert.equal(pkg.main, 'chair.gltf');
  assert.deepEqual(pkg.files.map((f) => f.name).sort(), ['chair.gltf', 'textures/wood.png']);
  assert.deepEqual(await readFile(join(dir, 'chair', 'textures', 'wood.png')), PNG);
  assert.deepEqual(await readFile(pkg.thumbnail), PNG);
  assert.deepEqual(seen.at(-1), [GLTF.length + PNG.length, GLTF.length + PNG.length]);
});

test('Drive destination: the folder path is made, chunks resume after a dropped answer, model.json last', async () => {
  const d = drive({ folder: 'Exports/New', chunkBytes: 256 * 1024 });
  await d.connect();
  assert.equal(d.account.folderMissing, true, 'connect does not make folders');
  const big = join(dir, 'boat.glb');
  await writeFile(big, Buffer.alloc(600 * 1024, 7));
  const tex = join(dir, 'sail.png');
  await writeFile(tex, PNG);
  const thumb = join(dir, 'thumb.jpg');
  await writeFile(thumb, PNG);
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', tags: ['sea'], url: 'https://sketchfab.com/3d-models/m1' });
  state.uploads = [];
  state.failChunk = 1;
  let progress = 0;
  const result = await d.upload({ files: [{ path: big, name: 'boat.glb', sizeBytes: 600 * 1024 }, { path: tex, name: 'textures/sail.png', sizeBytes: PNG.length }], main: 'boat.glb', thumbnail: thumb }, model, { onProgress: (done) => (progress = done) });
  assert.equal(result.id, 'Boat');
  assert.match(result.url, /^https:\/\/drive\.google\.com\/drive\/folders\//);
  assert.equal(progress, 600 * 1024 + PNG.length);
  assert.deepEqual(state.uploads.map((u) => u.name), ['boat.glb', 'sail.png', 'thumbnail.jpg', 'model.json'], 'model.json goes last');
  const exportsId = childNamed('ROOT', 'Exports').id;
  const boatId = childNamed(childNamed(exportsId, 'New').id, 'Boat').id;
  assert.equal(childNamed(boatId, 'boat.glb').content.length, 600 * 1024, 'the dropped chunk was resumed, not repeated');
  assert.deepEqual(childNamed(childNamed(boatId, 'textures').id, 'sail.png').content, PNG);
  const sidecar = JSON.parse(childNamed(boatId, 'model.json').content);
  assert.deepEqual([sidecar.name, sidecar.main, sidecar.thumbnail, sidecar.source.id], ['Boat', 'boat.glb', 'thumbnail.jpg', 'm1']);
  assert.equal(await d.exists('Boat'), true);

  // Again, with one file fewer: the same files are replaced in place and the stale one goes to the trash.
  state.uploads = [];
  const glbId = childNamed(boatId, 'boat.glb').id;
  await d.upload({ files: [{ path: big, name: 'boat.glb', sizeBytes: 600 * 1024 }], main: 'boat.glb' }, model, {});
  assert.equal(childNamed(boatId, 'boat.glb').id, glbId, 'no second boat.glb');
  assert.ok(state.uploads.every((u) => u.replaced));
  assert.equal(childNamed(childNamed(boatId, 'textures').id, 'sail.png'), undefined, 'sail.png was trashed');
  assert.equal([...files.values()].filter((f) => f.name === 'sail.png' && f.trashed).length, 1);

  // A different model of the same name gets a folder with a hash.
  const other = canonicalModel({ sourceProvider: 'local', sourceId: 'x', name: 'Boat' });
  const second = await d.upload({ files: [{ path: tex, name: 'boat.png', sizeBytes: PNG.length }], main: 'boat.png' }, other, {});
  assert.match(second.id, /^Boat-[0-9a-f]{8}$/);

  await d.ensureCollections([{ name: 'Ships', description: '', destIds: ['Boat'] }]);
  assert.deepEqual(JSON.parse(childNamed(childNamed(exportsId, 'New').id, 'collections.json').content), [{ name: 'Ships', description: '', models: ['Boat'] }]);
  await d.removeModel('Boat');
  assert.equal(files.get(boatId).trashed, true, 'removing moves the folder to the trash');
  assert.equal(await d.exists('Boat'), false);
});

test('Drive: a folder link as root; an expired token is renewed once; errors say what to fix', async () => {
  const modelsId = childNamed(childNamed('ROOT', '3D').id, 'Models').id;
  assert.equal(driveFolderId(`https://drive.google.com/drive/folders/${modelsId}?usp=sharing`), modelsId);
  const d = drive({ folder: `https://drive.google.com/drive/folders/${modelsId}` });
  state.tokens = 0;
  state.rejectToken = 'Bearer at1';
  await d.connect();
  assert.equal(state.tokens, 2, '401 → a new token, then the call succeeds');
  state.rejectToken = null;
  assert.equal((await d.listModels()).length, 2);

  await assert.rejects(drive({ refreshToken: 'revoked' }).connect(), { code: 'INVALID_GRANT' });
  await assert.rejects(drive({ clientSecret: 'nope' }).connect(), { code: 'INVALID_CLIENT' });
  assert.throws(() => drive({ refreshToken: '' }), { code: 'NO_CREDENTIALS' });
  assert.throws(() => drive({ clientId: '' }), { code: 'NO_CLIENT' });
  state.scopeError = true;
  await assert.rejects(drive().connect(), { code: 'INSUFFICIENT_SCOPE' });
  state.scopeError = false;
  await assert.rejects(drive({ folder: 'Nowhere' }).listModels(), { code: 'NOT_FOUND', message: /Nowhere/ });
});
