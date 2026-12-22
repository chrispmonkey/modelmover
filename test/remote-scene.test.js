// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The phone remote's Sketchfab settings (src/remote.js GET /v1/model/scene, GET /v1/env): the look the
// computer's viewer draws the Sketchfab original with, turned into scene@1 on the computer, read from
// Sketchfab once per 10 minutes for the computer and the phone alike (src/viewer.js sketchfabScenes),
// with no link, key or Sketchfab id in what the phone gets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { Sketchfab } from '../src/sketchfab.js';
import { ApiError } from '../src/http.js';
import { sketchfabScenes } from '../src/viewer.js';
import { MAX_SCENE_BYTES, projectScene } from '../src/remote.js';
import { SCHEMAS, ENDPOINTS } from '../src/remote-schema.js';
import { schemaProblems } from '../src/json-schema.js';
import { fromSketchfabOptions, readScene } from '../web/sketchfab-scene.js';
import { AUTH, SESSION, startFakes } from './fakes.js';
import { pairFrom, phoneRequest } from './remote-phone.js';

const TOKEN = 'sf-token'; // the one the fakes' Sketchfab accepts
const matrixWithZ = ([x, y, z]) => {
  const n = Math.hypot(x, y, z);
  return [1, 0, 0, 0, 0, 1, 0, 0, x / n, y / n, z / n, 0, 0, 0, 0, 1];
};

// A model's settings as Sketchfab sends them (the shape of test/sketchfab-scene.test.js's REAL and
// SAMPLE), with links and the account's token planted where Sketchfab puts free text and ids.
const OPTIONS = {
  uid: 'https://sketchfab.com/3d-models/boat-m1',
  scene: {
    postProcess: {
      enable: true,
      taa: { enable: true },
      ssao: { enable: true, intensity: 0.5, bias: 0.9, radius: 5.03 },
      sharpen: { enable: true, factor: 0.2 },
      bloom: { enable: false, factor: 0.5, radius: 0.7, threshold: 0 },
      vignette: { enable: false, amount: 0.475, hardness: 0.725 },
      toneMapping: { enable: true, method: 'default', exposure: 1, contrast: 0, brightness: 0, saturation: 1.5 },
    },
    sssProfiles: [],
  },
  environment: { enable: true, uid: 'https://media.sketchfab.com/environments/abc/sky.hdr', rotation: Math.PI, exposure: 1, blur: 0.1, lightIntensity: 3, shadowEnable: true, backgroundExposure: 1 },
  lighting: {
    enable: true,
    lights: [
      { type: 'DIRECTION', color: [0.78, 0.8, 1], intensity: 0.96, matrix: matrixWithZ([-0.5, -0.6, 0.62]), castShadows: false },
      { type: 'DIRECTION', color: [1, 0.88, 0.71], intensity: 1, matrix: matrixWithZ([0.8, -0.4, 0.2]), castShadows: false },
      { type: 'https://evil.example/light', color: [1, 1, 1], intensity: 1 },
      { type: 'POINT', color: [1, 1, 1], intensity: 1 },
    ],
  },
  background: { enable: 'color', color: [1, 1, 1] },
  camera: { fov: 45, position: [0.5, -2, 1], target: [0, 0, 0.4] },
  ground: { enable: true, opacity: 1, shadowMode: 'BakedAO' },
  materials: {
    m1: { name: 'Body', cullFace: 'DISABLE', channels: { BumpMap: { enable: true, factor: 0.35 }, EmitColor: { enable: true, factor: 2.5 } } },
    m2: { name: 'Glass', cullFace: 'BACK', channels: { NormalMap: { enable: true, factor: 0.8 }, AlbedoPBR: { enable: true, factor: 1, texture: { uid: 'https://media.sketchfab.com/textures/t1.png' } } } },
    m3: { name: 'https://media.sketchfab.com/m3', channels: { BumpMap: { enable: true, factor: 0.5 } } },
    m4: { name: '//cdn.example.com/m4', channels: { BumpMap: { enable: true, factor: 0.5 } } },
    m5: { name: `Paint ${TOKEN}`, channels: { BumpMap: { enable: true, factor: 0.5 } } },
  },
};

