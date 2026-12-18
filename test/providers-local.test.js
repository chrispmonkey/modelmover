// The local folder provider and the zip code under it: walking a folder of mixed models with their
// sidecars, a .zip as a source, and a folder → folder round trip that keeps every field.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalProvider } from '../src/providers/local.js';
import { Transfer } from '../src/transfer.js';
import { extractZip, listZip, safeEntryPath, writeZip } from '../src/zip.js';
import { deflatedZip } from './fakes.js';

let root;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'mm-local-'));
});
after(() => rm(root, { recursive: true, force: true }));

/** A source folder: a GLB with a sidecar, a glTF with its buffer and texture, an OBJ with MTL and texture, a STL listed in models.json. */
async function makeSource(dir) {
  await mkdir(join(dir, 'props', 'textures'), { recursive: true });
  await writeFile(join(dir, 'chair.glb'), Buffer.alloc(100, 1));
  await writeFile(join(dir, 'chair.glb.json'), JSON.stringify({ title: 'Oak chair', description: 'Sturdy.', tags: 'wood, chair', license: 'CC BY 4.0', noAI: true, collections: ['Furniture'], author: 'Ann' }));
  await writeFile(join(dir, 'props', 'lamp.gltf'), JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'lamp.bin' }], images: [{ uri: 'textures/lamp%20base.png' }, { uri: 'data:image/png;base64,AAAA' }] }));
  await writeFile(join(dir, 'props', 'lamp.bin'), Buffer.alloc(64, 2));
  await writeFile(join(dir, 'props', 'textures', 'lamp base.png'), Buffer.alloc(32, 3));
  await writeFile(join(dir, 'props', 'rock.obj'), 'mtllib rock.mtl\nv 0 0 0\n');
  await writeFile(join(dir, 'props', 'rock.mtl'), 'newmtl stone\nmap_Kd -bm 1 textures/stone.jpg\n');
  await writeFile(join(dir, 'props', 'textures', 'stone.jpg'), Buffer.alloc(16, 4));
  await writeFile(join(dir, 'gear.stl'), Buffer.alloc(40, 5));
  await writeFile(join(dir, 'models.json'), JSON.stringify({ 'gear.stl': { name: 'Gear', categories: ['Science & Technology'] } }));
  await writeFile(join(dir, 'notes.txt'), 'not a model');
}

test('a folder of models: sidecars, companions, models.json, and nothing else', async () => {
  const dir = join(root, 'src1');
  await makeSource(dir);
  const local = new LocalProvider({ path: dir });
  await local.connect();
  const models = await local.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['chair.glb', 'gear.stl', 'props/lamp.gltf', 'props/rock.obj']);
  const chair = models[0];
  assert.equal(chair.name, 'Oak chair');
  assert.deepEqual(chair.tags, ['wood', 'chair']);
  assert.equal(chair.license.id, 'CC-BY-4.0');
  assert.equal(chair.noAI, true);
  assert.equal(chair.attribution, 'Ann');
  assert.deepEqual(chair.collections, ['Furniture']);
  assert.equal(models[1].name, 'Gear');
  assert.deepEqual(models[1].categories, ['Science & Technology']);

  const lamp = await local.download(models[2]);
  assert.deepEqual(lamp.files.map((f) => f.name).sort(), ['lamp.bin', 'lamp.gltf', 'textures/lamp base.png']);
  assert.equal(lamp.main, 'lamp.gltf');
  const rock = await local.download(models[3]);
  assert.deepEqual(rock.files.map((f) => f.name).sort(), ['rock.mtl', 'rock.obj', 'textures/stone.jpg']);

  const collections = await local.collections();
  assert.deepEqual(collections, [{ id: 'Furniture', name: 'Furniture', description: '', modelIds: ['chair.glb'] }]);
});

