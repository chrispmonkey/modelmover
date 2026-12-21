// The Beta download window from each surface, against the fakes: the Sketchfab → lepoly move
// (Migrator), the app's routes (start-up recovery, the notice, Switch back, the practice run), the
// command line's flag and restore-downloads, and the MCP server's argument, status and tool.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { request } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sketchfab } from '../src/sketchfab.js';
import { Lepoly } from '../src/lepoly.js';
import { Migrator } from '../src/migrator.js';
import { Transfer } from '../src/transfer.js';
import { createApp } from '../src/server.js';
import { createProvider } from '../src/providers/index.js';
import { createMcpServer, TOOLS } from '../src/mcp.js';
import { DownloadWindow, JOURNAL_FILE } from '../src/download-window.js';
import { recoverWindow, windowSummary, windowLine } from '../src/cli.js';
import { AUTH, SESSION, startFakes, windowFake } from './fakes.js';
import { checked } from './json-schema.js';

const BIN = fileURLToPath(new URL('../bin/modelmover.js', import.meta.url));
const FAST = { restoreBackoffMs: 5, pollMs: 5, readyTimeoutMs: 3000 };
let fakes;
let root;
before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-window-surfaces-'));
});
after(async () => {
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

const sketchfab = () => new Sketchfab('sf-token', { base: `${fakes.base}/sf` });
const patches = (W) => W.log.filter((e) => e.op === 'patch');

/** A journal as a crash leaves it: `uid` switched and not switched back. */
async function crashedJournal(dir, uid, license = 'by') {
  await mkdir(dir, { recursive: true });
  const entry = { uid, name: `Model ${uid}`, url: '', editUrl: `https://sketchfab.com/3d-models/${uid}`, original: { isDownloadable: false, license }, licenseSet: null, state: 'open', openedAt: new Date(Date.now() - 60_000).toISOString(), attempts: 0 };
  await writeFile(join(dir, JOURNAL_FILE), JSON.stringify({ schema: 'modelmover/download-window@1', owner: { id: 'me1', username: 'ann' }, entries: { [uid]: entry } }));
}

test('Sketchfab → lepoly move (Migrator): models with no download are switched one at a time and back', async () => {
  const W = windowFake(fakes.state.sketchfab, [
    { uid: 'mv1', name: 'Move one', downloadMs: 40 },
    { uid: 'mv2', name: 'Move two', license: 'by-nc', downloadMs: 40 },
    { uid: 'mv3', name: 'Draft', publishedAt: null },
  ]);
  const outDir = join(root, 'migrator');
  DownloadWindow.for(outDir, FAST);
  const client = sketchfab();
  const migrator = new Migrator({ sketchfab: client, lepoly: new Lepoly('lp_fake-key-for-tests', { base: `${fakes.base}/lp` }), outDir, concurrency: 3 });
  const models = (await client.listModels()).filter((m) => m.uid.startsWith('mv'));
  assert.ok(models.every((m) => !m.available && m.isDownloadable === false), 'listed as not downloadable');
  const done = new Promise((resolve) => migrator.on('run', (run) => run.status === 'done' && resolve(run)));
  await migrator.start(models, { libraryId: 'DEST', format: 'glb', keepFiles: false, mapCollections: false, temporarilyDownloadable: true });
  const run = await done;
  assert.equal(migrator.items.get('mv1').stage, 'done');
  assert.equal(migrator.items.get('mv2').stage, 'done');
  assert.equal(migrator.items.get('mv3').error.code, 'DRAFT_MODEL', 'a draft is never switched');
  assert.equal(W.maxOpen, 1);
  assert.deepEqual([...W.models.values()].map((m) => [m.uid, m.isDownloadable, m.license]), [['mv1', false, 'by'], ['mv2', false, 'by-nc'], ['mv3', false, 'by']]);
  assert.equal(run.downloadWindow.switched, 2);
  assert.equal(run.downloadWindow.restored, 2);
  assert.equal(run.downloadWindow.leftDownloadable, 0);
  assert.match(migrator.items.get('mv1').note, /Made downloadable for/);
});

test('Migrator without the option: models with no download fail at once, nothing is changed', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'mv1', name: 'Move one' }]);
  const client = sketchfab();
  const migrator = new Migrator({ sketchfab: client, lepoly: new Lepoly('lp_fake-key-for-tests', { base: `${fakes.base}/lp` }), outDir: join(root, 'migrator-off') });
  const models = (await client.listModels()).filter((m) => m.uid === 'mv1');
  const done = new Promise((resolve) => migrator.on('run', (run) => run.status === 'done' && resolve(run)));
  await migrator.start(models, { libraryId: 'DEST', keepFiles: false, mapCollections: false });
  await done;
  assert.equal(migrator.items.get('mv1').error.code, 'NO_ARCHIVE');
  assert.equal(patches(W).length, 0);
});

