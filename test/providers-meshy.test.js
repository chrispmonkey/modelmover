// Meshy adapter against a fake API v2 server: list over pages, filters, fresh links, formats, errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeshyProvider } from '../src/providers/meshy.js';

const KEY = 'msy_test_key_1234567890';
const GLB = Buffer.from('glTF-fake-binary-model');
const NOW = Date.parse('2026-12-18T12:00:00Z');

let server;
let base;
let dir;
const seen = { pages: [], gets: 0 };

const task = (id, type, extra = {}) => ({
  id,
  type,
  status: 'SUCCEEDED',
  progress: 100,
  created_at: NOW - 3600_000,
  finished_at: NOW - 3500_000,
  expires_at: NOW + 2 * 86_400_000,
  input: { prompt: `a ${id}` },
  output: { model_urls: { glb: `${base}/files/${id}.glb?sig=1`, fbx: `${base}/files/${id}.fbx?sig=1` }, thumbnail_url: `${base}/files/${id}.png`, texture_urls: [] },
  ...extra,
});

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-meshy-'));
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const p = url.pathname;
    if (p.startsWith('/files/')) return res.end(p.endsWith('.png') ? Buffer.from('png') : p.includes('.mtl') ? Buffer.from('newmtl a') : GLB);
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { message: 'Invalid API key' });
    if (p === '/openapi/v2/tasks') {
      if (url.searchParams.get('page_size') === '1') return json(200, { data: [], has_more: false });
      const page = Number(url.searchParams.get('page_num'));
      seen.pages.push({ page, size: url.searchParams.get('page_size'), sort: url.searchParams.get('sort_by') });
      if (page === 1) {
        return json(200, {
          has_more: true,
          data: [
            task('chair', 'text-to-3d-refine', { input: { prompt: 'a wooden chair with a long, carved back and tall legs, painted in a soft forest green', preview_task_id: 'chairprev', ai_model: 'meshy-6' } }),
            task('chairprev', 'text-to-3d-preview'),
            task('img', 'text-to-image', { output: { image_urls: ['x'] } }),
            task('busy', 'image-to-3d', { status: 'IN_PROGRESS', output: null }),
          ],
        });
      }
      return json(200, {
        has_more: false,
        data: [
          task('rock', 'image-to-3d', { input: { image_url: 'https://x/rock.png' } }),
          task('old', 'remesh', { expires_at: NOW - 1 }),
          task('bad', 'multi-image-to-3d', { status: 'FAILED', output: null }),
          task('ent', 'retexture', { expires_at: null, input: { text_style_prompt: 'gold' }, output: { model_urls: { obj: `${base}/files/ent.obj?sig=1`, mtl: `${base}/files/ent.mtl?sig=1` }, texture_urls: [{ base_color: `${base}/files/ent_base.png?sig=1`, normal: null }] } }),
        ],
      });
    }
    const m = p.match(/^\/openapi\/v2\/tasks\/(\w+)$/);
    if (m) {
      seen.gets++;
      if (m[1] === 'gone') return json(404, { type: 'not_found', code: 'task_not_found', message: 'Task not found', doc_url: null });
      if (m[1] === 'ent') return json(200, task('ent', 'retexture', { output: { model_urls: { obj: `${base}/files/ent.obj?sig=2`, mtl: `${base}/files/ent.mtl?sig=2` }, texture_urls: [{ base_color: `${base}/files/ent_base.png?sig=2`, normal: null }] } }));
      return json(200, task(m[1], 'text-to-3d-refine'));
    }
    json(404, { type: 'not_found', code: 'route_not_found', message: 'NoMatchingRoute' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const meshy = (extra = {}) => new MeshyProvider({ apiKey: KEY, base: `${base}/openapi`, now: () => NOW, ...extra });

test('Meshy source: finished model tasks over pages; no images, unfinished, failed or expired; refined previews left out', async () => {
  const m = meshy();
  assert.deepEqual(await m.connect(), { id: null, name: 'Meshy account' });
  const models = await m.listModels();
  assert.deepEqual(models.map((x) => x.sourceId), ['chair', 'rock', 'ent']);
  assert.deepEqual(seen.pages, [{ page: 1, size: '100', sort: '-created_at' }, { page: 2, size: '100', sort: '-created_at' }]);
  const [chair, rock, ent] = models;
  assert.equal(chair.name, 'a wooden chair with a long, carved back and tall legs,…', 'the prompt, cut at a word');
  assert.match(chair.description, /^Prompt: a wooden chair .* forest green\nMade with Meshy \(Text to 3D, meshy-6\)\.$/);
  assert.deepEqual(Object.keys(chair.formats), ['glb', 'fbx']);
  assert.equal(chair.createdAt, new Date(NOW - 3600_000).toISOString());
  assert.equal(chair.extra.type, 'text-to-3d-refine');
  assert.equal(rock.name, 'Image to 3D rock', 'no prompt: the kind and id');
  assert.equal(ent.name, 'gold', 'Retexture’s style prompt');
  assert.match(ent.description, /^Texture prompt: gold\n/);
  assert.equal(ent.extra.expiresAt, null, 'Enterprise tasks never expire');
  assert.equal(m.capabilities.destination, false);

  const withPreviews = await meshy({ includePreviews: true }).listModels();
  assert.ok(withPreviews.some((x) => x.sourceId === 'chairprev'));
});

test('Meshy download: fresh links from the task; GLB by default, another format the destination takes, OBJ with its side files', async () => {
  const m = meshy();
  const [chair, , ent] = await m.listModels();
  const before = seen.gets;
  const a = await m.download(chair, { dir: join(dir, 'chair') });
  assert.equal(seen.gets, before + 1, 'the task is read again for fresh signed links');
  assert.equal(a.format, 'glb');
  assert.match(a.main, /\.glb$/);
  assert.deepEqual(await readFile(a.files[0].path), GLB);
  assert.ok(a.thumbnail);

  const b = await m.download(chair, { dir: join(dir, 'chair2'), format: 'usdz', accept: ['.fbx'] });
  assert.equal(b.format, 'fbx');
  assert.match(b.note, /sent fbx instead/);

  const c = await m.download(ent, { dir: join(dir, 'ent') });
  assert.equal(c.format, 'obj');
  assert.deepEqual(c.files.map((f) => f.name), ['gold.obj', 'ent.mtl', 'ent_base.png']);

  await assert.rejects(m.download(chair, { dir: join(dir, 'x'), accept: ['.blend'] }), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(m.download({ ...chair, sourceId: 'gone' }, { dir: join(dir, 'y') }), { code: 'EXPIRED', status: 404 });
});

test('Meshy: a wrong key says so', async () => {
  await assert.rejects(new MeshyProvider({ apiKey: 'msy_bad', base: `${base}/openapi` }).connect(), { status: 401, message: /did not accept/ });
});
