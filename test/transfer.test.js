// The generic transfer pipeline end to end against the fakes: Lepoly → Local, Local → Sketchfab,
// Local → S3 with multipart and back, resuming an interrupted run, retrying only what failed, the
// ownership guard and the dry-run report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../src/providers/index.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { Transfer } from '../src/transfer.js';
import { listZip } from '../src/zip.js';
import { S3_KEYS, startFakes } from './fakes.js';

let fakes;
let root;
before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'x2x-transfer-'));
});
after(async () => {
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

const s3 = (prefix, extra = {}) =>
  createProvider('s3', { ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket', prefix, multipartThresholdBytes: 100, partSizeBytes: 64, ...extra });

async function localSource(name) {
  const dir = join(root, name);
  await mkdir(join(dir, 'scene'), { recursive: true });
  await writeFile(join(dir, 'chair.glb'), Buffer.alloc(250, 7)); // over the 100-byte multipart threshold
  await writeFile(join(dir, 'chair.glb.json'), JSON.stringify({ name: 'Chair', tags: ['Wood Chair', 'seat'], categories: ['Furniture & Home', 'Kitchen'], license: 'CC BY 4.0', noAI: true, collections: ['Kitchen set'] }));
  await writeFile(join(dir, 'scene', 'scene.gltf'), JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'scene.bin' }], images: [{ uri: 'tex.png' }] }));
  await writeFile(join(dir, 'scene', 'scene.bin'), Buffer.alloc(30, 1));
  await writeFile(join(dir, 'scene', 'tex.png'), Buffer.alloc(20, 2));
  await writeFile(join(dir, 'stool.stl'), Buffer.alloc(40, 3));
  const provider = createProvider('local', { path: dir });
  await provider.connect();
  return provider;
}

test('Lepoly → Local: files unpacked and decoded, metadata and collections kept', async () => {
  const from = createProvider('lepoly', { key: 'k', base: `${fakes.base}/lp` });
  const to = createProvider('local', { path: join(root, 'from-lepoly') });
  await Promise.all([from.connect(), to.connect()]);
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-lp') });
  await transfer.start(await from.listModels());
  const summary = await transfer.settled();
  assert.equal(summary.counts.done, 3, JSON.stringify([...transfer.items.values()].map((i) => i.error)));
  const out = join(root, 'from-lepoly');
  assert.deepEqual((await readdir(out)).sort(), ['Chair', 'Lamp', 'Rock', 'collections.json']);
  assert.deepEqual(await readFile(join(out, 'Chair', 'chair.glb')), fakes.files.chairGlb);
  assert.deepEqual(await readFile(join(out, 'Lamp', 'lamp.glb')), fakes.files.lampGlb);
  assert.deepEqual(await readFile(join(out, 'Rock', 'rock.stl')), fakes.files.rockStl);
  const chair = JSON.parse(await readFile(join(out, 'Chair', 'model.json'), 'utf8'));
  assert.deepEqual([chair.description, chair.tags, chair.license.id, chair.collections, chair.thumbnail], ['A wooden chair.', ['wood', 'chair'], 'CC-BY-4.0', ['Furniture'], 'thumbnail.png']);
  assert.deepEqual(chair.source, { provider: 'lepoly', id: 'A1', url: 'https://lepoly.test/A1' });
  assert.deepEqual(JSON.parse(await readFile(join(out, 'collections.json'), 'utf8')), [{ name: 'Furniture', description: 'Things to sit on', models: ['Chair', 'Lamp'] }]);
  assert.deepEqual(summary.collections.made.map((c) => c.name), ['Furniture']);
  assert.deepEqual(await readdir(join(root, 'state-lp', 'work')).catch(() => []), [], 'work files are cleaned up');
});