// ---- the app ------------------------------------------------------------------------------------

function caller(port) {
  return (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, data: text ? JSON.parse(text) : null, text });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
}

test('app: a journal left by a crash shows at start-up and is switched back once Sketchfab connects', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'cr1', name: 'Crashed', license: 'by-nc' }, { uid: 'ap1', name: 'App one' }, { uid: 'ok1', name: 'Free', isDownloadable: true }]);
  W.models.get('cr1').isDownloadable = true; // left switched by the crash
  const outDir = join(root, 'app-state');
  await crashedJournal(outDir, 'cr1', 'by-nc');
  DownloadWindow.for(outDir, FAST);
  const app = createApp({ sessionToken: SESSION, outDir, env: {}, bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` } });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  const call = caller(port);
  try {
    let session = (await call('GET', '/api/session')).data;
    assert.equal(session.downloadWindow.pending.length, 1, 'said at once, before anything is connected');
    assert.equal(session.downloadWindow.pending[0].editUrl, 'https://sketchfab.com/3d-models/cr1');
    // Switch back with no Sketchfab account at hand: says what to do, changes nothing.
    const early = (await call('POST', '/api/download-window/restore', {})).data;
    assert.equal(early.needsSketchfab, true);
    assert.equal(W.models.get('cr1').isDownloadable, true);

    const r = await call('POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: 'sf-token' } });
    assert.equal(r.data.ok, true);
    let state;
    for (let i = 0; i < 200; i++) {
      state = (await call('GET', '/api/download-window')).data;
      if (!state.pending.length && state.lastRecovery) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(state.pending, []);
    assert.equal(state.lastRecovery.auto, true);
    assert.deepEqual(state.lastRecovery.restored.map((x) => x.uid), ['cr1']);
    assert.equal(W.models.get('cr1').isDownloadable, false);
    assert.equal(W.models.get('cr1').license, 'by-nc');

    // The catalog says which models could be switched; the practice run counts them and changes nothing.
    await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'app-out') } });
    const listed = (await call('GET', '/api/source/models')).data;
    assert.equal(listed.find((m) => m.id === 'ap1').switchable, true);
    assert.equal(listed.find((m) => m.id === 'ok1').switchable, false);
    const before = patches(W).length;
    const off = (await call('POST', '/api/transfer/dry-run', { ids: ['ap1'] })).data;
    assert.equal(off.totals.fail, 1);
    const on = (await call('POST', '/api/transfer/dry-run', { ids: ['ap1', 'ok1'], options: { temporarilyDownloadable: true } })).data;
    assert.equal(on.totals.temporary, 1);
    assert.equal(on.totals.transfer, 2);
    assert.equal(patches(W).length, before, 'the practice run changes nothing');

    // A real copy through the app.
    const started = await call('POST', '/api/transfer', { ids: ['ap1'], options: { temporarilyDownloadable: true } });
    assert.equal(started.status, 200, started.text);
    let snap;
    for (let i = 0; i < 300; i++) {
      snap = (await call('GET', '/api/transfer')).data;
      if (snap.run.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(snap.run.counts.done, 1);
    assert.equal(snap.run.downloadWindow.restored, 1);
    assert.equal(snap.run.options.temporarilyDownloadable, true);
    assert.equal(W.models.get('ap1').isDownloadable, false);
    session = (await call('GET', '/api/session')).data;
    assert.deepEqual(session.downloadWindow.pending, []);
    assert.ok(!(await readFile(join(outDir, JOURNAL_FILE), 'utf8')).includes('sf-token'), 'no key in the journal');
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('app: recoverDownloads() at start-up switches back with a saved or environment key', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'cr2', name: 'Crashed two' }]);
  W.models.get('cr2').isDownloadable = true;
  const outDir = join(root, 'app-state-2');
  await crashedJournal(outDir, 'cr2');
  DownloadWindow.for(outDir, FAST);
  const app = createApp({ sessionToken: SESSION, outDir, env: { SKETCHFAB_API_TOKEN: 'sf-token' }, bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` } });
  await app.connectFromEnv(); // only Sketchfab is set: held, not connected as a pair
  const result = await app.recoverDownloads();
  assert.deepEqual(result.restored.map((r) => r.uid), ['cr2']);
  assert.equal(W.models.get('cr2').isDownloadable, false);
});

