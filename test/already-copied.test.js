// "Already copied": the records live in one per-user folder (whatever folder the app starts from,
// wherever copies go, whichever account is connected), old records are brought in once, and the
// destination is looked at for copies the records don't know: exact (the copy names its origin) or
// probable (same name and size). What the user says about a match persists.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appStateDir, importLegacy, legacyRecordDirs, mergeItems, MatchVerdicts } from '../src/state.js';
import { buildIndex, findCopies, findCopy, lookAtDestination, normalizeName, originOf } from '../src/detect.js';
import { Migrator } from '../src/migrator.js';
import { Transfer } from '../src/transfer.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { LepolyProvider } from '../src/providers/lepoly.js';
import { LocalProvider } from '../src/providers/local.js';
import { createApp } from '../src/server.js';
import { createMcpServer } from '../src/mcp.js';
import { AUTH, SESSION } from './fakes.js';

let root;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'mm-copied-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

const sf = (uid, name, size = 1000, extra = {}) => canonicalModel({ sourceProvider: 'sketchfab', sourceId: uid, name, url: `https://sketchfab.com/3d-models/${name.toLowerCase().replace(/\W+/g, '-')}-${uid}`, sizeBytes: size, extra });
const UID = (n) => String(n).repeat(32).slice(0, 32);

// ---- where the records live ----------------------------------------------------------------------

test('the records folder is per user and per platform, never the folder the app started from', () => {
  assert.equal(appStateDir({}, 'darwin', '/Users/ann'), '/Users/ann/Library/Application Support/Model Mover');
  assert.equal(appStateDir({ APPDATA: 'C:\\Users\\ann\\AppData\\Roaming' }, 'win32', 'C:\\Users\\ann').replace(/\\/g, '/'), 'C:/Users/ann/AppData/Roaming/Model Mover');
  assert.equal(appStateDir({}, 'linux', '/home/ann'), '/home/ann/.local/state/modelmover');
  assert.equal(appStateDir({ XDG_STATE_HOME: '/home/ann/.st' }, 'linux', '/home/ann'), '/home/ann/.st/modelmover');
  assert.equal(appStateDir({ MODELMOVER_STATE_DIR: '/tmp/mm' }, 'darwin', '/Users/ann'), '/tmp/mm');
  const dirs = legacyRecordDirs({ outDir: '/w/out', cwd: '/w', home: '/Users/ann' });
  for (const d of ['/w/out', '/w/modelmover-export', '/w/sketchfab-export', '/Users/ann/modelmover-export', '/Users/ann/Downloads/sketchfab-export']) assert.ok(dirs.includes(d), d);
});

