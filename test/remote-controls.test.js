// The phone remote's other controls (src/remote.js, src/remote-views.js): practice run, retry, reset,
// "what's already there" and its verdicts, limits, help, the Beta option's state and words, and the
// accounts scope: given on the computer only, rate-limited, keys in and never out (answers, events,
// the remote's files, the audit log, the console).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { RemoteStore } from '../src/remote.js';
import { SCHEMAS, ENDPOINTS } from '../src/remote-schema.js';
import { schemaProblems } from '../src/json-schema.js';
import { EnvelopeChannel } from '../src/remote-envelope.js';
import { OPTION_TITLE, confirmTitle } from '../web/window-note.js';
import { AUTH, SESSION, startFakes } from './fakes.js';
import { pairFrom, phoneRequest, phoneEvents } from './remote-phone.js';

// Keys the phone sends in these tests: none may come back out anywhere.
const KEYS = ['lp_fake-key-for-tests', 'lp_sealed-fake-key-for-tests', 'sf-wrong-token-0123456789abcdef', 'sf-token-typed-into-an-error-xyz'];
let fakes;
let root;
let port;
let server;
let app;
let target;
let paired;
let skew = 0;
const phoneSaw = [];
const consoleSaw = [];
const originals = {};

before(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    originals[level] = console[level];
    console[level] = (...args) => (consoleSaw.push(args.map(String).join(' ')), originals[level](...args));
  }
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-remote-controls-'));
  await mkdir(join(root, 'models', 'table'), { recursive: true });
  await mkdir(join(root, 'copies'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(120, 7));
  await writeFile(join(root, 'models', 'table', 'table.glb'), Buffer.alloc(80, 3));
  await writeFile(join(root, 'models', 'table', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Table', main: 'table.glb' }));
  app = createApp({
    sessionToken: SESSION,
    outDir: join(root, 'state'),
    env: {},
    bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` },
    remote: { dir: join(root, 'remote'), hosts: ['127.0.0.1'], port: 0, name: 'Test computer', now: () => Date.now() + skew },
  });
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
  assert.equal((await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } })).data.ok, true);
  assert.equal((await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'copies') } })).data.ok, true);
  await call('POST', '/api/remote/enable', { on: true });
  const { data } = await call('POST', '/api/remote/offer');
  paired = await pairFrom(data.offer.uri, { name: 'Control phone' });
  assert.equal(paired.status, 201);
  target = { host: paired.host, port: paired.port, pin: paired.pin };
});

after(async () => {
  Object.assign(console, originals);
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

async function phone(method, path, { body, expect, token = paired.token } = {}) {
  const r = await phoneRequest({ ...target, method, path, body, token });
  phoneSaw.push(r.text);
  if (expect !== undefined) assert.equal(r.status, expect, `${method} ${path}: ${r.text.slice(0, 400)}`);
  const endpoint = ENDPOINTS.find((e) => e.method === method && e.path === path.split('?')[0]);
  const schema = r.status >= 400 ? SCHEMAS.errorResponse : endpoint?.response ? SCHEMAS[endpoint.response] : null;
  if (schema) assert.deepEqual(schemaProblems(schema, r.data), [], `${method} ${path} matches its schema: ${r.text.slice(0, 400)}`);
  return r;
}

const ids = {};

test('practice run, copy, retry, reset: the run panel’s controls', async () => {
  for (const m of (await phone('GET', '/v1/catalog', { expect: 200 })).data.models) ids[m.name] = m.id;
  let r = await phone('POST', '/v1/copy/practice', { body: { ids: [ids.Table, ids.chair] }, expect: 200 });
  assert.equal(r.data.kind, 'transfer');
  assert.equal(r.data.totals.models, 2);
  assert.equal(r.data.totals.transfer, 2);
  assert.deepEqual(r.data.limits.destination.provider, 'local');

  const events = await phoneEvents({ ...target, token: paired.token });
  await events.waitFor((e) => e.event === 'hello');
  // The Beta option comes as the page sends it (a folder source has nothing to switch: it is ignored there).
  await phone('POST', '/v1/copy/start', { body: { ids: [ids.Table], options: { temporarilyDownloadable: true } }, expect: 200 });
  await events.waitFor((e) => e.event === 'run' && e.data.status === 'done', 10_000);
  events.close();
  r = await phone('POST', '/v1/copy/practice', { body: { ids: [ids.Table] }, expect: 200 });
  assert.equal(r.data.models[0].action, 'skip', 'already there');

  r = await phone('POST', '/v1/copy/retry', { body: {}, expect: 200 });
  assert.ok(r.data.run, 'nothing failed: the run as it is');
  for (let i = 0; i < 200 && (await phone('GET', '/v1/copy')).data.run.status !== 'done'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await phone('POST', '/v1/copy/retry', { body: { ids: [] }, expect: 400 })).data.error.code, 'BAD_REQUEST');
  r = await phone('POST', '/v1/copy/reset', { expect: 200 });
  assert.equal(r.data.items.length, 0, 'ready to choose other models');
  const audit = new RemoteStore(join(root, 'remote')).auditLines();
  for (const event of ['copy-retry', 'copy-reset']) assert.ok(audit.some((l) => l.event === event && l.name === 'Control phone'), event);
});

test('what’s already there: start, state, cancel; “Same model”, undo, “Not the same”', async () => {
  let r = await phone('POST', '/v1/destination/check', { body: { refresh: true }, expect: 200 });
  assert.ok(['checking', 'done', 'unavailable'].includes(r.data.status), r.data.status);
  for (let i = 0; i < 100 && r.data.status === 'checking'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    r = await phone('GET', '/v1/destination/check', { expect: 200 });
  }
  assert.ok(['done', 'unavailable'].includes(r.data.status), r.data.status);
  assert.deepEqual(r.data.destination, { provider: 'local', name: 'Local folder' });
  await phone('POST', '/v1/destination/check/cancel', { expect: 200 });

  r = await phone('POST', '/v1/destination/match', { body: { id: ids.chair, verdict: 'copied', destId: 'chair-copy', destName: 'Chair copy', destUrl: 'https://example.com/chair' }, expect: 200 });
  assert.deepEqual([r.data.id, r.data.copied], [ids.chair, true]);
  let d = await phone('GET', `/v1/model?id=${encodeURIComponent(ids.chair)}`, { expect: 200 });
  assert.deepEqual([d.data.model.copy.status, d.data.model.copy.markedByHand, d.data.model.copy.url], ['copied', true, 'https://example.com/chair']);
  r = await phone('POST', '/v1/destination/match', { body: { id: ids.chair, verdict: 'undo' }, expect: 200 });
  d = await phone('GET', `/v1/model?id=${encodeURIComponent(ids.chair)}`, { expect: 200 });
  assert.equal(d.data.model.copy.status, 'not-copied');
  r = await phone('POST', '/v1/destination/match', { body: { id: ids.chair, verdict: 'not-same', destId: 'other' }, expect: 200 });
  assert.equal(r.data.copied, false);
  assert.equal((await phone('POST', '/v1/destination/match', { body: { id: ids.chair, verdict: 'delete' }, expect: 400 })).data.error.code, 'BAD_REQUEST');
  assert.equal((await phone('POST', '/v1/destination/match', { body: { id: 'no-such-model', verdict: 'copied', destId: 'x' }, expect: 404 })).data.error.code, 'NOT_FOUND');
});

test('limits and help, read only', async () => {
  let r = await phone('GET', '/v1/plan', { expect: 200 });
  assert.equal(r.data.source.provider, 'local');
  assert.equal(r.data.lepoly, null, 'no lepoly connected');
  r = await phone('GET', '/v1/help', { expect: 200 });
  assert.ok(r.data.articles.some((a) => a.slug === 'phone-remote'));
  r = await phone('GET', '/v1/help/article?slug=phone-remote', { expect: 200 });
  assert.match(r.data.markdown, /^# Phone remote/);
  assert.equal((await phone('GET', '/v1/help/article?slug=../../etc/passwd', { expect: 400 })).data.error.code, 'BAD_REQUEST');
  assert.equal((await phone('GET', '/v1/help/article?slug=no-such-article', { expect: 404 })).data.error.code, 'NOT_FOUND');
});

test('the Beta option: its state, its words, the confirmation, and “Switch them back now”', async () => {
  let r = await phone('GET', '/v1/window', { expect: 200 });
  assert.deepEqual(r.data.pending, []);
  assert.equal(r.data.texts.title, OPTION_TITLE);
  assert.equal(r.data.texts.switchable, 0);
  assert.match(r.data.disclosure[0], /^What this changes on your Sketchfab account/);
  r = await phone('POST', '/v1/window/plan', { body: { ids: [ids.Table] }, expect: 200 });
  assert.equal(r.data.count, 0, 'a folder model is never switched');
  assert.equal(r.data.title, confirmTitle(0));
  r = await phone('POST', '/v1/window/restore', { expect: 200 });
  assert.deepEqual([r.data.restored, r.data.failed], [[], []]);
});

test('accounts need a scope the person gives on the computer; the phone can ask for it', async () => {
  let r = await phone('GET', '/v1/accounts', { expect: 403 });
  assert.equal(r.data.error.code, 'SCOPE_REQUIRED');
  assert.equal((await phone('POST', '/v1/accounts/add', { body: { provider: 'lepoly', credentials: { key: KEYS[0] } }, expect: 403 })).data.error.code, 'SCOPE_REQUIRED');
  r = await phone('GET', '/v1/status', { expect: 200 });
  assert.deepEqual(r.data.device.scopes, []);

  r = await phone('POST', '/v1/accounts/request', { expect: 200 });
  assert.deepEqual(r.data, { scopes: [], requested: ['accounts'] });
  let state = (await call('GET', '/api/remote')).data;
  const device = state.devices.find((d) => d.id === paired.data.device.id);
  assert.deepEqual([device.scopes, device.requested], [[], ['accounts']]);

  state = (await call('POST', '/api/remote/scope', { device: device.id, scope: 'accounts', on: true })).data;
  assert.deepEqual(state.devices.find((d) => d.id === device.id).scopes, ['accounts']);
  assert.deepEqual(state.devices.find((d) => d.id === device.id).requested, []);
  r = await phone('GET', '/v1/status', { expect: 200 });
  assert.deepEqual(r.data.device.scopes, ['accounts']);
  assert.equal((await call('POST', '/api/remote/scope', { device: device.id, scope: 'everything', on: true })).data.ok, false);
  const audit = new RemoteStore(join(root, 'remote')).auditLines();
  assert.ok(audit.some((l) => l.event === 'scope-requested'));
  assert.ok(audit.some((l) => l.event === 'scope-granted' && l.by === 'app'));
});

test('accounts from the phone: list, add (plain and sealed), a refused key, update, test, use, swap, route, disconnect, forget', async () => {
  const events = await phoneEvents({ ...target, token: paired.token });
  await events.waitFor((e) => e.event === 'hello');
  let r = await phone('GET', '/v1/accounts', { expect: 200 });
  const folders = r.data.accounts.filter((a) => a.provider === 'local');
  assert.equal(folders.length, 2);
  assert.ok(folders.every((a) => a.who === null && a.changeable === false), 'no folder is named');
  assert.equal(r.data.platforms.find((p) => p.provider === 'local').fromPhone, false);
  assert.deepEqual(r.data.platforms.find((p) => p.provider === 'lepoly').fields.map((f) => [f.name, f.secret]), [['key', true]]);

  // A folder is chosen on the computer only.
  assert.equal((await phone('POST', '/v1/accounts/add', { body: { provider: 'local', credentials: { path: '/' } }, expect: 403 })).data.error.code, 'FORBIDDEN');

  r = await phone('POST', '/v1/accounts/add', { body: { provider: 'lepoly', credentials: { key: KEYS[0] }, label: 'Studio lepoly' }, expect: 200 });
  assert.equal(r.data.ok, true, r.text);
  const lepoly = r.data.accounts.find((a) => a.id === r.data.account);
  assert.deepEqual([lepoly.provider, lepoly.label, lepoly.status], ['lepoly', 'Studio lepoly', 'ready']);

  // Sealed with the phone's envelope key (p2d), once; the same envelope again is a replay.
  const channel = new EnvelopeChannel({ side: 'phone', kid: paired.data.device.id, keys: paired.envelopeKeys });
  const sealed = channel.seal({ credentials: { key: KEYS[1] } });
  r = await phone('POST', '/v1/accounts/add', { body: { provider: 'lepoly', sealed, label: 'Sealed lepoly' }, expect: 200 });
  assert.equal(r.data.ok, true, r.text);
  const sealedAccount = r.data.account;
  r = await phone('POST', '/v1/accounts/add', { body: { provider: 'lepoly', sealed }, expect: 400 });
  assert.match(r.data.error.message, /REPLAY/);
  r = await phone('POST', '/v1/accounts/add', { body: { provider: 'lepoly', sealed: { ...channel.seal({ credentials: { key: KEYS[1] } }), ct: sealed.ct } }, expect: 400 });
  assert.match(r.data.error.message, /TAMPERED/);

  // A key the platform refuses: said why, and the key isn't in the answer.
  r = await phone('POST', '/v1/accounts/add', { body: { provider: 'sketchfab', credentials: { token: KEYS[2] } }, expect: 200 });
  assert.equal(r.data.ok, false);
  assert.ok(r.data.errors || r.data.error);

  skew += 61_000; // a fresh rate-limit window
  r = await phone('POST', '/v1/accounts/update', { body: { account: lepoly.id, label: 'Renamed' }, expect: 200 });
  assert.equal(r.data.accounts.find((a) => a.id === lepoly.id).label, 'Renamed');
  r = await phone('POST', '/v1/accounts/test', { body: { account: lepoly.id }, expect: 200 });
  assert.equal(r.data.ok, true);
  assert.equal((await phone('POST', '/v1/accounts/test', { body: { account: 'acct-nosuchaccount' }, expect: 404 })).data.error.code, 'NOT_FOUND');

  const folderSource = r.data.sides.source;
  const folderDest = r.data.sides.destination;
  r = await phone('POST', '/v1/accounts/use', { body: { side: 'destination', account: lepoly.id, options: { libraryId: 'L1' } }, expect: 200 });
  assert.equal(r.data.ok, true, r.text);
  assert.equal(r.data.sides.destination, lepoly.id);
  r = await phone('POST', '/v1/accounts/swap', { expect: 200 });
  assert.deepEqual([r.data.ok, r.data.sides.source, r.data.sides.destination], [true, lepoly.id, folderSource]);
  r = await phone('POST', '/v1/accounts/route', { body: { source: folderSource, destination: folderDest }, expect: 200 });
  assert.deepEqual([r.data.sides.source, r.data.sides.destination], [folderSource, folderDest]);
  // The routes used lately, newest first, other than the one in use; and the route in the status.
  assert.deepEqual(r.data.recentRoutes[0], { source: lepoly.id, destination: folderSource });
  assert.ok(r.data.recentRoutes.every((x) => !(x.source === folderSource && x.destination === folderDest)));
  let status = (await phone('GET', '/v1/status', { expect: 200 })).data;
  assert.deepEqual(status.pair.accounts, { source: folderSource, destination: folderDest });
  assert.match(status.pair.summary, /^A copy, not a move: nothing on .+ is deleted, changed or unpublished/);
  assert.deepEqual((await phone('GET', '/v1/accounts', { expect: 200 })).data.recentRoutes, r.data.recentRoutes);
  r = await phone('POST', '/v1/accounts/disconnect', { body: { side: 'destination' }, expect: 200 });
  assert.equal(r.data.sides.destination, null);
  r = await phone('POST', '/v1/accounts/forget', { body: { account: sealedAccount }, expect: 200 });
  assert.equal(r.data.accounts.some((a) => a.id === sealedAccount), false);

  // Every action is audited with the account id, never a key.
  const audit = new RemoteStore(join(root, 'remote')).auditLines();
  for (const event of ['account-add', 'account-update', 'account-test', 'account-use', 'account-swap', 'account-route', 'account-disconnect', 'account-forget']) assert.ok(audit.some((l) => l.event === event), event);
  phoneSaw.push(events.text);
  events.close();
});

test('account changes are rate-limited per phone (10 a minute)', async () => {
  skew += 61_000;
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await phone('POST', '/v1/accounts/test', { body: { account: 'acct-nosuchaccount' } })).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(404));
  assert.equal(statuses[10], 429);
  // Reading the list isn't limited.
  await phone('GET', '/v1/accounts', { expect: 200 });
  skew += 61_000;
});

test('taking the scope back closes the door at once', async () => {
  await call('POST', '/api/remote/scope', { device: paired.data.device.id, scope: 'accounts', on: false });
  assert.equal((await phone('GET', '/v1/accounts', { expect: 403 })).data.error.code, 'SCOPE_REQUIRED');
  assert.ok(new RemoteStore(join(root, 'remote')).auditLines().some((l) => l.event === 'scope-removed'));
});

test('no key a phone sent is in any answer, event, remote file, audit line or console line', async () => {
  const files = [];
  for (const f of await readdir(join(root, 'remote'))) if (!f.endsWith('.pem')) files.push([f, await readFile(join(root, 'remote', f), 'utf8')]);
  assert.ok(phoneSaw.length > 40);
  for (const key of KEYS) {
    for (const text of phoneSaw) assert.equal(text.includes(key), false, `"${key}" reached the phone: ${text.slice(0, 300)}`);
    for (const [name, text] of files) assert.equal(text.includes(key), false, `"${key}" is in remote/${name}`);
    for (const line of consoleSaw) assert.equal(line.includes(key), false, `"${key}" was logged: ${line.slice(0, 300)}`);
  }
  for (const text of phoneSaw) assert.doesNotMatch(text, /"(credentials|envVars|origin)":/);
  for (const text of phoneSaw) assert.equal(text.includes(root), false, 'no folder of this computer');
});
