// What "Make them downloadable just for this copy" tells people (Beta): what it changes on the
// Sketchfab account, on every surface; the credits it may use against those left (and only that many
// switched); licenses lent; the change record (sketchfab-changes.csv/.json); and failures that say
// what state the model is in now and how to fix it by hand, with its link.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../src/providers/index.js';
import { Transfer } from '../src/transfer.js';
import { Sketchfab } from '../src/sketchfab.js';
import { createApp } from '../src/server.js';
import { createMcpServer, TOOLS } from '../src/mcp.js';
import { windowDisclosure, windowSummary } from '../src/cli.js';
import { CHANGES_FILE, DISCLOSURE, DownloadWindow, readCredits, switchPlan } from '../src/download-window.js';
import { AUTH, SESSION, startFakes, windowFake } from './fakes.js';
import { checked } from './json-schema.js';

const FAST = { restoreBackoffMs: 5, pollMs: 5, readyTimeoutMs: 3000 };
const SWITCH_BACK = /open https:\/\/sketchfab\.com\/3d-models\/(\w+) → click Edit Properties → under Download, change Free to No → (.* → )?click Save Changes/;
const DO_IT_YOURSELF = /Download 3D Model.*Edit Properties → Download: Free.*Save Changes/;
let fakes;
let root;
let n = 0;
before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-window-disclosure-'));
});
after(async () => {
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

const client = () => new Sketchfab('sf-token', { base: `${fakes.base}/sf` });

async function setup(models, options = {}) {
  const W = windowFake(fakes.state.sketchfab, models, options);
  const dir = join(root, `run-${++n}`);
  const source = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
  await source.connect();
  const destination = createProvider('local', { path: join(dir, 'out') });
  await destination.connect();
  DownloadWindow.for(join(dir, 'state'), FAST);
  const transfer = new Transfer({ source, destination, stateDir: join(dir, 'state'), concurrency: 1 });
  const all = await source.listModels();
  const byId = new Map(all.map((m) => [m.sourceId, m]));
  return { W, dir, transfer, state: join(dir, 'state'), models: models.map((m) => byId.get(m.uid)) };
}
const itemOf = (transfer, uid) => [...transfer.items.values()].find((i) => i.sourceId === uid);

// ---- the words ------------------------------------------------------------------------------------

test('the disclosure names every change: the setting, the lent license, credits, visibility, how long, who, Pro', () => {
  const text = DISCLOSURE.join('\n');
  for (const must of [/Download: No → Free, then back to No/, /lent CC BY-NC-ND/, /keeps that license/, /view-only credit/, /Visibility: never changed.*stays public/, /Private, password-protected, draft and Store models are never touched and stay “No download”/, /few seconds/, /anyone signed in to Sketchfab who can see the model/, /Pro plans and up.*switches nothing/, /sketchfab-changes\.csv/]) {
    assert.match(text, must);
  }
});

test('credits: enough, fewer than the models (only the first M, in copy order), unknown, and unlicensed models named', async () => {
  const models = Array.from({ length: 9 }, (_, i) => ({ name: `M${i + 1}`, license: i < 8 ? null : 'by' }));
  const enough = switchPlan(models, { credits: { remaining: 10, renewsAt: '2027-01-05T00:00:00Z' } });
  assert.equal(enough.lines[0], 'Switching back uses up to 9 view-only credits; this account has 10 left (renews 2027-01-05).');
  assert.equal(enough.switching, 9);
  assert.match(enough.lines[1], /^8 of them have no license, and will be lent CC BY-NC-ND .* keeps that license: M1, M2, M3, M4, M5, M6 and 2 more\.$/);

  const few = switchPlan(models, { credits: { remaining: 3, renewsAt: '2027-01-05' } });
  assert.equal(few.switching, 3);
  assert.deepEqual(few.leftOut, ['M4', 'M5', 'M6', 'M7', 'M8', 'M9']);
  assert.equal(few.lines[1], 'Only the first 3 will be switched and copied; the other 6 will be left as “No download”.');
  assert.match(few.lines[2], /^3 of them have no license.*: M1, M2, M3\.$/, 'only the switched ones are lent a license');
  assert.match(switchPlan(models, { credits: { remaining: 0 } }).lines[1], /None can be switched now, so all 9 will be left as “No download”/);

  const W = windowFake(fakes.state.sketchfab, []);
  W.accountFails = true;
  const failing = await readCredits(client());
  assert.match(failing.creditsError, /unavailable/);
  const plan = switchPlan(models, failing);
  assert.match(plan.lines[0], /^Couldn’t read this account’s view-only credits \(.*\)\. Switching back uses up to 9 credits/);
  assert.equal(plan.switching, 9, 'the user still decides');
  W.accountFails = false;
  assert.deepEqual(await readCredits(client()), { credits: { remaining: 10, renewsAt: '2027-01-05' }, creditsError: null });
});

// ---- the engine -------------------------------------------------------------------------------------

test('a run switches at most one model per credit left when it began, in copy order; the rest say how to do it yourself', async () => {
  const { W, transfer, models, state } = await setup([{ uid: 'cr1', name: 'First' }, { uid: 'cr2', name: 'Second', license: null }, { uid: 'cr3', name: 'Third' }]);
  W.credits = { remaining: 2, renews_at: '2027-01-05' };
  W.creditsCharged = false; // even if Sketchfab didn't count them, the run keeps to its budget
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  const run = await transfer.settled();
  assert.equal(itemOf(transfer, 'cr1').stage, 'done');
  assert.equal(itemOf(transfer, 'cr2').stage, 'done');
  const third = itemOf(transfer, 'cr3');
  assert.equal(third.error.code, 'NO_VIEW_ONLY_CREDITS');
  assert.match(third.error.message, /Now: unchanged, still not downloadable\./);
  assert.match(third.error.message, /https:\/\/sketchfab\.com\/3d-models\/cr3/);
  assert.match(third.error.message, DO_IT_YOURSELF);
  assert.equal(run.downloadWindow.switched, 2);
  assert.equal(W.models.get('cr3').isDownloadable, false);

  // The change record: in the summary, and in the run folder as CSV and JSON, without keys.
  assert.deepEqual(run.downloadWindow.changes.map((c) => [c.model, c.download, c.license, c.now]), [
    ['First', 'No → Free → No', 'CC BY (unchanged)', 'Not downloadable, as before'],
    ['Second', 'No → Free → No', 'none → CC BY-NC-ND (lent) → none', 'Not downloadable, as before'],
  ]);
  assert.ok(run.downloadWindow.changes.every((c) => c.switchedOn && c.switchedBack && c.link.startsWith('https://sketchfab.com/')));
  assert.equal(run.downloadWindow.record, join(state, `${CHANGES_FILE}.csv`));
  const csv = await readFile(join(state, `${CHANGES_FILE}.csv`), 'utf8');
  assert.match(csv, /^model,uid,link,download,license,switchedOn,switchedBack,downloadableSeconds,now,whatToDo\n/);
  assert.match(csv, /Second,cr2,https:\/\/sketchfab\.com\/3d-models\/cr2,No → Free → No,none → CC BY-NC-ND \(lent\) → none,/);
  const json = await readFile(join(state, `${CHANGES_FILE}.json`), 'utf8');
  assert.equal(JSON.parse(json).changes.length, 2);
  assert.ok(!csv.includes('sf-token') && !json.includes('sf-token'));
  assert.ok(windowSummary(run.downloadWindow).some((line) => line === `Record of every change made to Sketchfab: ${join(state, `${CHANGES_FILE}.csv`)}`), 'the CLI prints its path');
});

test('failures say what state the model is in now, with its link and the steps', async () => {
  // Couldn't switch back: still downloadable, with the steps to switch it back by hand.
  let s = await setup([{ uid: 'fl1', name: 'Sticky', license: null }], { failRevert: new Map([['fl1', Infinity]]) });
  await s.transfer.start(s.models, { format: 'glb', temporarilyDownloadable: true });
  let run = await s.transfer.settled();
  assert.match(itemOf(s.transfer, 'fl1').note, SWITCH_BACK);
  assert.match(itemOf(s.transfer, 'fl1').note, /under License, set it back to none/);
  assert.match(run.downloadWindow.unrestored[0].steps, SWITCH_BACK);
  const row = run.downloadWindow.changes[0];
  assert.equal(row.now, 'Still downloadable');
  assert.match(row.whatToDo, SWITCH_BACK);
  assert.match(await readFile(join(s.state, `${CHANGES_FILE}.csv`), 'utf8'), /Still downloadable,"To switch it back yourself: open https:\/\/sketchfab\.com\/3d-models\/fl1/);
  s.W.failRevert.set('fl1', 0);
  await DownloadWindow.for(s.state).restoreAll();

  // Couldn't switch on: switched back (unchanged), with the steps to download it yourself.
  s = await setup([{ uid: 'fl2', name: 'Refused' }]);
  s.W.failOpen.add('fl2');
  await s.transfer.start(s.models, { format: 'glb', temporarilyDownloadable: true });
  run = await s.transfer.settled();
  const refused = itemOf(s.transfer, 'fl2').error.message;
  assert.match(refused, /Now: switched back, not downloadable, as before\./);
  assert.match(refused, /https:\/\/sketchfab\.com\/3d-models\/fl2/);
  assert.match(refused, DO_IT_YOURSELF);
  assert.equal(run.downloadWindow.changes[0].download, 'No (Sketchfab refused the switch; unchanged)');

  // Never touched: private, Store.
  s = await setup([{ uid: 'fl3', name: 'Secret', isPrivate: true }, { uid: 'fl4', name: 'For sale', price: 500 }]);
  await s.transfer.start(s.models.filter(Boolean), { format: 'glb', temporarilyDownloadable: true });
  await s.transfer.settled();
  for (const item of s.transfer.items.values()) {
    if (!item.error) continue;
    assert.match(item.error.message, /Now: unchanged, still not downloadable\. To download it yourself: .*https:\/\/sketchfab\.com\/3d-models\//);
  }
  assert.equal(s.W.log.filter((e) => e.op === 'patch').length, 0);
});

// ---- the app ------------------------------------------------------------------------------------------

test('app: the disclosure is in the session, the confirmation’s numbers come from the account, and the record downloads', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'ap1', name: 'One' }]);
  W.credits = { remaining: 1, renews_at: '2027-01-05' };
  const outDir = join(root, 'app');
  DownloadWindow.for(outDir, FAST);
  const app = createApp({ sessionToken: SESSION, outDir, env: {}, bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` } });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  const call = (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, data: /json/.test(res.headers['content-type']) ? JSON.parse(text) : null }));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  try {
    assert.deepEqual((await call('GET', '/api/session')).data.downloadWindow.disclosure, DISCLOSURE);
    const models = [{ name: 'One', license: null }, { name: 'Two', license: 'CC Attribution' }];
    // Not connected yet: says so, and still lets the user decide.
    let plan = (await call('POST', '/api/download-window/plan', { models })).data;
    assert.match(plan.lines[0], /^Couldn’t read this account’s view-only credits \(Sketchfab isn’t connected\)/);
    await call('POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: 'sf-token' } });
    plan = (await call('POST', '/api/download-window/plan', { models })).data;
    assert.equal(plan.lines[0], 'Switching back uses up to 2 view-only credits; this account has 1 left (renews 2027-01-05).');
    assert.equal(plan.lines[1], 'Only the first 1 will be switched and copied; the other 1 will be left as “No download”.');
    assert.match(plan.lines[2], /^1 of them has no license, and will be lent CC BY-NC-ND .*: One\.$/);
    W.accountFails = true;
    plan = (await call('POST', '/api/download-window/plan', { models })).data;
    assert.match(plan.lines[0], /^Couldn’t read this account’s view-only credits/);
    W.accountFails = false;
    const csv = await call('GET', '/api/download-window/changes.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-disposition'], /sketchfab-changes\.csv/);
    assert.match(csv.text, /^model,uid,link,/);
    // Without the session: refused like every route.
    const anon = await new Promise((resolve) => request({ host: '127.0.0.1', port, method: 'POST', path: '/api/download-window/plan', headers: { host: `127.0.0.1:${port}` } }, (res) => resolve(res.statusCode)).end());
    assert.ok([401, 403].includes(anon), String(anon));
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('web: the panel, the confirmation’s numbers and licenses, the change list and the steps are wired', async () => {
  const js = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  for (const must of ['What this changes on your Sketchfab account', "'/api/download-window/plan'", 'disclosurePanel()', 'Changes made to Sketchfab', '/api/download-window/changes.csv', 'sketchfab-doing-it-yourself', 'e.steps', 'u.steps']) assert.ok(js.includes(must), must);
});

// ---- the command line and MCP ---------------------------------------------------------------------------

test('CLI: before the y/N, the disclosure, then credits and lent licenses', async () => {
  const W = windowFake(fakes.state.sketchfab, []);
  W.credits = { remaining: 1, renews_at: '2027-01-05' };
  const { lines, plan } = await windowDisclosure([{ name: 'A', license: null }, { name: 'B', license: 'CC BY' }], client());
  const text = lines.join('\n');
  assert.ok(text.startsWith(`Beta: ${DISCLOSURE[0]}`));
  for (const line of DISCLOSURE.slice(1)) assert.ok(text.includes(line), line);
  assert.match(text, /Switching back uses up to 2 view-only credits; this account has 1 left \(renews 2027-01-05\)\./);
  assert.match(text, /Only the first 1 will be switched/);
  assert.match(text, /1 of them has no license.*: A\./);
  assert.equal(plan.switching, 1);
});

test('MCP: the disclosure in start_copy’s and the flag’s descriptions, and in plan_copy’s result', async () => {
  const start = TOOLS.find((t) => t.name === 'start_copy');
  for (const line of DISCLOSURE) {
    assert.ok(start.description.includes(line), line);
    assert.ok(start.inputSchema.properties.temporarily_downloadable.description.includes(line), line);
  }
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'mp1', name: 'No license', license: null }, { uid: 'mp2', name: 'Licensed' }]);
  W.credits = { remaining: 1, renews_at: '2027-01-05' };
  const outDir = join(root, 'mcp');
  const prepare = async (pair, args) => {
    const source = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
    await source.connect();
    const destination = createProvider('local', { path: join(root, 'mcp-out') });
    await destination.connect();
    const models = (await source.listModels()).filter((m) => m.sourceId.startsWith('mp'));
    return { source, destination, library: null, models, transfer: new Transfer({ source, destination, stateDir: outDir }), options: { format: 'glb', ...(args['temporarily-downloadable'] ? { temporarilyDownloadable: true } : {}) }, dryRun: true };
  };
  const waiting = new Map();
  const s = createMcpServer({ env: { SKETCHFAB_API_TOKEN: 'sf-token' }, outDir, log: () => {}, prepare, send: (m) => waiting.get(m.id)?.(m) });
  const result = await new Promise((resolve) => {
    waiting.set(1, resolve);
    s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan_copy', arguments: { from: 'sketchfab', to: 'local', temporarily_downloadable: true } } });
  });
  const out = checked('plan_copy', result.result).structuredContent;
  assert.deepEqual(out.downloadWindow.disclosure, DISCLOSURE);
  assert.equal(out.downloadWindow.count, 2);
  assert.equal(out.downloadWindow.switching, 1);
  assert.equal(out.downloadWindow.leftOut.length, 1);
  assert.deepEqual(out.downloadWindow.credits, { remaining: 1, renewsAt: '2027-01-05' });
  assert.match(out.note, /Switching back uses up to 2 view-only credits; this account has 1 left/);
  assert.match(out.note, /tell the user everything in downloadWindow\.disclosure/);
  assert.equal(W.log.filter((e) => e.op === 'patch').length, 0, 'a plan changes nothing');
});
