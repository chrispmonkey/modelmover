// The download window's journal lives with the per-user records, not in the export folder: a journal
// an older version left in an export folder is adopted at start-up, a crash is recovered after a
// restart with another --out, a model is never listed twice, and only its own account switches it back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Sketchfab } from '../src/sketchfab.js';
import { DownloadWindow, JOURNAL_FILE, CHANGES_FILE } from '../src/download-window.js';
import { recoverWindow } from '../src/cli.js';
import { createApp } from '../src/server.js';
import { AUTH, SESSION, startFakes, windowFake } from './fakes.js';

const FAST = { restoreBackoffMs: 5, pollMs: 5, readyTimeoutMs: 3000 };
let fakes;
let root;
before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-journal-'));
});
after(async () => {
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

const sketchfab = () => new Sketchfab('sf-token', { base: `${fakes.base}/sf` });
const patches = (W, uid) => W.log.filter((e) => e.op === 'patch' && (!uid || e.uid === uid));
const ago = (ms) => new Date(Date.now() - ms).toISOString();

/** A journal as an older version leaves it after a crash: `entries` switched and not switched back. */
async function oldJournal(dir, entries, owner = { id: 'me1', username: 'ann' }) {
  await mkdir(dir, { recursive: true });
  const byUid = {};
  for (const e of entries) byUid[e.uid] = { name: `Model ${e.uid}`, url: '', editUrl: `https://sketchfab.com/3d-models/${e.uid}`, original: { isDownloadable: false, license: 'by' }, licenseSet: null, state: 'open', openedAt: ago(60_000), attempts: 0, ...e };
  await writeFile(join(dir, JOURNAL_FILE), JSON.stringify({ schema: 'modelmover/download-window@1', owner, entries: byUid }));
}
const journalAt = async (dir) => JSON.parse(await readFile(join(dir, JOURNAL_FILE), 'utf8'));

test('a crash journal in an old export folder is adopted, switched back, and not brought back', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'aj1', name: 'Adopted one' }]);
  W.models.get('aj1').isDownloadable = true; // left switched by the crash
  const old = join(root, 'a', 'Downloads', 'sketchfab-export');
  const records = join(root, 'a', 'records');
  await oldJournal(old, [{ uid: 'aj1' }]);

  const win = DownloadWindow.for(records, { ...FAST, outDir: join(root, 'a', 'new-out'), legacyDirs: [old] });
  assert.deepEqual((await win.pending()).map((e) => e.uid), ['aj1'], 'found at start-up, before anything is connected');
  const adopted = await journalAt(records);
  assert.equal(adopted.entries.aj1.owner.id, 'me1', 'the old journal’s account goes with each entry');

  win.client = sketchfab();
  const result = await win.restoreAll();
  assert.deepEqual(result.restored.map((r) => r.uid), ['aj1']);
  assert.equal(W.models.get('aj1').isDownloadable, false);
  assert.equal((await journalAt(records)).entries.aj1.state, 'restored');
  // The readable record: with the journal, and in the export folder in use.
  await readFile(join(records, `${CHANGES_FILE}.csv`), 'utf8');
  assert.match(await readFile(join(root, 'a', 'new-out', `${CHANGES_FILE}.csv`), 'utf8'), /aj1/);
  assert.equal(win.recordPath, join(root, 'a', 'new-out', `${CHANGES_FILE}.csv`));

  // A restart (a new window on the same records): the old file, unchanged, still says "open", but
  // it isn't adopted again, so nothing is listed or switched twice.
  const again = new DownloadWindow({ ...FAST, stateDir: records, legacyDirs: [old] });
  assert.deepEqual(await again.pending(), []);
  assert.equal(Object.keys((await journalAt(records)).entries).length, 1);
  assert.doesNotMatch(JSON.stringify(await journalAt(records)), /sf-token/, 'no key in the journal');
});

test('after a crash, a restart with another --out still switches the model back', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'rs1', name: 'Restart one' }]);
  const records = join(root, 'b', 'records');
  // The run that crashed: its journal is in the records folder, its export folder somewhere else.
  const crashed = DownloadWindow.for(records, { ...FAST, outDir: join(root, 'b', 'out-1') });
  await crashed.load();
  crashed.journal.owner = { id: 'me1', username: 'ann' };
  crashed.journal.entries.rs1 = { uid: 'rs1', owner: { id: 'me1', username: 'ann' }, name: 'Restart one', url: '', editUrl: 'https://sketchfab.com/3d-models/rs1', original: { isDownloadable: false, license: 'by' }, licenseSet: null, opened: true, state: 'open', openedAt: ago(5000), attempts: 0 };
  await crashed.save();
  W.models.get('rs1').isDownloadable = true;

  // Next start, from another folder with another --out: a fresh window object, as a new process has.
  const fresh = new DownloadWindow({ ...FAST, stateDir: records, outDir: join(root, 'b', 'out-2') });
  assert.equal((await fresh.pending()).length, 1);
  const lines = [];
  // The CLI's start-up recovery, given the records folder and the new --out.
  DownloadWindow.for(join(root, 'b', 'unused'), FAST); // a window elsewhere doesn't matter
  const result = await recoverWindow({ recordsDir: records, outDir: join(root, 'b', 'out-2'), legacyDirs: [] }, sketchfab(), { log: (t) => lines.push(t) });
  assert.deepEqual(result.restored.map((r) => r.uid), ['rs1']);
  assert.equal(W.models.get('rs1').isDownloadable, false);
  assert.match(lines.join('\n'), /Switched back 1 model: Restart one/);
});

