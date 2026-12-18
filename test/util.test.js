import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDescription, fileNameFromUrl, formatBytes, safeName } from '../src/util.js';
import { chooseArchive } from '../src/migrator.js';
import { normalizeModel } from '../src/sketchfab.js';

test('formatBytes', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(525228), '513 KB');
  assert.equal(formatBytes(524288000), '500 MB', 'the Free plan’s storage, as Lepoly writes it');
  assert.equal(formatBytes(1_470_000_000), '1.4 GB');
});

test('safeName keeps names portable', () => {
  assert.equal(safeName('Nike Air Jordan 1 / Mid: "Infrared"'), 'Nike-Air-Jordan-1-Mid-Infrared');
  assert.equal(safeName('Café crème'), 'Cafe-creme');
  assert.equal(safeName('///'), 'model');
});

test('fileNameFromUrl reads the file name of a signed URL', () => {
  const url = 'https://sketchfab-prod-media.s3.amazonaws.com/archives/abc/glb/nike_air%20max.glb?X-Amz-Signature=1';
  assert.equal(fileNameFromUrl(url, 'x.glb'), 'nike_air-max.glb');
  assert.equal(fileNameFromUrl('not a url', 'fallback.glb'), 'fallback.glb');
});

test('chooseArchive prefers the format asked for and falls back to one Lepoly accepts', () => {
  const links = {
    glb: { url: 'https://x/a/model.glb', size: 10 },
    source: { url: 'https://x/a/model.max', size: 5 }, // 3ds Max: Lepoly refuses it
    gltf: { url: 'https://x/a/model.zip', size: 8 },
  };
  assert.equal(chooseArchive(links, 'glb').format, 'glb');
  const fallback = chooseArchive(links, 'source');
  assert.equal(fallback.format, 'glb');
  assert.equal(fallback.fellBack, true);
  assert.equal(chooseArchive({}, 'glb'), null);
});

test('buildDescription keeps the description, adds what Lepoly has no field for, and stays under 5000', () => {
  const model = {
    description: 'A scan.',
    viewerUrl: 'https://sketchfab.com/3d-models/x-1',
    tags: ['scan', 'bronze'],
    categories: ['Art'],
    license: 'CC Attribution',
  };
  const text = buildDescription(model);
  assert.match(text, /^A scan\.\n\n\*Imported from \[Sketchfab\]\(https:\/\/sketchfab\.com\/3d-models\/x-1\)/);
  assert.match(text, /Tags: scan, bronze/);
  assert.doesNotMatch(buildDescription(model, { includeTags: false }), /Tags:/);
  const long = buildDescription({ ...model, description: 'x'.repeat(9000) });
  assert.ok(long.length <= 5000);
  assert.match(long, /…\n\n\*Imported/);
});

test('normalizeModel reads archives, tags and thumbnails', () => {
  const model = normalizeModel({
    uid: 'u1',
    name: '  Chair ',
    tags: [{ name: 'wood' }],
    archives: { glb: { size: 100 }, usdz: null },
    thumbnails: { images: [{ width: 64, url: 'small' }, { width: 640, url: 'medium' }, { width: 1920, url: 'large' }] },
  });
  assert.equal(model.name, 'Chair');
  assert.deepEqual(model.tags, ['wood']);
  assert.deepEqual(model.archives, { glb: { size: 100 } });
  assert.equal(model.thumbnail, 'medium');
  assert.equal(model.thumbnailLarge, 'large');
  assert.equal(model.available, true);
  assert.equal(normalizeModel({ uid: 'u2', archives: {} }).available, false);
});

test('the export folder defaults to modelmover-export, but keeps a 1.0 sketchfab-export', async () => {
  const { defaultOutDir } = await import('../src/util.js');
  assert.equal(defaultOutDir(() => false), './modelmover-export');
  assert.equal(defaultOutDir((p) => p === './sketchfab-export'), './sketchfab-export');
  assert.equal(defaultOutDir(() => true), './modelmover-export');
});