test('root cause: a move recorded once is remembered with another --out, after a restart, and from old folders', async () => {
  const records = join(root, 'records-1');
  const first = new Migrator({ sketchfab: null, lepoly: null, outDir: join(root, 'out-a'), recordsDir: records });
  await first.loadManifest();
  first.manifest.items.u1 = { name: 'Shoe', libraryId: 'L1', assetId: 'A1' };
  await first.saveManifest();

  // A new launch, from another folder, with another copies folder: same records.
  const second = new Migrator({ sketchfab: null, lepoly: null, outDir: join(root, 'out-b'), recordsDir: records });
  await second.loadManifest();
  assert.equal(second.migratedEntry('u1', 'L1')?.assetId, 'A1');
  assert.equal(second.migratedEntry('u1', 'L2'), null, 'another library (another account) is not this one');
  assert.equal(second.recordIn('u1', new Set(['L9'])), null, 'only what is in the connected account’s libraries counts');

  // The deleted export folder's records, or the old ./sketchfab-export in Downloads: brought in once.
  const old = join(root, 'Downloads', 'sketchfab-export');
  await mkdir(old, { recursive: true });
  await writeFile(join(old, 'manifest.json'), JSON.stringify({ version: 1, items: { u2: { name: 'Cake', libraryId: 'L1', assetId: 'A2' }, u1: { name: 'stale', libraryId: 'L1', assetId: 'OLD' } } }));
  const third = new Migrator({ sketchfab: null, lepoly: null, outDir: join(root, 'out-c'), recordsDir: records, legacyDirs: [old] });
  await third.loadManifest();
  assert.equal(third.migratedEntry('u2', 'L1')?.assetId, 'A2');
  assert.equal(third.migratedEntry('u1', 'L1')?.assetId, 'A1', 'what the records have wins');
  // Forgotten here (deleted from Lepoly): not brought back from the old file while it is unchanged.
  await third.forgetAsset('A2');
  const fourth = new Migrator({ sketchfab: null, lepoly: null, outDir: join(root, 'out-c'), recordsDir: records, legacyDirs: [old] });
  await fourth.loadManifest();
  assert.equal(fourth.migratedEntry('u2', 'L1'), null);
  const saved = JSON.parse(await readFile(join(records, 'manifest.json'), 'utf8'));
  assert.ok(Object.keys(saved.imported).some((p) => p.endsWith('manifest.json')));
  for (const text of [JSON.stringify(saved)]) assert.doesNotMatch(text, /token|key"|secret/i, 'no keys in the records');
});

test('two processes writing the records keep each other’s copies', async () => {
  const records = join(root, 'records-2');
  const a = new Migrator({ sketchfab: null, lepoly: null, outDir: root, recordsDir: records });
  const b = new Migrator({ sketchfab: null, lepoly: null, outDir: root, recordsDir: records });
  await a.loadManifest();
  await b.loadManifest();
  a.manifest.items.x = { libraryId: 'L', assetId: 'AX' };
  await a.saveManifest();
  b.manifest.items.y = { libraryId: 'L', assetId: 'AY' };
  await b.saveManifest();
  const saved = JSON.parse(await readFile(join(records, 'manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved.items).sort(), ['x', 'y']);
});

test('importLegacy reads an old file again only once it changed', async () => {
  const dir = join(root, 'legacy-once');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'manifest.json');
  await writeFile(file, JSON.stringify({ items: { a: { assetId: '1' } } }));
  const record = { items: {} };
  assert.equal(await importLegacy(record, { file: 'manifest.json', dirs: [dir], merge: mergeItems }), 1);
  delete record.items.a;
  assert.equal(await importLegacy(record, { file: 'manifest.json', dirs: [dir], merge: mergeItems }), 0);
  await writeFile(file, JSON.stringify({ items: { a: { assetId: '1' }, b: { assetId: '2' } } }));
  await utimes(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(await importLegacy(record, { file: 'manifest.json', dirs: [dir], merge: mergeItems }), 2);
});

test('transfer records are per account pair, and the move’s records count for Sketchfab → Lepoly', async () => {
  const records = join(root, 'records-3');
  const source = { id: 'sketchfab', name: 'Sketchfab', scope: 'ann', capabilities: { source: true }, account: { id: 'ann' } };
  const dest = (scope) => ({ id: 'lepoly', name: 'Lepoly', scope, capabilities: { destination: true, idempotent: true }, mapFields: () => ({ fields: [], warnings: [], payload: null }) });
  await writeFile(join(await mkdir(records, { recursive: true }).then(() => records), 'manifest.json'), JSON.stringify({ version: 1, items: { [UID(1)]: { name: 'Boat', libraryId: 'L1', assetId: 'A1', viewerUrl: 'https://lepoly.test/A1' } } }));
  const t1 = new Transfer({ source, destination: dest('L1'), stateDir: join(root, 'work-a'), recordsDir: records });
  const report = await t1.dryRun([sf(UID(1), 'Boat')]);
  assert.equal(report.models[0].action, 'skip', 'moved by the app, so the CLI and MCP skip it too');
  const t2 = new Transfer({ source, destination: dest('L2'), stateDir: join(root, 'work-b'), recordsDir: records });
  assert.equal((await t2.dryRun([sf(UID(1), 'Boat')])).models[0].action, 'transfer', 'another library is another destination');

  // "Mark as copied" persists, for another launch with another work folder.
  await t2.markCopied(sf(UID(2), 'Cake'), { destId: 'B2', url: 'https://lepoly.test/B2' });
  const t3 = new Transfer({ source, destination: dest('L2'), stateDir: join(root, 'work-c'), recordsDir: records });
  const again = await t3.dryRun([sf(UID(2), 'Cake')]);
  assert.equal(again.models[0].action, 'skip');
  assert.equal(again.models[0].copied.how, 'marked');
  assert.equal(await t3.unmarkCopied(sf(UID(2), 'Cake')), true);
  assert.equal((await t3.dryRun([sf(UID(2), 'Cake')])).models[0].action, 'transfer');
});

// ---- matching ------------------------------------------------------------------------------------

test('names compare without case, spacing, punctuation, accents, extension or id suffix', () => {
  assert.equal(normalizeName('Air-Jordan_1  Retro.GLB'), 'air jordan 1 retro');
  assert.equal(normalizeName('Air Jordan 1 Retro-886cbcf1'), 'air jordan 1 retro');
  assert.equal(normalizeName('Café Chair'), 'cafe chair');
  assert.equal(normalizeName('Chair-20241231'), 'chair 20241231', 'an all-digit suffix is a date, not an id');
  assert.equal(normalizeName(`Boat-${UID('a')}`), 'boat');
});

test('exact needs an origin; a name alone is only ever "probably"', () => {
  const boat = sf(UID('b'), 'Boat', 5000);
  const lamp = sf(UID('c'), 'Lamp', 2000);
  const index = buildIndex([
    // Lepoly: the footer Model Mover writes, with the Sketchfab address (and the uid in it).
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'A1', name: 'Renamed boat', description: `*Imported from [Sketchfab](${boat.url}) · Tags: sea*`, sizeBytes: 1 }),
    // Same name as the lamp, but it names another origin: never a match for the lamp.
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'A2', name: 'Lamp', extra: { importedFrom: `https://sketchfab.com/3d-models/lamp-${UID('d')}` }, sizeBytes: 2000 }),
  ]);
  assert.deepEqual(pick(findCopy(index, boat)), { kind: 'exact', destId: 'A1' }, 'found by its origin, whatever its name now');
  assert.equal(findCopy(index, lamp), null, 'a copy of another model never stands in');
  const byName = buildIndex([canonicalModel({ sourceProvider: 'lepoly', sourceId: 'A3', name: 'boat', sizeBytes: 5100 })]);
  assert.deepEqual(pick(findCopy(byName, boat)), { kind: 'probable', destId: 'A3', strength: 'strong' }, 'same name, size within 5 %');
});

