// MyMiniFactory adapter against a fake API: the signed-in user, their objects (and only theirs),
// paged files, downloads through a redirect to signed storage, a web page refused as a file, and
// the three-step upload (object, raw file bytes, upload status) as a private object.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MyMiniFactoryProvider, mmfLicense, mmfLicenseFlags } from '../src/providers/myminifactory.js';
import { canonicalModel } from '../src/providers/metadata.js';

const TOKEN = '79f4bd9c-5fa0-4415-819a-eabe28163108';
const STL = Buffer.from('solid knight');
const STL2 = Buffer.from('solid base');
const JPG = Buffer.from('jpg-bytes');

let server;
let base;
let dir;
const state = { storageAuth: [], objects: [], bytes: [], images: [], statusChecks: 0, failFirstStatus: false };
const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

const objects = () => [
  { id: 11, name: 'Knight', url: 'https://www.myminifactory.com/object/knight-11', visibility: '2', description: 'A knight.', printing_details: 'No supports.', tags: ['knight', 'mini'], categories: [{ name: 'Miniatures' }], license: 'Creative Commons - Attribution', designer: { username: 'ann' }, published_at: '2025-05-01T09:00:00.0Z', images: [{ is_primary: true, standard: { url: `${base}/img/knight.jpg` } }], files: [{ size: String(STL.length) }, { size: String(STL2.length) }] },
  { id: 12, name: 'Draft dragon', visibility: '0', licenses: [{ type: 'mention', value: true }, { type: 'remix', value: false }, { type: 'commercial-use', value: false }], designer: { username: 'ann' } },
  { id: 13, name: 'Not mine', visibility: '2', designer: { username: 'bob' } },
];
const files = () => ({
  11: [
    { id: 1, filename: 'knight.stl', size: String(STL.length), download_url: `${base}/download/11?downloadfile=knight.stl` },
    { id: 2, filename: 'base.stl', size: String(STL2.length), download_url: `${base}/download/11?downloadfile=base.stl` },
  ],
  12: [{ id: 3, filename: 'dragon.stl', size: '10', download_url: `${base}/download/12?downloadfile=dragon.stl` }],
});

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-mmf-'));
  // A second server stands for signed storage, on another origin.
  const storage = createServer((req, res) => {
    state.storageAuth.push(req.headers.authorization ?? null);
    const name = new URL(req.url, 'http://x').pathname.split('/').pop();
    res.end(name === 'base.stl' ? STL2 : STL);
  });
  await new Promise((r) => storage.listen(0, '127.0.0.1', r));
  const storageBase = `http://localhost:${storage.address().port}`;
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(v)); };
    if (url.pathname === '/img/knight.jpg') return res.end(JPG);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: 'access_denied', error_description: 'OAuth2 authentication required' });
    let m;
    if ((m = /^\/download\/(\d+)$/.exec(url.pathname))) {
      if (m[1] === '12') { res.writeHead(302, { location: '/object/draft-dragon-12' }); return res.end(); }
      res.writeHead(302, { location: `${storageBase}/zips/${url.searchParams.get('downloadfile')}?sig=abc` });
      return res.end();
    }
    if (url.pathname.startsWith('/object/')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!DOCTYPE html><html></html>'); }
    if (url.pathname === '/api/v2/user') return json(200, { username: 'ann', name: 'Ann', profile_url: 'https://www.myminifactory.com/users/ann' });
    if (url.pathname === '/api/v2/users/ann/objects') {
      const page = Number(url.searchParams.get('page'));
      const perPage = Number(url.searchParams.get('per_page'));
      const made = state.objects.map((o) => ({ id: o.id, name: o.name, visibility: '0', designer: { username: 'ann' } }));
      const all = [...objects(), ...made];
      return json(200, { total_count: all.length, items: all.slice((page - 1) * perPage, page * perPage) });
    }
    if ((m = /^\/api\/v2\/objects\/(\d+)\/files$/.exec(url.pathname))) {
      const page = Number(url.searchParams.get('page'));
      const list = files()[m[1]] ?? [];
      return json(200, { total_count: list.length, items: page === 1 ? list : [] });
    }
    if (url.pathname === '/api/v2/object' && req.method === 'POST') {
      const sent = JSON.parse(body.toString());
      const id = 700 + state.objects.length;
      state.objects.push({ id, ...sent });
      return json(200, { id, name: sent.name, object_url: `https://www.myminifactory.com/object/x-${id}`, files: sent.files.map((f, i) => ({ upload_id: `u${id}-${i}`, filename: f.filename })), images: (sent.images ?? []).map((f, i) => ({ upload_id: `i${id}-${i}`, filename: f.filename })) });
    }
    if (url.pathname === '/api/v2/file' && req.method === 'POST') {
      state.bytes.push({ uploadId: url.searchParams.get('upload_id'), disposition: req.headers['content-disposition'], type: req.headers['content-type'], body });
      return json(201, { filename: /filename="([^"]+)"/.exec(req.headers['content-disposition'])[1] });
    }
    if (url.pathname === '/api/v2/image' && req.method === 'POST') { state.images.push({ uploadId: url.searchParams.get('upload_id'), body }); return json(201, { filename: 'x.jpg' }); }
    if ((m = /^\/api\/v2\/objects\/(\d+)\/upload_status$/.exec(url.pathname))) {
      state.statusChecks++;
      const object = state.objects.find((o) => String(o.id) === m[1]);
      const failed = state.failFirstStatus && state.statusChecks === 1;
      return json(200, { id: m[1], files: object.files.map((f, i) => ({ upload_id: `u${m[1]}-${i}`, filename: f.filename, status: failed && i === 0 ? 'failed' : 'done' })) });
    }
    if ((m = /^\/api\/v2\/objects\/(\d+)$/.exec(url.pathname))) {
      const object = [...objects(), ...state.objects].find((o) => String(o.id) === m[1]);
      return object ? json(200, object) : json(404, { error: 'not_found' });
    }
    json(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  server.on('close', () => storage.close());
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const mmf = () => new MyMiniFactoryProvider({ token: TOKEN, base: `${base}/api/v2` });

test('MyMiniFactory source: the user’s own objects only, private included, with their details', async () => {
  const p = mmf();
  assert.deepEqual(await p.connect(), { id: 'ann', name: 'Ann', username: 'ann', url: 'https://www.myminifactory.com/users/ann' });
  const models = await p.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['11', '12'], 'not another designer’s object');
  const [knight, dragon] = models;
  assert.equal(knight.description, 'A knight.\n\n## Printing details\n\nNo supports.');
  assert.deepEqual(knight.tags, ['knight', 'mini']);
  assert.deepEqual(knight.categories, ['Miniatures']);
  assert.equal(knight.license.id, 'CC-BY-4.0');
  assert.equal(knight.sizeBytes, STL.length + STL2.length);
  assert.equal(knight.visibility, 'public');
  assert.equal(dragon.visibility, 'private');
  assert.equal(dragon.license.label, 'MyMiniFactory license: credit required, no remixes, no commercial use');
});

test('MyMiniFactory download: every file through the redirect, no token at storage; a web page is refused', async () => {
  const p = mmf();
  const [knight, dragon] = await p.listModels();
  const pkg = await p.download(knight, { dir: join(dir, 'knight') });
  assert.deepEqual(pkg.files.map((f) => f.name), ['knight.stl', 'base.stl']);
  assert.deepEqual(await readFile(pkg.files[1].path), STL2);
  assert.equal(pkg.main, 'knight.stl');
  assert.ok(pkg.thumbnail);
  assert.deepEqual(state.storageAuth, [null, null], 'the token stays with MyMiniFactory');
  await assert.rejects(p.download(dragon, { dir: join(dir, 'dragon') }), (error) => error.code === 'NO_FILE');
});

test('MyMiniFactory licenses: Creative Commons as permissions, anything else the narrowest', () => {
  const by = mmfLicenseFlags('by-nc');
  assert.equal(by.exact, true);
  assert.deepEqual(Object.fromEntries(by.flags.map((f) => [f.type, f.value])), { mention: true, remix: true, 'commercial-use': false, share: true });
  assert.equal(mmfLicenseFlags('by-sa').exact, false, 'share-alike has no flag');
  assert.deepEqual(Object.fromEntries(mmfLicenseFlags(null).flags.map((f) => [f.type, f.value])), { mention: true, remix: false, 'commercial-use': false, share: false });
  assert.equal(mmfLicense({ license: 'Creative Commons - Attribution' }).id, 'CC-BY-4.0');
});

test('MyMiniFactory destination: a private object, each file as raw bytes, the image, then the upload status', async () => {
  const p = mmf();
  const a = join(dir, 'boat.stl');
  const b = join(dir, 'boat.obj');
  const thumb = join(dir, 'boat.jpg');
  await writeFile(a, Buffer.alloc(120, 1));
  await writeFile(b, Buffer.alloc(30, 2));
  await writeFile(thumb, JPG);
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea', 'a,b'], license: 'by', url: 'https://sketchfab.com/3d-models/m1' });
  state.failFirstStatus = true;
  const progress = [];
  const result = await p.upload({ files: [{ path: a, name: 'boat.stl', sizeBytes: 120 }, { path: b, name: 'boat.obj', sizeBytes: 30 }], main: 'boat.stl', thumbnail: thumb }, model, { workDir: dir, onProgress: (d, t) => progress.push([d, t]) });
  state.failFirstStatus = false;
  assert.deepEqual(result, { id: '700', url: 'https://www.myminifactory.com/object/x-700', pending: false, sizeBytes: 150 });
  const sent = state.objects.at(-1);
  assert.equal(sent.visibility, 0, 'private');
  assert.equal(sent.tags, 'sea, a b');
  assert.equal(sent.source_url, 'https://sketchfab.com/3d-models/m1');
  assert.deepEqual(sent.files, [{ filename: 'boat.stl', size: 120 }, { filename: 'boat.obj', size: 30 }]);
  assert.match(sent.description, /^A boat\n\n\*Imported from \[Sketchfab\]/);
  const uploads = state.bytes.filter((x) => x.uploadId.startsWith('u700'));
  assert.deepEqual(uploads.map((x) => x.uploadId), ['u700-0', 'u700-1', 'u700-0'], 'a file the status calls failed is sent again');
  assert.deepEqual(uploads[0].body, Buffer.alloc(120, 1));
  assert.equal(uploads[0].disposition, 'filename="boat.stl"');
  assert.deepEqual(state.images.map((i) => i.uploadId), ['i700-0']);
  assert.deepEqual(progress.at(-1), [150, 150]);
  assert.equal((await p.findUploaded(model))?.id, '700');
});

test('MyMiniFactory destination: a glTF with textures goes as one zip; a .glb alone is refused', async () => {
  const p = mmf();
  const g = join(dir, 'ship.gltf');
  const t = join(dir, 'wood.png');
  await writeFile(g, '{}');
  await writeFile(t, 'png');
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 's', name: 'Ship' });
  await p.upload({ files: [{ path: g, name: 'ship.gltf', sizeBytes: 2 }, { path: t, name: 'textures/wood.png', sizeBytes: 3 }], main: 'ship.gltf' }, model, { workDir: dir });
  assert.deepEqual(state.objects.at(-1).files.map((f) => f.filename), ['ship.zip']);
  assert.equal(p.mapFields(model).warnings[0].code, 'LICENSE_CHANGED');
  const glb = join(dir, 'ship.glb');
  await writeFile(glb, 'glTF');
  await assert.rejects(p.upload({ files: [{ path: glb, name: 'ship.glb', sizeBytes: 4 }], main: 'ship.glb' }, model, { workDir: dir }), (error) => error.code === 'UNSUPPORTED_FORMAT');
});

