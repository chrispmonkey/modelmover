// Regressions found in an audit of the local app and the Sketchfab → lepoly move: each test failed
// before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { request } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Migrator } from '../src/migrator.js';
import { ApiError } from '../src/http.js';
import { createApp } from '../src/server.js';
import { AUTH, SESSION } from './fakes.js';
import { safeName } from '../src/util.js';

/** A fake Sketchfab and lepoly; each model's file is already in the export folder, so nothing is fetched. */
async function fakeMove(outDir, { failFirstDownload = new Set(), rateLimitProcessing = new Set() } = {}) {
  const gates = new Map(); // uid → { promise, open }
  const gate = (uid) => {
    if (!gates.has(uid)) {
      let open;
      const promise = new Promise((resolve) => (open = resolve));
      gates.set(uid, { promise, open });
    }
    return gates.get(uid);
  };
  const failed = new Set();
  const sketchfab = {
    async downloadLinks(uid) {
      if (failFirstDownload.has(uid) && !failed.has(uid)) {
        failed.add(uid);
        throw new ApiError('Sketchfab', 500, 'HTTP_500', 'Sketchfab answered 500.');
      }
      return { glb: { url: `https://files.invalid/${uid}/${uid}.glb`, size: 4 } };
    },
    async collectionsWithModels() {
      return [];
    },
  };
  const rateLimited = new Set();
  const lepoly = {
    async assetExists() {
      return true;
    },
    async stage(_libraryId, { fileName }) {
      return { id: `up-${fileName}`, status: 'uploaded' };
    },
    async sendFile() {},
    async createAsset(_libraryId, { uploadId }) {
      return { asset: { id: `asset-${uploadId}` }, location: `/v1/assets/asset-${uploadId}/versions/v1`, retryAfter: 1 };
    },
    async waitForVersion(location) {
      const uid = /up-(\w+)\.glb/.exec(location)[1];
      await gate(uid).promise;
      if (rateLimitProcessing.has(uid) && !rateLimited.has(uid)) {
        rateLimited.add(uid);
        throw new ApiError('lepoly', 429, 'RATE_LIMITED', 'Slow down.');
      }
      return { id: 'v1', processing: 'ready' };
    },
    async asset(id) {
      return { id, viewerUrl: `https://lepoly.test/${id}` };
    },
  };
  const models = ['a', 'b'].map((uid) => ({ uid, name: `Model ${uid}`, description: '', tags: [], categories: [], viewerUrl: `https://sketchfab.com/3d-models/${uid}`, archives: { glb: { size: 4 } }, available: true }));
  for (const model of models) {
    const dir = join(outDir, 'models', `${safeName(model.name)}-${model.uid.slice(0, 8)}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${model.uid}.glb`), Buffer.alloc(4));
  }
  return { sketchfab, lepoly, models, gate };
}

const waitFor = async (check, ms = 3000) => {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
};