test('probable: size tolerance, face counts, generic names and rejected copies', () => {
  const index = buildIndex([
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'near', name: 'Chair', sizeBytes: 1040 }),
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'far', name: 'Chair', sizeBytes: 9000 }),
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'faces', name: 'Desk', sizeBytes: 100, extra: { faceCount: 5000 } }),
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'untitled', name: 'Untitled', sizeBytes: 100 }),
  ]);
  assert.deepEqual(pick(findCopy(index, sf(UID(1), 'chair', 1000))), { kind: 'probable', destId: 'near', strength: 'strong' }, 'the closest size wins');
  assert.deepEqual(pick(findCopy(index, sf(UID(1), 'chair', 1000), { rejected: new Set(['near']) })), { kind: 'probable', destId: 'far', strength: 'weak' }, '"Not the same" moves on to the next candidate');
  assert.match(findCopy(index, sf(UID(1), 'chair', 1000), { rejected: new Set(['near']) }).reason, /here and/);
  assert.equal(findCopy(index, sf(UID(2), 'Desk', 100, { faceCount: 9000 })), null, 'a different face count rules it out');
  assert.equal(findCopy(index, sf(UID(2), 'Desk', null, { faceCount: 5010 })).strength, 'strong');
  assert.equal(findCopy(index, sf(UID(3), 'Untitled', 100)), null, 'generic names never match');
  assert.equal(findCopies(index, [sf(UID(1), 'Chair', 1000), sf(UID(4), 'Sofa')]).size, 1);
});

const pick = (m) => (m ? { kind: m.kind, destId: m.destId, ...(m.strength ? { strength: m.strength } : {}) } : null);

