// CGTrader adapter against a fake API: the bearer token, category checks at connect, tag padding,
// the draft (never published), the file and thumbnail uploads, and errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CGTraderProvider, CGTRADER_CAPABILITIES } from '../src/providers/cgtrader.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { parseMultipart } from './fakes.js';

const TOKEN = 'oauth-access-token-123';
const CATEGORIES = [
  { id: 1, slug: 'aircraft', title: 'Aircraft', parent_category_id: null, type: 'cg' },
  { id: 2, slug: 'jet', title: 'Jet', parent_category_id: 1, type: 'cg' },
  { id: 3, slug: 'furniture', title: 'Furniture', parent_category_id: null, type: 'cg' },
  { id: 4, slug: 'chair', title: 'Chair', parent_category_id: 3, type: 'cg' },
];

let server;
let base;
let dir;
const state = { requests: [], created: [], files: [], images: [], failFile: false, failCreate: 0 };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-cgtrader-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    state.requests.push({ method: req.method, path: url.pathname, auth: req.headers.authorization });
    if (req.headers.authorization === 'Bearer suspended') return json(403, { errors: [{ code: 64, message: 'Your account is suspended' }] });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { errors: [{ code: 32, message: 'Could not authenticate you' }] });
    if (url.pathname === '/v1/users/me') return json(200, { username: 'maker', email: 'maker@example.com' });
    if (url.pathname === '/v1/categories') return json(200, { categories: CATEGORIES });
    if (url.pathname === '/v1/models' && req.method === 'POST') {
      if (state.failCreate > 0) { state.failCreate--; return json(502, { error: 'bad gateway' }); }
      const payload = JSON.parse(body.toString());
      if (!Array.isArray(payload.tags) || payload.tags.length < 5) return json(400, { errors: { tags: ['minimum 5'] } });
      state.created.push({ payload, contentType: req.headers['content-type'] });
      return json(200, { success: true, id: 100 + state.created.length });
    }
    let m;
    if ((m = url.pathname.match(/^\/v1\/models\/(\d+)\/files$/)) && req.method === 'POST') {
      if (state.failFile) return json(400, { error: 'File type not supported' });
      const parsed = parseMultipart(body, req.headers['content-type']);
      state.files.push({ id: m[1], name: parsed.files.file?.filename, bytes: parsed.files.file?.content.length });
      return json(200, { success: true, id: 12 });
    }
    if ((m = url.pathname.match(/^\/v1\/models\/(\d+)\/images$/)) && req.method === 'POST') {
      const parsed = parseMultipart(body, req.headers['content-type']);
      state.images.push({ id: m[1], name: parsed.files.image?.filename, type: /Content-Type: (\S+)/.exec(body.toString('latin1'))?.[1] });
      return json(200, { success: true, id: 13 });
    }
    if ((m = url.pathname.match(/^\/v1\/models\/(\d+)$/)) && req.method === 'GET') {
      if (Number(m[1]) > 100 + state.created.length) return json(404, { errors: [{ code: 34, message: 'Sorry, that page does not exist' }] });
      return json(200, { id: Number(m[1]), status: 'draft', url: `https://www.cgtrader.com/3d-models/x/${m[1]}` });
    }
    json(404, { errors: [{ code: 34, message: 'Sorry, that page does not exist' }] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const cg = (extra = {}) => new CGTraderProvider({ token: TOKEN, category: 'furniture', subcategory: 'chair', base, ...extra });

test('CGTrader is a destination only', () => {
  assert.equal(CGTRADER_CAPABILITIES.source, false);
  assert.equal(CGTRADER_CAPABILITIES.destination, true);
  assert.equal(typeof cg().listModels, 'undefined');
});

test('CGTrader connect: bearer token, the account, the category and subcategory checked', async () => {
  const c = cg();
  const account = await c.connect();
  assert.equal(account.username, 'maker');
  assert.equal(c.scope, 'maker');
  assert.ok(state.requests.every((r) => r.auth === `Bearer ${TOKEN}`));

  await assert.rejects(cg({ category: '' }).connect(), { code: 'NO_CATEGORY', message: /aircraft, furniture/ });
  await assert.rejects(cg({ category: 'boats' }).connect(), { code: 'UNKNOWN_CATEGORY' });
  await assert.rejects(cg({ subcategory: 'jet' }).connect(), { code: 'UNKNOWN_SUBCATEGORY', message: /One of: chair/ });
  await assert.rejects(cg({ subcategory: '' }).connect(), { code: 'NO_SUBCATEGORY' });
  await assert.rejects(cg({ license: 'cc-by' }).connect(), { code: 'BAD_LICENSE' });
  await assert.rejects(cg({ price: -1 }).connect(), { code: 'BAD_PRICE' });
});

test('CGTrader errors: a wrong token and a suspended account say so', async () => {
  await assert.rejects(cg({ token: 'wrong' }).connect(), { code: 'UNAUTHORIZED', status: 401 });
  await assert.rejects(cg({ token: 'suspended' }).connect(), { code: 'ACCOUNT_SUSPENDED' });
});

test('CGTrader mapFields: tags padded to five, with a warning; license and draft', async () => {
  const c = cg();
  await c.connect();
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Oak Rocking Chair', description: 'Solid oak', tags: ['wood'], categories: ['Furniture & Home'], license: 'by', url: 'https://sketchfab.com/3d-models/m1' });
  const { payload, warnings, fields } = c.mapFields(model);
  assert.deepEqual(payload.tags, ['wood', 'furniture & home', 'oak', 'rocking', 'chair']);
  assert.equal(payload.category, 'furniture');
  assert.equal(payload.subcategory, 'chair');
  assert.equal(payload.license, 'royalty_free');
  assert.equal(payload.price, 0);
  assert.equal(payload.status, undefined, 'never a status');
  assert.match(payload.description, /^Solid oak\n\n\*Imported from \[Sketchfab\].*License: CC Attribution/);
  const padded = warnings.find((w) => w.code === 'TAGS_PADDED');
  assert.ok(padded);
  assert.match(padded.text, /"furniture & home", "oak", "rocking", "chair"/);
  assert.ok(warnings.some((w) => w.code === 'LICENSE_REPLACED'));
  assert.equal(fields.find((f) => f.field === 'visibility').to, 'draft');

  const bare = c.mapFields(canonicalModel({ sourceProvider: 'local', sourceId: 'x', name: 'X' }));
  assert.equal(bare.payload.tags.length, 5, 'generic words fill the rest');
  assert.deepEqual(bare.payload.tags.slice(0, 2), ['chair', 'furniture']);

  const plenty = c.mapFields(canonicalModel({ sourceProvider: 'local', sourceId: 'y', name: 'Y', tags: ['a', 'b', 'c', 'd', 'e', 'f'] }));
  assert.deepEqual(plenty.payload.tags, ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.ok(!plenty.warnings.some((w) => w.code === 'TAGS_PADDED'));

  const custom = cg({ license: 'custom', price: '4.5' });
  const mapped = custom.mapFields(model);
  assert.equal(mapped.payload.custom_license, 'CC Attribution (https://creativecommons.org/licenses/by/4.0/)');
  assert.equal(mapped.payload.price, 4.5);
});

test('CGTrader upload: a JSON draft, then the file and the thumbnail; never published', async () => {
  const c = cg();
  await c.connect();
  const file = join(dir, 'chair.glb');
  const thumb = join(dir, 'thumbnail.png');
  await writeFile(file, Buffer.alloc(777, 7));
  await writeFile(thumb, Buffer.from('png'));
  const model = canonicalModel({ sourceProvider: 'lepoly', sourceId: 'a1', name: 'Chair', tags: ['wood', 'oak', 'seat', 'home', 'interior'] });
  let progress = 0;
  const result = await c.upload({ files: [{ path: file, name: 'chair.glb', sizeBytes: 777 }], main: 'chair.glb', thumbnail: thumb }, model, { workDir: dir, onProgress: (done) => (progress = done) });
  const id = String(100 + state.created.length);
  assert.deepEqual(result, { id, url: `https://www.cgtrader.com/3d-models/x/${id}`, pending: false, sizeBytes: 777, fileName: 'chair.glb' });
  assert.equal(progress, 777);
  const created = state.created.at(-1);
  assert.match(created.contentType, /^application\/json/);
  assert.equal(created.payload.title, 'Chair');
  assert.deepEqual(state.files.at(-1), { id, name: 'chair.glb', bytes: 777 });
  assert.deepEqual(state.images.at(-1), { id, name: 'thumbnail.png', type: 'image/png' });
  assert.ok(!state.requests.some((r) => r.method === 'PUT'), 'nothing is ever published');
});

test('CGTrader upload: the draft is made once; a refused file names the draft left behind', async () => {
  const c = cg();
  await c.connect();
  const file = join(dir, 'lamp.obj');
  await writeFile(file, 'o lamp');
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'l', name: 'Lamp' });
  const pkg = { files: [{ path: file, name: 'lamp.obj', sizeBytes: 6 }], main: 'lamp.obj', thumbnail: null };

  const posts = () => state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/models').length;
  const before = posts();
  state.failCreate = 1;
  await assert.rejects(c.upload(pkg, model, { workDir: dir }), { status: 502 });
  assert.equal(posts() - before, 1, 'no retry that could make a second draft');

  state.failFile = true;
  await assert.rejects(c.upload(pkg, model, { workDir: dir }), (error) => {
    assert.match(error.message, /made draft \d+ but did not take its file: File type not supported/);
    assert.ok(error.details.draftId);
    return true;
  });
  state.failFile = false;
  assert.equal(state.images.filter((i) => i.id === String(100 + state.created.length)).length, 0, 'no thumbnail to send');
});

test('CGTrader: several files go as one zip; a custom license with no text is refused', async () => {
  const c = cg();
  await c.connect();
  const a = join(dir, 'm.gltf');
  const b = join(dir, 'm.bin');
  await writeFile(a, '{}');
  await writeFile(b, 'bin');
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'm', name: 'Multi' });
  const result = await c.upload({ files: [{ path: a, name: 'm.gltf', sizeBytes: 2 }, { path: b, name: 'm.bin', sizeBytes: 3 }], main: 'm.gltf' }, model, { workDir: dir });
  assert.equal(result.fileName, 'm.zip');

  const custom = cg({ license: 'custom' });
  await custom.connect();
  await assert.rejects(custom.upload({ files: [{ path: a, name: 'm.gltf', sizeBytes: 2 }], main: 'm.gltf' }, model, { workDir: dir }), { code: 'NO_CUSTOM_LICENSE' });

  assert.equal(await c.exists(result.id), true);
  assert.equal(await c.exists('999'), false);
});
