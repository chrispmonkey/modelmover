// Hugging Face adapter against a fake Hub: whoami, repo info and creation, the paged recursive tree,
// /resolve/ downloads, preupload, the LFS batch API (basic and multipart), and ndjson commits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HuggingFaceProvider, nextLink } from '../src/providers/huggingface.js';
import { canonicalModel } from '../src/providers/metadata.js';

const TOKEN = 'hf_testtoken123';
const sha = (b) => createHash('sha256').update(b).digest('hex');

let server;
let base;
let dir;
let state;

function reset() {
  state = {
    repos: new Map([['datasets/ann/models', { private: false }]]),
    files: new Map(), // `${type}s/${repo}|${path}` → Buffer
    lfs: new Map(), // oid → Buffer
    created: [],
    commits: [],
    preuploads: [],
    batches: [],
    parts: new Map(), // oid → [buffers]
    completions: [],
    verifies: [],
    putAuth: [],
    treePages: 0,
    chunkSize: 0, // > 0: multipart for LFS objects larger than it
  };
  const put = (path, content) => state.files.set(`datasets/ann/models|${path}`, Buffer.from(content));
  put('.gitattributes', '*.glb filter=lfs');
  put('Robot/model.json', JSON.stringify({ schema: 'sketchfab-to-lepoly/model@1', name: 'Robot Mk II', tags: ['metal'], main: 'robot.glb', thumbnail: 'thumbnail.png', collections: ['Toys'] }));
  put('Robot/robot.glb', 'glTF-robot');
  put('Robot/textures/skin.png', 'png');
  put('Robot/thumbnail.png', 'thumb');
  put('loose/Chair_Wood.obj', 'o chair');
  put('loose/Chair_Wood.obj.json', JSON.stringify({ title: 'Wooden chair', tags: 'wood, seat' }));
  put('notes.txt', 'not a model');
}