test('exact per destination kind: Lepoly footer and version note, folder model.json, echo3D metadata', async () => {
  // Lepoly, through the provider with a fake client: the footer, and the version note for a source with no address.
  const pages = {
    '/libraries/L1/assets': [
      { id: 'A1', name: 'Boat copy', description: `Mine.\n\n*Imported from [Sketchfab](https://sketchfab.com/3d-models/boat-${UID('e')}) · License: CC0*`, currentVersion: { id: 'V1', original: { sizeBytes: 10 } } },
      { id: 'A2', name: 'kite', description: '*Imported from Local folder*', currentVersion: { id: 'V2', note: 'Imported from local (toys/kite.glb).', original: { sizeBytes: 10 } } },
      { id: 'A3', name: 'Rock', description: '', currentVersion: { id: 'V3', original: { sizeBytes: 77 } } },
    ],
  };
  const client = { async *pages(path) { yield* pages[path] ?? []; }, libraries: async () => [{ id: 'L1' }] };
  const lepoly = new LepolyProvider({ client, libraryId: 'L1' });
  const looked = await lookAtDestination(lepoly, { libraryId: 'L1' });
  assert.equal(looked.looked, 3);
  assert.equal(findCopy(looked.index, sf(UID('e'), 'Boat')).kind, 'exact');
  assert.equal(findCopy(looked.index, canonicalModel({ sourceProvider: 'local', sourceId: 'toys/kite.glb', name: 'kite' })).kind, 'exact', 'the version note names a local file');
  assert.equal(findCopy(looked.index, sf(UID('f'), 'Rock', 77)).kind, 'probable');

  // A local folder copy: model.json's source.
  const folder = join(root, 'dest-folder');
  await mkdir(join(folder, 'Chair'), { recursive: true });
  await writeFile(join(folder, 'Chair', 'chair.glb'), 'glTF chair');
  await writeFile(join(folder, 'Chair', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Chair', source: { provider: 'sketchfab', id: UID('g'), url: null }, main: 'chair.glb', files: [{ name: 'chair.glb' }] }));
  const local = new LocalProvider({ path: folder });
  await local.connect();
  const fromFolder = await lookAtDestination(local);
  assert.equal(findCopy(fromFolder.index, sf(UID('g'), 'A different name')).kind, 'exact');

  // echo3D: the metadata keys written on upload.
  assert.deepEqual(originOf({ extra: { origin: { provider: 'sketchfab', id: 'x1', url: null } } }), { provider: 'sketchfab', id: 'x1', url: null });
  assert.equal(originOf({ name: 'Plain', description: 'no footer' }), null);
});

test('the practice run reports exact and probable copies, and skips them unless copyAgain', async () => {
  const records = join(root, 'records-4');
  const source = { id: 'sketchfab', name: 'Sketchfab', scope: 'ann', capabilities: { source: true } };
  const listing = [
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'A1', name: 'x', description: `*Imported from [Sketchfab](https://sketchfab.com/3d-models/x-${UID(5)})*` }),
    canonicalModel({ sourceProvider: 'lepoly', sourceId: 'A2', name: 'Lamp', sizeBytes: 300 }),
  ];
  const destination = { id: 'lepoly', name: 'Lepoly', scope: 'L1', capabilities: { destination: true }, existingModels: async () => listing, mapFields: () => ({ fields: [], warnings: [], payload: null }) };
  const t = new Transfer({ source, destination, stateDir: join(root, 'work-4'), recordsDir: records });
  const models = [sf(UID(5), 'Boat'), sf(UID(6), 'Lamp', 300), sf(UID(7), 'Rock')];
  const found = await t.checkDestination(models);
  assert.equal(found.matches.size, 2);
  const report = await t.dryRun(models);
  assert.deepEqual(report.models.map((m) => [m.action, m.copied?.how ?? null]), [['skip', 'exact'], ['skip', 'probable'], ['transfer', null]]);
  assert.match(report.models[0].reason, /Already in Lepoly as “x” \(A1\)/);
  assert.match(report.models[1].reason, /Probably already in Lepoly/);
  const again = await t.dryRun(models, { copyAgain: true });
  assert.deepEqual(again.models.map((m) => m.action), ['transfer', 'transfer', 'transfer']);
  // A destination that can't be listed, or fails: no matches, and the run doesn't depend on it.
  const blind = new Transfer({ source, destination: { ...destination, existingModels: undefined, capabilities: { destination: true, source: false } }, stateDir: root, recordsDir: records });
  assert.equal((await blind.checkDestination(models)).unavailable, true);
  const broken = new Transfer({ source, destination: { ...destination, existingModels: async () => { throw new Error('down'); } }, stateDir: root, recordsDir: records });
  assert.equal((await broken.checkDestination(models)).error, 'down');
  // Stopped: says so.
  const slow = new Transfer({ source, destination: { ...destination, existingModels: () => new Promise(() => {}) }, stateDir: root, recordsDir: records });
  const controller = new AbortController();
  const pending = slow.checkDestination(models, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: 'CHECK_CANCELLED' });
});

