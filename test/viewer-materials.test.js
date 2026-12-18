// The viewer's material changes (web/viewer-materials.js): how layers stack, how an edit becomes an
// override, and how a pane's copies of the file's materials are built (with the npm three, no WebGL).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CHANNELS, IMAGE_CAP, ImageStore, MAP_SLOTS, PaneMaterials, acceptableImage, channelPresent, cleanLayer, composeLayers, describeTexture, fitSize, materialKey, needsPhysical, patchesByName, planEviction, readField, splitChannel, withMaterialOverride } from '../web/viewer-materials.js';
import { MATERIAL_CHANNELS, MATERIAL_FIELDS } from '../web/sketchfab-scene.js';

const texture = (w = 1024, h = 1024) => {
  const t = new THREE.Texture({ width: w, height: h });
  t.flipY = false;
  return t;
};

/** A pane with one mesh per material, as web/viewer.js's Slot holds them. */
function pane(...materials) {
  const pristine = new Map();
  const originals = new Map();
  materials.forEach((m) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), m);
    pristine.set(mesh, m);
    originals.set(mesh, m);
  });
  return { pristine, originals, info: { materials: materials.map((material) => ({ material, meshes: [...pristine.keys()].filter((mesh) => mesh.material === material) })) } };
}
const shownFor = (slot, original) => [...slot.pristine].find(([, m]) => m === original) && slot.originals.get([...slot.pristine].find(([, m]) => m === original)[0]);
const layer = (origin, patches) => ({ origin, patches });

test('the channels: every one the scene format knows, every map slot once', () => {
  assert.deepEqual(CHANNELS.map((c) => c.id), MATERIAL_CHANNELS);
  assert.equal(new Set(MAP_SLOTS).size, MAP_SLOTS.length);
  for (const c of CHANNELS) for (const f of c.fields) assert.ok(f.key in MATERIAL_FIELDS, f.key);
  for (const slot of MAP_SLOTS) assert.ok(slot in new THREE.MeshPhysicalMaterial(), slot);
});

test('layers: later over earlier, with where each field came from', () => {
  const layers = [
    layer('imported', { Body: { bumpScale: 0.5 } }),
    layer('model', { Body: { roughness: 0.3 } }),
    layer('scene', { Body: { roughness: 0.9, metalness: 1, enabled: { ao: false }, textured: ['base'] } }),
    layer('pane', { Body: { metalness: 0, enabled: { base: false }, textures: { map: { id: 'x', at: 1 } } } }),
  ];
  const { patch, origin } = composeLayers(layers, 'Body');
  assert.deepEqual(patch, { bumpScale: 0.5, roughness: 0.9, metalness: 0, enabled: { ao: false, base: false }, textured: ['base'], textures: { map: { id: 'x', at: 1 } } });
  assert.deepEqual(origin, { bumpScale: 'imported', roughness: 'scene', metalness: 'pane', 'enabled.ao': 'scene', 'enabled.base': 'pane', textured: 'scene', 'textures.map': 'pane' });
  assert.deepEqual(composeLayers(layers, 'Other'), { patch: {}, origin: {} });
  // A scene's list by name; a name given twice merges.
  assert.deepEqual(patchesByName([{ name: 'A', roughness: 1 }, { name: 'A', metalness: 0 }, { roughness: 2 }]), { A: { roughness: 1, metalness: 0 } });
});

test('an edit equal to what shows under it is no edit', () => {
  assert.deepEqual(withMaterialOverride({}, 'roughness', 0.4, 0.5), { roughness: 0.4 });
  assert.equal(withMaterialOverride({ roughness: 0.4 }, 'roughness', 0.50001, 0.5), null);
  assert.equal(withMaterialOverride({ color: '#ff0000' }, 'color', '#FFFFFF', '#ffffff'), null);
  assert.deepEqual(withMaterialOverride({ metalness: 1 }, 'enabled.ao', false, true), { metalness: 1, enabled: { ao: false } });
  assert.deepEqual(withMaterialOverride({ metalness: 1, enabled: { ao: false } }, 'enabled.ao', undefined), { metalness: 1 });
  assert.equal(withMaterialOverride({ textures: { map: { id: 'a', at: 1 } } }, 'textures.map', undefined), null);
});