/** What the phone should get for OPTIONS: fromSketchfabOptions(OPTIONS), less what is scrubbed. */
function expected() {
  const scene = fromSketchfabOptions(OPTIONS);
  scene.source = { kind: 'sketchfab' };
  delete scene.extras.sketchfab.environmentUid;
  scene.extras.sketchfab.skippedLights = scene.extras.sketchfab.skippedLights.filter((t) => !t.includes('://'));
  scene.materials = scene.materials.filter((m) => ['Body', 'Glass'].includes(m.name));
  return scene;
}

let fakes;
let root;
let port;
let server;
let app;
let target;
let token;
let upstream = 0;
let answer = OPTIONS;
const realViewerOptions = Sketchfab.prototype.viewerOptions;
const phoneSaw = [];

before(async () => {
  // Sketchfab's viewer settings come from sketchfab.com itself, not its API: stood in for here.
  Sketchfab.prototype.viewerOptions = async function (uid) {
    upstream++;
    assert.equal(this.token, TOKEN);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-remote-scene-'));
  await mkdir(join(root, 'models'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(120, 7));
  app = createApp({
    sessionToken: SESSION,
    outDir: join(root, 'state'),
    env: {},
    bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` },
    remote: { dir: join(root, 'remote'), hosts: ['127.0.0.1'], port: 0, name: 'Test computer' },
  });
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
  let r = await call('POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: TOKEN } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await call('POST', '/api/connections', { side: 'destination', provider: 'lepoly', credentials: { key: 'lp_fake-key-for-tests' } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  await call('POST', '/api/remote/enable', { on: true });
  const { data } = await call('POST', '/api/remote/offer');
  const paired = await pairFrom(data.offer.uri, { name: 'Scene phone' });
  assert.equal(paired.status, 201);
  token = paired.token;
  target = { host: paired.host, port: paired.port, pin: paired.pin };
});

after(async () => {
  Sketchfab.prototype.viewerOptions = realViewerOptions;
  await app.remote.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

function call(method, path, body = method === 'POST' ? {} : undefined) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function phone(method, path, { headers, auth = token, expect } = {}) {
  const r = await phoneRequest({ ...target, method, path, headers, token: auth });
  phoneSaw.push(r.text);
  if (expect !== undefined) assert.equal(r.status, expect, `${method} ${path}: ${r.text.slice(0, 300)}`);
  const endpoint = ENDPOINTS.find((e) => e.method === method && e.path === path.split('?')[0]);
  const schema = r.status >= 400 ? SCHEMAS.errorResponse : endpoint?.response ? SCHEMAS[endpoint.response] : null;
  if (schema && r.headers['content-type']?.startsWith('application/json')) assert.deepEqual(schemaProblems(schema, r.data), [], `${method} ${path} matches its schema: ${r.text}`);
  return r;
}

const q = encodeURIComponent;
let boat;

test('the Sketchfab original carries its scene path; the look is scene@1 as the computer turns it, less links, keys and ids', async () => {
  const list = (await phone('GET', '/v1/catalog?perPage=200', { expect: 200 })).data.models;
  boat = list.find((m) => m.name === 'Boat');
  assert.ok(boat, JSON.stringify(list));
  const d = (await phone('GET', `/v1/model?id=${q(boat.id)}`, { expect: 200 })).data.model;
  assert.equal(d.kind, 'migrator');
  const original = d.viewable.find((v) => v.id === 'original');
  assert.equal(original.label, 'Sketchfab original');
  assert.equal(original.scene, `/v1/model/scene?id=${q(boat.id)}&file=original`);
  assert.ok(d.viewable.filter((v) => v.id !== 'original').every((v) => v.scene === null));

  const before = upstream;
  const r = await phone('GET', original.scene, { expect: 200 });
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.data.reason, null);
  assert.equal(r.data.none, false);
  assert.deepEqual(r.data.scene, expected());
  // What the computer's viewer reads of it, every field of it used.
  assert.deepEqual(readScene(r.data.scene).ignored, []);
  assert.equal(upstream, before + 1);

  // Nothing of a link, the token or Sketchfab's ids, anywhere in the answer.
  assert.doesNotMatch(r.text, /:\/\/|"\/\//);
  assert.equal(r.text.includes(TOKEN), false);
  assert.equal(r.text.includes('[hidden]'), false, 'left out, not masked');
  assert.equal(r.text.includes('sketchfab.com'), false);
  assert.equal(r.data.scene.source.uid, undefined);
  assert.equal(r.data.scene.extras.sketchfab.environmentUid, undefined);
  // What stays: the look itself.
  assert.deepEqual(Object.keys(r.data.scene).sort(), ['background', 'camera', 'colour', 'effects', 'environment', 'extras', 'format', 'ground', 'lights', 'materials', 'source']);
  assert.deepEqual(r.data.scene.extras.sketchfab.skippedLights, ['POINT']);
  assert.equal(r.data.scene.environment.preset, 'hdri-studio');
});

test('a second ask within 10 minutes is answered from what the computer kept: one Sketchfab call', async () => {
  const before = upstream;
  answer = { camera: { fov: 20 } }; // what Sketchfab would say now; not asked
  const r = await phone('GET', `/v1/model/scene?id=${q(boat.id)}&file=original`, { expect: 200 });
  assert.deepEqual(r.data.scene, expected());
  assert.equal(upstream, before);
  answer = OPTIONS;
});

test('bad ids, a file with no scene, no such model', async () => {
  for (const path of ['/v1/model/scene', `/v1/model/scene?id=${q(boat.id)}`, `/v1/model/scene?id=${q(boat.id)}&file=ORIGINAL`, `/v1/model/scene?id=${q(boat.id)}&file=..%2Fx`, `/v1/model/scene?id=${q('a\u0000b')}&file=original`, `/v1/model/scene?id=${'x'.repeat(257)}&file=original`]) {
    const r = await phone('GET', path, { expect: 400 });
    assert.equal(r.data.error.code, 'BAD_REQUEST', path);
  }
  for (const path of [`/v1/model/scene?id=${q(boat.id)}&file=lepoly`, `/v1/model/scene?id=${q(boat.id)}&file=held-back`, `/v1/model/scene?id=nope&file=original`, `/v1/model/scene?id=${q('../../etc/passwd')}&file=original`]) {
    const r = await phone('GET', path, { expect: 404 });
    assert.equal(r.data.error.code, 'NOT_FOUND', path);
  }
  assert.equal((await phone('GET', `/v1/model/scene?id=${q(boat.id)}&file=original`, { auth: null, expect: 401 })).data.error.code, 'UNAUTHORIZED');
  assert.equal((await phone('POST', `/v1/model/scene?id=${q(boat.id)}&file=original`)).status, 405);
});

test('the lighting environments: the three HDRIs by name, nothing else', async () => {
  const r = await phone('GET', '/v1/env?preset=hdri-studio', { expect: 200 });
  assert.equal(r.headers['content-type'], 'image/vnd.radiance');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(r.buffer, await readFile(new URL('../web/env/studio_small_09_1k.hdr', import.meta.url)));
  assert.equal((await phone('GET', '/v1/env?preset=hdri-studio', { headers: { 'if-none-match': r.headers.etag }, expect: 304 })).buffer.length, 0);
  for (const preset of ['hdri-overcast', 'hdri-interior']) assert.equal((await phone('GET', `/v1/env?preset=${preset}`, { headers: { range: 'bytes=0-9' }, expect: 200 })).headers['accept-ranges'], 'none');
  for (const preset of ['', 'room', 'README.md', '../env/lebombo_1k.hdr', 'lebombo_1k.hdr', 'constructor', '__proto__', 'hasOwnProperty']) {
    const r400 = await phone('GET', `/v1/env?preset=${q(preset)}`, { expect: 400 });
    assert.equal(r400.data.error.code, 'BAD_REQUEST', preset);
  }
  assert.equal((await phone('GET', '/v1/env?preset=hdri-studio', { auth: null, expect: 401 })).data.error.code, 'UNAUTHORIZED');
});

test('another pair: its files have no scene, and asking answers NOT_FOUND', async () => {
  assert.equal((await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } })).data.ok, true);
  const list = (await phone('GET', '/v1/catalog?perPage=200&refresh=1', { expect: 200 })).data.models;
  const chair = list.find((m) => m.name === 'chair');
  assert.ok(chair, JSON.stringify(list));
  const d = (await phone('GET', `/v1/model?id=${q(chair.id)}`, { expect: 200 })).data.model;
  assert.deepEqual(d.viewable.map((v) => [v.id, v.scene]), [['original', null]]);
  assert.equal((await phone('GET', `/v1/model/scene?id=${q(chair.id)}&file=original`, { expect: 404 })).data.error.code, 'NOT_FOUND');
});

test('nothing the phone received holds the Sketchfab token or a folder on this computer', () => {
  for (const text of phoneSaw) {
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes(root), false);
  }
});

// ---- the pieces: the shared lookup and the projection ----------------------------------------------

test('sketchfabScenes: one call per model per 10 minutes; not connected is not kept; the desktop’s reasons', async () => {
  let clock = 1_000_000;
  let calls = 0;
  let reply = { camera: { fov: 30 } };
  let session = { sketchfab: { viewerOptions: async () => (calls++, reply instanceof Error ? Promise.reject(reply) : reply) } };
  const lookup = sketchfabScenes({ get: () => ({ session }), now: () => clock });
  assert.deepEqual(await lookup('u1'), { options: { camera: { fov: 30 } } });
  clock += 599_000;
  assert.deepEqual(await lookup('u1'), { options: { camera: { fov: 30 } } });
  assert.equal(calls, 1);
  clock += 2_000; // past 10 minutes
  reply = null;
  assert.deepEqual(await lookup('u1'), { options: null, reason: 'none', none: true });
  assert.equal(calls, 2);
  reply = new ApiError('sketchfab', 404, 'NOT_FOUND', 'gone');
  assert.deepEqual(await lookup('u2'), { options: null, reason: 'Sketchfab has no settings for this model.', none: true });
  reply = new Error('socket hang up');
  assert.deepEqual(await lookup('u3'), { options: null, reason: 'Sketchfab didn’t send this model’s settings.', none: false });
  assert.equal(calls, 4);
  const was = session;
  session = { sketchfab: null };
  assert.deepEqual(await lookup('u4'), { options: null, reason: 'Sketchfab is not connected.' });
  session = was;
  reply = { camera: { fov: 50 } };
  assert.deepEqual(await lookup('u4'), { options: { camera: { fov: 50 } } }, '“not connected” was not kept');
});

test('projectScene: none, not connected, a failed read, a conversion failure, the size cap', () => {
  const ok = (r) => assert.deepEqual(schemaProblems(SCHEMAS.sceneResponse, r), [], JSON.stringify(r));
  let r = projectScene({ options: null, reason: 'none', none: true });
  assert.deepEqual(r, { scene: null, reason: 'Sketchfab has no settings for this model.', none: true });
  ok(r);
  r = projectScene({ options: null, reason: 'Sketchfab is not connected.' });
  assert.deepEqual(r, { scene: null, reason: 'Sketchfab is not connected.', none: false });
  ok(r);
  r = projectScene({ options: null, reason: 'Sketchfab didn’t send this model’s settings.', none: false });
  assert.deepEqual(r, { scene: null, reason: 'Sketchfab didn’t send this model’s settings.', none: false });
  // Options the converter can't read: no scene, a reason, never a throw.
  const hostile = { get camera() { throw new Error('boom'); } };
  r = projectScene({ options: hostile });
  assert.deepEqual(r, { scene: null, reason: 'Sketchfab’s settings for this model couldn’t be read.', none: false });
  ok(r);
  // Over 256 KiB of JSON: left out, with a reason.
  const materials = Array.from({ length: 2000 }, (_, i) => ({ name: `Material ${i} ${'x'.repeat(150)}`, channels: { BumpMap: { enable: true, factor: 0.5 } } }));
  assert.ok(JSON.stringify(fromSketchfabOptions({ materials })).length > MAX_SCENE_BYTES);
  r = projectScene({ options: { materials } });
  assert.deepEqual(r, { scene: null, reason: 'This model’s Sketchfab settings are too large to send to the phone.', none: false });
  ok(r);
  // Under it: sent.
  r = projectScene({ options: { materials: materials.slice(0, 10) } });
  assert.equal(r.scene.materials.length, 10);
  ok(r);
  // A key the computer holds, wherever it is, takes its string out (secret() is the app's own check).
  r = projectScene({ options: OPTIONS }, { secret: (s) => s.includes(TOKEN) });
  assert.deepEqual(r.scene, expected());
});
