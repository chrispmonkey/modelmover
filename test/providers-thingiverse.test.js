// Thingiverse adapter against a fake API: the signed-in user, their things (and only theirs), files
// from the CDN or through the tracked download redirect, the presigned S3 form upload with its
// finalize, licenses both ways, and cleanup when an upload fails.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThingiverseProvider, licenseCode, thingiverseLicense } from '../src/providers/thingiverse.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { parseMultipart } from './fakes.js';

const TOKEN = 'user-token-123';
const STL = Buffer.from('solid bracket');
const SCAD = Buffer.from('cube(10);');
const JPG = Buffer.from('jpg-bytes');

let server;
let base;
let dir;
const state = { cdnAuth: [], s3: [], finalized: [], created: [], deleted: [], published: [], failStorage: false, nextFile: 900 };
const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))); });

const things = () => [
  { id: 101, name: 'Wall bracket', public_url: 'https://www.thingiverse.com/thing:101', creator: { name: 'ann' }, added: '2025-03-01T10:00:00+00:00', is_published: 1, thumbnail: `${base}/cdn/bracket.jpg` },
  { id: 102, name: 'Secret gear', public_url: 'https://www.thingiverse.com/thing:102', creator: { name: 'ann' }, added: '2025-04-01T10:00:00+00:00', is_published: 0 },
  { id: 103, name: 'Someone else’s', creator: { name: 'bob' }, added: '2025-04-02T10:00:00+00:00', is_published: 1 },
];
const full = () => ({
  101: { description: 'Holds a shelf.', instructions: 'Print at 0.2 mm.', license: 'Creative Commons - Attribution - Non-Commercial - Share Alike', tags: [{ name: 'shelf' }, { name: 'bracket' }], default_image: { url: `${base}/cdn/bracket.jpg` } },
  102: { description: '', instructions: '', license: 'GNU - GPL', tags: [] },
});
const files = () => ({
  101: [
    { id: 11, name: 'bracket.stl', size: STL.length, direct_url: `${base}/cdn/bracket.stl`, download_url: `${base}/files/11/download` },
    { id: 12, name: 'bracket.scad', size: SCAD.length, direct_url: null, download_url: `${base}/files/12/download` },
  ],
  102: [{ id: 13, name: 'gear.stl', size: STL.length, direct_url: `${base}/cdn/bracket.stl`, download_url: `${base}/files/13/download` }],
});
const CDN = { '/cdn/bracket.stl': STL, '/cdn/bracket.scad': SCAD, '/cdn/bracket.jpg': JPG };

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mm-thingiverse-'));
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (CDN[url.pathname]) { state.cdnAuth.push(req.headers.authorization ?? null); return res.end(CDN[url.pathname]); }
    if (url.pathname === '/s3' && req.method === 'POST') {
      if (req.headers.authorization) return json(400, { error: 'S3 takes no bearer token' });
      const parsed = parseMultipart(body, req.headers['content-type']);
      state.s3.push({ fields: Object.fromEntries(Object.entries(parsed.fields).map(([k, v]) => [k, v[0]])), file: parsed.files.file, order: body.indexOf('name="key"') < body.indexOf('name="file"') });
      if (state.failStorage) { res.writeHead(403, { 'content-type': 'application/xml' }); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
      res.writeHead(303, { location: parsed.fields.success_action_redirect[0] });
      return res.end();
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: 'Unauthorized' });
    let m;
    if (url.pathname === '/users/me') return json(200, { id: 7, name: 'ann', public_url: 'https://www.thingiverse.com/ann' });
    if (url.pathname === '/users/ann/things') {
      const page = Number(url.searchParams.get('page'));
      const made = state.created.map((c) => ({ id: c.id, name: c.name, creator: { name: 'ann' }, added: new Date().toISOString(), is_published: 0 }));
      return json(200, page === 1 ? [...made, ...things()] : []);
    }
    if ((m = /^\/files\/(\d+)\/download$/.exec(url.pathname))) {
      const file = Object.values(files()).flat().find((f) => String(f.id) === m[1]);
      res.writeHead(302, { location: `${base}/cdn/${file.name}` });
      return res.end();
    }
    if ((m = /^\/files\/(\d+)\/finalize$/.exec(url.pathname)) && req.method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(body.toString()));
      state.finalized.push({ id: m[1], form });
      return json(200, { id: Number(m[1]), name: form.key.split('/').pop() });
    }
    if (url.pathname === '/things/' && req.method === 'POST') {
      const thing = { id: 500 + state.created.length, ...JSON.parse(body.toString()) };
      state.created.push(thing);
      return json(200, { ...thing, public_url: `https://www.thingiverse.com/thing:${thing.id}` });
    }
    if ((m = /^\/things\/(\d+)\/files$/.exec(url.pathname))) {
      if (req.method === 'POST') {
        const { filename } = JSON.parse(body.toString());
        const id = state.nextFile++;
        return json(200, { action: `${base}/s3`, fields: { AWSAccessKeyId: 'AKIA', bucket: 'tv', key: `uploads/${id}/${filename}`, acl: 'private', policy: 'p', signature: 's', success_action_redirect: `${base}/files/${id}/finalize`, 'Content-Type': 'application/octet-stream' }, pending_upload_id: String(id) });
      }
      return json(200, files()[m[1]] ?? []);
    }
    if ((m = /^\/things\/(\d+)\/categories$/.exec(url.pathname))) return json(200, m[1] === '101' ? [{ name: 'Household' }] : []);
    if ((m = /^\/things\/(\d+)\/publish$/.exec(url.pathname))) { if (state.failPublish) return json(400, { error: 'This thing cannot be published yet.' }); state.published.push(m[1]); return json(200, { id: Number(m[1]) }); }
    if ((m = /^\/things\/(\d+)$/.exec(url.pathname))) {
      if (req.method === 'DELETE') { state.deleted.push(m[1]); return json(200, {}); }
      const thing = things().find((t) => String(t.id) === m[1]) ?? state.created.find((t) => String(t.id) === m[1]);
      return thing ? json(200, { ...thing, ...full()[m[1]] }) : json(404, { error: 'Not Found' });
    }
    json(404, { error: 'Not Found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const tv = (extra = {}) => new ThingiverseProvider({ token: TOKEN, base, ...extra });

test('Thingiverse source: the user’s own things only, unpublished included, with details', async () => {
  const t = tv();
  assert.deepEqual(await t.connect(), { id: 7, name: 'ann', url: 'https://www.thingiverse.com/ann' });
  assert.equal(t.scope, 'ann');
  const models = await t.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['101', '102'], 'not another creator’s thing');
  const [bracket, gear] = models;
  assert.equal(bracket.name, 'Wall bracket');
  assert.equal(bracket.description, 'Holds a shelf.\n\n## Instructions\n\nPrint at 0.2 mm.');
  assert.deepEqual(bracket.tags, ['shelf', 'bracket']);
  assert.deepEqual(bracket.categories, ['Household']);
  assert.equal(bracket.license.id, 'CC-BY-NC-SA-4.0');
  assert.equal(bracket.visibility, 'public');
  assert.equal(bracket.createdAt, '2025-03-01T10:00:00.000Z');
  assert.equal(gear.visibility, 'draft', 'an unpublished thing');
  assert.equal(gear.license.label, 'GNU - GPL');
});

test('Thingiverse download: every file, from the CDN or through the redirect without the token', async () => {
  const t = tv();
  const [bracket, gear] = await t.listModels();
  state.cdnAuth = [];
  const pkg = await t.download(bracket, { dir: join(dir, 'bracket') });
  assert.deepEqual(pkg.files.map((f) => f.name), ['bracket.stl', 'bracket.scad']);
  assert.equal(pkg.main, 'bracket.stl');
  assert.deepEqual(await readFile(pkg.files[1].path), SCAD);
  assert.ok(pkg.thumbnail?.endsWith('thumbnail.jpg'));
  assert.ok(state.cdnAuth.every((a) => a === null), 'no token goes to the CDN');

  const one = await t.download(bracket, { dir: join(dir, 'bracket-one'), accept: ['.stl', '.glb'] });
  assert.deepEqual(one.files.map((f) => f.name), ['bracket.stl'], 'a destination that takes one file gets the model file');
  assert.match(one.note, /Only bracket\.stl of the thing’s 2 files/);

  const g = await t.download(gear, { dir: join(dir, 'gear') });
  assert.deepEqual(await readFile(g.files[0].path), STL);
});

test('Thingiverse licenses: display names in, codes out, the most restrictive when there is no match', () => {
  assert.equal(thingiverseLicense('Creative Commons - Attribution').id, 'CC-BY-4.0');
  assert.equal(thingiverseLicense('Creative Commons - Attribution - No Derivatives').id, 'CC-BY-ND-4.0');
  assert.equal(thingiverseLicense('Creative Commons - Public Domain Dedication').id, 'CC0-1.0');
  assert.deepEqual(licenseCode('by-sa'), { code: 'cc-sa', exact: true });
  assert.deepEqual(licenseCode({ id: 'custom', label: 'GNU - LGPL' }), { code: 'lgpl', exact: true });
  assert.deepEqual(licenseCode('by-nc'), { code: 'cc-nc-nd', exact: false }, 'Thingiverse has no CC BY-NC');
  assert.deepEqual(licenseCode(null), { code: 'cc-nc-nd', exact: false });
});

test('Thingiverse destination: an unpublished thing, each file through the S3 form and finalize, the thumbnail as an image', async () => {
  const t = tv();
  const a = join(dir, 'boat.stl');
  const b = join(dir, 'hull.png');
  const thumb = join(dir, 'thumb.jpg');
  await writeFile(a, Buffer.alloc(200, 1));
  await writeFile(b, Buffer.alloc(50, 2));
  await writeFile(thumb, JPG);
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea'], categories: ['Vehicles'], license: 'by', url: 'https://sketchfab.com/3d-models/m1' });
  const { payload, warnings } = t.mapFields(model);
  assert.deepEqual({ license: payload.license, category: payload.category, tags: payload.tags }, { license: 'cc', category: 'Other', tags: ['sea'] });
  assert.deepEqual(warnings, []);
  assert.doesNotMatch(payload.description, /License:/, 'the license has its own field');
  assert.match(payload.description, /Categories: Vehicles/);

  const progress = [];
  const result = await t.upload({ files: [{ path: a, name: 'boat.stl', sizeBytes: 200 }, { path: b, name: 'textures/hull.png', sizeBytes: 50 }], main: 'boat.stl', thumbnail: thumb }, model, { workDir: dir, onProgress: (d, total) => progress.push([d, total]) });
  assert.deepEqual(result, { id: '500', url: 'https://www.thingiverse.com/thing:500', pending: false, sizeBytes: 250 });
  const made = state.created.at(-1);
  assert.equal(made.name, 'Boat');
  assert.equal('is_published' in made, false);
  assert.deepEqual(state.s3.map((s) => s.file.filename), ['boat.stl', 'hull.png', 'Boat.jpg']);
  assert.ok(state.s3.every((s) => s.order), 'the form fields go before the file');
  assert.deepEqual(state.s3[0].file.content, Buffer.alloc(200, 1));
  assert.deepEqual(state.finalized.map((f) => f.form.key), ['uploads/900/boat.stl', 'uploads/901/hull.png', 'uploads/902/Boat.jpg']);
  assert.deepEqual(progress.at(-1), [250, 250]);
  assert.deepEqual(state.published, [], 'not published unless asked');
  assert.equal((await t.findUploaded(model, { since: new Date().toISOString() }))?.id, '500');
});

test('Thingiverse destination: publish when asked; a refused file removes the half-made thing', async () => {
  const file = join(dir, 'cup.stl');
  await writeFile(file, Buffer.alloc(10, 1));
  const pkg = { files: [{ path: file, name: 'cup.stl', sizeBytes: 10 }], main: 'cup.stl' };
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'c', name: 'Cup' });
  const done = await tv({ publish: true }).upload(pkg, model, { workDir: dir });
  assert.deepEqual(state.published, [done.id]);
  assert.equal(tv().mapFields(model).warnings[0].code, 'LICENSE_CHANGED');

  state.failStorage = true;
  await assert.rejects(tv().upload(pkg, model, { workDir: dir }), (error) => error.code === 'AccessDenied');
  state.failStorage = false;
  assert.deepEqual(state.deleted, [String(state.created.at(-1).id)]);
});

test('Thingiverse: a bad token is refused at connect', async () => {
  await assert.rejects(new ThingiverseProvider({ token: 'nope', base }).connect(), (error) => error.status === 401 && /did not accept/.test(error.message));
});

test('Thingiverse destination: a refused publish removes the thing, so a retry makes no second one', async () => {
  const file = join(dir, 'mug.stl');
  await writeFile(file, Buffer.alloc(10, 1));
  const pkg = { files: [{ path: file, name: 'mug.stl', sizeBytes: 10 }], main: 'mug.stl' };
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'mug', name: 'Mug' });
  state.deleted = [];
  state.failPublish = true;
  await assert.rejects(tv({ publish: true }).upload(pkg, model, { workDir: dir }), (error) => error.status === 400);
  state.failPublish = false;
  // A 400 makes the transfer forget the attempt (no findUploaded), so a thing left behind would be made again.
  assert.deepEqual(state.deleted, [String(state.created.at(-1).id)]);
});