test('a stored layer is cleaned: junk and notes go, image references stay', () => {
  const out = cleanLayer({
    Body: { roughness: 0.2, matcap: true, textured: ['base'], future: 1, textures: { map: { id: 'k', at: 5, name: 'a.png', width: 8, height: 8 }, nope: { id: 'x', at: 1 }, normalMap: { id: 3 } } },
    Empty: { textured: ['base'] },
    Bad: 'x',
  });
  assert.deepEqual(out, { Body: { roughness: 0.2, textures: { map: { id: 'k', at: 5, name: 'a.png', width: 8, height: 8 } } } });
  assert.deepEqual(cleanLayer(null), {});
  assert.deepEqual(cleanLayer([1]), {});
});

test('kept images: the oldest go first to stay under the cap', () => {
  const MB = 1024 * 1024;
  const records = [
    { id: 'old', at: 1, bytes: 20 * MB },
    { id: 'mid', at: 2, bytes: 20 * MB },
    { id: 'new', at: 3, bytes: 5 * MB },
  ];
  assert.deepEqual(planEviction(records, { id: 'in', bytes: 4 * MB }), { fits: true, drop: [] });
  assert.deepEqual(planEviction(records, { id: 'in', bytes: 10 * MB }), { fits: true, drop: ['old'] });
  assert.deepEqual(planEviction(records, { id: 'in', bytes: 30 * MB }), { fits: true, drop: ['old', 'mid'] });
  // Replacing an image doesn't count the one it replaces.
  assert.deepEqual(planEviction(records, { id: 'old', bytes: 25 * MB }), { fits: true, drop: [] });
  assert.deepEqual(planEviction(records, { id: 'in', bytes: IMAGE_CAP + 1 }), { fits: false, drop: [] });
});

test('picked images: types, size, channels', () => {
  for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/avif']) assert.ok(acceptableImage({ type, name: 'x' }));
  assert.ok(!acceptableImage({ type: 'image/gif', name: 'x.gif' }));
  assert.ok(!acceptableImage({ type: 'image/svg+xml', name: 'x.svg' }));
  assert.ok(acceptableImage({ type: '', name: 'Albedo.JPG' }));
  assert.ok(!acceptableImage({ type: '', name: 'notes.txt' }));
  assert.deepEqual(fitSize(8192, 4096, 4096), { width: 4096, height: 2048, scaled: true });
  assert.deepEqual(fitSize(4096, 100, 4096), { width: 4096, height: 100, scaled: false });
  const px = new Uint8ClampedArray([10, 20, 30, 40, 50, 60, 70, 80]);
  assert.deepEqual([...splitChannel(px, 'g')], [20, 20, 20, 255, 60, 60, 60, 255]);
  assert.deepEqual([...splitChannel(px, 'a')], [40, 40, 40, 255, 80, 80, 80, 255]);
  assert.deepEqual([...splitChannel(px, 'rgb')], [10, 20, 30, 255, 50, 60, 70, 255]);
  assert.equal(splitChannel(px, 'rgba'), px);
});

test('keys: a material’s name, else its place in the file', () => {
  assert.equal(materialKey({ name: 'Body' }, 3), 'Body');
  assert.equal(materialKey({ name: '' }, 3), '#3');
});

test('a pane draws copies: the file’s materials are never changed', () => {
  const map = texture();
  const file = new THREE.MeshStandardMaterial({ name: 'Body', map, roughness: 0.5, metalness: 0.2 });
  const other = new THREE.MeshStandardMaterial({ name: 'Other' });
  const slot = pane(file, other);
  const mats = new PaneMaterials(THREE, slot);
  assert.equal(mats.apply([]), 0);
  assert.equal(shownFor(slot, file), file);

  assert.equal(mats.apply([layer('model', { Body: { roughness: 0.9, color: '#ff0000' } })]), 1);
  const copy = shownFor(slot, file);
  assert.notEqual(copy, file);
  assert.equal(copy.roughness, 0.9);
  assert.equal(copy.color.getHexString(), 'ff0000');
  assert.equal(copy.map, map); // the file's texture, shared
  assert.equal(file.roughness, 0.5);
  assert.equal(file.color.getHexString(), 'ffffff');
  assert.equal(shownFor(slot, other), other);

  // Changed again: the same copy, changed in place; a factor alone doesn't rebuild the shader.
  const version = copy.version;
  mats.apply([layer('model', { Body: { roughness: 0.1 } })]);
  assert.equal(shownFor(slot, file), copy);
  assert.equal(copy.roughness, 0.1);
  assert.equal(copy.color.getHexString(), 'ffffff'); // back to the file's: each build starts from it
  assert.equal(copy.version, version);

  // No changes left: the file's material again, the copy freed.
  let freed = false;
  copy.addEventListener('dispose', () => (freed = true));
  mats.apply([]);
  assert.equal(shownFor(slot, file), file);
  assert.ok(freed);
  // A note alone (Sketchfab's matcap, its textures) makes no copy.
  assert.equal(mats.apply([layer('scene', { Body: { matcap: true, textured: ['base'] } })]), 0);
});