test('Local → Sketchfab: multi-file models zipped, drafts with mapped fields, processing followed, collections made', async () => {
  const from = await localSource('to-sketchfab');
  const to = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf`, pollMs: 5 });
  await to.connect();
  const before = fakes.state.sketchfab.uploads.length;
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-sf') });
  await transfer.start(await from.listModels());
  const summary = await transfer.settled();
  assert.equal(summary.counts.done, 3, JSON.stringify([...transfer.items.values()].map((i) => i.error)));
  const uploads = fakes.state.sketchfab.uploads.slice(before);
  const chair = uploads.find((u) => u.fields.name[0] === 'Chair');
  assert.deepEqual(chair.fields.tags, ['noai', 'wood-chair', 'seat']);
  assert.deepEqual(chair.fields.license, ['by']);
  assert.deepEqual(chair.fields.isPublished, ['false'], 'a draft: never published unasked');
  assert.match(chair.fields.description[0], /Categories: Kitchen/);
  const scene = uploads.find((u) => u.fields.name[0] === 'scene');
  assert.equal(scene.files.modelFile.filename, 'scene.zip');
  const zipPath = join(root, 'scene-upload.zip');
  await writeFile(zipPath, scene.files.modelFile.content);
  assert.deepEqual((await listZip(zipPath)).map((e) => e.name).sort(), ['scene.bin', 'scene.gltf', 'tex.png']);
  const made = fakes.state.sketchfab.collections.at(-1);
  assert.deepEqual([made.name, made.models], ['Kitchen set', [chair.uid]]);
  const records = await transfer.records();
  assert.equal(records.length, 3);
  assert.ok(records.every((r) => r.destination.provider === 'sketchfab' && r.state === 'done'));
});

test('Local → S3 with multipart, then S3 → Local: the same model comes back', async () => {
  const from = await localSource('to-s3');
  const to = s3('library');
  await to.connect();
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-s3') });
  await transfer.start(await from.listModels());
  const summary = await transfer.settled();
  assert.equal(summary.counts.done, 3, JSON.stringify([...transfer.items.values()].map((i) => i.error)));
  const objects = fakes.state.s3.objects;
  assert.equal(objects.get('library/Chair/chair.glb').length, 250);
  const mp = [...fakes.state.s3.multipart.values()].find((u) => u.key === 'library/Chair/chair.glb');
  assert.equal(mp.completed, 4, '250 bytes in 64-byte parts');
  assert.ok(objects.has('library/scene/scene.bin') && objects.has('library/scene/tex.png'), 'a glTF keeps its separate files');
  const sidecar = JSON.parse(objects.get('library/Chair/model.json'));
  assert.equal(sidecar.license.id, 'CC-BY-4.0');
  assert.deepEqual(JSON.parse(objects.get('library/collections.json')), [{ name: 'Kitchen set', description: '', models: ['Chair'] }]);
  assert.equal(fakes.state.s3.badSignatures, 0);

  // And back down.
  const back = s3('library');
  await back.connect();
  const models = await back.listModels();
  assert.deepEqual(models.map((m) => m.sourceId).sort(), ['Chair', 'scene', 'stool']);
  assert.deepEqual(models.find((m) => m.sourceId === 'Chair').collections, ['Kitchen set']);
  const local = createProvider('local', { path: join(root, 'from-s3') });
  await local.connect();
  const down = new Transfer({ source: back, destination: local, stateDir: join(root, 'state-s3-back') });
  await down.start(models);
  assert.equal((await down.settled()).counts.done, 3);
  assert.deepEqual((await readdir(join(root, 'from-s3', 'scene'))).sort(), ['model.json', 'scene.bin', 'scene.gltf', 'tex.png']);
});

test('an interrupted run resumes: what landed is skipped, nothing is sent twice', async () => {
  const from = await localSource('resume');
  const to = s3('resume');
  await to.connect();
  const models = await from.listModels();
  const stateDir = join(root, 'state-resume');
  const first = new Transfer({ source: from, destination: to, stateDir, concurrency: 1 });
  // The second upload is cut off half-way, as if the program were closed.
  const upload = to.upload.bind(to);
  let calls = 0;
  to.upload = (pkg, model, opts) => {
    if (++calls === 1) return upload(pkg, model, opts);
    setImmediate(() => first.stop());
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true }));
  };
  await first.start(models);
  const stopped = await first.settled();
  assert.equal(stopped.status, 'paused');
  assert.equal(stopped.counts.done, 1);
  const landed = [...first.items.values()].find((i) => i.stage === 'done');
  const putsFor = (folder) => fakes.state.s3.requests.filter((r) => r.method === 'PUT' && r.key.startsWith(`resume/${folder}/`)).length;
  const putsBefore = putsFor(landed.destId);

  // A new process: a fresh Transfer reading the same manifest.
  to.upload = upload;
  const second = new Transfer({ source: from, destination: to, stateDir, concurrency: 2 });
  await second.start(models);
  const summary = await second.settled();
  assert.equal(summary.counts.skipped, 1);
  assert.equal(summary.counts.done, 2);
  assert.equal(putsFor(landed.destId), putsBefore, 'the model that landed was not sent again');
});

test('retry sends again only the models that failed', async () => {
  const from = await localSource('retry');
  const to = s3('retry');
  await to.connect();
  fakes.state.s3.refuse = /^retry\/stool\//;
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-retry') });
  await transfer.start(await from.listModels());
  let summary = await transfer.settled();
  assert.deepEqual([summary.counts.done, summary.counts.failed], [2, 1]);
  const failed = [...transfer.items.values()].find((i) => i.stage === 'failed');
  assert.equal(failed.error.code, 'InvalidArgument');
  assert.equal(failed.error.stage, 'upload');
  fakes.state.s3.refuse = null;
  const putsBefore = fakes.state.s3.requests.filter((r) => r.method === 'PUT' && r.key.startsWith('retry/')).length;
  transfer.retry();
  summary = await transfer.settled();
  assert.equal(summary.counts.done, 3);
  const puts = fakes.state.s3.requests.filter((r) => r.method === 'PUT' && r.key.startsWith('retry/')).slice(putsBefore);
  assert.ok(puts.every((r) => r.key.startsWith('retry/stool/') || r.key === 'retry/collections.json'), 'only the failed model went again');
});

test('only the owner’s models move', async () => {
  const from = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
  await from.connect();
  const to = createProvider('local', { path: join(root, 'owner') });
  await to.connect();
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-owner') });
  const theirs = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'theirs', name: 'Bought model', ownerId: 'someone-else' });
  await transfer.start([theirs], { mapCollections: false });
  const summary = await transfer.settled();
  assert.equal(summary.counts.failed, 1);
  assert.equal(transfer.items.values().next().value.error.code, 'NOT_OWNER');
});

test('Sketchfab → Lepoly through the generic pipeline', async () => {
  const from = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
  const to = createProvider('lepoly', { key: 'k', base: `${fakes.base}/lp`, libraryId: 'DEST' });
  await Promise.all([from.connect(), to.connect()]);
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-sf-lp') });
  await transfer.start(await from.listModels(), { format: 'glb' });
  const summary = await transfer.settled();
  assert.equal(summary.counts.done, 1, JSON.stringify([...transfer.items.values()].map((i) => i.error)));
  const created = fakes.state.lepoly.created.at(-1);
  assert.equal(created.name, 'Boat');
  assert.match(created.description, /Imported from \[Sketchfab\]\(https:\/\/sketchfab.com\/3d-models\/m1\) · By Ann .* · Tags: sea · Categories: Cars & Vehicles · License: CC Attribution-NonCommercial · NoAI\*$/);
  assert.deepEqual(fakes.state.lepoly.added.at(-1).assetIds, [transfer.items.values().next().value.destId], 'the Sketchfab collection, recreated');
});

test('a rate limit puts the model back and the queue rests, then carries on', async () => {
  const from = await localSource('throttle');
  const to = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf`, pollMs: 5 });
  await to.connect();
  fakes.state.sketchfab.throttle = 1;
  const transfer = new Transfer({ source: from, destination: to, stateDir: join(root, 'state-throttle'), concurrency: 1 });
  const stool = (await from.listModels()).filter((m) => m.sourceId === 'stool.stl');
  let rested = null;
  transfer.on('run', (run) => run.cooldown && (rested ??= run.cooldown));
  await transfer.start(stool, { mapCollections: false });
  const summary = await transfer.settled();
  assert.equal(summary.counts.done, 1);
  assert.equal(rested.service, 'Sketchfab');
  assert.equal(transfer.items.values().next().value.rateLimited, 1, 'put back once, not failed');
  assert.equal(fakes.state.sketchfab.uploads.filter((u) => u.fields.name[0] === 'stool').length, 2, 'one model from the earlier test, one now: no duplicate');
});