test('no duplicates: one entry per model across old journals, the later switch winning', async () => {
  const records = join(root, 'c', 'records');
  const older = join(root, 'c', 'one');
  const newer = join(root, 'c', 'two');
  // The same model in two old folders: switched and switched back long ago, then switched again and left.
  await oldJournal(older, [{ uid: 'dup', state: 'restored', openedAt: ago(3_600_000), restoredAt: ago(3_599_000) }, { uid: 'only-old', state: 'restored', openedAt: ago(9_000_000), restoredAt: ago(8_999_000) }]);
  await oldJournal(newer, [{ uid: 'dup', state: 'open', openedAt: ago(60_000) }]);
  const win = new DownloadWindow({ ...FAST, stateDir: records, legacyDirs: [older, newer, older] });
  assert.deepEqual((await win.pending()).map((e) => e.uid), ['dup'], 'the later switch is the one that counts');
  assert.deepEqual(Object.keys((await journalAt(records)).entries).sort(), ['dup', 'only-old']);

  // The same switch in both: the one that says it was switched back wins, whatever the order.
  const records2 = join(root, 'c', 'records-2');
  const at = ago(120_000);
  await oldJournal(older, [{ uid: 'same', state: 'restored', openedAt: at, restoredAt: ago(110_000) }]);
  await oldJournal(newer, [{ uid: 'same', state: 'open', openedAt: at }]);
  assert.deepEqual(await new DownloadWindow({ stateDir: records2, legacyDirs: [older, newer] }).pending(), []);
  assert.deepEqual(await new DownloadWindow({ stateDir: join(root, 'c', 'records-3'), legacyDirs: [newer, older] }).pending(), []);

  // An old folder an older version still writes to: read again once it changes.
  await oldJournal(newer, [{ uid: 'later', state: 'open', openedAt: ago(1000) }]);
  await utimes(join(newer, JOURNAL_FILE), new Date(), new Date(Date.now() + 5000));
  const reread = new DownloadWindow({ stateDir: records, legacyDirs: [older, newer] });
  assert.deepEqual((await reread.pending()).map((e) => e.uid).sort(), ['dup', 'later']);
});

test('only the account a model belongs to switches it back', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'own1', name: 'Mine' }, { uid: 'oth1', name: 'Theirs' }]);
  W.models.get('own1').isDownloadable = true;
  W.models.get('oth1').isDownloadable = true;
  const records = join(root, 'd', 'records');
  await oldJournal(join(root, 'd', 'old-me'), [{ uid: 'own1' }], { id: 'me1', username: 'ann' });
  await oldJournal(join(root, 'd', 'old-bob'), [{ uid: 'oth1' }], { id: 'bob9', username: 'bob' });
  const win = DownloadWindow.for(records, { ...FAST, legacyDirs: [join(root, 'd', 'old-me'), join(root, 'd', 'old-bob')] });
  win.client = sketchfab(); // ann (me1)
  const before = patches(W, 'oth1').length;
  const result = await win.restoreAll();
  assert.deepEqual(result.restored.map((r) => r.uid), ['own1']);
  assert.deepEqual(result.failed.map((f) => [f.uid, f.otherAccount?.username]), [['oth1', 'bob']]);
  assert.match(result.failed[0].error, /belongs to the Sketchfab account bob/);
  assert.equal(patches(W, 'oth1').length, before, 'another account’s model is not touched');
  assert.deepEqual((await win.pending()).map((e) => e.uid), ['oth1'], 'kept until bob connects');

  // Another client given to the shared window: who it is is asked again, not carried over.
  const other = sketchfab();
  DownloadWindow.for(records, { client: other });
  assert.equal(win.client, other);
  assert.equal(win.ownerId, null);
});

test('the app finds an old export folder’s crash journal at start-up and switches it back once Sketchfab connects', async () => {
  const W = windowFake(fakes.state.sketchfab, [{ uid: 'ap9', name: 'App nine' }]);
  W.models.get('ap9').isDownloadable = true;
  const old = join(root, 'e', 'sketchfab-export');
  await oldJournal(old, [{ uid: 'ap9' }]);
  const records = join(root, 'e', 'records');
  DownloadWindow.for(records, FAST);
  const app = createApp({ sessionToken: SESSION, outDir: join(root, 'e', 'another-out'), recordsDir: records, legacyDirs: [old], env: {}, bases: { sketchfab: `${fakes.base}/sf`, lepoly: `${fakes.base}/lp` } });
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  const call = (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  try {
    const session = await call('GET', '/api/session');
    assert.deepEqual(session.downloadWindow.pending.map((e) => e.uid), ['ap9']);
    assert.equal(session.downloadWindow.journal, join(records, JOURNAL_FILE));
    await call('POST', '/api/connections', { side: 'source', provider: 'sketchfab', credentials: { token: 'sf-token' } });
    let state;
    for (let i = 0; i < 200; i++) {
      state = await call('GET', '/api/download-window');
      if (!state.pending.length && state.lastRecovery) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(state.lastRecovery.restored.map((x) => x.uid), ['ap9']);
    assert.equal(W.models.get('ap9').isDownloadable, false);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
