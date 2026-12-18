// Hyper3D Rodin adapter against a fake API v2 server: usage pages, download lists, body-level errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RodinProvider } from '../src/providers/rodin.js';

const KEY = 'rodin_test_key_1234567890';
const GLB = Buffer.from('glTF-fake-binary-model');
const NOW = Date.parse('2026-12-18T12:00:00Z');
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();

let server;
let base;
let dir;
const seen = { pages: [], downloads: [] };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c).toString())); });
const rec = (uuid, minutes, item = 'api_generation_rodin') => ({ time: ago(minutes), item, amount: 5, task_uuid: uuid, api_key_id: 1, api_key_description: 'Laptop' });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-rodin-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const p = url.pathname;
    const body = await readBody(req);
    if (p.startsWith('/files/')) return res.end(p.endsWith('.glb') || p.endsWith('.obj') ? GLB : Buffer.from('img'));
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { error: 'UNAUTHORIZED', message: 'Invalid token' });
    if (p === '/api/v2/check_balance') {
      const page = url.searchParams.get('usage_page');
      if (!page) return json(200, { balance: 42 });
      seen.pages.push(Number(page));
      if (page === '1') return json(200, { balance: 42, usage: [rec('fresh', 5), rec('aaaa1111', 60), rec('aaaa1111', 61, 'api_addon_highpack'), rec('objtask', 120)] });
      if (page === '2') return json(200, { balance: 42, usage: [rec('nofiles', 600), rec('gone', 700), rec('ancient', 60 * 24 * 10)] });
      return json(200, { balance: 42, usage: [rec('never', 60 * 24 * 20)] });
    }
    if (p === '/api/v2/download' && req.method === 'POST') {
      const { task_uuid } = JSON.parse(body);
      seen.downloads.push(task_uuid);
      const f = (name) => ({ name, url: `${base}/files/${task_uuid}/${name}?sig=${seen.downloads.length}` });
      if (task_uuid === 'aaaa1111' || task_uuid === 'fresh') return json(201, { list: [f('preview.webp'), f('base_basic_pbr.glb')] });
      if (task_uuid === 'objtask') return json(201, { list: [f('model.obj'), f('material.mtl'), f('texture_diffuse.png'), f('model.glb'), f('render.jpg')] });
      if (task_uuid === 'nofiles') return json(201, { error: 'INVALID_REQUEST', message: 'No files' });
      return json(201, { error: 'NO_SUCH_TASK' });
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

const rodin = (extra = {}) => new RodinProvider({ apiKey: KEY, base: `${base}/api/v2`, now: () => NOW, ...extra });

test('Rodin source: recent usage, one entry per task, only tasks with a model file; too-new and too-old left out', async () => {
  const r = rodin();
  assert.deepEqual(await r.connect(), { id: null, name: 'Rodin account', balance: 42 });
  seen.downloads.length = 0;
  const models = await r.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['aaaa1111', 'objtask']);
  assert.deepEqual(seen.pages, [1, 2], 'stops at the first page that reaches past the look back');
  assert.deepEqual(seen.downloads, ['aaaa1111', 'objtask', 'nofiles', 'gone'], 'fresh (5 min) is not tried; ancient is past 8 days');
  const [a, b] = models;
  assert.equal(a.name, 'Rodin 2026-12-18 aaaa1111');
  assert.equal(a.formats.original.extension, '.glb');
  assert.match(a.thumbnail, /preview\.webp/);
  assert.equal(b.formats.original.extension, '.glb', 'GLB is chosen over OBJ when both are there');
  assert.equal(r.capabilities.destination, false);
});

test('Rodin download: fresh links; one GLB; an OBJ with its textures; nothing left refused', async () => {
  const r = rodin();
  const [a] = await r.listModels();
  const pkg = await r.download(a, { dir: join(dir, 'a') });
  assert.equal(pkg.main, 'Rodin-2026-12-18-aaaa1111.glb');
  assert.equal(pkg.files.length, 1);
  assert.deepEqual(await readFile(pkg.files[0].path), GLB);
  assert.match(pkg.thumbnail, /thumbnail\.webp$/);

  // A task that only had an OBJ: the .mtl and texture come along, the render doesn't.
  const objOnly = new RodinProvider({ apiKey: KEY, base: `${base}/api/v2`, now: () => NOW });
  objOnly.files = async () => [{ name: 'model.obj', url: `${base}/files/o/model.obj` }, { name: 'material.mtl', url: `${base}/files/o/material.mtl` }, { name: 'texture_diffuse.png', url: `${base}/files/o/texture_diffuse.png` }, { name: 'render.jpg', url: `${base}/files/o/render.jpg` }];
  const o = await objOnly.download({ ...a, name: 'Obj' }, { dir: join(dir, 'o') });
  assert.deepEqual(o.files.map((f) => f.name), ['Obj.obj', 'material.mtl', 'texture_diffuse.png']);
  assert.match(o.thumbnail, /thumbnail\.jpg$/);

  await assert.rejects(r.download(a, { dir: join(dir, 'x'), accept: ['.fbx'] }), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(r.download({ ...a, sourceId: 'gone' }, { dir: join(dir, 'y') }), { code: 'EXPIRED' });
});

test('Rodin: a wrong key says so', async () => {
  await assert.rejects(new RodinProvider({ apiKey: 'nope', base: `${base}/api/v2` }).connect(), { status: 401, message: /did not accept/ });
});
