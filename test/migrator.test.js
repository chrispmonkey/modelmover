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

const FILES = { small: Buffer.alloc(40, 1), big: Buffer.alloc(150, 2), limited: Buffer.alloc(20, 3) };
let server;
let base;
const received = { parts: [], single: [], assets: [], completes: 0 };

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
    if ((m = url.pathname.match(/^\/lp\/uploads\/(.+)\/complete$/))) {
      received.completes++;
      return send(200, {});
    }
    if (url.pathname === '/lp/libraries/L/assets' && req.method === 'POST') {
      const payload = JSON.parse(await body(req));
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
