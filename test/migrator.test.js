// End to end against a fake Sketchfab, Lepoly and S3 on localhost: single and multipart uploads,
// the manifest, skipping on a second run, and stopping the queue on a plan limit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Sketchfab } from '../src/sketchfab.js';
import { Lepoly } from '../src/lepoly.js';
import { Migrator } from '../src/migrator.js';
import { optimizerAvailable } from '../src/optimize.js';

const FILES = { small: Buffer.alloc(40, 1), big: Buffer.alloc(150, 2), limited: Buffer.alloc(20, 3), daily: Buffer.alloc(30, 4), cube: null };
let server;
let base;
const received = { parts: [], single: [], assets: [], completes: 0, versionUploads: [], versions: [], published: [], madeCurrent: [], deleted: [] };

function body(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const send = (status, data, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(data));
    };
    let m;
    // Sketchfab
    if ((m = url.pathname.match(/^\/sf\/models\/(\w+)\/download$/))) {
      return send(200, { glb: { url: `${base}/files/${m[1]}/${m[1]}_model.glb`, size: FILES[m[1]].length } });
    }
    if ((m = url.pathname.match(/^\/files\/(\w+)\//))) {
      res.writeHead(200, { 'content-length': FILES[m[1]].length });
      return res.end(FILES[m[1]]);
    }
    // Lepoly
    if (url.pathname === '/lp/libraries/L/uploads' && req.method === 'POST') {
      const { fileName, sizeBytes } = JSON.parse(await body(req));
      const id = `up-${fileName}`;
      if (sizeBytes > 100) {
        const parts = [];
        for (let n = 1, off = 0; off < sizeBytes; n++, off += 64) parts.push({ number: n, url: `${base}/s3/${id}/${n}`, sizeBytes: Math.min(64, sizeBytes - off) });
        return send(201, { id, mode: 'multipart', status: 'pending', sizeBytes, partSizeBytes: 64, parts });
      }
      return send(201, { id, mode: 'single', status: 'pending', sizeBytes, url: `${base}/s3/${id}/single` });
    }
    if (url.pathname.startsWith('/s3/') && req.method === 'PUT') {
      const bytes = await body(req);
      if (url.pathname.endsWith('/single')) received.single.push(bytes.length);
      else received.parts.push(bytes.length);
      res.writeHead(200, { etag: `"${bytes.length}"` });
      return res.end();
    }
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)\/uploads$/)) && req.method === 'POST') {
      const { fileName, sizeBytes } = JSON.parse(await body(req));
      received.versionUploads.push({ assetId: m[1], fileName, sizeBytes });
      return send(201, { id: `vup-${m[1]}`, mode: 'single', status: 'pending', sizeBytes, url: `${base}/s3/vup-${m[1]}/single` });
    }
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)\/versions$/)) && req.method === 'POST') {
      received.versions.push({ assetId: m[1], ...JSON.parse(await body(req)) });
      return send(202, { version: { id: 'v2', processing: 'queued', status: 'draft' } }, { location: `/lp/assets/${m[1]}/versions/v2`, 'retry-after': '1' });
    }
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)\/versions\/v2$/))) return send(200, { id: 'v2', processing: 'ready', status: 'draft' });
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)\/versions\/v2\/(publish|make-current)$/))) {
      received[m[2] === 'publish' ? 'published' : 'madeCurrent'].push(m[1]);
      return send(200, { id: 'v2', status: 'published', current: m[2] === 'make-current' });
    }
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)$/)) && req.method === 'DELETE') {
      received.deleted.push(m[1]);
      res.writeHead(204);
      return res.end();
    }
    if ((m = url.pathname.match(/^\/lp\/uploads\/(.+)\/complete$/))) {
      received.completes++;
      return send(200, {});
    }
    if (url.pathname === '/lp/libraries/L/assets' && req.method === 'POST') {
      const payload = JSON.parse(await body(req));
      if (payload.uploadId.includes('daily')) {
        return send(403, { error: { code: 'PLAN_DAILY_MODEL_UPLOADS_REACHED', message: 'No more models today.', details: { tier: 'free', upgradeTo: 'starter', limit: { name: 'modelsPerDay', value: 10 } } } });
      }
            if (payload.uploadId.includes('limited')) {
        return send(403, { error: { code: 'PLAN_DAILY_MODEL_UPLOADS_REACHED', message: 'The plan allows no more models today.' } });
      }
      received.assets.push(payload);
      const id = `asset-${payload.uploadId}`;
      return send(202, { asset: { id }, version: { id: 'v1', processing: 'queued' } }, { location: `/lp/assets/${id}/versions/v1`, 'retry-after': '1' });
    }
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)\/versions\/v1$/))) return send(200, { id: 'v1', processing: 'ready' });
    if ((m = url.pathname.match(/^\/lp\/assets\/([^/]+)$/))) return send(200, { id: m[1], viewerUrl: `https://lepoly.test/${m[1]}` });
    send(404, { error: { code: 'NOT_FOUND', message: url.pathname } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const model = (uid) => ({ uid, name: `Model ${uid}`, description: '', tags: ['t'], categories: [], viewerUrl: `https://sketchfab.com/3d-models/${uid}`, archives: { glb: { size: FILES[uid].length } }, available: true });

function run(migrator, models, options) {
  return new Promise((resolve) => {
    migrator.on('run', (summary) => ['done', 'blocked'].includes(summary.status) && resolve(summary));
    migrator.start(models, options);
  });
}

test('moves models, single and multipart, writes the manifest, then skips them on the next run', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'sf2lp-test-'));
  try {
    const make = () =>
      new Migrator({ sketchfab: new Sketchfab('t', { base: `${base}/sf` }), lepoly: new Lepoly('k', { base: `${base}/lp` }), outDir, concurrency: 2 });
    const migrator = make();
    const first = await run(migrator, [model('small'), model('big')], { libraryId: 'L', format: 'glb', keepFiles: true, mapCollections: false });
    const report = JSON.stringify([...migrator.items.values()].map(({ uid, stage, error }) => ({ uid, stage, error })));
    assert.equal(first.counts.done, 2, report);
    assert.deepEqual(received.single, [40]);
    assert.deepEqual(received.parts, [64, 64, 22]);
    assert.equal(received.completes, 1);
    assert.match(received.assets[0].description, /Tags: t/);
    assert.equal(received.assets[0].source, 'sketchfab-to-lepoly/1.0.0');

    const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.items.small.viewerUrl, 'https://lepoly.test/asset-up-small_model.glb');
    assert.equal((await readFile(manifest.items.big.localFile)).length, 150);

    const second = await run(make(), [model('small'), model('big')], { libraryId: 'L', format: 'glb', keepFiles: true, mapCollections: false });
    assert.equal(second.counts.skipped, 2);
    assert.equal(received.assets.length, 2, 'nothing is created twice');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a plan limit stops the queue and puts the model back instead of failing it', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'sf2lp-test-'));
  try {
    const migrator = new Migrator({ sketchfab: new Sketchfab('t', { base: `${base}/sf` }), lepoly: new Lepoly('k', { base: `${base}/lp` }), outDir, concurrency: 1 });
    const summary = await run(migrator, [model('limited')], { libraryId: 'L', format: 'glb', keepFiles: false, mapCollections: false });
    assert.equal(summary.status, 'blocked');
    assert.equal(summary.blocked.code, 'PLAN_DAILY_MODEL_UPLOADS_REACHED');
    assert.equal(summary.counts.queued, 1);
    assert.equal(summary.counts.failed, 0);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

const make = (outDir, concurrency = 1) => new Migrator({ sketchfab: new Sketchfab('t', { base: `${base}/sf` }), lepoly: new Lepoly('k', { base: `${base}/lp` }), outDir, concurrency });

test('a daily limit explains itself and schedules its own resume', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'sf2lp-test-'));
  const migrator = make(outDir);
  try {
    const summary = await run(migrator, [model('daily')], { libraryId: 'L', format: 'glb', keepFiles: false, mapCollections: false });
    assert.equal(summary.status, 'blocked');
    assert.equal(summary.blocked.explained.waits, true);
    assert.match(summary.blocked.explained.detail, /10 models a day/);
    assert.ok(Date.parse(summary.blocked.autoResumeAt) > Date.now() + 50 * 60 * 1000);
    migrator.pause();
    assert.equal(migrator.autoResumeTimer, null, 'pausing cancels the automatic resume');
  } finally {
    migrator.clearAutoResume();
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a file over the plan limit fails before it is downloaded, with the plan in the message', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'sf2lp-test-'));
  try {
    const migrator = make(outDir);
    const plan = { tier: 'free', name: 'Free', maxUploadBytes: 100, upgradeTo: 'starter' };
    const summary = await run(migrator, [model('big')], { libraryId: 'L', format: 'glb', keepFiles: false, mapCollections: false, plan });
    const item = migrator.items.get('big');
    assert.equal(summary.counts.failed, 1);
    assert.equal(item.error.code, 'PLAN_UPLOAD_TOO_LARGE');
    assert.equal(item.downloadedBytes, 0);
    assert.match(item.error.explained.action, /Starter/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('optimized now, full quality later as a new published version, then removed', { skip: !optimizerAvailable() && 'optional optimizer not installed' }, async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'sf2lp-test-'));
  try {
    FILES.cube = await makeGlb();
    const migrator = make(outDir);
    const first = await run(migrator, [model('cube')], { libraryId: 'L', format: 'glb', keepFiles: false, mapCollections: false, quality: 'optimized' });
    assert.equal(first.counts.done, 1, JSON.stringify(migrator.items.get('cube').error));
    const entry = migrator.manifest.items.cube;
    assert.equal(entry.quality, 'optimized');
    assert.equal(entry.heldBack.sizeBytes, FILES.cube.length);
    assert.equal((await readFile(entry.heldBack.file)).length, FILES.cube.length, 'the full-quality file stays on disk even with keepFiles off');
    assert.match(received.assets.at(-1).note, /optimized/);
    assert.equal(first.heldBack.count, 1);

    const upgraded = await new Promise((resolve) => {
      migrator.on('run', (summary) => summary.task === 'upgrade' && summary.status === 'done' && resolve(summary));
      migrator.startUpgrade();
    });
    assert.equal(upgraded.counts.done, 1);
    const assetId = entry.assetId;
    assert.deepEqual(received.versionUploads.at(-1), { assetId, fileName: entry.heldBack.fileName, sizeBytes: FILES.cube.length });
    assert.deepEqual([received.published.at(-1), received.madeCurrent.at(-1)], [assetId, assetId]);
    assert.equal(migrator.manifest.items.cube.quality, 'full');
    assert.equal(upgraded.heldBack.count, 0);

    const removed = await migrator.removeFromLepoly(['cube']);
    assert.deepEqual(removed, { removed: ['cube'], failed: [] });
    assert.equal(received.deleted.at(-1), assetId);
    assert.equal(JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8')).items.cube, undefined);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

/** A small textured GLB, made with the optional optimizer's own library. */
async function makeGlb() {
  const { Document, NodeIO } = await import('@gltf-transform/core');
  const { default: sharp } = await import('sharp');
  const document = new Document();
  const buffer = document.createBuffer();
  const positions = [];
  const n = 40; // a 40×40 grid: plenty for the simplifier
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) positions.push(x / n, y / n, 0);
  const indices = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * (n + 1) + x;
    indices.push(i, i + 1, i + n + 1, i + 1, i + n + 2, i + n + 1);
  }
  const png = await sharp({ create: { width: 4096, height: 4096, channels: 3, background: '#c06030' } }).png().toBuffer();
  const texture = document.createTexture().setImage(png).setMimeType('image/png');
  const primitive = document.createPrimitive()
    .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setIndices(document.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))
    .setMaterial(document.createMaterial().setBaseColorTexture(texture));
  document.createScene().addChild(document.createNode().setMesh(document.createMesh().addPrimitive(primitive)));
  return Buffer.from(await new NodeIO().writeBinary(document));
}