test('a model retried while the last one is still processing is moved, and the run ends', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  try {
    const { sketchfab, lepoly, models, gate } = await fakeMove(outDir, { failFirstDownload: new Set(['b']) });
    const migrator = new Migrator({ sketchfab, lepoly, outDir, concurrency: 1 });
    await migrator.start(models, { libraryId: 'L', keepFiles: true, mapCollections: false });
    // a is processing at lepoly, b failed, and the only worker has stopped.
    assert.ok(await waitFor(() => migrator.items.get('b').stage === 'failed' && migrator.activeWorkers === 0));
    migrator.retry(['b']);
    gate('a').open();
    gate('b').open();
    const ended = await waitFor(() => migrator.status === 'done');
    assert.ok(ended, `the run is stuck "${migrator.status}" with b ${migrator.items.get('b').stage}`);
    assert.equal(migrator.items.get('b').stage, 'done');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a model put back after a rate limit while processing is moved again, and the run ends', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  try {
    const { sketchfab, lepoly, models, gate } = await fakeMove(outDir, { rateLimitProcessing: new Set(['b']) });
    const migrator = new Migrator({ sketchfab, lepoly, outDir, concurrency: 1 });
    Object.defineProperty(migrator, 'cooldownUntil', { get: () => 0, set() {} }); // don't wait out the rest in a test
    await migrator.start(models.slice(1), { libraryId: 'L', keepFiles: true, mapCollections: false });
    // b is processing at lepoly and the only worker has stopped; then lepoly asks to slow down.
    assert.ok(await waitFor(() => migrator.items.get('b').stage === 'processing' && migrator.activeWorkers === 0));
    gate('b').open();
    const ended = await waitFor(() => migrator.status === 'done');
    assert.ok(ended, `the run is stuck "${migrator.status}" with b ${migrator.items.get('b').stage}`);
    assert.equal(migrator.items.get('b').stage, 'done');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a request with a malformed Host header is refused, and the app keeps running', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  const app = createApp({ sessionToken: SESSION,  outDir, env: {} });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  const send = (raw) =>
    new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write(raw));
      let data = '';
      socket.on('data', (chunk) => (data += chunk));
      socket.on('close', () => resolve(data.split('\r\n')[0]));
      socket.on('error', () => resolve(''));
    });
  try {
    const crashed = new Promise((resolve) => process.once('unhandledRejection', resolve));
    const first = await send('GET /api/session HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n');
    const outcome = await Promise.race([crashed.then((error) => `unhandled: ${error?.message}`), new Promise((resolve) => setTimeout(() => resolve('ok'), 100))]);
    assert.equal(outcome, 'ok');
    assert.match(first, / 403 /);
    const second = await send(`GET /api/session HTTP/1.1\r\nHost: localhost:${port}\r\nAuthorization: ${AUTH.authorization}\r\nConnection: close\r\n\r\n`);
    assert.match(second, / 200 /);
  } finally {
    server.close();
    await rm(outDir, { recursive: true, force: true });
  }
});

/** A JSON call to the app, as its own page makes it. */
function call(port, method, path, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...AUTH }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (res) => ({ status: res.status, data: await res.json() }));
}

test('a local source is refused when the destination folder already connected is inside it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  await mkdir(join(root, 'models'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(12, 1));
  const app = createApp({ sessionToken: SESSION,  outDir: join(root, 'state'), env: {} });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  try {
    let r = await call(port, 'POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'models', 'copies') } });
    assert.equal(r.data.ok, true);
    // The source chosen second: copies would land in it and be read as new models next time.
    r = await call(port, 'POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } });
    assert.equal(r.data.ok, false);
    assert.match(r.data.errors.path, /outside the source/);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('another site’s page can’t reach the API with a plain <img> or <script> GET', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  const app = createApp({ sessionToken: SESSION,  outDir, env: {} });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  // What a browser sends for <img src="http://localhost:PORT/api/view/sketchfab/…"> on another site:
  // no Origin, but Sec-Fetch-Site says where it comes from. Such a GET starts downloads and writes files.
  const get = (path, site, extra = {}) =>
    new Promise((resolve, reject) => {
      const headers = { host: `localhost:${port}`, 'sec-fetch-site': site, 'sec-fetch-mode': 'no-cors', ...AUTH, ...extra };
      request({ host: '127.0.0.1', port, path, headers }, (res) => (res.resume(), resolve(res.statusCode))).on('error', reject).end();
    });
  try {
    assert.equal(await get('/api/session', 'cross-site'), 403);
    assert.equal(await get('/api/view/sketchfab/0123456789abcdef0123456789abcdef', 'same-site'), 403, 'another port of localhost is another origin');
    assert.equal(await get('/api/session', 'same-origin'), 200, 'the app’s own page');
    assert.equal(await get('/api/session', 'none'), 200, 'typed in the address bar');
    assert.equal(await get('/', 'cross-site', { 'sec-fetch-mode': 'navigate' }), 200, 'a link to the app still opens it');
  } finally {
    server.close();
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a route with nothing to answer answers null, even once a secret has been typed', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  const app = createApp({ sessionToken: SESSION,  outDir, env: {}, bases: { sketchfab: 'http://127.0.0.1:9/sf' } });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  try {
    // A token typed (here, refused: nothing listens there) is kept to be hidden from every answer.
    await call(port, 'POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: 'typed-secret-token' } });
    // No move is set up, so pausing it has nothing to report.
    const r = await call(port, 'POST', '/api/migration/pause', {}).catch((error) => ({ status: 0, data: error.message }));
    assert.deepEqual(r, { status: 200, data: null });
  } finally {
    server.close();
    await rm(outDir, { recursive: true, force: true });
  }
});