// ---- the command line -----------------------------------------------------------------------------

function cli(args, env = {}, cwd = root) {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, HOME: root, MODELMOVER_NO_KEYCHAIN: '1', ...env }, timeout: 20_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr, out: stdout + stderr });
    });
  });
}

test('CLI: --temporarily-downloadable is documented, and refused for a source other than Sketchfab', async () => {
  const help = await cli(['--help']);
  assert.match(help.stdout, /--temporarily-downloadable/);
  assert.match(help.stdout, /restore-downloads/);
  await mkdir(join(root, 'cli-models'), { recursive: true });
  await writeFile(join(root, 'cli-models', 'a.glb'), Buffer.from('glTF-a'));
  const r = await cli(['migrate', '--from', 'local', '--from-dir', join(root, 'cli-models'), '--to', 'local', '--to-dir', join(root, 'cli-out'), '--temporarily-downloadable', '--yes']);
  assert.equal(r.code, 2);
  assert.match(r.out, /--temporarily-downloadable is for copies from Sketchfab/);
});

test('CLI: restore-downloads with nothing left says so and touches nothing', async () => {
  const r = await cli(['restore-downloads', '--out', join(root, 'empty-state')], { SKETCHFAB_API_TOKEN: 'sf-token-not-used' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /Nothing to switch back/);
});

test('CLI helpers: start-up recovery on stderr, the progress lines and the closing summary', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'cr3', name: 'Crashed three' }]);
  W.models.get('cr3').isDownloadable = true;
  const dir = join(root, 'cli-recover');
  await crashedJournal(dir, 'cr3');
  DownloadWindow.for(dir, FAST);
  const lines = [];
  const result = await recoverWindow(dir, sketchfab(), { log: (t) => lines.push(t) });
  assert.equal(result.restored.length, 1);
  assert.match(lines[0], /earlier run left 1 Sketchfab model downloadable/);
  assert.match(lines[1], /Switched back 1 model: Model cr3/);
  assert.equal(await recoverWindow(dir, sketchfab(), { log: (t) => lines.push(t) }), null, 'nothing more to say');

  assert.deepEqual(windowSummary({ switched: 3, restored: 3, leftDownloadable: 0, unrestored: [], longestMs: 4200, averageMs: 3100 }), ['3 switched back, 0 left downloadable. Each was downloadable for 3.1 s on average (longest 4.2 s).']);
  const left = windowSummary({ switched: 1, restored: 0, leftDownloadable: 1, unrestored: [{ name: 'X', editUrl: 'https://sketchfab.com/3d-models/x', error: 'refused' }], longestMs: null, averageMs: null });
  assert.match(left[1], /X is still downloadable.*open https:\/\/sketchfab\.com\/3d-models\/x → click Edit Properties → under Download, change Free to No → click Save Changes.*restore-downloads/);
  assert.equal(windowLine({ name: 'A', window: 'opening' }), '  ↺ A: opening download…');
  assert.equal(windowLine({ name: 'A', window: 'closed', exposedMs: 2500 }), '  ↺ A: switched back after 2.5 s');
  assert.equal(windowLine({ name: 'A', window: 'downloading' }), null);
});

// ---- MCP ----------------------------------------------------------------------------------------------

