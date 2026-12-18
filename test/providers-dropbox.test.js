// Dropbox adapter against a fake API: the refresh-token exchange and an expired token, recursive
// listing with a cursor, downloads by id, single uploads and upload sessions, overwrite in place,
// the Dropbox-API-Arg escaping, and the errors connect reports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DropboxProvider, apiArg, dropboxRoot } from '../src/providers/dropbox.js';
import { canonicalModel } from '../src/providers/metadata.js';

const GLB = Buffer.from('glTF-lamp');
const PNG = Buffer.from('png-bytes');

let server;
let base;
let dir;
const state = { tokens: 0, expireFirst: false, uploads: [], sessions: new Map(), headers: [], ids: 0, deleted: [] };
const store = new Map(); // path_lower → { path_display, id, content }

const put = (path, content) => {
  const old = store.get(path.toLowerCase());
  store.set(path.toLowerCase(), { path_display: path, id: old?.id ?? `id:${++state.ids}`, content });
};
const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });
const resolvePath = (p) => (p.startsWith('id:') ? [...store.entries()].find(([, f]) => f.id === p)?.[0] : p.toLowerCase());
const entry = ([lower, f]) => ({ '.tag': 'file', name: f.path_display.split('/').pop(), path_lower: lower, path_display: f.path_display, id: f.id, size: f.content.length, server_modified: '2026-01-01T00:00:00Z' });
const foldersUnder = (root) => {
  const out = new Set();
  for (const [lower] of store) {
    const parts = lower.split('/');
    for (let i = 2; i < parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      if (p.startsWith(`${root}/`)) out.add(p);
    }
  }
  return [...out].map((p) => ({ '.tag': 'folder', name: p.split('/').pop(), path_lower: p, path_display: p, id: `id:folder${p}` }));
};

