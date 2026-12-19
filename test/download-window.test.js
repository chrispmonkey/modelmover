// "Make them downloadable just for this copy, then switch back" (Beta) against a fake Sketchfab that
// tracks each model's downloadability and license: one model at a time, switched back after a
// success and after a failure, on stop and pause, after a crash (the journal), a switch back that
// fails, practice runs that change nothing, models it must never touch, and no key on disk.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../src/providers/index.js';
import { Transfer } from '../src/transfer.js';
import { DownloadWindow, JOURNAL_FILE, FALLBACK_LICENSE } from '../src/download-window.js';
import { Sketchfab } from '../src/sketchfab.js';
import { startFakes, windowFake } from './fakes.js';

let fakes;
let root;
let n = 0;
before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-window-'));
});
after(async () => {
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

const FAST = { restoreBackoffMs: 5, pollMs: 5, readyTimeoutMs: 3000 };

/** A Sketchfab → Local transfer over the window fake, with a fresh state folder. */
async function setup(models, options = {}, { concurrency = 3 } = {}) {
  const W = windowFake(fakes.state.sketchfab, models, options);
  const dir = join(root, `run-${++n}`);
  const source = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
  await source.connect();
  const destination = createProvider('local', { path: join(dir, 'out') });
  await destination.connect();
  DownloadWindow.for(join(dir, 'state'), FAST); // the test's timings; the transfer then shares this window
  const transfer = new Transfer({ source, destination, stateDir: join(dir, 'state'), concurrency });
  const all = await source.listModels();
  const ids = new Set(models.map((m) => m.uid));
  return { W, dir, transfer, models: all.filter((m) => ids.has(m.sourceId)), journal: join(dir, 'state', JOURNAL_FILE) };
}

const patches = (W, uid) => W.log.filter((e) => e.op === 'patch' && (!uid || e.uid === uid));
const itemOf = (transfer, uid) => [...transfer.items.values()].find((i) => i.sourceId === uid);
const readJournal = async (path) => JSON.parse(await readFile(path, 'utf8'));

test('off by default: a model Sketchfab won’t hand over fails, and nothing is changed', async () => {
  const { W, transfer, models } = await setup([{ uid: 'nd1', name: 'Locked' }]);
  await transfer.start(models, { format: 'glb' });
  const run = await transfer.settled();
  assert.equal(run.counts.failed, 1);
  assert.equal(patches(W).length, 0, 'no PATCH without the option');
  assert.equal(run.downloadWindow, null);
});

test('just in time: one model downloadable at a time, each switched back right after its download, license restored exactly', async () => {
  const { W, transfer, models, journal } = await setup([
    { uid: 'nd1', name: 'Locked one', license: 'by-nc', downloadMs: 60 },
    { uid: 'nd2', name: 'Locked two', license: null, downloadMs: 60 }, // no license: one is lent for the window
    { uid: 'nd3', name: 'Locked three', license: 'by', downloadMs: 60 },
    { uid: 'ok1', name: 'Already free', isDownloadable: true },
    { uid: 'shop', name: 'For sale', license: 'st', price: 1200 },
  ]);
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  const run = await transfer.settled();

  assert.equal(W.maxOpen, 1, 'never more than one model downloadable by a switch at once');
  for (const uid of ['nd1', 'nd2', 'nd3']) {
    const m = W.models.get(uid);
    assert.equal(m.isDownloadable, false, `${uid} switched back`);
    assert.equal(m.license, W.original.get(uid).license, `${uid}'s license is what it was`);
    assert.equal(itemOf(transfer, uid).stage, 'done', `${uid} copied`);
    // Its own sequence: switched on, file fetched while on, switched off. Nothing of another model in between.
    const own = W.log.filter((e) => e.uid === uid);
    const on = own.findIndex((e) => e.op === 'patch' && e.body.isDownloadable === true);
    const file = own.findIndex((e) => e.op === 'file');
    const off = own.findIndex((e) => e.op === 'patch' && e.body.isDownloadable === false);
    assert.ok(on >= 0 && on < file && file < off, `${uid}: on, download, off`);
    const start = W.log.indexOf(own[on]);
    const end = W.log.indexOf(own[off]);
    assert.ok(!W.log.slice(start, end).some((e) => e.op === 'patch' && e.uid !== uid), 'no other model is switched while one is open');
    assert.match(itemOf(transfer, uid).note, /Made downloadable for [\d.]+ s, then switched back/);
    assert.ok(Number.isFinite(itemOf(transfer, uid).exposedMs));
  }
  assert.deepEqual(patches(W, 'nd2').map((p) => p.body), [{ isDownloadable: true }, { isDownloadable: true, license: FALLBACK_LICENSE }, { isDownloadable: false, license: null }]);
  assert.equal(patches(W, 'ok1').length, 0, 'an already downloadable model is never touched');
  assert.equal(patches(W, 'shop').length, 0, 'a store model is never touched');
  assert.equal(itemOf(transfer, 'shop').error.code, 'STORE_MODEL');
  assert.equal(itemOf(transfer, 'ok1').stage, 'done');

  const s = run.downloadWindow;
  assert.equal(s.switched, 3);
  assert.equal(s.restored, 3);
  assert.equal(s.leftDownloadable, 0);
  assert.ok(s.longestMs >= 50 && s.longestMs < 5000, `measured window ${s.longestMs} ms`);

  const text = await readFile(journal, 'utf8');
  assert.ok(!text.includes('sf-token'), 'no key in the journal');
  const j = JSON.parse(text);
  assert.equal(j.schema, 'modelmover/download-window@1');
  assert.deepEqual(Object.values(j.entries).map((e) => e.state).sort(), ['restored', 'restored', 'restored']);
  assert.deepEqual(j.entries.nd1.original, { isDownloadable: false, license: 'by-nc' });
  assert.deepEqual(j.entries.nd2.original, { isDownloadable: false, license: null });
});

test('a failed download is switched back too, and a retry switches it again just in time', async () => {
  const { W, transfer, models } = await setup([{ uid: 'nd1', name: 'Breaks', failDownload: true }]);
  W.models.get('nd1').failDownload = true;
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  let run = await transfer.settled();
  assert.equal(run.counts.failed, 1);
  assert.equal(W.models.get('nd1').isDownloadable, false, 'switched back after the failure');
  assert.equal(patches(W, 'nd1').length, 2);

  W.models.get('nd1').failDownload = false;
  transfer.retry();
  run = await transfer.settled();
  assert.equal(run.counts.done, 1);
  assert.deepEqual(patches(W, 'nd1').map((p) => p.body.isDownloadable), [true, false, true, false], 'switched again for the retry, and back');
  assert.equal(W.models.get('nd1').isDownloadable, false);
});

test('Sketchfab preparing the file: polled with backoff until it is there', async () => {
  const { W, transfer, models } = await setup([{ uid: 'nd1', name: 'Slow', readyAfter: 3 }]);
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  const run = await transfer.settled();
  assert.equal(run.counts.done, 1);
  assert.ok(W.log.filter((e) => e.op === 'links' && e.downloadable).length >= 4, 'asked again while it was being prepared');
  assert.equal(W.models.get('nd1').isDownloadable, false);
});

test('stop while a model is downloadable: switched back, and the model waits in the queue', async () => {
  const { W, transfer, models, journal } = await setup([{ uid: 'nd1', name: 'Big', downloadMs: 1500 }, { uid: 'nd2', name: 'Next' }], {}, { concurrency: 2 });
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  while (!W.models.get('nd1').isDownloadable && !W.models.get('nd2').isDownloadable) await new Promise((r) => setTimeout(r, 10));
  transfer.stop();
  await transfer.settled();
  for (let i = 0; i < 200 && (await DownloadWindow.for(join(journal, '..')).pending()).length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(W.models.get('nd1').isDownloadable, false);
  assert.equal(W.models.get('nd2').isDownloadable, false);
  assert.equal(W.maxOpen, 1);
  assert.ok([...transfer.items.values()].every((i) => i.stage === 'queued'), 'both back in the queue');
  assert.deepEqual((await readJournal(journal)).entries[Object.keys((await readJournal(journal)).entries)[0]].state, 'restored');
});

test('pause: no new model is switched; the one downloading is switched back once it lands', async () => {
  const { W, transfer, models } = await setup([{ uid: 'nd1', name: 'One', downloadMs: 300 }, { uid: 'nd2', name: 'Two' }], {}, { concurrency: 2 });
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  while (W.open.size === 0) await new Promise((r) => setTimeout(r, 5));
  const first = [...W.open][0];
  transfer.pause();
  const run = await transfer.settled();
  assert.equal(run.status, 'paused');
  const other = first === 'nd1' ? 'nd2' : 'nd1';
  assert.equal(patches(W, other).length, 0, 'the waiting model was never switched');
  assert.equal(W.models.get(first).isDownloadable, false);
  assert.equal(itemOf(transfer, other).stage, 'queued');
});

test('a switch back that fails is retried, then reported with the model’s edit page; Switch back later fixes it', async () => {
  const { W, transfer, models, journal } = await setup([{ uid: 'nd1', name: 'Sticky' }], { failRevert: new Map([['nd1', Infinity]]) });
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  const run = await transfer.settled();
  assert.equal(itemOf(transfer, 'nd1').stage, 'done', 'the copy itself landed');
  assert.match(itemOf(transfer, 'nd1').note, /Still downloadable on Sketchfab.*https:\/\/sketchfab\.com\/3d-models\/nd1 → click Edit Properties → under Download, change Free to No → click Save Changes/);
  assert.equal(run.downloadWindow.leftDownloadable, 1);
  assert.equal(run.downloadWindow.unrestored[0].editUrl, 'https://sketchfab.com/3d-models/nd1');
  assert.ok(patches(W, 'nd1').filter((p) => p.body.isDownloadable === false).length >= 5, 'tried several times');
  assert.equal((await readJournal(journal)).entries.nd1.state, 'unrestored');

  W.failRevert.set('nd1', 0);
  const win = DownloadWindow.for(join(journal, '..'));
  const result = await win.restoreAll();
  assert.deepEqual(result.failed, []);
  assert.equal(result.restored[0].uid, 'nd1');
  assert.equal(W.models.get('nd1').isDownloadable, false);
  assert.equal((await readJournal(journal)).entries.nd1.state, 'restored');
  const after = transfer.summary().downloadWindow;
  assert.deepEqual([after.restored, after.leftDownloadable], [1, 0], 'the run’s summary follows the later switch back');
});

test('after a crash: the journal says what was left downloadable, and restoring puts it back exactly', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'nd1', name: 'Left open', license: 'by-nc' }, { uid: 'nd2', name: 'Half done', license: null }]);
  // The state a crash leaves: nd1 switched (journal "open"); nd2 written ahead but its PATCH never answered.
  W.models.get('nd1').isDownloadable = true;
  W.models.get('nd2').isDownloadable = true;
  W.models.get('nd2').license = FALLBACK_LICENSE;
  const dir = join(root, 'crashed');
  await mkdir(dir, { recursive: true });
  const entry = (uid, license, state) => ({ uid, name: uid, url: '', editUrl: `https://sketchfab.com/3d-models/${uid}`, original: { isDownloadable: false, license }, licenseSet: null, state, openedAt: new Date(Date.now() - 5000).toISOString(), attempts: 0 });
  await writeFile(join(dir, JOURNAL_FILE), JSON.stringify({ schema: 'modelmover/download-window@1', owner: { id: 'me1' }, entries: { nd1: entry('nd1', 'by-nc', 'open'), nd2: entry('nd2', null, 'opening') } }));

  const win = DownloadWindow.for(dir, { ...FAST });
  assert.equal((await win.pending()).length, 2);
  const none = await win.restoreAll();
  assert.equal(none.needsSketchfab, true, 'without a Sketchfab account it says so and changes nothing');
  win.client = new Sketchfab('sf-token', { base: `${fakes.base}/sf` });
  const result = await win.restoreAll();
  assert.deepEqual(result.restored.map((r) => r.uid).sort(), ['nd1', 'nd2']);
  assert.equal(W.models.get('nd1').isDownloadable, false);
  assert.equal(W.models.get('nd1').license, 'by-nc');
  assert.equal(W.models.get('nd2').license, null);
  assert.deepEqual(await win.pending(), []);
  // Idempotent: a second pass reads and changes nothing.
  const before = patches(W).length;
  await win.restoreAll();
  assert.equal(patches(W).length, before);
});