test('dry run: what each field becomes, what is dropped, what would be skipped', async () => {
  const from = await localSource('dry');
  const lepoly = createProvider('lepoly', { key: 'k', base: `${fakes.base}/lp`, libraryId: 'DEST', checkPlan: false });
  await lepoly.connect();
  const models = await from.listModels();
  const report = await new Transfer({ source: from, destination: lepoly, stateDir: join(root, 'state-dry') }).dryRun(models);
  assert.deepEqual(report.totals, { models: 3, transfer: 3, skip: 0, fail: 0, bytes: 250 + 30 + 20 + JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'scene.bin' }], images: [{ uri: 'tex.png' }] }).length + 40 });
  const chair = report.models.find((m) => m.name === 'Chair');
  const how = Object.fromEntries(chair.fields.map((f) => [f.field, [f.how, f.to]]));
  assert.deepEqual(how.tags, ['moved', 'description']);
  assert.deepEqual(how.license, ['moved', 'description']);
  assert.deepEqual(how.collections, ['kept', 'collections']);
  assert.match(chair.preview.description, /Tags: Wood Chair, seat · Categories: Furniture & Home, Kitchen · License: CC Attribution · NoAI\*$/);
  assert.deepEqual(report.fields.tags.to, ['description']);

  // To Sketchfab: tags stay tags (as slugs), the license becomes a slug, a non-category moves.
  const sketchfab = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
  await sketchfab.connect();
  const toSf = await new Transfer({ source: from, destination: sketchfab, stateDir: join(root, 'state-dry') }).dryRun(models);
  const sfChair = Object.fromEntries(toSf.models.find((m) => m.name === 'Chair').fields.map((f) => [f.field, f]));
  assert.equal(sfChair.tags.how, 'changed');
  assert.equal(sfChair.license.to, 'license');
  assert.equal(sfChair.categories.how, 'moved');
  assert.equal(sfChair.visibility.to, 'draft');

  // After a real run to S3, the dry run says those would be skipped.
  const bucket = s3('dry');
  await bucket.connect();
  const real = new Transfer({ source: from, destination: bucket, stateDir: join(root, 'state-dry') });
  await real.start(models);
  await real.settled();
  const again = await real.dryRun(models);
  assert.equal(again.totals.skip, 3);
  assert.ok(again.models.every((m) => m.destId));
  assert.ok(again.models[0].fields.every((f) => f.how === 'sidecar' || f.field === 'thumbnail'), 'S3 keeps every field in model.json');
});
