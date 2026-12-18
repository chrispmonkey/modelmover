// The 3D viewer's server routes, against fake Sketchfab and Lepoly servers and a fake copy of three:
// model files come only from the export folder (or are streamed from the services), ids are checked,
// and /vendor/three serves three's build and examples/jsm with bare imports rewritten, and nothing else.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { createApp } from '../src/server.js';
import { AUTH, SESSION } from './fakes.js';
// Every request to the app carries the session secret (the fakes ignore the extra header).
const fetch = (url, init = {}) => globalThis.fetch(url, { ...init, headers: { ...AUTH, ...(init.headers ?? {}) } });

import { findThree, rewriteImports, vendorPath } from '../src/viewer.js';

const UID_FULL = 'a'.repeat(32);
const UID_OPT = 'b'.repeat(32);
const UID_REMOTE = 'c'.repeat(32);
const UID_ESCAPE = 'd'.repeat(32);
const UID_LINK = 'e'.repeat(32);

let fake;
let fakeBase;
let app;
let appUrl;
let outDir;
let elsewhere;
let three;
const seen = [];
const REMOTE_BYTES = Buffer.alloc(3000, 3);
const LEPOLY_BYTES = Buffer.alloc(5000, 5);
const PACKED_GLB = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(200_000, 7)]);

/** A zip as Lepoly packs an original: one deflated entry, sizes in a data descriptor after it. */
function zipOf(name, data) {
  const packed = deflateRawSync(data);
  const fileName = Buffer.from(name);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0x0808, 6); // data descriptor, UTF-8 name
  head.writeUInt16LE(8, 8); // deflate
  head.writeUInt16LE(fileName.length, 26);
  const descriptor = Buffer.alloc(16);
  descriptor.writeUInt32LE(0x08074b50, 0);
  descriptor.writeUInt32LE(packed.length, 8);
  descriptor.writeUInt32LE(data.length, 12);
  return Buffer.concat([head, fileName, packed, descriptor, Buffer.from('PK\x01\x02 the central directory')]);
}