function mcp(options) {
  const waiting = new Map();
  const s = createMcpServer({ env: { SKETCHFAB_API_TOKEN: 'sf-token' }, log: () => {}, send: (message) => waiting.get(message.id)?.(message), ...options });
  let next = 0;
  const requestMcp = (method, params) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      s.handle({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
  return { call: async (name, args = {}) => checked(name, (await requestMcp('tools/call', { name, arguments: args })).result), requestMcp };
}

test('MCP: start_copy takes temporarily_downloadable (off by default), described as changing the source', () => {
  const start = TOOLS.find((t) => t.name === 'start_copy');
  const arg = start.inputSchema.properties.temporarily_downloadable;
  assert.equal(arg.type, 'boolean');
  assert.equal(arg.default, false);
  assert.match(arg.description, /anyone who can see the model on Sketchfab can download it/);
  assert.match(start.description, /unless temporarily_downloadable is true/);
  assert.deepEqual(start.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  const restore = TOOLS.find((t) => t.name === 'restore_downloads');
  assert.equal(restore.annotations.readOnlyHint, false);
  assert.equal(restore.annotations.idempotentHint, true);
  assert.equal(TOOLS.find((t) => t.name === 'plan_copy').annotations.readOnlyHint, true);
});

test('MCP: a copy with temporarily_downloadable switches back what a crash left first, then reports its windows', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'mc1', name: 'MCP one' }, { uid: 'cr4', name: 'Crashed four' }]);
  W.models.get('cr4').isDownloadable = true;
  const outDir = join(root, 'mcp-state');
  await crashedJournal(outDir, 'cr4');
  DownloadWindow.for(outDir, FAST);
  const seen = [];
  // prepare as the CLI's, with the fakes' addresses: records what the tool asked for.
  const prepare = async (pair, args) => {
    seen.push(args);
    const source = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
    await source.connect();
    const destination = createProvider('local', { path: join(root, 'mcp-out') });
    await destination.connect();
    const models = (await source.listModels()).filter((m) => m.sourceId === 'mc1');
    return { source, destination, library: null, models, transfer: new Transfer({ source, destination, stateDir: outDir }), options: { format: 'glb', ...(args['temporarily-downloadable'] ? { temporarilyDownloadable: true } : {}) }, dryRun: false };
  };
  const { call } = mcp({ outDir, prepare, sketchfab: () => sketchfab() });

  const plan = await call('plan_copy', { from: 'sketchfab', to: 'local', temporarily_downloadable: true });
  assert.equal(plan.structuredContent.totals.temporary, 1);
  assert.equal(plan.structuredContent.leftDownloadable.length, 1, 'the practice run lists what a crash left, and changes nothing');
  assert.equal(W.models.get('cr4').isDownloadable, true);

  const started = await call('start_copy', { from: 'sketchfab', to: 'local', temporarily_downloadable: true, wait_seconds: 10 });
  assert.equal(seen.at(-1)['temporarily-downloadable'], true);
  const out = started.structuredContent;
  assert.equal(out.finished, true, JSON.stringify(out));
  assert.deepEqual(out.recovered.restored.map((r) => r.uid), ['cr4']);
  assert.equal(out.downloadWindow.restored, 1);
  assert.equal(out.downloadWindow.leftDownloadable, 0);
  assert.equal(W.models.get('mc1').isDownloadable, false);
  assert.equal(W.models.get('cr4').isDownloadable, false);

  const again = await call('restore_downloads', {});
  assert.match(again.structuredContent.note, /Nothing to switch back/);
  // Off by default: no PATCH at all.
  const before = patches(W).length;
  await call('start_copy', { from: 'sketchfab', to: 'local', wait_seconds: 10 });
  assert.equal(seen.at(-1)['temporarily-downloadable'], false);
  assert.equal(patches(W).length, before);
});

test('MCP: restore_downloads switches back what is left, and says what it couldn’t', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'cr5', name: 'Crashed five' }], { failRevert: new Map([['cr5', Infinity]]) });
  W.models.get('cr5').isDownloadable = true;
  const outDir = join(root, 'mcp-restore');
  await crashedJournal(outDir, 'cr5');
  DownloadWindow.for(outDir, FAST);
  const { call } = mcp({ outDir, sketchfab: () => sketchfab() });
  const stuck = await call('restore_downloads', {});
  assert.equal(stuck.structuredContent.failed[0].editUrl, 'https://sketchfab.com/3d-models/cr5');
  assert.match(stuck.structuredContent.note, /still downloadable/);
  W.failRevert.set('cr5', 0);
  const fixed = await call('restore_downloads', {});
  assert.deepEqual(fixed.structuredContent.restored.map((r) => r.uid), ['cr5']);
  assert.equal(W.models.get('cr5').isDownloadable, false);
});