test('a physical-only channel makes the copy physical; the file stays standard', () => {
  const normalMap = texture();
  const file = new THREE.MeshStandardMaterial({ name: 'Paint', normalMap, roughness: 0.4 });
  const slot = pane(file);
  const mats = new PaneMaterials(THREE, slot);
  assert.ok(!needsPhysical({ clearcoatRoughness: 0.04 })); // a coat's roughness with no coat: nothing to draw
  mats.apply([layer('model', { Paint: { clearcoatRoughness: 0.04 } })]);
  assert.ok(!shownFor(slot, file).isMeshPhysicalMaterial);

  mats.apply([layer('model', { Paint: { clearcoat: 1, clearcoatRoughness: 0.04, sheen: 0.5, sheenColor: '#ff8800' } })]);
  const copy = shownFor(slot, file);
  assert.ok(copy.isMeshPhysicalMaterial);
  assert.ok(!file.isMeshPhysicalMaterial);
  assert.deepEqual(copy.defines, { STANDARD: '', PHYSICAL: '' });
  assert.equal(copy.clearcoat, 1);
  assert.equal(copy.clearcoatRoughness, 0.04);
  assert.equal(copy.sheen, 0.5);
  assert.equal(copy.roughness, 0.4);
  assert.equal(copy.normalMap, normalMap);
  // Rebuilt from the file each time: the physical fields go back to their defaults when dropped.
  mats.apply([layer('model', { Paint: { clearcoat: 0.5 } })]);
  assert.equal(shownFor(slot, file), copy);
  assert.equal(copy.sheen, 0);
  assert.equal(copy.clearcoatRoughness, 0);
  for (const p of [{ transmission: 1 }, { specularIntensity: 0.5 }, { specularColor: '#ff0000' }, { enabled: { iridescence: true } }, { textures: { sheenColorMap: { id: 'a', at: 1 } } }]) assert.ok(needsPhysical(p), JSON.stringify(p));
  // Back to standard-only changes: a standard copy again.
  mats.apply([layer('model', { Paint: { roughness: 1 } })]);
  assert.ok(!shownFor(slot, file).isMeshPhysicalMaterial);
});

test('opacity modes, double sides, flat shading', () => {
  const file = new THREE.MeshStandardMaterial({ name: 'M' });
  const slot = pane(file);
  const mats = new PaneMaterials(THREE, slot);
  const shown = (patch) => (mats.apply([layer('model', { M: patch })]), shownFor(slot, file));
  let m = shown({ alphaMode: 'blend', opacity: 0.4 });
  assert.deepEqual([m.transparent, m.depthWrite, m.alphaTest, m.opacity, readField(THREE, m, 'alphaMode')], [true, false, 0, 0.4, 'blend']);
  const version = m.version;
  m = shown({ alphaMode: 'mask', alphaCutoff: 0.3 });
  assert.deepEqual([m.transparent, m.depthWrite, m.alphaTest, readField(THREE, m, 'alphaMode')], [false, true, 0.3, 'mask']);
  assert.ok(m.version > version, 'a new blending rebuilds the shader');
  m = shown({ alphaMode: 'additive' });
  assert.deepEqual([m.transparent, m.blending, readField(THREE, m, 'alphaMode')], [true, THREE.AdditiveBlending, 'additive']);
  m = shown({ doubleSided: true, flatShading: true });
  assert.deepEqual([m.side, m.flatShading, readField(THREE, m, 'alphaMode')], [THREE.DoubleSide, true, 'opaque']);
});

