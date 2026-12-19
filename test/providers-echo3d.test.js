// echo3D adapter against a fake API: OAuth token, the collection query, stored and converted
// downloads, the multipart upload, metadata writes, and plain-text errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../src/providers/index.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { sideConfig } from '../src/cli.js';
import { parseMultipart } from './fakes.js';

const KEY = 'quiet-hill-1234';
const CLIENT = `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`;
const GLB = Buffer.from('glTF-echo3d');
const OBJ = Buffer.from('o chair');
const MTL = Buffer.from('newmtl wood');
const PNG = Buffer.from('png-bytes');

let server;
let base;
let dir;
const state = { tokens: 0, revokeFirst: false, uploads: [], posts: [], downloads: [], deleted: [], storageAuth: [], slowUpload: false };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

const db = () => ({
  E1: { id: 'E1', target: { type: 'BRICK_TARGET' }, hologram: { id: 'H1', type: 'MODEL_HOLOGRAM', filename: 'Robot.glb', storageID: 'S-robot' }, additionalData: { createdAt: '1767225600000', tags: 'metal,toy', name: 'Robot Mk II', glbHologramStorageID: 'S-robot', fileSize: String(GLB.length), shortURL: 'https://go.echo3d.co/abc' } },
  E2: { id: 'E2', hologram: { id: 'H2', type: 'MODEL_HOLOGRAM', filename: 'Chair.obj', storageID: 'S-obj', materialFilename: 'Chair.mtl', materialStorageID: 'S-mtl', textureFilenames: ['wood.png'], textureStorageIDs: ['S-png'] }, additionalData: { createdAt: '1767225600000' } },
  E3: { id: 'E3', hologram: { id: 'H3', type: 'VIDEO_HOLOGRAM', filename: 'clip.mp4', storageID: 'S-vid' }, additionalData: {} },
});
const FILES = { 'S-robot': GLB, 'S-obj': OBJ, 'S-mtl': MTL, 'S-png': PNG };

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-echo3d-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const text = (status, t, headers = {}) => { res.writeHead(status, { 'content-type': 'text/plain', ...headers }); res.end(t); };
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (url.pathname === '/storage/converted.glb') { state.storageAuth.push(req.headers.authorization ?? null); return res.end(GLB); }
    if (url.pathname === '/oauth/token') {
      if (req.headers.authorization !== CLIENT || body.toString() !== 'grant_type=client_credentials') return json(401, { error: 'invalid_client', error_description: 'Client authentication failed' });
      state.tokens++;
      return json(200, { access_token: `tok${state.tokens}`, token_type: 'Bearer', expires_in: 3600 });
    }
    if (!/^Bearer tok\d+$/.test(req.headers.authorization ?? '')) return json(401, { error: 'invalid_token' });
    if (state.revokeFirst && req.headers.authorization === 'Bearer tok1') {
      res.writeHead(401, { 'www-authenticate': 'Bearer error="invalid_token"', 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid_token' }));
    }
    const form = req.headers['content-type']?.startsWith('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body.toString())) : {};
    const key = url.searchParams.get('key') ?? form.key;
    if (key !== KEY && url.pathname !== '/upload') return text(404, `Key '${key}' not found!`);
    if (url.pathname === '/query') {
      const file = url.searchParams.get('file');
      if (file) return FILES[file] ? res.end(FILES[file]) : text(404, 'File not found');
      const entry = url.searchParams.get('entry');
      const all = db();
      if (state.uploads.length) all.NEW = { id: 'NEW', hologram: { type: 'MODEL_HOLOGRAM', filename: state.uploads.at(-1).filename, storageID: 'S-new' }, additionalData: { createdAt: String(Date.now()) } };
      if (entry) return json(200, { apiKey: KEY, db: all[entry] ? { [entry]: all[entry] } : {} });
      return json(200, { apiKey: KEY, db: all });
    }
    if (url.pathname === '/download') {
      state.downloads.push(form);
      return text(302, '', { location: `${base}/storage/converted.glb` });
    }
    if (url.pathname === '/upload') {
      const parsed = parseMultipart(body, req.headers['content-type']);
      const fields = Object.fromEntries(Object.entries(parsed.fields).map(([k, v]) => [k, v[0]]));
      const file = parsed.files.file;
      if (fields.key !== KEY) return text(404, `Key '${fields.key}' not found!`);
      state.uploads.push({ fields, filename: file.filename, bytes: file.content.length });
      if (state.slowUpload) return text(200, 'Processing did not complete in expected time. Your file was queued sucessfully and added to your collection. Please check back later...');
      return json(200, { id: 'NEW', hologram: { type: 'MODEL_HOLOGRAM', filename: file.filename, storageID: 'S-new' }, additionalData: { shortURL: 'https://go.echo3d.co/new' } });
    }
    if (url.pathname === '/post') { state.posts.push(Object.fromEntries(url.searchParams)); return text(200, `Additional data updated in asset ${url.searchParams.get('entry')}.`); }
    if (url.pathname === '/delete') { state.deleted.push(url.searchParams.get('entry')); return text(200, 'Deleted'); }
    text(404, 'Not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const echo = (extra = {}) => createProvider('echo3d', { apiKey: KEY, clientId: 'client-id', clientSecret: 'client-secret', base, ...extra });

test('echo3D source: one token, the collection’s 3D entries with name, tags, date and size', async () => {
  const e = echo();
  await e.connect();
  const models = await e.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['E1', 'E2'], 'no video entries');
  const [robot, chair] = models;
  assert.equal(robot.name, 'Robot Mk II', 'the name key wins over the file name');
  assert.equal(chair.name, 'Chair', 'else the file name without its extension');
  assert.deepEqual(robot.tags, ['metal', 'toy']);
  assert.equal(robot.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(robot.sizeBytes, GLB.length);
  assert.equal(robot.url, 'https://go.echo3d.co/abc');
  assert.equal(state.tokens, 1, 'the token is reused');
});

test('echo3D download: a stored GLB; a GLB converted through a redirect without credentials; an OBJ with its MTL and textures', async () => {
  const e = echo();
  const [robot, chair] = await e.listModels();
  const a = await e.download(robot, { dir: join(dir, 'robot') });
  assert.equal(a.main, 'Robot-Mk-II.glb');
  assert.deepEqual(await readFile(a.files[0].path), GLB);

  const b = await e.download(chair, { dir: join(dir, 'chair-glb') });
  assert.equal(b.format, 'glb');
  assert.deepEqual(state.downloads.at(-1), { key: KEY, entryId: 'E2', fileFormat: 'glb', convertMissing: 'true' });
  assert.deepEqual(state.storageAuth, [null], 'the bearer token does not follow the redirect to storage');

  const c = await e.download(chair, { dir: join(dir, 'chair-obj'), format: 'original' });
  assert.deepEqual(c.files.map((f) => f.name), ['Chair.obj', 'Chair.mtl', 'wood.png']);
  assert.deepEqual(await readFile(c.files[2].path), PNG);

  const d = await e.download(chair, { dir: join(dir, 'chair-usdz'), format: 'original', accept: ['.usdz', '.glb'] });
  assert.equal(d.format, 'glb', 'an OBJ in several files goes as GLB to a destination that takes no zip');
});

test('echo3D destination: multipart upload, then name, description and tags as metadata', async () => {
  const e = echo();
  const file = join(dir, 'boat.glb');
  await writeFile(file, Buffer.alloc(321, 3));
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea', 'a,b'], license: 'by', url: 'https://sketchfab.com/3d-models/m1' });
  const result = await e.upload({ files: [{ path: file, name: 'boat.glb', sizeBytes: 321 }], main: 'boat.glb' }, model, { workDir: dir });
  assert.deepEqual(result, { id: 'NEW', url: 'https://go.echo3d.co/new', pending: false, sizeBytes: 321, fileName: 'Boat.glb' });
  const up = state.uploads.at(-1);
  assert.deepEqual({ filename: up.filename, bytes: up.bytes, target_type: up.fields.target_type }, { filename: 'Boat.glb', bytes: 321, target_type: '2' });
  const posts = state.posts.filter((p) => p.entry === 'NEW');
  assert.deepEqual(posts.map((p) => p.data), ['name', 'description', 'tags', 'sourceProvider', 'sourceId', 'sourceUrl']);
  assert.match(posts[1].value, /^A boat\n\n\*Imported from \[Sketchfab\]/);
  assert.equal(posts[2].value, 'sea,a b', 'commas inside a tag become spaces');
});

test('echo3D: a slow upload is found by its file name; a revoked token is renewed once', async () => {
  state.slowUpload = true;
  const e = echo();
  const file = join(dir, 'kite.glb');
  await writeFile(file, Buffer.alloc(10, 1));
  const result = await e.upload({ files: [{ path: file, name: 'kite.glb', sizeBytes: 10 }], main: 'kite.glb' }, canonicalModel({ sourceProvider: 'local', sourceId: 'k', name: 'Kite' }), { workDir: dir });
  assert.equal(result.id, 'NEW');
  state.slowUpload = false;

  state.revokeFirst = true;
  state.tokens = 0;
  const fresh = echo();
  await fresh.connect();
  assert.equal(state.tokens, 2, 'invalid_token → a new token, then the call succeeds');
  state.revokeFirst = false;
});

test('echo3D: an upload found on a later run (its answer lost, or still processing) gets its name, description and tags then', async () => {
  const e = echo();
  const file = join(dir, 'drum.glb');
  await writeFile(file, Buffer.alloc(10, 1));
  state.slowUpload = true;
  const since = new Date().toISOString();
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'd1', name: 'Drum', description: 'A drum', tags: ['music'] });
  // The first run: echo3D takes the file (the entry now exists); say its answer never arrived.
  await e.upload({ files: [{ path: file, name: 'drum.glb', sizeBytes: 10 }], main: 'drum.glb' }, model, { workDir: dir }).catch(() => {});
  state.slowUpload = false;
  state.posts.length = 0;
  // The next run looks for it instead of uploading again.
  const found = await echo().findUploaded(model, { since });
  assert.equal(found?.id, 'NEW');
  const posts = state.posts.filter((p) => p.entry === 'NEW');
  assert.deepEqual(posts.map((p) => p.data).slice(0, 3), ['name', 'description', 'tags'], 'the metadata a lost upload never got is set');
  assert.equal(posts[0].value, 'Drum');
  assert.equal(posts[2].value, 'music');
});

test('echo3D: wrong client or key say which; files it can’t take are refused', async () => {
  await assert.rejects(echo({ clientSecret: 'wrong' }).connect(), { code: 'INVALID_CLIENT' });
  await assert.rejects(echo({ apiKey: 'nope' }).connect(), { code: 'UNKNOWN_KEY', message: /no collection/ });
  const file = join(dir, 'a.blend');
  await writeFile(file, 'x');
  await assert.rejects(echo().upload({ files: [{ path: file, name: 'a.blend', sizeBytes: 1 }], main: 'a.blend' }, canonicalModel({ sourceProvider: 'local', sourceId: 'a', name: 'A' }), { workDir: dir }), { code: 'UNSUPPORTED_FORMAT' });
});

test('CLI: echo3D credentials come from the environment', () => {
  assert.deepEqual(sideConfig('destination', 'echo3d', {}, { ECHO3D_API_KEY: 'k', ECHO3D_CLIENT_ID: 'i', ECHO3D_CLIENT_SECRET: 's' }), { apiKey: 'k', clientId: 'i', clientSecret: 's' });
  assert.throws(() => sideConfig('source', 'echo3d', {}, { ECHO3D_API_KEY: 'k' }), /ECHO3D_CLIENT_ID/);
});