const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'x2x-hf-'));
  reset();
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(v)); };
    const p = decodeURIComponent(url.pathname);
    // Signed storage URLs: no Hub token expected.
    if (p.startsWith('/s3/')) {
      state.putAuth.push(req.headers.authorization ?? null);
      const [, , oid, part] = p.split('/');
      if (part === 'whole') state.lfs.set(oid, body);
      else { const list = state.parts.get(oid) ?? []; list[Number(part) - 1] = body; state.parts.set(oid, list); }
      res.writeHead(200, { etag: `"etag-${oid.slice(0, 6)}-${part}"` });
      return res.end();
    }
    if (p.startsWith('/cdn/')) { // where /resolve/ redirects
      return res.end(state.lfs.get(p.slice(5)) ?? '');
    }
    if (p.startsWith('/lfs-complete/')) {
      const { oid, parts } = JSON.parse(body.toString());
      state.completions.push({ oid, parts, auth: req.headers.authorization ?? null });
      state.lfs.set(oid, Buffer.concat(state.parts.get(oid)));
      return json(200, {});
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: 'Invalid credentials in Authorization header' });
    if (p === '/api/whoami-v2') return json(200, { name: 'ann', type: 'user', auth: { accessToken: { role: 'write' } } });
    if (p === '/api/repos/create') {
      const b = JSON.parse(body.toString());
      state.created.push(b);
      const key = `${b.type === 'dataset' ? 'datasets' : 'models'}/${b.organization}/${b.name}`;
      if (state.repos.has(key)) return json(409, { error: 'You already created this dataset repo' });
      state.repos.set(key, { private: b.private });
      state.files.set(`${key}|.gitattributes`, Buffer.from('*.glb filter=lfs'));
      return json(200, { url: `${base}/${key}` });
    }
    let m = /^\/api\/(models|datasets)\/([^/]+\/[^/]+)(?:\/(tree|preupload|commit)\/([^/]+)(?:\/(.*))?)?$/.exec(p);
    if (m) {
      const [, type, repo, op, rev, rest] = m;
      const key = `${type}/${repo}`;
      if (!state.repos.has(key)) return json(404, { error: 'Repository not found' }, { 'x-error-code': 'RepoNotFound' });
      if (!op) return json(200, { id: repo, private: state.repos.get(key).private });
      if (rev !== 'main') return json(404, { error: 'Invalid rev id' }, { 'x-error-code': 'RevisionNotFound' });
      if (op === 'tree') {
        const prefix = rest ? `${rest.replace(/\/$/, '')}/` : '';
        const all = [...state.files.entries()].filter(([k]) => k.startsWith(`${key}|${prefix}`)).map(([k, v]) => {
          const path = k.slice(key.length + 1);
          const isLfs = path.endsWith('.glb');
          return { type: 'file', path, oid: 'x', size: isLfs ? 134 : v.length, ...(isLfs ? { lfs: { oid: sha(v), size: v.length, pointerSize: 134 } } : {}) };
        });
        if (prefix && !all.length) return json(404, { error: 'Entry not found' }, { 'x-error-code': 'EntryNotFound' });
        const page = Number(url.searchParams.get('cursor') ?? 0);
        const items = [{ type: 'directory', path: prefix + 'dir', oid: 'd' }, ...all].slice(page * 3, page * 3 + 3);
        state.treePages++;
        const more = (page + 1) * 3 < all.length + 1;
        const headers = more ? { link: `<${base}${url.pathname}?recursive=true&expand=false&cursor=${page + 1}>; rel="next"` } : {};
        return json(200, items, headers);
      }
      if (op === 'preupload') {
        const { files } = JSON.parse(body.toString());
        state.preuploads.push(files);
        return json(200, { files: files.map((f) => ({ path: f.path, uploadMode: /\.(glb|png)$/.test(f.path) ? 'lfs' : 'regular', shouldIgnore: false })) });
      }
      if (op === 'commit') {
        assert.equal(req.headers['content-type'], 'application/x-ndjson');
        const lines = body.toString().trim().split('\n').map((l) => JSON.parse(l));
        state.commits.push(lines);
        for (const { key: k, value } of lines.slice(1)) {
          if (k === 'file') state.files.set(`${key}|${value.path}`, Buffer.from(value.content, 'base64'));
          else if (k === 'lfsFile') {
            if (!state.lfs.has(value.oid)) return json(400, { error: `LFS object ${value.oid} not uploaded` });
            state.files.set(`${key}|${value.path}`, state.lfs.get(value.oid));
          } else if (k === 'deletedFile') state.files.delete(`${key}|${value.path}`);
        }
        return json(200, { commitOid: 'c0ffee', commitUrl: `${base}/${key}/commit/c0ffee` });
      }
    }
    m = /^\/(datasets\/)?([^/]+\/[^/]+)\.git\/info\/lfs\/objects\/batch$/.exec(p);
    if (m) {
      assert.equal(req.headers.accept, 'application/vnd.git-lfs+json');
      const b = JSON.parse(body.toString());
      state.batches.push(b);
      return json(200, {
        transfer: 'basic',
        objects: b.objects.map((o) => {
          if (state.lfs.has(o.oid)) return { oid: o.oid, size: o.size };
          const verify = { href: `${base}/api/lfs-verify/${o.oid}` };
          if (state.chunkSize && o.size > state.chunkSize) {
            const n = Math.ceil(o.size / state.chunkSize);
            const header = { chunk_size: String(state.chunkSize) };
            for (let i = 1; i <= n; i++) header[String(i)] = `${base}/s3/${o.oid}/${i}`;
            return { oid: o.oid, size: o.size, actions: { upload: { href: `${base}/lfs-complete/${o.oid}`, header }, verify } };
          }
          return { oid: o.oid, size: o.size, actions: { upload: { href: `${base}/s3/${o.oid}/whole` }, verify } };
        }),
      });
    }
    if (p.startsWith('/api/lfs-verify/')) { state.verifies.push(JSON.parse(body.toString())); return json(200, {}); }
    m = /^\/(datasets\/)?([^/]+\/[^/]+)\/resolve\/([^/]+)\/(.+)$/.exec(p);
    if (m) {
      const key = `${m[1] ? 'datasets' : 'models'}/${m[2]}`;
      const file = state.files.get(`${key}|${m[4]}`);
      if (!file) return json(404, { error: 'Entry not found' }, { 'x-error-code': 'EntryNotFound' });
      if (m[4].endsWith('.glb')) { // large files redirect to the CDN
        state.lfs.set(sha(file), file);
        res.writeHead(302, { location: `${base}/cdn/${sha(file)}` });
        return res.end();
      }
      return res.end(file);
    }
    json(404, { error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const hf = (extra = {}) => new HuggingFaceProvider({ token: TOKEN, repo: 'ann/models', base, ...extra });

test('nextLink reads rel="next" from a Link header', () => {
  assert.equal(nextLink('<https://huggingface.co/api/x?cursor=abc>; rel="next"'), 'https://huggingface.co/api/x?cursor=abc');
  assert.equal(nextLink('<https://a>; rel="prev"'), null);
  assert.equal(nextLink(null), null);
});

test('Hugging Face source: paged tree, model folders with model.json, loose model files with a sidecar', async () => {
  reset();
  const h = hf();
  const account = await h.connect();
  assert.deepEqual({ name: account.name, exists: account.exists, repoType: account.repoType }, { name: 'ann', exists: true, repoType: 'dataset' });
  const models = await h.listModels();
  assert.ok(state.treePages > 1, 'every page of the tree is read');
  assert.deepEqual(models.map((m) => m.sourceId).sort(), ['Robot', 'loose/Chair_Wood.obj']);
  const robot = models.find((m) => m.sourceId === 'Robot');
  assert.equal(robot.name, 'Robot Mk II');
  assert.deepEqual(robot.collections, ['Toys']);
  assert.equal(robot.thumbnail, 'hf-file:Robot/thumbnail.png');
  assert.equal(robot.sizeBytes, 'glTF-robot'.length + 3, 'LFS files count their real size, not the pointer');
  const chair = models.find((m) => m.sourceId === 'loose/Chair_Wood.obj');
  assert.equal(chair.name, 'Wooden chair');
  assert.deepEqual(chair.tags, ['wood', 'seat']);
  assert.deepEqual((await h.collections()).map((c) => [c.name, c.modelIds]), [['Toys', ['Robot']]]);
});

test('Hugging Face download: /resolve/ with the token, following the CDN redirect, folders kept', async () => {
  reset();
  const h = hf();
  await h.connect();
  const robot = (await h.listModels()).find((m) => m.sourceId === 'Robot');
  const pkg = await h.download(robot, { dir: join(dir, 'robot') });
  assert.equal(pkg.main, 'robot.glb');
  assert.deepEqual(pkg.files.map((f) => f.name).sort(), ['robot.glb', 'textures/skin.png']);
  assert.equal((await readFile(join(dir, 'robot', 'robot.glb'))).toString(), 'glTF-robot');
  assert.equal((await readFile(join(dir, 'robot', 'textures', 'skin.png'))).toString(), 'png');
  assert.ok(pkg.thumbnail, 'the thumbnail comes too');
});

test('Hugging Face destination: makes a private repo, preupload, LFS basic PUT + verify, one ndjson commit with model.json last', async () => {
  reset();
  const h = hf({ repo: 'ann/new-models', prefix: '/3d/' });
  const account = await h.connect();
  assert.equal(account.exists, false);
  const glb = join(dir, 'boat.glb');
  const mtl = join(dir, 'boat.mtl');
  await writeFile(glb, Buffer.alloc(700, 7));
  await writeFile(mtl, 'newmtl wood');
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea'], url: 'https://sketchfab.com/3d-models/m1' });
  const ticks = [];
  const result = await h.upload({ files: [{ path: glb, name: 'boat.glb', sizeBytes: 700 }, { path: mtl, name: 'boat.mtl', sizeBytes: 11 }], main: 'boat.glb' }, model, { onProgress: (d, t) => ticks.push([d, t]) });
  assert.equal(result.id, 'Boat');
  assert.equal(result.commit, 'c0ffee');
  assert.deepEqual(state.created, [{ name: 'new-models', organization: 'ann', private: true, type: 'dataset' }]);
  assert.deepEqual(state.preuploads[0].map((f) => [f.path, f.size, Buffer.from(f.sample, 'base64').length]), [['3d/Boat/boat.glb', 700, 512], ['3d/Boat/boat.mtl', 11, 11]]);
  assert.deepEqual(state.batches[0], { operation: 'upload', transfers: ['basic', 'multipart'], objects: [{ oid: sha(Buffer.alloc(700, 7)), size: 700 }], hash_algo: 'sha256', ref: { name: 'main' } });
  assert.deepEqual(state.putAuth, [null], 'the signed storage URL gets no token');
  assert.deepEqual(state.verifies, [{ oid: sha(Buffer.alloc(700, 7)), size: 700 }]);
  const lines = state.commits[0];
  assert.equal(lines[0].key, 'header');
  assert.deepEqual(lines.slice(1).map((l) => [l.key, l.value.path]), [['lfsFile', '3d/Boat/boat.glb'], ['file', '3d/Boat/boat.mtl'], ['file', '3d/Boat/model.json']]);
  const json = JSON.parse(Buffer.from(lines.at(-1).value.content, 'base64'));
  assert.equal(json.main, 'boat.glb');
  assert.equal(json.source.id, 'm1');
  assert.deepEqual(ticks.at(-1), [711, 711]);
  assert.equal(await h.exists('Boat'), true);
});

test('Hugging Face destination: multipart LFS, an object the Hub already has is skipped, stale files deleted', async () => {
  reset();
  state.chunkSize = 400;
  const h = hf();
  await h.connect();
  const big = join(dir, 'big.glb');
  const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  await writeFile(big, content);
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'r1', name: 'Robot' });
  // The existing Robot folder belongs to no source: a hashed folder is used.
  const first = await h.upload({ files: [{ path: big, name: 'big.glb', sizeBytes: 1000 }], main: 'big.glb' }, model, {});
  assert.match(first.id, /^Robot-[0-9a-f]{8}$/);
  assert.equal(state.completions.length, 1);
  assert.deepEqual(state.completions[0].parts.map((p) => p.partNumber), [1, 2, 3]);
  assert.equal(state.completions[0].parts[0].etag, `"etag-${sha(content).slice(0, 6)}-1"`);
  assert.deepEqual(state.files.get(`datasets/ann/models|${first.id}/big.glb`), content);

  // Again, with another file: the GLB isn't sent twice, and the old file goes.
  const small = join(dir, 'small.stl');
  await writeFile(small, 'solid x');
  await h.upload({ files: [{ path: big, name: 'big.glb', sizeBytes: 1000 }, { path: small, name: 'small.stl', sizeBytes: 7 }], main: 'small.stl' }, model, {});
  await h.upload({ files: [{ path: small, name: 'small.stl', sizeBytes: 7 }], main: 'small.stl' }, model, {});
  assert.equal(state.completions.length, 1, 'no second multipart upload');
  const last = state.commits.at(-1);
  assert.ok(last.some((l) => l.key === 'deletedFile' && l.value.path === `${first.id}/big.glb`));

  await h.removeModel(first.id);
  assert.equal([...state.files.keys()].filter((k) => k.includes(first.id)).length, 0);
});

test('Hugging Face: a wrong token, a missing repo as a source, and a bad repo id say which', async () => {
  reset();
  await assert.rejects(hf({ token: 'hf_wrong' }).connect(), { code: 'INVALID_TOKEN' });
  await assert.rejects(hf({ repo: 'not-a-repo' }).connect(), { code: 'BAD_REPO' });
  const missing = hf({ repo: 'ann/nothing' });
  await missing.connect();
  await assert.rejects(missing.listModels(), { code: 'NO_REPO' });
  const model = hf({ repoType: 'model', repo: 'https://huggingface.co/ann/x', base: undefined });
  assert.equal(model.repo, 'ann/x');
  assert.equal(model.gitBase, 'https://huggingface.co/ann/x');
  const ds = hf({ repo: 'https://huggingface.co/datasets/ann/y', base: undefined });
  assert.equal(ds.repoType, 'dataset');
  assert.equal(ds.resolveUrl('a b/c.glb'), 'https://huggingface.co/datasets/ann/y/resolve/main/a%20b/c.glb');
});