test('switching channels off, and bump strength over a normal map', () => {
  const map = texture();
  const normalMap = texture();
  const emissiveMap = texture();
  const file = new THREE.MeshStandardMaterial({ name: 'M', map, normalMap, emissiveMap, emissive: 0xffffff, metalness: 1, color: 0x336699 });
  file.normalScale.set(1, -1); // as GLTFLoader leaves it on a mesh without tangents
  const slot = pane(file);
  const mats = new PaneMaterials(THREE, slot);
  mats.apply([layer('model', { M: { enabled: { base: false, metalness: false, emission: false } } })]);
  let m = shownFor(slot, file);
  assert.equal(m.map, null);
  assert.equal(m.color.getHexString(), 'ffffff');
  assert.equal(m.metalness, 0);
  assert.equal(m.emissiveMap, null);
  assert.equal(m.emissive.getHex(), 0);
  assert.ok(!channelPresent(THREE, m, 'emission'));
  assert.equal(m.normalMap, normalMap);
  // A bump strength with no bump map goes to the normal map, its signs kept.
  mats.apply([layer('scene', { M: { bumpScale: 2.57 } })]);
  m = shownFor(slot, file);
  assert.deepEqual([m.normalScale.x, m.normalScale.y], [2.57, -2.57]);
  mats.apply([layer('scene', { M: { bumpScale: 2.57, normalScale: 0.5 } })]);
  assert.deepEqual([shownFor(slot, file).normalScale.x, shownFor(slot, file).normalScale.y], [0.5, -0.5]);
  assert.equal(readField(THREE, shownFor(slot, file), 'normalScale'), 0.5);
});

test('“occlude specular” off: the occlusion map darkens diffuse light only', () => {
  const file = new THREE.MeshStandardMaterial({ name: 'M', aoMap: texture() });
  const slot = pane(file);
  const mats = new PaneMaterials(THREE, slot);
  mats.apply([layer('scene', { M: { occludeSpecular: false, aoIntensity: 0.5 } })]);
  const m = shownFor(slot, file);
  assert.equal(m.aoMapIntensity, 0.5);
  assert.equal(readField(THREE, m, 'occludeSpecular'), false);
  const shader = { fragmentShader: 'a\n#include <aomap_fragment>\nb' };
  m.onBeforeCompile(shader);
  assert.ok(shader.fragmentShader.includes('reflectedLight.indirectDiffuse *= ambientOcclusion'));
  assert.ok(!shader.fragmentShader.includes('computeSpecularOcclusion'));
  assert.equal(m.customProgramCacheKey(), 'sf2lp-no-specular-occlusion');
  // Back on: the prototype's hooks, so the file material's shader is shared again.
  mats.apply([layer('scene', { M: { occludeSpecular: true, aoIntensity: 0.5 } })]);
  assert.ok(!Object.hasOwn(m, 'onBeforeCompile'));
  assert.equal(readField(THREE, m, 'occludeSpecular'), true);
});

test('shadeless: an unlit stand-in with the colour and the texture', () => {
  const map = texture();
  const file = new THREE.MeshStandardMaterial({ name: 'M', map, color: 0x808080, transparent: true, opacity: 0.5 });
  const slot = pane(file);
  const mats = new PaneMaterials(THREE, slot);
  mats.apply([layer('scene', { M: { unlit: true } })]);
  const m = shownFor(slot, file);
  assert.ok(m.isMeshBasicMaterial);
  assert.equal(m.map, map);
  assert.equal(m.opacity, 0.5);
  assert.ok(m.transparent);
  assert.equal(m.color.getHexString(), '808080');
});

test('a material several meshes share gets one copy', () => {
  const file = new THREE.MeshStandardMaterial({ name: 'Shared' });
  const slot = pane(file);
  const extra = new THREE.Mesh(new THREE.BufferGeometry(), file);
  slot.pristine.set(extra, file);
  const mats = new PaneMaterials(THREE, slot);
  mats.apply([layer('model', { Shared: { roughness: 0.2 } })]);
  const copies = new Set(slot.originals.values());
  assert.equal(copies.size, 1);
  assert.notEqual([...copies][0], file);
  assert.equal(mats.groups()[0].meshes.length, 1); // info lists one mesh per material in this fake
});