before(async () => {
  fake = createServer((req, res) => {
    const url = new URL(req.url, fakeBase);
    const p = url.pathname;
    seen.push(`${req.method} ${p}${url.search}`);
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const bytes = (buffer) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': buffer.length });
      res.end(buffer);
    };
    if (p === '/sf/me') return send(200, { username: 'tester' });
    if (p === '/lp/key') return send(200, { name: 'k', preset: 'manage', scopes: ['asset.create'], space: { name: 'Space', slug: 's' } });
    if (p === `/sf/models/${UID_REMOTE}/download`) return send(200, { glb: { url: `${fakeBase}/files/remote_model.glb?sig=1`, size: REMOTE_BYTES.length } });
    if (p === '/files/remote_model.glb') return bytes(REMOTE_BYTES);
    if (p === '/lp/assets/A1') return send(200, { id: 'A1', currentVersion: { id: 'V1' } });
    if (p === '/lp/assets/A1/versions/V1/download' && url.searchParams.get('file') === 'glb') return send(200, { url: `${fakeBase}/s3/v1.glb`, fileName: 'shoe.glb', sizeBytes: LEPOLY_BYTES.length });
    if (p === '/s3/v1.glb') return bytes(LEPOLY_BYTES);
    if (p.endsWith('/download') && url.searchParams.get('file') === 'glb') return send(409, { error: { code: 'EXPORT_NOT_READY', message: 'No GLB yet.' } });
    if (p === '/lp/assets/A2/versions/V2/download') return send(200, { url: `${fakeBase}/s3/v2-original.glb`, fileName: 'cake.glb', sizeBytes: 4 });
    if (p === '/s3/v2-original.glb') return bytes(Buffer.from('glTF'));
    if (p === '/lp/assets/A3/versions/V3/download') return send(200, { url: `${fakeBase}/s3/v3.fbx`, fileName: 'chair.fbx', sizeBytes: 4 });
    if (p === '/lp/assets/A4/versions/V4/download') return send(200, { url: `${fakeBase}/s3/v4.glb.zip`, fileName: 'chair.glb.zip', sizeBytes: 1 });
    if (p === '/s3/v4.glb.zip') return bytes(zipOf('chair.glb', PACKED_GLB));
    if (p === '/lp/assets/A5/versions/V5/download') return send(200, { url: `${fakeBase}/s3/v5.glb.zip`, fileName: 'odd.glb.zip', sizeBytes: 1 });
    if (p === '/s3/v5.glb.zip') return bytes(zipOf('chair.fbx', Buffer.alloc(100, 1)));
    send(404, { error: { code: 'NOT_FOUND', message: p } });
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  fakeBase = `http://127.0.0.1:${fake.address().port}`;

  outDir = await mkdtemp(join(tmpdir(), 'sf2lp-viewer-'));
  elsewhere = await mkdtemp(join(tmpdir(), 'sf2lp-elsewhere-'));
  const models = join(outDir, 'models');
  await mkdir(join(models, 'Shoe-aaaaaaaa'), { recursive: true });
  await mkdir(join(models, 'Cake-bbbbbbbb'), { recursive: true });
  await mkdir(join(models, 'Link-eeeeeeee'), { recursive: true });
  await writeFile(join(models, 'Shoe-aaaaaaaa', 'shoe.glb'), 'full shoe');
  await writeFile(join(models, 'Cake-bbbbbbbb', 'cake.glb'), 'full cake, held back');
  await writeFile(join(models, 'Cake-bbbbbbbb', 'cake.optimized.glb'), 'small cake');
  await writeFile(join(elsewhere, 'secret.glb'), 'not yours');
  await symlink(join(elsewhere, 'secret.glb'), join(models, 'Link-eeeeeeee', 'link.glb'));
  await writeFile(
    join(outDir, 'manifest.json'),
    JSON.stringify({
      version: 1,
      items: {
        [UID_FULL]: { name: 'Shoe', assetId: 'A1', quality: 'full', localFile: join(models, 'Shoe-aaaaaaaa', 'shoe.glb') },
        [UID_OPT]: {
          name: 'Cake',
          assetId: 'A2',
          quality: 'optimized',
          localFile: join(models, 'Cake-bbbbbbbb', 'cake.optimized.glb'),
          heldBack: { file: join(models, 'Cake-bbbbbbbb', 'cake.glb'), fileName: 'cake.glb', sizeBytes: 20, format: 'glb' },
        },
        // A manifest edited to point outside the export folder.
        [UID_ESCAPE]: { name: 'Escape', localFile: join(elsewhere, 'secret.glb'), heldBack: { file: '../../../../../../etc/hosts' } },
      },
    }),
  );

  // A small copy of three's layout, with a file outside the served folders and a link that leaves them.
  three = await mkdtemp(join(tmpdir(), 'sf2lp-three-'));
  await mkdir(join(three, 'build'), { recursive: true });
  await mkdir(join(three, 'src'), { recursive: true });
  await mkdir(join(three, 'examples', 'jsm', 'controls'), { recursive: true });
  await mkdir(join(three, 'examples', 'jsm', 'libs', 'draco'), { recursive: true });
  await writeFile(join(three, 'package.json'), '{"name":"three"}');
  await writeFile(join(three, 'build', 'three.module.js'), "export * from './three.core.js';\n");
  await writeFile(join(three, 'build', 'three.core.js'), "export const REVISION = 'test';\n");
  await writeFile(join(three, 'src', 'Three.js'), 'export const secret = 1;\n');
  await writeFile(
    join(three, 'examples', 'jsm', 'controls', 'OrbitControls.js'),
    [
      "import { Vector3 } from 'three';",
      'import { Pass } from "three/addons/postprocessing/Pass.js";',
      "import { mergeVertices } from '../utils/BufferGeometryUtils.js';",
      "export { Node } from 'three/webgpu';",
      "const lazy = () => import( 'three' );",
      "const text = 'three is a word, from three';",
    ].join('\n'),
  );
  await writeFile(join(three, 'examples', 'jsm', 'libs', 'draco', 'draco_decoder.wasm'), Buffer.from([0, 97, 115, 109]));
  await writeFile(join(three, 'examples', 'jsm', 'README.md'), '# readme');
  await symlink(join(three, 'src', 'Three.js'), join(three, 'examples', 'jsm', 'escape.js'));

  app = createApp({ sessionToken: SESSION,  outDir, threeDir: three, bases: { sketchfab: `${fakeBase}/sf`, lepoly: `${fakeBase}/lp` } });
  const listening = await app.listen(40000 + Math.floor(Math.random() * 20000));
  app.server = listening.server;
  appUrl = `http://127.0.0.1:${listening.port}`;
  const res = await fetch(`${appUrl}/api/connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sketchfabToken: 't', lepolyKey: 'k' }) });
  assert.equal((await res.json()).ok, true);
});

after(async () => {
  app.server.close();
  fake.close();
  await Promise.all([outDir, elsewhere, three].map((dir) => rm(dir, { recursive: true, force: true })));
});

const get = (path, headers = {}) => fetch(appUrl + path, { headers });
async function body(res) {
  return Buffer.from(await res.arrayBuffer());
}
async function errorOf(res) {
  return (await res.json()).error;
}

test('the session says whether the viewer is available', async () => {
  const session = await (await get('/api/session')).json();
  assert.equal(session.viewer, true);
});

test('a moved model opens from its copy in the export folder', async () => {
  const before = seen.length;
  const res = await get(`/api/view/sketchfab/${UID_FULL}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(res.headers.get('x-view-origin'), 'local');
  assert.equal(String(await body(res)), 'full shoe');
  assert.equal(seen.length, before, 'Sketchfab was not asked');
});

test('an optimized model shows its full-quality file and its optimized copy', async () => {
  let res = await get(`/api/view/sketchfab/${UID_OPT}`);
  assert.equal(String(await body(res)), 'full cake, held back', 'the original is the held-back file');
  res = await get(`/api/view/held-back/${UID_OPT}`);
  assert.equal(res.status, 200);
  assert.equal(String(await body(res)), 'full cake, held back');
  res = await get(`/api/view/local/${UID_OPT}`);
  assert.equal(String(await body(res)), 'small cake');
  res = await get(`/api/view/held-back/${UID_FULL}`);
  assert.equal(res.status, 404);
  assert.equal((await errorOf(res)).code, 'NOTHING_HELD_BACK');
});

test('a model with no local copy streams from Sketchfab once, then from the copy it kept', async () => {
  const before = seen.length;
  let res = await get(`/api/view/sketchfab/${UID_REMOTE}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-view-origin'), 'sketchfab');
  assert.equal(Number(res.headers.get('content-length')), REMOTE_BYTES.length);
  assert.deepEqual(await body(res), REMOTE_BYTES);
  assert.deepEqual(seen.slice(before), [`GET /sf/models/${UID_REMOTE}/download`, 'GET /files/remote_model.glb?sig=1']);
  // The copy lands in the export folder, where a later move would reuse it.
  const kept = join(outDir, 'models', `model-${UID_REMOTE.slice(0, 8)}`, 'remote_model.glb');
  for (let i = 0; i < 50 && !existsSync(kept); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await stat(kept)).size, REMOTE_BYTES.length);
  const after = seen.length;
  res = await get(`/api/view/sketchfab/${UID_REMOTE}`);
  assert.equal(res.headers.get('x-view-origin'), 'local');
  assert.deepEqual(await body(res), REMOTE_BYTES);
  assert.equal(seen.length, after, 'the second view did not spend a download link');
});

test('paths from the manifest or the folder must stay inside the export folder', async () => {
  let res = await get(`/api/view/local/${UID_ESCAPE}`);
  assert.equal(res.status, 404);
  assert.equal((await errorOf(res)).code, 'FILE_MISSING');
  res = await get(`/api/view/held-back/${UID_ESCAPE}`);
  assert.equal(res.status, 415, 'not a model file, and never read');
  // A link inside the export folder that points out of it is not followed.
  const before = seen.length;
  res = await get(`/api/view/sketchfab/${UID_LINK}`);
  assert.notEqual(String(await body(res)), 'not yours');
  assert.equal(seen[before], `GET /sf/models/${UID_LINK}/download`, 'it looked to Sketchfab instead');
});

test('ids are checked and the viewer only reads', async () => {
  for (const path of ['/api/view/sketchfab/not-a-uid', `/api/view/sketchfab/${'g'.repeat(32)}`, '/api/view/held-back/..%2F..%2Fmanifest', '/api/view/lepoly/A1%2F..%2Fkey/current', '/api/view/lepoly/A1/V1%2F..']) {
    const res = await get(path);
    assert.equal(res.status, 400, path);
    assert.equal((await errorOf(res)).code, 'BAD_ID');
  }
  for (const path of [`/api/view/sketchfab/${UID_FULL}/extra`, '/api/view/lepoly/A1', '/api/view/elsewhere/x']) {
    assert.equal((await get(path)).status, 404, path);
  }
  const post = await fetch(`${appUrl}/api/view/sketchfab/${UID_FULL}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(post.status, 405);
  const foreign = await get(`/api/view/sketchfab/${UID_FULL}`, { origin: 'https://evil.example' });
  assert.equal(foreign.status, 403);
});

test('a Lepoly version streams through this server', async () => {
  const before = seen.length;
  const res = await get('/api/view/lepoly/A1/current');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-view-origin'), 'lepoly');
  assert.equal(res.headers.get('x-view-file'), 'glb');
  assert.equal(res.headers.get('x-view-version'), 'V1');
  assert.equal(Number(res.headers.get('content-length')), LEPOLY_BYTES.length);
  assert.deepEqual(await body(res), LEPOLY_BYTES);
  assert.deepEqual(seen.slice(before), ['GET /lp/assets/A1', 'GET /lp/assets/A1/versions/V1/download?file=glb', 'GET /s3/v1.glb']);
  assert.ok(seen.slice(before).every((line) => line.startsWith('GET ')), 'only reads');
});

test('without a GLB yet, a version uploaded as a GLB shows its original; anything else says why', async () => {
  let res = await get('/api/view/lepoly/A2/V2');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-view-file'), 'original');
  assert.equal(String(await body(res)), 'glTF');
  res = await get('/api/view/lepoly/A3/V3');
  assert.equal(res.status, 409);
  const error = await errorOf(res);
  assert.equal(error.code, 'EXPORT_NOT_READY');
  assert.match(error.message, /Get GLB/);
  assert.ok(!seen.some((line) => line.includes('/s3/v3.fbx')), 'the fbx was never fetched');
});

test('an original Lepoly keeps zipped is unpacked on the way through', async () => {
  let res = await get('/api/view/lepoly/A4/V4');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-view-file'), 'original');
  assert.equal(res.headers.get('content-type'), 'model/gltf-binary');
  assert.deepEqual(await body(res), PACKED_GLB);
  res = await get('/api/view/lepoly/A5/V5');
  assert.equal(res.status, 409);
  assert.match((await errorOf(res)).message, /chair\.fbx/);
});

test('/vendor/three serves build and examples/jsm with bare imports rewritten', async () => {
  let res = await get('/vendor/three/examples/jsm/controls/OrbitControls.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/javascript/);
  const code = await res.text();
  assert.match(code, /from '\/vendor\/three\/build\/three\.module\.js'/);
  assert.match(code, /from "\/vendor\/three\/examples\/jsm\/postprocessing\/Pass\.js"/);
  assert.match(code, /from '\.\.\/utils\/BufferGeometryUtils\.js'/, 'relative imports stay');
  assert.match(code, /from '\/vendor\/three\/build\/three\.webgpu\.js'/);
  assert.match(code, /import\( '\/vendor\/three\/build\/three\.module\.js' \)/);
  assert.match(code, /'three is a word, from three'/, 'strings that are not imports stay');
  assert.doesNotMatch(code, /from ['"]three/);

  res = await get('/vendor/three/build/three.module.js');
  assert.equal(res.status, 200);
  const tag = res.headers.get('etag');
  assert.ok(tag);
  assert.equal((await get('/vendor/three/build/three.module.js', { 'if-none-match': tag })).status, 304);

  res = await get('/vendor/three/examples/jsm/libs/draco/draco_decoder.wasm');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/wasm');
  assert.deepEqual([...(await body(res))], [0, 97, 115, 109]);
});

test('/vendor/three serves nothing outside build and examples/jsm', async () => {
  for (const path of [
    '/vendor/three/package.json',
    '/vendor/three/src/Three.js',
    '/vendor/three/build/../src/Three.js',
    '/vendor/three/build/%2e%2e/src/Three.js',
    '/vendor/three/build/..%2Fsrc%2FThree.js',
    '/vendor/three/examples/jsm/%2e%2e/%2e%2e/package.json',
    '/vendor/three/examples/jsm/README.md',
    '/vendor/three/examples/jsm/escape.js',
    '/vendor/three/examples/jsm/controls/OrbitControls.js%00.js',
    '/vendor/three/build/%E0%A4%A.js',
    '/vendor/three/examples/../../outside.js',
  ]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(await res.text(), /secret|"name":"three"/, path);
  }
});

test('the page allows what the viewer needs, and no more', async () => {
  const csp = (await get('/')).headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'(;|$)/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /connect-src 'self' blob: data:/);
  assert.doesNotMatch(csp, /unsafe-inline|'unsafe-eval'|\*/);
});

test('import rewriting maps the specifiers three uses', async () => {
  assert.equal(vendorPath('three'), '/vendor/three/build/three.module.js');
  assert.equal(vendorPath('three/addons/loaders/GLTFLoader.js'), '/vendor/three/examples/jsm/loaders/GLTFLoader.js');
  assert.equal(vendorPath('three/examples/jsm/libs/meshopt_decoder.module.js'), '/vendor/three/examples/jsm/libs/meshopt_decoder.module.js');
  assert.equal(vendorPath('three/addons/../../package.json'), null);
  assert.equal(vendorPath('threesome'), null);
  assert.equal(rewriteImports("import 'three';"), "import '/vendor/three/build/three.module.js';");
  // The real addons, when three is installed: none keeps a bare import the browser can't resolve.
  const root = findThree();
  if (!root) return;
  for (const file of ['loaders/GLTFLoader.js', 'loaders/KTX2Loader.js', 'loaders/DRACOLoader.js', 'controls/OrbitControls.js', 'environments/RoomEnvironment.js']) {
    const code = rewriteImports(await readFile(join(root, 'examples', 'jsm', file), 'utf8'));
    assert.doesNotMatch(code, /(from|import)\s*\(?\s*['"]three(\/|['"])/, file);
  }
});
