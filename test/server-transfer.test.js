// The app's any-to-any routes against the fakes: providers, connecting each side (credentials held in
// memory, never echoed), listing, the practice run, a transfer with a failure and "retry failed only",
// verifying, the CSV, the Sketchfab → Lepoly pair delegating to the move, help, and the CSRF guard.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { AUTH, S3_KEYS, SESSION, startFakes } from './fakes.js';

const SECRETS = [S3_KEYS.secretAccessKey, S3_KEYS.accessKeyId, 'sf-token', 'lp_fake-key-for-tests'];
let fakes;
let root;
let port;
let server;
const seen = []; // every response body and SSE message, to check no secret ever leaves
const logged = []; // everything the app writes to the console
const originals = {};

before(async () => {
  for (const name of ['log', 'info', 'warn', 'error']) {
    originals[name] = console[name];
    console[name] = (...args) => {
      logged.push(args.map(String).join(' '));
      originals[name](...args);
    };
  }
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-server-'));
  await mkdir(join(root, 'models', 'table'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(120, 7));
  await writeFile(join(root, 'models', 'chair.glb.json'), JSON.stringify({ name: 'Chair', tags: ['wood'], collections: ['Kitchen'] }));
  await writeFile(join(root, 'models', 'table', 'table.glb'), Buffer.alloc(80, 3));
  await writeFile(join(root, 'models', 'table', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Table', main: 'table.glb', thumbnail: 'thumb.png' }));
  await writeFile(join(root, 'models', 'table', 'thumb.png'), Buffer.from('PNG-TABLE'));
  const app = createApp({ sessionToken: SESSION, 
    outDir: join(root, 'state'),
    env: {},
    bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` },
    providerConfig: { sketchfab: { pollMs: 5 } },
  });
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
});

after(async () => {
  Object.assign(console, originals);
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

function call(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = request(
      { host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          seen.push(text);
          let data = text;
          try {
            data = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, data, text });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Listens to /api/events until closed; every message is kept in `seen`. */
function listen() {
  const messages = [];
  const req = request({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `127.0.0.1:${port}`, ...AUTH } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      messages.push(chunk);
      seen.push(chunk);
    });
  });
  req.on('error', () => {});
  req.end();
  return { messages, close: () => req.destroy() };
}

async function settled() {
  for (let i = 0; i < 400; i++) {
    const { data } = await call('GET', '/api/transfer');
    if (data?.run && !['running', 'pausing', 'organizing'].includes(data.run.status)) return data;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('The transfer never settled.');
}

const s3Credentials = (extra = {}) => ({ ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket', prefix: 'app/', ...extra });

test('providers: every platform with its credential fields and onboarding guide, no functions', async () => {
  const { status, data } = await call('GET', '/api/providers');
  assert.equal(status, 200);
  assert.deepEqual(data.providers.map((p) => p.id), ['sketchfab', 'lepoly', 'local', 's3', 'scenario', 'polycam', 'echo3d', 'fab', 'cgtrader', 'aps', 'huggingface', 'cesium', 'meshy', 'tripo', 'rodin', 'gdrive', 'dropbox', 'unity', 'thingiverse', 'myminifactory']);
  for (const p of data.providers) {
    assert.ok(p.guide.steps.length && p.guide.scope && p.guide.help, p.id);
    assert.ok(p.credentials.every((c) => c.name && c.label), p.id);
  }
  assert.ok(data.providers.find((p) => p.id === 'sketchfab').guide.steps.some((s) => s.link?.href === 'https://sketchfab.com/settings/password'));
  assert.ok(data.pairs.some((pair) => pair.from === 'local' && pair.to === 's3'));
  const { data: session } = await call('GET', '/api/session');
  assert.deepEqual([session.connected, session.pair, session.source, session.destination], [false, null, null, null]);
});

test('connect: plain-language errors on the field to fix, and nothing kept on failure', async () => {
  let r = await call('POST', '/api/connections', { side: 'sideways', provider: 'local' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/connections', { side: 'source', provider: 'nope' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'missing') } });
  assert.equal(r.data.ok, false);
  assert.match(r.data.errors.path, /no folder/);
  assert.equal(r.data.help, 'connect-local');
  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: {} });
  assert.deepEqual(Object.keys(r.data.errors).sort(), ['accessKeyId', 'bucket', 'secretAccessKey']);
  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3Credentials({ secretAccessKey: 'wrong-secret-value' }) });
  assert.equal(r.data.ok, false);
  assert.match(r.data.errors.secretAccessKey, /doesn’t match/);
  r = await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'x.zip') } });
  assert.match(r.data.errors.path, /only be read/);
  assert.equal((await call('GET', '/api/connections')).data.destination, null);
});

test('Local → S3: connect, list, practice run, copy, retry failed only, verify, CSV', async () => {
  const events = listen();
  let r = await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3Credentials() });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(r.data.session.pair, 'transfer');
  assert.equal(r.data.session.destination.provider, 's3');
  assert.deepEqual(r.data.session.saved.sort(), ['local', 's3']);
  // Field names may be listed (so a connect step can leave held ones empty); values and credentials never.
  assert.equal(JSON.stringify(r.data.session).includes(S3_KEYS.secretAccessKey), false);
  assert.equal(JSON.stringify(r.data.session).includes('"credentials"'), false);

  const { data: models } = await call('GET', '/api/source/models');
  assert.deepEqual(models.map((m) => m.name).sort(), ['Chair', 'Table']);
  const table = models.find((m) => m.name === 'Table');
  assert.match(table.thumbnail, /^\/api\/source\/thumbnail\?id=/);
  const thumb = await call('GET', table.thumbnail);
  assert.deepEqual([thumb.status, thumb.headers['content-type'], thumb.text], [200, 'image/png', 'PNG-TABLE']);
  assert.equal((await call('GET', '/api/source/thumbnail?id=../../etc/passwd')).status, 404);

  const puts = () => fakes.state.s3.requests.filter((q) => q.method === 'PUT' || q.method === 'POST').length;
  const before = puts();
  const { data: report } = await call('POST', '/api/transfer/dry-run', { ids: models.map((m) => m.id) });
  assert.deepEqual([report.kind, report.uploads, report.totals.models, report.totals.transfer], ['transfer', 0, 2, 2]);
  assert.ok(Object.keys(report.fields).length && report.limits.destination.name === 'S3-compatible storage');
  assert.equal(puts(), before, 'a practice run uploads nothing');

  fakes.state.s3.refuse = /Table/;
  r = await call('POST', '/api/transfer', { ids: models.map((m) => m.id), options: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let snapshot = await settled();
  const stage = (name) => snapshot.items.find((i) => i.name === name).stage;
  assert.deepEqual([stage('Chair'), stage('Table')], ['done', 'failed']);
  assert.match(snapshot.items.find((i) => i.name === 'Table').error.code, /InvalidArgument/);

  fakes.state.s3.refuse = null;
  const chairPuts = fakes.state.s3.requests.filter((q) => q.method === 'PUT' && /Chair/.test(q.key ?? q.path ?? '')).length;
  r = await call('POST', '/api/transfer/retry', {});
  assert.equal(r.status, 200);
  snapshot = await settled();
  assert.deepEqual([stage('Chair'), stage('Table')], ['done', 'done']);
  assert.equal(fakes.state.s3.requests.filter((q) => q.method === 'PUT' && /Chair/.test(q.key ?? q.path ?? '')).length, chairPuts, 'retry sends only what failed');
  assert.ok(snapshot.items.every((i) => i.uid === i.sourceId));

  const { data: verify } = await call('POST', '/api/transfer/verify', {});
  assert.deepEqual([verify.total, verify.landed, verify.present, verify.missing.length, verify.failed.length], [2, 2, 2, 0, 0]);

  const csv = await call('GET', '/api/transfer/records.csv');
  assert.equal(csv.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(csv.text, /^"source_provider","source_scope","source_id","name"/);
  assert.match(csv.text, /"Chair"/);
  assert.match(csv.text, /"Table"/);

  const { data: listed } = await call('GET', '/api/source/models');
  assert.ok(listed.every((m) => m.transferred?.state === 'done'));
  const again = await call('POST', '/api/transfer/dry-run', {});
  assert.equal(again.data.totals.skip, 2);

  events.close();
  assert.ok(events.messages.join('').includes('event: items'));
});

test('pause, resume and stop answer for a transfer, then it can be reset', async () => {
  for (const action of ['pause', 'resume', 'stop']) {
    const r = await call('POST', `/api/transfer/${action}`, {});
    assert.equal(r.status, 200, action);
    assert.equal(r.data.kind, 'transfer');
  }
  await settled();
  const r = await call('POST', '/api/transfer/reset', {});
  assert.equal(r.status, 200);
});

test('Local → Local: the copy can be opened in the viewer from the destination folder', async () => {
  await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'models', 'inside') } }).then((r) => assert.match(r.data.errors.path, /outside the source/));
  let r = await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'copies') } });
  assert.equal(r.data.ok, true);
  const { data: models } = await call('GET', '/api/source/models');
  await call('POST', '/api/transfer', { ids: [models.find((m) => m.name === 'Chair').id] });
  const snapshot = await settled();
  assert.equal(snapshot.items.find((i) => i.name === 'Chair').stage, 'done');
  assert.deepEqual(await readdir(join(root, 'copies', 'Chair')).then((f) => f.sort()), ['chair.glb', 'model.json']);
  const view = await call('GET', `/api/transfer/view?id=${encodeURIComponent(models.find((m) => m.name === 'Chair').id)}`);
  assert.deepEqual([view.status, view.headers['content-type'], Number(view.headers['content-length'])], [200, 'model/gltf-binary', 120]);
  r = await call('GET', `/api/transfer/view?side=source&id=${encodeURIComponent(models.find((m) => m.name === 'Table').id)}`);
  assert.equal(r.status, 200);
});

test('Sketchfab → Lepoly: the pair uses the move (migrator), with its practice run', async () => {
  let r = await call('POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: 'bad-token-xyz' } });
  assert.equal(r.data.ok, false);
  assert.match(r.data.errors.token, /didn’t accept/);
  r = await call('POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: 'sf-token' } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await call('POST', '/api/connections', { side: 'destination', provider: 'lepoly', credentials: { key: 'lp_fake-key-for-tests' } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.deepEqual([r.data.session.pair, r.data.session.connected], ['migrator', true]);
  assert.deepEqual(r.data.session.destination.libraries.map((l) => l.id), ['L1']);
  const { data: report } = await call('POST', '/api/transfer/dry-run', {});
  assert.equal(report.kind, 'migrator');
  assert.deepEqual(report.models.find((m) => m.name === 'Boat').action, 'transfer');
  assert.ok(report.fields.tags);
  // The legacy routes still answer for this pair.
  assert.equal((await call('GET', '/api/models')).data[0].uid, 'm1');
  assert.equal((await call('GET', '/api/transfer')).status, 200);
  // Reconnecting with the saved key (no credentials sent) works.
  r = await call('POST', '/api/connections', { side: 'destination', provider: 'lepoly', useSaved: true });
  assert.equal(r.data.ok, true);
});

test('disconnect forgets the credentials', async () => {
  let r = await call('POST', '/api/connections/disconnect', { side: 'destination' });
  assert.equal(r.data.destination, null);
  assert.equal(r.data.connected, false);
  assert.deepEqual(r.data.saved, ['sketchfab']);
  r = await call('POST', '/api/connections', { side: 'destination', provider: 'lepoly' });
  assert.equal(r.data.ok, false);
  assert.ok(r.data.errors.key);
  r = await call('POST', '/api/connections/disconnect', {});
  assert.deepEqual([r.data.source, r.data.saved], [null, []]);
});

test('help: articles are served as markdown, and /help pages are the app', async () => {
  const { data: index } = await call('GET', '/api/help');
  assert.ok(index.length >= 14);
  assert.ok(index.some((a) => a.slug === 'what-moves'));
  const { data: full } = await call('GET', '/api/help?full');
  assert.ok(full.every((a) => typeof a.markdown === 'string'));
  const article = await call('GET', '/api/help/connect-s3');
  assert.match(article.data.markdown, /Cloudflare R2/);
  assert.equal((await call('GET', '/api/help/..%2Fpackage.json')).status, 404);
  const page = await call('GET', '/help/connect-s3');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.match(page.text, /<main id="app"/);
});

test('CSRF: mutating routes refuse other sites, other hosts and non-JSON bodies', async () => {
  const body = JSON.stringify({ side: 'source', provider: 'local', credentials: { path: root } });
  const routes = ['/api/connections', '/api/connections/disconnect', '/api/transfer', '/api/transfer/dry-run', '/api/transfer/retry', '/api/transfer/stop', '/api/transfer/verify'];
  for (const path of routes) {
    assert.equal((await call('POST', path, body, { 'content-type': 'text/plain' })).status, 403, `${path} text/plain`);
    assert.equal((await call('POST', path, body, { origin: 'https://evil.example' })).status, 403, `${path} origin`);
    assert.equal((await call('POST', path, body, { host: 'evil.example' })).status, 403, `${path} host`);
  }
  assert.equal((await call('GET', '/api/providers', undefined, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('GET', '/api/connections')).data.source, null, 'none of the refused requests connected anything');
});

test('secrets: no token, key or secret in any response, event or log line', async () => {
  // One more failing connect whose error would carry the value if anything echoed it.
  await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3Credentials({ bucket: 'no-such-bucket-here' }) });
  const everything = seen.join('\n') + logged.join('\n');
  for (const secret of SECRETS) assert.equal(everything.includes(secret), false, `${secret} leaked`);
  // And nothing was written to disk with them.
  const state = join(root, 'state');
  for (const file of await readdir(state, { recursive: true })) {
    const text = await readFile(join(state, file), 'utf8').catch(() => '');
    for (const secret of SECRETS) assert.equal(text.includes(secret), false, `${secret} written to ${file}`);
  }
});