test('MyMiniFactory: an expired token is refused at connect', async () => {
  await assert.rejects(new MyMiniFactoryProvider({ token: 'old', base: `${base}/api/v2` }).connect(), (error) => error.status === 401 && /expired/.test(error.message));
});

test('MyMiniFactory destination: a file named outside ASCII still goes up (Content-Disposition is a byte string)', async () => {
  const p = mmf();
  const a = join(dir, 'chair-cjk.stl');
  await writeFile(a, Buffer.alloc(16, 3));
  const model = canonicalModel({ sourceProvider: 'dropbox', sourceId: 'c', name: 'Chair' });
  const result = await p.upload({ files: [{ path: a, name: '椅子.stl', sizeBytes: 16 }], main: '椅子.stl' }, model, { workDir: dir });
  const sent = state.objects.at(-1);
  const upload = state.bytes.find((x) => x.uploadId === `u${result.id}-0`);
  assert.ok(upload, 'the bytes were sent');
  assert.deepEqual(upload.body, Buffer.alloc(16, 3));
  assert.match(sent.files[0].filename, /^[\x20-\x7e]+\.stl$/);
  assert.equal(upload.disposition, `filename="${sent.files[0].filename}"`, 'the same name in the object and the upload');
});

test('MyMiniFactory findUploaded: an older, published object of the same name is not taken for the lost upload', async () => {
  const p = mmf();
  // "Knight" (id 11) was published in 2025, long before this attempt began, and uploads are made private.
  const model = canonicalModel({ sourceProvider: 'thingiverse', sourceId: '42', name: 'Knight' });
  assert.equal(await p.findUploaded(model, { since: new Date().toISOString() }), null);
});

test('MyMiniFactory sendBytes: every byte is sent even when the request reads the body late', async () => {
  const p = mmf();
  const a = join(dir, 'late-reader.stl');
  const bytes = Buffer.alloc(3 * (1 << 20) + 7, 5);
  await writeFile(a, bytes);
  const realFetch = globalThis.fetch;
  let received;
  let counted = 0;
  // A busy machine: fetch starts reading the body only after the file could already have been read through.
  globalThis.fetch = async (url, init) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const chunks = [];
    for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
    received = Buffer.concat(chunks);
    return new Response('{}', { status: 201 });
  };
  try {
    await p.sendBytes('/file', 'u1', { path: a, fileName: 'late-reader.stl', sizeBytes: bytes.length }, { onBytes: (n) => (counted += n) });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(received.length, bytes.length, 'the whole file reached the request');
  assert.ok(received.equals(bytes));
  assert.equal(counted, bytes.length, 'progress counts every byte once');
});