test('a .zip of a folder is a source too', async () => {
  const dir = join(root, 'zipsrc');
  await makeSource(dir);
  const zip = join(root, 'library.zip');
  const names = ['chair.glb', 'chair.glb.json', 'props/lamp.gltf', 'props/lamp.bin', 'props/textures/lamp base.png', 'gear.stl'];
  await writeZip(zip, names.map((name) => ({ path: join(dir, ...name.split('/')), name })));
  const local = new LocalProvider({ path: zip, cacheDir: join(root, 'cache') });
  await local.connect();
  assert.equal(local.capabilities.destination, false, 'a zip is read, not written');
  const models = await local.listModels();
  assert.deepEqual(models.map((m) => m.sourceId), ['chair.glb', 'gear.stl', 'props/lamp.gltf']);
  assert.equal(models[0].name, 'Oak chair');
});

test('zip: stored and deflated entries, checksums, and no escaping the folder', async () => {
  const out = join(root, 'deflated');
  await writeFile(join(root, 'one.zip'), deflatedZip('inner/model.glb', Buffer.from('hello model '.repeat(50))));
  const written = await extractZip(join(root, 'one.zip'), out);
  assert.deepEqual(written.map((w) => w.name), ['inner/model.glb']);
  assert.equal((await readFile(join(out, 'inner', 'model.glb'), 'utf8')).length, 600);
  const entries = await listZip(join(root, 'one.zip'));
  assert.equal(entries[0].method, 8);
  assert.equal(safeEntryPath(out, '../evil.txt'), null);
  assert.equal(safeEntryPath(out, '/etc/passwd'), null);
  assert.equal(safeEntryPath(out, 'a/../../b'), null);
  assert.ok(safeEntryPath(out, 'a/b.png').startsWith(out));
});

test('folder → folder round trip keeps every field, and a second run skips', async () => {
  const src = join(root, 'src2');
  const dest = join(root, 'dest2');
  await makeSource(src);
  const from = new LocalProvider({ path: src });
  const to = new LocalProvider({ path: dest });
  await Promise.all([from.connect(), to.connect()]);
  const models = await from.listModels();
  const stateDir = join(root, 'state2');
  const transfer = new Transfer({ source: from, destination: to, stateDir });
  await transfer.start(models);
  const summary = await transfer.settled();
  assert.equal(summary.counts.done, 4, JSON.stringify([...transfer.items.values()].map((i) => i.error)));
  assert.deepEqual((await readdir(dest)).sort(), ['Gear', 'Oak-chair', 'collections.json', 'lamp', 'rock']);
  const sidecar = JSON.parse(await readFile(join(dest, 'Oak-chair', 'model.json'), 'utf8'));
  assert.equal(sidecar.schema, 'modelmover/model@1');
  assert.deepEqual(sidecar.source, { provider: 'local', id: 'chair.glb', url: sidecar.source.url });
  assert.equal(sidecar.main, 'chair.glb');
  assert.deepEqual(await readdir(join(dest, 'lamp', 'textures')), ['lamp base.png']);
  assert.deepEqual(JSON.parse(await readFile(join(dest, 'collections.json'), 'utf8')), [{ name: 'Furniture', description: '', models: ['Oak-chair'] }]);

  // Read back from the destination: the same canonical fields.
  const back = new LocalProvider({ path: dest });
  await back.connect();
  const again = await back.listModels();
  const chair = again.find((m) => m.sourceId === 'Oak-chair');
  const original = models.find((m) => m.sourceId === 'chair.glb');
  for (const field of ['name', 'description', 'tags', 'categories', 'license', 'noAI', 'attribution', 'collections']) assert.deepEqual(chair[field], original[field], field);
  assert.equal(chair.extra.origin.id, 'chair.glb', 'where it first came from is kept');

  const second = new Transfer({ source: from, destination: to, stateDir });
  await second.start(models);
  assert.equal((await second.settled()).counts.skipped, 4);
});

test('local: a model.json from v1.0 (the old schema name) is still read as ours', async () => {
  const { isSidecar, SIDECAR_SCHEMA, LEGACY_SIDECAR_SCHEMA } = await import('../src/providers/metadata.js');
  assert.equal(SIDECAR_SCHEMA, 'modelmover/model@1');
  assert.equal(isSidecar({ schema: LEGACY_SIDECAR_SCHEMA }), true);
  assert.equal(isSidecar({ schema: SIDECAR_SCHEMA }), true);
  assert.equal(isSidecar({ other: 1 }), false);
});
