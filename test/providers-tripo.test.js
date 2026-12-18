// Tripo adapter against a fake API v3 server: usage history in windows, batch query, fresh links.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TripoProvider } from '../src/providers/tripo.js';

const KEY = 'tsk_test_key_1234567890';
const GLB = Buffer.from('glTF-fake-binary-model');
const NOW = Date.parse('2026-12-18T12:00:00Z');
const DAY = 86_400_000;

let server;
let base;
let dir;
const seen = { windows: [], batches: [] };

const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c).toString())); });

const task = (id, extra = {}) => ({
  task_id: id,
  type: 'text_to_model',
  status: 'success',
  progress: 100,
  output: { model_url: `${base}/files/${id}.glb?sig=1`, rendered_image_url: `${base}/files/${id}.webp?sig=1` },
  files_expired: false,
  files_expire_at: '2026-12-25T00:00:00Z',
  created_at: '2026-12-17T10:00:00Z',
  ...extra,
});
const TASKS = () => ({
  t1: task('t1'),
  t2: task('t2', { type: 'convert_model', output: { model_url: `${base}/files/t2.fbx?sig=1` } }),
  t3: task('t3', { files_expired: true, output: undefined }),
  t4: task('t4', { type: 'animate_prerigcheck', output: { riggable: true } }),
});

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-tripo-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const p = url.pathname;
    const body = await readBody(req);
    if (p.startsWith('/files/')) return res.end(p.endsWith('.webp') ? Buffer.from('webp') : GLB);
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { code: 1002, status: 'error', message: 'Authentication failed', request_id: 'req_1' });
    if (p === '/v3/account/usage/history') {
      const start = Date.parse(url.searchParams.get('start_time'));
      const end = Date.parse(url.searchParams.get('end_time'));
      assert.ok(end - start <= 31 * DAY, 'a window is at most 31 days');
      if (url.searchParams.get('page_size') === '1') return json(200, { code: 0, data: { items: [], has_more: false, next_cursor: null } });
      seen.windows.push({ start, end, cursor: url.searchParams.get('cursor') });
      if (end === NOW && !url.searchParams.get('cursor')) {
        return json(200, { code: 0, data: { items: [{ task_id: 't1', type: 'text_to_model', status: 'success', created_at: '2026-12-17T10:00:00Z' }, { task_id: 't2', type: 'convert_model', status: 'success' }], has_more: true, next_cursor: 'c2' } });
      }
      if (end === NOW) return json(200, { code: 0, data: { items: [{ task_id: 't3', status: 'success' }, { task_id: 't1', status: 'success' }], has_more: false, next_cursor: null } });
      return json(200, { code: 0, data: { items: [{ task_id: 't4', status: 'success' }], has_more: false, next_cursor: null } });
    }
    if (p === '/v3/tasks/list' && req.method === 'POST') {
      const { task_ids } = JSON.parse(body);
      seen.batches.push(task_ids);
      const all = TASKS();
      return json(200, { code: 0, data: { tasks: Object.fromEntries(task_ids.filter((id) => all[id]).map((id) => [id, all[id]])), missed: null } });
    }
    const m = p.match(/^\/v3\/tasks\/(\w+)$/);
    if (m) {
      const t = TASKS()[m[1]];
      if (!t) return json(404, { code: 2001, status: 'error', message: 'Task not found' });
      return json(200, { code: 0, data: m[1] === 't1' ? { ...t, output: { ...t.output, model_url: `${base}/files/t1.glb?sig=fresh` } } : t });
    }
    json(404, { code: 404, status: 'error', message: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const tripo = (extra = {}) => new TripoProvider({ apiKey: KEY, base: `${base}/v3`, now: () => NOW, ...extra });

test('Tripo source: the key’s successful tasks, paged, then batch-queried; expired files and non-model tasks left out', async () => {
  const t = tripo();
  assert.deepEqual(await t.connect(), { id: null, name: 'Tripo API key' });
  seen.windows.length = 0;
  const models = await t.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['t1', 't2']);
  assert.deepEqual(seen.windows.map((w) => [w.end === NOW, (w.end - w.start) / DAY, w.cursor]), [[true, 9, null], [true, 9, 'c2']], 'nine days by default, cursor followed');
  assert.deepEqual(seen.batches.at(-1), ['t1', 't2', 't3'], 'each task once');
  assert.match(models[0].name, /^Tripo text to model 2026-12-17 t1$/);
  assert.equal(models[0].formats.original.extension, '.glb');
  assert.equal(models[1].formats.original.extension, '.fbx');
  assert.equal(models[0].thumbnail, `${base}/files/t1.webp?sig=1`);
  assert.equal(t.capabilities.destination, false);
});

test('Tripo source: a longer look back walks 31-day windows', async () => {
  seen.windows.length = 0;
  const models = await tripo({ days: 40 }).listModels();
  assert.deepEqual(seen.windows.filter((w) => !w.cursor).map((w) => (w.end - w.start) / DAY), [31, 9]);
  assert.deepEqual(models.map((m) => m.sourceId), ['t1', 't2'], 't4 is a rig check with no model');
});

test('Tripo download: a fresh link from the task, the file as made, its render; expired and unsupported refused', async () => {
  const t = tripo();
  const [t1, t2] = await t.listModels();
  const a = await t.download(t1, { dir: join(dir, 't1') });
  assert.equal(a.format, 'original');
  assert.match(a.main, /\.glb$/);
  assert.deepEqual(await readFile(a.files[0].path), GLB);
  assert.match(a.thumbnail, /thumbnail\.webp$/);
  await assert.rejects(t.download(t2, { dir: join(dir, 't2'), accept: ['.glb'] }), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(t.download({ ...t1, sourceId: 't3' }, { dir: join(dir, 't3') }), { code: 'EXPIRED' });
});

test('Tripo: a wrong key says so', async () => {
  await assert.rejects(new TripoProvider({ apiKey: 'nope', base: `${base}/v3` }).connect(), { status: 401, message: /did not accept/ });
});