test('practice run: counts what would be switched and changes nothing', async () => {
  const { W, transfer, models } = await setup([{ uid: 'nd1', name: 'Locked' }, { uid: 'nd2', name: 'Private one', isPrivate: true }, { uid: 'ok1', name: 'Free', isDownloadable: true }]);
  const off = await transfer.dryRun(models, { format: 'glb' });
  assert.equal(off.totals.fail, 2);
  const on = await transfer.dryRun(models, { format: 'glb', temporarilyDownloadable: true });
  assert.equal(on.totals.temporary, 1);
  assert.equal(on.models.find((m) => m.sourceId === 'nd1').action, 'transfer');
  assert.equal(on.models.find((m) => m.sourceId === 'nd2').action, 'fail', 'a private model is never switched');
  assert.equal(W.log.filter((e) => e.op === 'patch').length, 0);
});

test('no view-only credit left: not switched, and nothing changed', async () => {
  const { W, transfer, models } = await setup([{ uid: 'nd1', name: 'Locked' }], { credits: { remaining: 0, renews_at: '2027-01-05' } });
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  await transfer.settled();
  assert.equal(itemOf(transfer, 'nd1').error.code, 'NO_VIEW_ONLY_CREDITS');
  assert.match(itemOf(transfer, 'nd1').error.message, /2027-01-05/);
  assert.equal(patches(W).length, 0);
});

test('Sketchfab refusing the switch: nothing is left changed', async () => {
  const { W, transfer, models, journal } = await setup([{ uid: 'nd1', name: 'Refused' }], { failOpen: new Set(['nd1']) });
  await transfer.start(models, { format: 'glb', temporarilyDownloadable: true });
  await transfer.settled();
  assert.equal(itemOf(transfer, 'nd1').stage, 'failed');
  assert.equal(W.models.get('nd1').isDownloadable, false);
  assert.equal((await readJournal(journal)).entries.nd1.state, 'restored');
});