test('"Not the same model" persists per account pair', async () => {
  const dir = join(root, 'verdicts');
  const a = new MatchVerdicts(dir);
  await a.reject('sketchfab|ann=>lepoly|L1', 'u1', 'A9');
  const b = new MatchVerdicts(dir);
  assert.deepEqual([...((await b.rejected('sketchfab|ann=>lepoly|L1')).get('u1') ?? [])], ['A9']);
  assert.equal((await b.rejected('sketchfab|bob=>lepoly|L1')).size, 0);
  await b.clear('sketchfab|ann=>lepoly|L1', 'u1');
  assert.equal((await new MatchVerdicts(dir).rejected('sketchfab|ann=>lepoly|L1')).size, 0);
});

// ---- the app and the MCP server ------------------------------------------------------------------

function call(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, data: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function folders(name) {
  const src = join(root, name, 'src');
  const dst = join(root, name, 'dst');
  await mkdir(src, { recursive: true });
  await mkdir(join(dst, 'Chair'), { recursive: true });
  await writeFile(join(src, 'Chair.glb'), 'glTF chair');
  await writeFile(join(src, 'Desk Lamp.glb'), 'glTF desk lamp');
  await writeFile(join(src, 'Rock.glb'), 'glTF rock');
  // A copy an earlier version made (model.json names its origin), and one made by hand.
  await writeFile(join(dst, 'Chair', 'chair.glb'), 'glTF chair');
  await writeFile(join(dst, 'Chair', 'model.json'), JSON.stringify({ schema: 'modelmover/model@1', name: 'Chair', source: { provider: 'local', id: 'Chair.glb', url: null }, main: 'chair.glb', files: [{ name: 'chair.glb' }] }));
  await writeFile(join(dst, 'desk_lamp.glb'), 'glTF desk lamp');
  return { src, dst };
}

test('the app: the catalog check, "Same model" and "Not the same", a re-check, and records that survive a restart', async () => {
  const { src, dst } = await folders('app');
  const records = join(root, 'app-records');
  const start = async (out) => {
    const app = createApp({ sessionToken: SESSION, outDir: join(root, 'app', out), recordsDir: records, env: {} });
    const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
    return { server, port };
  };
  let { server, port } = await start('out-1');
  try {
    assert.equal((await call(port, 'POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: src } })).status, 200);
    assert.equal((await call(port, 'POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: dst } })).status, 200);
    let r = await call(port, 'POST', '/api/destination/check', {});
    assert.equal(r.status, 200);
    let check;
    for (let i = 0; i < 200; i++) {
      check = (await call(port, 'GET', '/api/destination/check')).data;
      if (check.status !== 'checking') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(check.status, 'done', JSON.stringify(check));
    assert.deepEqual(check.counts, { exact: 1, probable: 1 });
    assert.equal(check.matches['Chair.glb'].kind, 'exact');
    assert.equal(check.matches['Desk Lamp.glb'].kind, 'probable');
    assert.equal(check.matches['Rock.glb'], undefined);
    // Fresh for a while: asked again, it isn't redone.
    assert.equal((await call(port, 'POST', '/api/destination/check', {})).data.status, 'done');

    // The practice run says so; the models found stay out of the copy only if the user leaves them unchecked.
    const dry = (await call(port, 'POST', '/api/transfer/dry-run', { ids: ['Chair.glb', 'Rock.glb'] })).data;
    assert.equal(dry.models.find((m) => m.sourceId === 'Chair.glb').copied.how, 'exact');

    // "Not the same" for the lamp: gone, and remembered.
    r = await call(port, 'POST', '/api/destination/match', { id: 'Desk Lamp.glb', verdict: 'not-same', destId: check.matches['Desk Lamp.glb'].destId });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.match, null);
    const saved = JSON.parse(await readFile(join(records, 'matches.json'), 'utf8'));
    assert.equal(Object.keys(saved.rejected).length, 1);
    // "Same model" for the chair: recorded as copied.
    r = await call(port, 'POST', '/api/destination/match', { id: 'Chair.glb', verdict: 'copied', destId: check.matches['Chair.glb'].destId });
    assert.equal(r.data.migrated.markedByHand, true);
    const models = (await call(port, 'GET', '/api/source/models')).data;
    assert.equal(models.find((m) => m.id === 'Chair.glb').transferred.markedByHand, true);
    assert.equal((await call(port, 'POST', '/api/destination/match', { id: 'Nope', verdict: 'copied', destId: 'x' })).status, 404);
    assert.equal((await call(port, 'POST', '/api/destination/match', { id: 'Chair.glb', verdict: 'maybe', destId: 'x' })).status, 400);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }

  // A restart with another copies folder: the record and the "Not the same" both hold.
  ({ server, port } = await start('out-2'));
  try {
    await call(port, 'POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: src } });
    await call(port, 'POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: dst } });
    const models = (await call(port, 'GET', '/api/source/models')).data;
    assert.equal(models.find((m) => m.id === 'Chair.glb').transferred?.markedByHand, true);
    await call(port, 'POST', '/api/destination/check', { refresh: true });
    let check;
    for (let i = 0; i < 200; i++) {
      check = (await call(port, 'GET', '/api/destination/check')).data;
      if (check.status !== 'checking') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(check.matches['Desk Lamp.glb'], undefined, '"Not the same" is remembered');
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MCP: list_models with a destination and plan_copy say what is already there, with its id', async () => {
  const { src, dst } = await folders('mcp');
  const sent = [];
  const s = createMcpServer({ env: {}, outDir: join(root, 'mcp', 'out'), recordsDir: join(root, 'mcp', 'records'), log: () => {}, send: (m) => sent.push(m) });
  const callTool = async (name, args) => {
    await s.handle({ jsonrpc: '2.0', id: sent.length + 1, method: 'tools/call', params: { name, arguments: args } });
    return sent.at(-1).result;
  };
  await s.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  const settings = { 'from-dir': src, 'to-dir': dst };
  const listed = await callTool('list_models', { platform: 'local', to: 'local', settings });
  assert.equal(listed.isError, undefined, JSON.stringify(listed));
  const byId = Object.fromEntries(listed.structuredContent.models.map((m) => [m.id, m.copied]));
  assert.equal(byId['Chair.glb'].how, 'exact');
  assert.equal(byId['Chair.glb'].destId, 'Chair');
  assert.equal(byId['Desk Lamp.glb'].how, 'probable');
  assert.equal(byId['Rock.glb'], null);
  const plan = await callTool('plan_copy', { from: 'local', to: 'local', settings });
  assert.equal(plan.isError, undefined, JSON.stringify(plan));
  assert.deepEqual(plan.structuredContent.destinationCheck.found, { exact: 1, probable: 1 });
  assert.deepEqual(plan.structuredContent.models.map((m) => [m.id, m.action]).sort(), [['Chair.glb', 'skip'], ['Desk Lamp.glb', 'skip'], ['Rock.glb', 'copy']]);
  const again = await callTool('plan_copy', { from: 'local', to: 'local', settings, copy_again: true });
  assert.ok(again.structuredContent.models.every((m) => m.action === 'copy'));
});

test('CLI: the practice run and the copy say what was found, leave it out, and --copy-again sends it', async () => {
  const { runTransfer } = await import('../src/cli.js');
  const { src, dst } = await folders('cli');
  const lines = [];
  const original = console.log;
  console.log = (...parts) => lines.push(parts.join(' '));
  const args = (more = {}) => ({ from: 'local', to: 'local', 'from-dir': src, 'to-dir': dst, out: join(root, 'cli', 'out'), yes: true, ...more });
  const options = { recordsDir: join(root, 'cli', 'records') };
  try {
    assert.equal(await runTransfer({ from: 'local', to: 'local' }, args({ 'dry-run': true }), {}, options), 0);
    const dry = lines.join('\n');
    assert.match(dry, /Checking what’s already in Local folder…/);
    assert.match(dry, /already there\s+Chair\s+.*Already in Local folder as “Chair” \(Chair\)/);
    assert.match(dry, /probably there\s+Desk Lamp/);
    assert.match(dry, /would copy\s+Rock/);
    lines.length = 0;
    assert.equal(await runTransfer({ from: 'local', to: 'local' }, args(), {}, options), 0);
    const run = lines.join('\n');
    assert.match(run, /Found in Local folder, so left out \(--copy-again copies them anyway\)/);
    assert.match(run, /1 copied/);
    lines.length = 0;
    assert.equal(await runTransfer({ from: 'local', to: 'local' }, args({ 'copy-again': true, 'dry-run': true }), {}, options), 0);
    assert.match(lines.join('\n'), /would copy\s+Chair\s+.*Copies it again/);
  } finally {
    console.log = original;
  }
});
