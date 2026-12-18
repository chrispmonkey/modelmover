// Each remote adapter's list, download and upload against fake Sketchfab, Lepoly and S3 servers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider, listProviders, supportedPairs } from '../src/providers/index.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { S3_KEYS, startFakes } from './fakes.js';

let fakes;
let dir;
before(async () => {
  fakes = await startFakes();
  dir = await mkdtemp(join(tmpdir(), 'x2x-remote-'));
});
after(async () => {
  await fakes.close();
  await rm(dir, { recursive: true, force: true });
});

const s3 = (extra = {}) => createProvider('s3', { ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket', ...extra });

test('the registry lists every provider, with the one-way ones marked', () => {
  assert.deepEqual(listProviders().map((p) => p.id), ['sketchfab', 'lepoly', 'local', 's3', 'scenario', 'polycam', 'echo3d', 'fab', 'cgtrader', 'aps', 'huggingface', 'cesium', 'meshy', 'tripo', 'rodin', 'gdrive', 'dropbox', 'unity', 'thingiverse', 'myminifactory']);
  assert.deepEqual(listProviders().filter((p) => !p.capabilities.destination).map((p) => p.id), ['polycam', 'fab', 'meshy', 'tripo', 'rodin']);
  assert.deepEqual(listProviders().filter((p) => !p.capabilities.source).map((p) => p.id), ['cgtrader']);
  assert.equal(supportedPairs().length, 285, '19 sources × 15 destinations');
  assert.ok(listProviders().every((p) => typeof p.create === 'undefined'), 'no functions for the browser');
  assert.throws(() => createProvider('geocities'), /Unknown provider/);
});

test('Lepoly source: libraries → assets over pages, collections, the footer read back', async () => {
  const lepoly = createProvider('lepoly', { key: 'k', base: `${fakes.base}/lp` });
  await lepoly.connect();
  const models = await lepoly.listModels();
  assert.deepEqual(models.map((m) => m.name), ['Chair', 'Lamp', 'Rock']);
  const chair = models[0];
  assert.equal(chair.description, 'A wooden chair.');
  assert.deepEqual(chair.tags, ['wood', 'chair']);
  assert.equal(chair.license.id, 'CC-BY-4.0');
  assert.equal(chair.extra.importedFrom, 'https://sketchfab.com/3d-models/abc');
  assert.deepEqual(chair.collections, ['Furniture']);
  assert.deepEqual(await lepoly.collections(), [{ id: 'C1', name: 'Furniture', description: 'Things to sit on', modelIds: ['A1', 'A2'], libraryId: 'L1' }]);
});

test('Lepoly download: a zipped original is unpacked; no original falls back to a GLB export; brotli is decoded either way', async () => {
  const lepoly = createProvider('lepoly', { key: 'k', base: `${fakes.base}/lp` });
  await lepoly.connect();
  const [chair, lamp, rock] = await lepoly.listModels();

  const a = await lepoly.download(chair, { dir: join(dir, 'chair') });
  assert.equal(a.main, 'chair.glb');
  assert.deepEqual(await readFile(a.files[0].path), fakes.files.chairGlb);
  assert.ok(a.thumbnail, 'the thumbnail comes along');

  const b = await lepoly.download(lamp, { dir: join(dir, 'lamp') });
  assert.equal(b.format, 'glb');
  assert.match(b.note, /no original/);
  assert.deepEqual(await readFile(b.files[0].path), fakes.files.lampGlb, 'Content-Encoding: br decoded by fetch');
  assert.ok(fakes.state.lepoly.exportPolls >= 1);

  const c = await lepoly.download(rock, { dir: join(dir, 'rock') });
  assert.deepEqual(await readFile(c.files[0].path), fakes.files.rockStl, 'contentEncoding br without the header, decoded here');
  assert.equal(fakes.state.lepoly.linkRequests.filter((r) => r === 'A3:original').length, 1, 'one fresh link per attempt');
});

test('Lepoly destination: upload, asset with the footer, processing, collections', async () => {
  const lepoly = createProvider('lepoly', { key: 'k', base: `${fakes.base}/lp`, libraryId: 'DEST' });
  await lepoly.connect();
  assert.equal(lepoly.capabilities.maxFileBytes, 500 * 1024 ** 2, 'the plan is read from the refusal of an oversized announcement');
  const file = join(dir, 'up.glb');
  await writeFile(file, Buffer.alloc(77, 9));
  const model = canonicalModel({ sourceProvider: 'sketchfab', sourceId: 'm1', name: 'Boat', description: 'A boat', tags: ['sea'], license: 'by-nc', url: 'https://sketchfab.com/3d-models/m1' });
  const result = await lepoly.upload({ files: [{ path: file, name: 'up.glb', sizeBytes: 77 }], main: 'up.glb' }, model, { workDir: dir });
  assert.equal(result.pending, true);
  const created = fakes.state.lepoly.created.at(-1);
  assert.equal(created.name, 'Boat');
  assert.match(created.description, /^A boat\n\n\*Imported from \[Sketchfab\]\(https:\/\/sketchfab.com\/3d-models\/m1\) · Tags: sea · License: CC Attribution-NonCommercial\*$/);
  assert.equal(created.source, 'modelmover/1.1.0');
  assert.ok(created.idempotencyKey.startsWith('x2lp-'));
  const ready = await lepoly.waitReady(result);
  assert.equal(ready.url, `https://lepoly.test/${result.id}`);
  await lepoly.ensureCollections([{ name: 'Boats', description: '', destIds: [result.id] }]);
  assert.deepEqual(fakes.state.lepoly.added.at(-1), { collection: 'DC1', assetIds: [result.id] });
});

test('Sketchfab source: only the owner’s models, NoAI read from tags, collections without others’ models', async () => {
  const sketchfab = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf` });
  const account = await sketchfab.connect();
  assert.equal(account.username, 'ann');
  assert.equal(sketchfab.capabilities.maxFileBytes, 100 * 1024 ** 2);
  const models = await sketchfab.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['m1'], 'a model of another user on page 2 is left out');
  const boat = models[0];
  assert.equal(boat.noAI, true);
  assert.equal(boat.license.id, 'CC-BY-NC-4.0');
  assert.deepEqual(boat.categories, ['Cars & Vehicles']);
  assert.equal(boat.visibility, 'public');
  assert.match(boat.attribution, /^Ann \(https:\/\/sketchfab.com\/ann\)$/);
  assert.deepEqual(await sketchfab.collections(), [{ id: 'col1', name: 'Boats', description: '', modelIds: ['m1'] }]);
  const pkg = await sketchfab.download(boat, { dir: join(dir, 'boat'), format: 'glb' });
  assert.deepEqual(await readFile(pkg.files[0].path), fakes.files.sfGlb);
  assert.equal(pkg.main, 'sf_model.glb');
});

test('Sketchfab destination: a draft with slug tags, license slug, categories, source; private refused on Basic', async () => {
  const sketchfab = createProvider('sketchfab', { token: 'sf-token', base: `${fakes.base}/sf`, private: true, pollMs: 5 });
  await sketchfab.connect();
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'x.glb', name: 'A very long model name that goes past forty-eight characters', tags: ['Wood Chair', 'seat'], categories: ['Furniture & Home', 'Kitchen'], license: 'CC0', noAI: true });
  const mapped = sketchfab.mapFields(model);
  assert.equal(mapped.warnings[0].code, 'PRIVATE_NEEDS_PRO');
  const file = join(dir, 'x.glb');
  await writeFile(file, Buffer.alloc(50, 1));
  const result = await sketchfab.upload({ files: [{ path: file, name: 'x.glb', sizeBytes: 50 }], main: 'x.glb' }, model, { workDir: dir });
  const sent = fakes.state.sketchfab.uploads.at(-1);
  assert.equal(sent.fields.name[0].length, 48);
  assert.deepEqual(sent.fields.tags, ['noai', 'wood-chair', 'seat']);
  assert.deepEqual(sent.fields.categories, ['furniture-home']);
  assert.deepEqual(sent.fields.license, ['cc0']);
  assert.deepEqual(sent.fields.isPublished, ['false']);
  assert.equal(sent.fields.private, undefined);
  assert.deepEqual(sent.fields.source, ['modelmover']);
  assert.match(sent.fields.description[0], /Categories: Kitchen/);
  assert.match(sent.fields.description[0], /Full name: A very long model name/);
  assert.equal(sent.files.modelFile.content.length, 50);
  const ready = await sketchfab.waitReady(result);
  assert.equal(ready.url, `https://sketchfab.com/3d-models/${result.id}`);
  assert.ok(fakes.state.sketchfab.polls[result.id] >= 2, 'polled until SUCCEEDED');
});

test('S3: signed list (over pages), put, multipart, get, head, delete', async () => {
  const provider = s3({ prefix: 'probe', multipartThresholdBytes: 100, partSizeBytes: 40 });
  await provider.connect();
  const big = join(dir, 'big.bin');
  await writeFile(big, Buffer.from('x'.repeat(130)));
  const result = await provider.client.putFile('probe/a/big.bin', big, { threshold: 100, partSize: 40 });
  assert.deepEqual(result, { key: 'probe/a/big.bin', size: 130, multipart: true, parts: 4 });
  for (let i = 0; i < 5; i++) await provider.client.putBuffer(`probe/a/f${i}.txt`, Buffer.from(`file ${i}`));
  const listed = await provider.client.list('probe/');
  assert.equal(listed.length, 6, 'continuation tokens followed');
  await provider.client.download('probe/a/big.bin', join(dir, 'back.bin'), { expectedBytes: 130 });
  assert.equal((await readFile(join(dir, 'back.bin'), 'utf8')).length, 130);
  assert.deepEqual(await provider.client.head('probe/a/nothing'), null);
  await provider.client.delete('probe/a/f0.txt');
  assert.equal(fakes.state.s3.objects.has('probe/a/f0.txt'), false);
  assert.equal(fakes.state.s3.badSignatures, 0, 'every request carried a valid signature for what it sent');
});

test('S3: wrong keys stop with a plain explanation', async () => {
  const provider = s3({ secretAccessKey: 'wrong' });
  await assert.rejects(provider.connect(), (error) => error.code === 'SignatureDoesNotMatch' && /secret key does not match/.test(error.message));
  const noBucket = s3({ bucket: 'nope' });
  await assert.rejects(noBucket.connect(), (error) => error.code === 'NoSuchBucket');
});