function seed() {
  store.clear();
  put('/Models/Lamp/model.json', Buffer.from(JSON.stringify({ name: 'Desk Lamp', tags: ['light'], main: 'lamp.glb', thumbnail: 'thumbnail.png' })));
  put('/Models/Lamp/lamp.glb', GLB);
  put('/Models/Lamp/thumbnail.png', PNG);
  put('/Models/Vase.STL', Buffer.from('solid vase'));
  put('/Models/readme.txt', Buffer.from('hi'));
  put('/Other/Elsewhere.glb', GLB);
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-dropbox-'));
  seed();
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    const conflict = (summary, error = {}) => json(409, { error_summary: summary, error });
    if (url.pathname === '/oauth2/token') {
      const form = Object.fromEntries(new URLSearchParams(body.toString()));
      if (form.client_id !== 'appkey' || form.client_secret !== 'appsecret') return json(400, { error: 'invalid_client', error_description: 'Invalid client_id or client_secret' });
      if (form.grant_type !== 'refresh_token' || form.refresh_token !== 'rtok') return json(400, { error: 'invalid_grant', error_description: 'refresh token is malformed' });
      state.tokens++;
      return json(200, { access_token: `sl.${state.tokens}`, token_type: 'bearer', expires_in: 14400 });
    }
    const auth = req.headers.authorization ?? '';
    if (state.expireFirst && auth === 'Bearer sl.1') return json(401, { error_summary: 'expired_access_token/', error: { '.tag': 'expired_access_token' } });
    if (auth === 'Bearer noscope') return json(401, { error_summary: 'missing_scope/', error: { '.tag': 'missing_scope', required_scope: 'files.content.read' } });
    if (!/^Bearer (sl\.\d+|static)$/.test(auth)) return json(401, { error_summary: 'invalid_access_token/', error: { '.tag': 'invalid_access_token' } });
    const argHeader = req.headers['dropbox-api-arg'];
    if (argHeader) state.headers.push(argHeader);
    if (argHeader && /[^\x20-\x7e]/.test(argHeader)) return res.writeHead(400).end('Dropbox-API-Arg must be ASCII');
    const arg = argHeader ? JSON.parse(argHeader) : body.length && body.toString() !== 'null' ? JSON.parse(body.toString()) : null;
    const route = url.pathname.replace(/^\/2\//, '');

    if (route === 'users/get_current_account') return json(200, { account_id: 'dbid:AA1', email: 'ann@example.com', name: { display_name: 'Ann' } });
    if (route === 'files/list_folder' || route === 'files/list_folder/continue') {
      const root = route === 'files/list_folder' ? arg.path.toLowerCase() : JSON.parse(Buffer.from(arg.cursor, 'base64url')).root;
      const start = route === 'files/list_folder' ? 0 : JSON.parse(Buffer.from(arg.cursor, 'base64url')).start;
      const files = [...store.entries()].filter(([lower]) => lower.startsWith(`${root}/`)).map(entry);
      if (root && !files.length) return conflict('path/not_found/..', { '.tag': 'path', path: { '.tag': 'not_found' } });
      const all = [...foldersUnder(root), ...files];
      const page = all.slice(start, start + 3);
      return json(200, { entries: page, cursor: Buffer.from(JSON.stringify({ root, start: start + 3 })).toString('base64url'), has_more: start + 3 < all.length });
    }
    if (route === 'files/get_metadata') {
      const lower = arg.path.toLowerCase();
      if (store.has(lower)) return json(200, entry([lower, store.get(lower)]));
      if ([...store.keys()].some((k) => k.startsWith(`${lower}/`))) return json(200, { '.tag': 'folder', path_lower: lower, path_display: arg.path });
      return conflict('path/not_found/..');
    }
    if (route === 'files/delete_v2') {
      const lower = arg.path.toLowerCase();
      state.deleted.push(lower);
      const hit = [...store.keys()].filter((k) => k === lower || k.startsWith(`${lower}/`));
      if (!hit.length) return conflict('path_lookup/not_found/');
      for (const k of hit) store.delete(k);
      return json(200, { metadata: { '.tag': 'folder', path_lower: lower } });
    }
    if (route === 'files/download') {
      const lower = resolvePath(arg.path);
      if (!lower || !store.has(lower)) return conflict('path/not_found/');
      res.writeHead(200, { 'dropbox-api-result': JSON.stringify(entry([lower, store.get(lower)])) });
      return res.end(store.get(lower).content);
    }
    if (route === 'files/upload') {
      if (body.length > 150 * 1024 * 1024) return res.writeHead(400).end('too big');
      assert.equal(arg.mode, 'overwrite');
      put(arg.path, body);
      state.uploads.push({ path: arg.path, bytes: body.length, session: false });
      return json(200, entry([arg.path.toLowerCase(), store.get(arg.path.toLowerCase())]));
    }
    if (route === 'files/upload_session/start') {
      const id = `s${state.sessions.size + 1}`;
      state.sessions.set(id, [body]);
      return json(200, { session_id: id });
    }
    if (route === 'files/upload_session/append_v2' || route === 'files/upload_session/finish') {
      const parts = state.sessions.get(arg.cursor.session_id);
      const have = Buffer.concat(parts).length;
      if (arg.cursor.offset !== have) return conflict('lookup_failed/incorrect_offset/', { '.tag': 'lookup_failed', lookup_failed: { '.tag': 'incorrect_offset', correct_offset: have } });
      parts.push(body);
      if (route.endsWith('append_v2')) return json(200, null);
      put(arg.commit.path, Buffer.concat(parts));
      state.uploads.push({ path: arg.commit.path, bytes: Buffer.concat(parts).length, session: true, chunks: parts.length });
      return json(200, entry([arg.commit.path.toLowerCase(), store.get(arg.commit.path.toLowerCase())]));
    }
    json(404, { error_summary: 'no route' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const box = (extra = {}) => new DropboxProvider({ refreshToken: 'rtok', appKey: 'appkey', appSecret: 'appsecret', apiBase: base, contentBase: base, ...extra });

test('Dropbox: paths are normalised; the API arg header is pure ASCII', () => {
  assert.equal(dropboxRoot('Models/'), '/Models');
  assert.equal(dropboxRoot('/'), '');
  assert.equal(dropboxRoot('a/../b'), '/a/b');
  assert.equal(apiArg({ path: '/Modèles/☃' }), '{"path":"/Mod\\u00e8les/\\u2603"}');
  assert.deepEqual(JSON.parse(apiArg({ path: '/Modèles' })), { path: '/Modèles' });
});

test('Dropbox source: model folders and loose model files under the path, paged with a cursor', async () => {
  const d = box({ path: 'Models' });
  const account = await d.connect();
  assert.deepEqual([account.name, account.folder, account.folderMissing], ['ann@example.com', '/Models', false]);
  assert.equal(d.scope, 'dropbox/dbid:AA1/models/');
  const models = await d.listModels();
  assert.deepEqual(models.map((m) => m.sourceId).sort(), ['Lamp', 'Vase.STL'], 'nothing outside the path, no text files');
  const lamp = models.find((m) => m.sourceId === 'Lamp');
  assert.equal(lamp.name, 'Desk Lamp');
  assert.equal(lamp.sizeBytes, GLB.length);
  assert.equal(lamp.url, 'https://www.dropbox.com/home/Models/Lamp');
  assert.equal(models.find((m) => m.sourceId === 'Vase.STL').name, 'Vase');

  const pkg = await d.download(lamp, { dir: join(dir, 'lamp') });
  assert.deepEqual(pkg.files.map((f) => f.name), ['lamp.glb']);
  assert.deepEqual(await readFile(pkg.files[0].path), GLB);
  assert.deepEqual(await readFile(pkg.thumbnail), PNG);
  assert.ok(state.headers.some((h) => /"path":"id:/.test(h)), 'files are fetched by id');
});

test('Dropbox destination: small files in one request, large ones through a session, model.json last, stale files deleted', async () => {
  const d = box({ path: '/Exports', uploadThresholdBytes: 6 * 1024 * 1024, chunkBytes: 4 * 1024 * 1024 });
  await d.connect();
  assert.equal(d.account.folderMissing, true);
  const big = join(dir, 'ship.glb');
  await writeFile(big, Buffer.alloc(9 * 1024 * 1024 + 5, 2));
  const tex = join(dir, 'deck.png');
  await writeFile(tex, PNG);
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 's1', name: 'Ship', url: 'https://sketchfab.com/3d-models/s1' });
  state.uploads = [];
  let progress = 0;
  const result = await d.upload({ files: [{ path: big, name: 'ship.glb', sizeBytes: 9 * 1024 * 1024 + 5 }, { path: tex, name: 'textures/deck.png', sizeBytes: PNG.length }], main: 'ship.glb', thumbnail: tex }, model, { onProgress: (done) => (progress = done) });
  assert.deepEqual([result.id, result.url], ['Ship', 'https://www.dropbox.com/home/Exports/Ship']);
  assert.equal(progress, 9 * 1024 * 1024 + 5 + PNG.length);
  assert.deepEqual(state.uploads.map((u) => [u.path, u.session]), [['/Exports/Ship/ship.glb', true], ['/Exports/Ship/textures/deck.png', false], ['/Exports/Ship/thumbnail.png', false], ['/Exports/Ship/model.json', false]]);
  assert.equal(state.uploads[0].chunks, 3, 'start, one append, finish');
  assert.equal(store.get('/exports/ship/ship.glb').content.length, 9 * 1024 * 1024 + 5);
  assert.equal(JSON.parse(store.get('/exports/ship/model.json').content).source.id, 's1');
  assert.equal(await d.exists('Ship'), true);

  await d.upload({ files: [{ path: tex, name: 'ship.png', sizeBytes: PNG.length }], main: 'ship.png' }, model, {});
  assert.ok(!store.has('/exports/ship/ship.glb') && !store.has('/exports/ship/textures/deck.png'), 'files of the earlier copy are deleted');
  assert.ok(store.has('/exports/ship/ship.png'));

  const other = await d.upload({ files: [{ path: tex, name: 'a.png', sizeBytes: PNG.length }], main: 'a.png' }, canonicalModel({ sourceProvider: 'local', sourceId: 'z', name: 'Ship' }), {});
  assert.match(other.id, /^Ship-[0-9a-f]{8}$/);

  await d.ensureCollections([{ name: 'Fleet', description: 'Boats', destIds: ['Ship'] }]);
  assert.deepEqual(JSON.parse(store.get('/exports/collections.json').content), [{ name: 'Fleet', description: 'Boats', models: ['Ship'] }]);
  await d.removeModel('Ship');
  assert.equal(await d.exists('Ship'), false);
});

test('Dropbox: an expired token is renewed; a bare access token works; errors say what to fix', async () => {
  state.tokens = 0;
  state.expireFirst = true;
  await box().connect();
  assert.equal(state.tokens, 2);
  state.expireFirst = false;
  await box({ refreshToken: '', appKey: '', accessToken: 'static' }).connect();
  await assert.rejects(box({ refreshToken: '', appKey: '', accessToken: 'bogus' }).connect(), { code: 'UNAUTHORIZED' });
  await assert.rejects(box({ refreshToken: '', appKey: '', accessToken: 'noscope' }).connect(), { code: 'MISSING_SCOPE', message: /files\.content\.read/ });
  await assert.rejects(box({ refreshToken: 'bad' }).connect(), { code: 'INVALID_GRANT' });
  await assert.rejects(box({ appSecret: 'wrong' }).connect(), { code: 'INVALID_CLIENT' });
  assert.throws(() => box({ refreshToken: '' }), { code: 'NO_CREDENTIALS' });
  assert.throws(() => box({ appKey: '' }), { code: 'NO_CLIENT' });
  await assert.rejects(box({ path: '/Missing' }).listModels(), { code: 'NOT_FOUND', message: /Missing/ });
});