test('an image you picked: decoded once, in the right colour space, sampled like the file’s', () => {
  const base = texture(512, 512);
  base.wrapS = THREE.ClampToEdgeWrapping;
  base.channel = 1;
  base.repeat.set(2, 2);
  const file = new THREE.MeshStandardMaterial({ name: 'M', map: base });
  const slot = pane(file);
  const bitmap = { width: 64, height: 32 };
  let asked = 0;
  const images = { bitmap: () => (asked++, bitmap) };
  const mats = new PaneMaterials(THREE, slot, images);
  const ref = { id: 'model|M|map', at: 7, name: 'paint.png' };
  mats.apply([layer('model', { M: { textures: { map: ref, normalMap: { ...ref, id: 'model|M|normalMap' } } } })]);
  const m = shownFor(slot, file);
  assert.notEqual(m.map, base);
  assert.equal(m.map.image, bitmap);
  assert.equal(m.map.colorSpace, THREE.SRGBColorSpace);
  assert.equal(m.map.flipY, false);
  assert.equal(m.map.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(m.map.channel, 1);
  assert.deepEqual(m.map.repeat.toArray(), [2, 2]);
  assert.equal(m.normalMap.colorSpace, THREE.NoColorSpace); // data, not colour
  assert.equal(m.normalMap.wrapS, THREE.RepeatWrapping); // no texture there before: glTF's default
  const first = m.map;
  mats.apply([layer('model', { M: { textures: { map: ref }, roughness: 0.3 } })]);
  assert.equal(shownFor(slot, file).map, first); // kept while in use
  let freed = false;
  first.addEventListener('dispose', () => (freed = true));
  mats.apply([]);
  assert.ok(freed);
  // While an image is still loading, the file's texture shows.
  const loading = new PaneMaterials(THREE, slot, { bitmap: () => null });
  loading.apply([layer('model', { M: { textures: { map: ref } } })]);
  assert.equal(shownFor(slot, file).map, base);
});

test('describing a texture', () => {
  const t = texture(2048, 1024);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  const d = describeTexture(THREE, t);
  assert.deepEqual([d.size, d.colorSpace, d.uv, d.wrap, d.filter, d.transformed], ['2048 × 1024', 'sRGB', 'UV 0', 'Repeat', 'Trilinear', false]);
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.minFilter = THREE.LinearFilter;
  t.offset.set(0.5, 0);
  const e = describeTexture(THREE, t);
  assert.deepEqual([e.wrap, e.filter, e.transformed, e.colorSpace], ['Repeat × Clamp', 'Linear, no mipmaps', true, 'sRGB']);
  t.colorSpace = THREE.NoColorSpace;
  assert.equal(describeTexture(THREE, t).colorSpace, 'Linear');
});

test('which channels draw on a material', () => {
  const std = new THREE.MeshStandardMaterial();
  assert.ok(channelPresent(THREE, std, 'base'));
  assert.ok(!channelPresent(THREE, std, 'normal'));
  assert.ok(!channelPresent(THREE, std, 'opacity'));
  assert.ok(!channelPresent(THREE, std, 'clearcoat'));
  const phys = new THREE.MeshPhysicalMaterial({ clearcoat: 0.5, transmission: 1, specularIntensity: 0.5 });
  assert.ok(channelPresent(THREE, phys, 'clearcoat'));
  assert.ok(channelPresent(THREE, phys, 'transmission'));
  assert.ok(channelPresent(THREE, phys, 'specular'));
  assert.ok(!channelPresent(THREE, phys, 'sheen'));
});

test('browser storage off: a kept image is reported as unkeepable for that reason, and the store says so', async () => {
  assert.equal(typeof globalThis.indexedDB, 'undefined', 'Node has no IndexedDB: storage is off');
  const missing = [];
  const store = new ImageStore({ onMissing: (ref, reason) => missing.push([ref.id, reason]) });
  const ref = { id: 'model|M|map', at: 7, name: 'paint.png' };
  assert.equal(store.bitmap(ref), null);
  await store.loading.get(store.refKey(ref));
  assert.deepEqual(missing, [['model|M|map', 'storage-off']]);
  assert.equal(store.unavailable, true);
  await assert.rejects(store.put({ id: ref.id, at: ref.at, name: ref.name, blob: new Blob([new Uint8Array(4)]) }));
  // A getter that throws (some private modes) is storage off too, not a crash.
  const before = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
  try {
    const other = new ImageStore();
    await assert.rejects(other.db());
    assert.equal(other.unavailable, true);
  } finally {
    if (before) Object.defineProperty(globalThis, 'indexedDB', before);
    else delete globalThis.indexedDB;
  }
});
