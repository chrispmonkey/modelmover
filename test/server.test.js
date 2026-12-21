// The local server's lepoly proxy, as the lepoly tab uses it, against a fake lepoly: the edits,
// publishing and deleting reach lepoly as sent; refusals come back explained; anything off the
// allow-list, from another origin, or without a JSON body or our header never leaves this machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { AUTH, SESSION } from './fakes.js';
// Every request to the app carries the session secret (the fakes ignore the extra header).
const fetch = (url, init = {}) => globalThis.fetch(url, { ...init, headers: { ...AUTH, ...(init.headers ?? {}) } });


let fake;
let fakeBase;
let app;
let appUrl;
let outDir;
const seen = [];

const read = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

before(async () => {
  fake = createServer(async (req, res) => {
    const url = new URL(req.url, fakeBase);
    const bytes = await read(req);
    seen.push({ method: req.method, path: url.pathname, body: bytes.length && req.headers['content-type']?.includes('json') ? JSON.parse(bytes) : bytes.length });
    const send = (status, data, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    const p = url.pathname;
    if (p === '/sf/me') return send(200, { username: 'tester', displayName: 'Tester' });
    if (p === '/lp/key') return send(200, { name: 'k', preset: 'manage', scopes: ['asset.create', 'asset.update', 'asset.delete'], space: { name: 'Space', slug: 's' } });
    if (p === '/lp/assets/LOCKED' && req.method === 'PATCH') {
      return send(403, { error: { code: 'PLAN_SPACE_OVER_PLAN', message: 'Over plan.', details: { tier: 'free', upgradeTo: 'starter', overPlanReasons: ['STORAGE_EXCEEDED'], storage: { quotaBytes: 524288000 } } } });
    }
    if (p.startsWith('/lp/assets/') && req.method === 'PATCH') return send(200, { id: p.split('/')[3], name: seen.at(-1).body.name });
    if (p.endsWith('/publish') || p.endsWith('/make-current')) return send(200, { id: 'V2', status: 'published' });
    if (req.method === 'DELETE') return send(204);
    if (p === '/lp/libraries/L/collections' && req.method === 'POST') return send(201, { id: 'C1', name: seen.at(-1).body.name });
    if (p === '/lp/collections/C1/assets' && req.method === 'POST') return send(200, { added: seen.at(-1).body.assetIds?.length ?? 0 });
    if (p === '/lp/libraries/L/uploads' && req.method === 'POST') {
      return send(201, { id: 'U1', mode: 'single', status: 'pending', sizeBytes: seen.at(-1).body.sizeBytes, url: `${fakeBase}/s3/U1` });
    }
    if (p === '/s3/U1' && req.method === 'PUT') {
      res.writeHead(200, { etag: '"1"' });
      return res.end();
    }
    if (p === '/lp/uploads/U1/complete') return send(200, {});
    if (p === '/lp/libraries/L/assets' && req.method === 'POST') return send(202, { asset: { id: 'NEW' }, version: { id: 'v1' } }, { location: '/v1/assets/NEW/versions/v1', 'retry-after': '2' });
    send(404, { error: { code: 'NOT_FOUND', message: p } });
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  fakeBase = `http://127.0.0.1:${fake.address().port}`;

  outDir = await mkdtemp(join(tmpdir(), 'sf2lp-server-'));
  // One model moved by an earlier run, whose asset the lepoly tab will delete.
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify({ version: 1, items: { m1: { uid: 'm1', name: 'Shoe', assetId: 'A9', libraryId: 'L' }, m2: { uid: 'm2', name: 'Cake', assetId: 'A8', libraryId: 'L' } } }));
  app = createApp({ sessionToken: SESSION,  outDir, bases: { sketchfab: `${fakeBase}/sf`, lepoly: `${fakeBase}/lp` } });
  const listening = await app.listen(40000 + Math.floor(Math.random() * 20000));
  app.server = listening.server;
  appUrl = `http://127.0.0.1:${listening.port}`;
  const connected = await call('POST', '/api/connect', { sketchfabToken: 't', lepolyKey: 'k' });
  assert.equal(connected.status, 200);
  assert.equal(connected.body.ok, true);
});

after(async () => {
  app.server.close();
  fake.close();
  await rm(outDir, { recursive: true, force: true });
});

async function call(method, path, body, headers = {}) {
  const res = await fetch(appUrl + path, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const last = () => seen.at(-1);

test('edits, publishing, versions and collections reach lepoly as sent', async () => {
  let r = await call('PATCH', '/api/lepoly/assets/A1', { name: 'Renamed', description: 'New words' });
  assert.equal(r.status, 200);
  assert.deepEqual(last(), { method: 'PATCH', path: '/lp/assets/A1', body: { name: 'Renamed', description: 'New words' } });

  r = await call('POST', '/api/lepoly/assets/A1/versions/V2/publish', {});
  assert.equal(r.status, 200);
  assert.equal(last().path, '/lp/assets/A1/versions/V2/publish');
  r = await call('POST', '/api/lepoly/assets/A1/versions/V2/make-current', {});
  assert.equal(last().path, '/lp/assets/A1/versions/V2/make-current');

  r = await call('DELETE', '/api/lepoly/assets/A1/versions/V3', {});
  assert.equal(r.status, 200, 'a 204 from lepoly comes back as 200 null');
  assert.equal(r.body, null);
  assert.deepEqual([last().method, last().path], ['DELETE', '/lp/assets/A1/versions/V3']);

  r = await call('POST', '/api/lepoly/libraries/L/collections', { name: 'Shoes' });
  assert.equal(r.status, 201);
  assert.equal(r.body.id, 'C1');
  r = await call('POST', '/api/lepoly/collections/C1/assets', { assetIds: ['A1', 'A2'] });
  assert.deepEqual(last().body, { assetIds: ['A1', 'A2'] });
  r = await call('DELETE', '/api/lepoly/collections/C1/assets/A2', {});
  assert.equal(last().path, '/lp/collections/C1/assets/A2');
});

test('a refusal comes back with what it means', async () => {
  const r = await call('PATCH', '/api/lepoly/assets/LOCKED', { name: 'x' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'PLAN_SPACE_OVER_PLAN');
  assert.equal(r.body.error.explained.title, 'Your lepoly space is read-only');
  assert.equal(r.body.error.explained.upgrade.tier, 'starter');
});

test('deleting a moved model in the lepoly tab lets the Move tab move it again', async () => {
  const r = await call('DELETE', '/api/lepoly/assets/A9', {});
  assert.equal(r.status, 200);
  assert.deepEqual([last().method, last().path], ['DELETE', '/lp/assets/A9']);
  const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.items), ['m2']);
});

test('a file from the browser becomes a lepoly asset', async () => {
  const bytes = Buffer.alloc(64, 7);
  const res = await fetch(`${appUrl}/api/files?libraryId=L&fileName=chair.glb&name=Chair`, { method: 'POST', headers: { 'x-modelmover': '1', 'content-type': 'application/octet-stream' }, body: bytes });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.kind, 'asset');
  assert.equal(body.asset.id, 'NEW');
  const staged = seen.find((s) => s.path === '/lp/libraries/L/uploads');
  assert.deepEqual(staged.body, { fileName: 'chair.glb', sizeBytes: 64 });
  assert.equal(seen.find((s) => s.path === '/s3/U1').body, 64, 'the bytes reached storage');
  assert.equal(seen.find((s) => s.path === '/lp/libraries/L/assets').body.name, 'Chair');
});

test('nothing off the allow-list, from another site, or a plain form leaves this machine', async () => {
  const before = seen.length;
  assert.equal((await call('POST', '/api/lepoly/key', {})).status, 404, 'not a lepoly route');
  assert.equal((await call('GET', '/api/lepoly/assets/A1%2F..%2F..%2Fkey')).status, 404, 'no path traversal');
  const bare = await fetch(`${appUrl}/api/lepoly/assets/A2`, { method: 'DELETE' });
  assert.equal(bare.status, 403, 'a delete without a JSON body, which an <img> or form could not send anyway');
  assert.equal((await call('DELETE', '/api/lepoly/assets/A2', {}, { origin: 'https://evil.example' })).status, 403, 'another origin');
  const form = await fetch(`${appUrl}/api/lepoly/assets/A2`, { method: 'PATCH', headers: { 'content-type': 'text/plain' }, body: '{"name":"x"}' });
  assert.equal(form.status, 403, 'a body a cross-site form could send');
  const upload = await fetch(`${appUrl}/api/files?libraryId=L&fileName=x.glb`, { method: 'POST', body: Buffer.alloc(4) });
  assert.equal(upload.status, 403, 'an upload without our header');
  assert.equal(seen.length, before, 'lepoly heard none of it');
});
