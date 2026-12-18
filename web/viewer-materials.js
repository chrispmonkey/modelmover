// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The viewer's Materials panel: every material of the model, channel by channel (base colour,
// metalness, roughness, normal, bump, occlusion, emission, opacity, transmission, clear coat, sheen,
// anisotropy, specular, iridescence), with its textures, and edits that show in the viewer only.
//
// Nothing here writes a file. A pane draws copies of the file's materials with the changes over them:
//
//   file material → the model's imported scene → your changes for this model
//                 → the pane's own settings (Sketchfab's, by material name) → your changes for that file
//
// the same layers as the Look panel, and edits go where the Look panel's target says. Your changes are
// small JSON in localStorage (`sf2lp.viewer.materials`, per model or per file); images you put in a
// channel are kept in IndexedDB (`sf2lp.viewer.images`) under a total cap, the oldest going first.
//
// Pure on the module's surface: three.js comes in as an argument (createMaterials({ THREE, … })), so the
// layering and the material building also run in Node's tests with the npm three.

import { ALPHA_MODES, MATERIAL_CHANNELS, cleanMaterialPatch, sameSetting } from './sketchfab-scene.js';

export const MAX_IMAGE = 4096; // px, the longest side of an image you pick; bigger ones are scaled down
export const IMAGE_CAP = 50 * 1024 * 1024; // bytes of images kept between visits, all models together
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/avif'];
export const LAYER_STORE = 'sf2lp.viewer.materials';
const LAYER_LIMIT = 200;
const IMAGE_DB = 'sf2lp.viewer.images';
const THUMB = 96; // px rendered for a thumbnail (shown at 28–44 CSS px)
const PREVIEW = 1024; // px, the longest side of the large preview

// ---- the channels --------------------------------------------------------------------------------
//
// maps: the texture slots of a channel; `srgb` colour data (decoded as sRGB), else linear data.
// `reads`: which part of the texture three reads (glTF packs occlusion in R, roughness in G and
// metalness in B of one texture). fields: the factors, as in MATERIAL_FIELDS.

export const CHANNELS = [
  { id: 'base', label: 'Base colour', maps: [{ slot: 'map', label: 'Base colour', srgb: true, reads: 'RGB, A for opacity', view: 'rgba' }], fields: [{ key: 'color', type: 'colour', label: 'Colour' }] },
  { id: 'metalness', label: 'Metalness', maps: [{ slot: 'metalnessMap', label: 'Metalness', reads: 'B', view: 'b' }], fields: [{ key: 'metalness', label: 'Metalness', min: 0, max: 1, step: 0.01 }] },
  { id: 'roughness', label: 'Roughness', maps: [{ slot: 'roughnessMap', label: 'Roughness', reads: 'G', view: 'g' }], fields: [{ key: 'roughness', label: 'Roughness', min: 0, max: 1, step: 0.01 }] },
  { id: 'normal', label: 'Normal map', maps: [{ slot: 'normalMap', label: 'Normal', reads: 'RGB', view: 'rgb' }], fields: [{ key: 'normalScale', label: 'Strength', min: 0, max: 4, step: 0.01 }] },
  { id: 'bump', label: 'Bump map', maps: [{ slot: 'bumpMap', label: 'Bump', reads: 'R', view: 'r' }], fields: [{ key: 'bumpScale', label: 'Strength', min: 0, max: 10, step: 0.01 }] },
  {
    id: 'ao',
    label: 'Ambient occlusion',
    maps: [{ slot: 'aoMap', label: 'Occlusion', reads: 'R', view: 'r' }],
    fields: [{ key: 'aoIntensity', label: 'Strength', min: 0, max: 1, step: 0.01 }, { key: 'occludeSpecular', type: 'switch', label: 'Occlude specular', hint: 'Darkens reflections in creases too' }],
  },
  {
    id: 'emission',
    label: 'Emission',
    maps: [{ slot: 'emissiveMap', label: 'Emission', srgb: true, reads: 'RGB', view: 'rgb' }],
    fields: [{ key: 'emissive', type: 'colour', label: 'Colour' }, { key: 'emissiveIntensity', label: 'Strength', min: 0, max: 20, step: 0.05 }],
  },
  {
    id: 'opacity',
    label: 'Opacity',
    maps: [{ slot: 'alphaMap', label: 'Opacity', reads: 'G', view: 'g' }],
    fields: [{ key: 'alphaMode', type: 'mode', label: 'Mode' }, { key: 'opacity', label: 'Opacity', min: 0, max: 1, step: 0.01, unless: 'mask' }, { key: 'alphaCutoff', label: 'Cutoff', min: 0, max: 1, step: 0.01, only: 'mask' }],
  },
  {
    id: 'transmission',
    label: 'Transmission (refraction)',
    physical: true,
    gate: 'transmission',
    maps: [{ slot: 'transmissionMap', label: 'Transmission', reads: 'R', view: 'r' }, { slot: 'thicknessMap', label: 'Thickness', reads: 'G', view: 'g' }],
    fields: [
      { key: 'transmission', label: 'Transmission', min: 0, max: 1, step: 0.01 },
      { key: 'ior', label: 'Index of refraction', min: 1, max: 2.333, step: 0.001 },
      { key: 'thickness', label: 'Thickness', min: 0, max: 'size', step: 'size' },
      { key: 'attenuationColor', type: 'colour', label: 'Attenuation colour' },
      { key: 'attenuationDistance', label: 'Attenuation distance', min: 0, max: 'size4', step: 'size4', zero: '∞' },
    ],
  },
  {
    id: 'clearcoat',
    label: 'Clear coat',
    physical: true,
    gate: 'clearcoat',
    maps: [{ slot: 'clearcoatMap', label: 'Clear coat', reads: 'R', view: 'r' }, { slot: 'clearcoatRoughnessMap', label: 'Clear coat roughness', reads: 'G', view: 'g' }, { slot: 'clearcoatNormalMap', label: 'Clear coat normal', reads: 'RGB', view: 'rgb' }],
    fields: [{ key: 'clearcoat', label: 'Clear coat', min: 0, max: 1, step: 0.01 }, { key: 'clearcoatRoughness', label: 'Coat roughness', min: 0, max: 1, step: 0.01 }, { key: 'clearcoatNormalScale', label: 'Coat normal strength', min: 0, max: 4, step: 0.01 }],
  },
  {
    id: 'sheen',
    label: 'Sheen',
    physical: true,
    gate: 'sheen',
    maps: [{ slot: 'sheenColorMap', label: 'Sheen colour', srgb: true, reads: 'RGB', view: 'rgb' }, { slot: 'sheenRoughnessMap', label: 'Sheen roughness', reads: 'A', view: 'a' }],
    fields: [{ key: 'sheen', label: 'Sheen', min: 0, max: 1, step: 0.01 }, { key: 'sheenColor', type: 'colour', label: 'Sheen colour' }, { key: 'sheenRoughness', label: 'Sheen roughness', min: 0, max: 1, step: 0.01 }],
  },
  {
    id: 'anisotropy',
    label: 'Anisotropy',
    physical: true,
    gate: 'anisotropy',
    maps: [{ slot: 'anisotropyMap', label: 'Anisotropy', reads: 'RG direction, B strength', view: 'rgb' }],
    fields: [{ key: 'anisotropy', label: 'Anisotropy', min: 0, max: 1, step: 0.01 }, { key: 'anisotropyRotation', label: 'Rotation', min: -180, max: 180, step: 1, unit: '°' }],
  },
  {
    id: 'specular',
    label: 'Specular',
    physical: true,
    maps: [{ slot: 'specularIntensityMap', label: 'Specular', reads: 'A', view: 'a' }, { slot: 'specularColorMap', label: 'Specular colour', srgb: true, reads: 'RGB', view: 'rgb' }],
    fields: [{ key: 'specularIntensity', label: 'Specular', min: 0, max: 1, step: 0.01 }, { key: 'specularColor', type: 'colour', label: 'Specular colour' }],
  },
  {
    id: 'iridescence',
    label: 'Iridescence',
    physical: true,
    gate: 'iridescence',
    maps: [{ slot: 'iridescenceMap', label: 'Iridescence', reads: 'R', view: 'r' }, { slot: 'iridescenceThicknessMap', label: 'Iridescence thickness', reads: 'G', view: 'g' }],
    fields: [{ key: 'iridescence', label: 'Iridescence', min: 0, max: 1, step: 0.01 }, { key: 'iridescenceIOR', label: 'Film IOR', min: 1, max: 2.333, step: 0.001 }],
  },
];
export const MAP_SLOTS = CHANNELS.flatMap((c) => c.maps.map((m) => m.slot));
const MAP_DEFS = Object.fromEntries(CHANNELS.flatMap((c) => c.maps.map((m) => [m.slot, { ...m, channel: c.id }])));
const PHYSICAL_SLOTS = new Set(CHANNELS.filter((c) => c.physical).flatMap((c) => c.maps.map((m) => m.slot)));
const CHANNEL = Object.fromEntries(CHANNELS.map((c) => [c.id, c]));
const NOTE_FIELDS = new Set(['matcap', 'textured']); // say something, change nothing
const ALPHA_LABELS = { opaque: 'Opaque', blend: 'Blend', mask: 'Mask', additive: 'Additive' };

// three's property for each plain field.
const NUMBER_PROPS = {
  metalness: 'metalness',
  roughness: 'roughness',
  aoIntensity: 'aoMapIntensity',
  emissiveIntensity: 'emissiveIntensity',
  opacity: 'opacity',
  transmission: 'transmission',
  ior: 'ior',
  thickness: 'thickness',
  clearcoat: 'clearcoat',
  clearcoatRoughness: 'clearcoatRoughness',
  sheen: 'sheen',
  sheenRoughness: 'sheenRoughness',
  anisotropy: 'anisotropy',
  specularIntensity: 'specularIntensity',
  iridescence: 'iridescence',
  iridescenceIOR: 'iridescenceIOR',
};
const COLOUR_PROPS = { color: 'color', emissive: 'emissive', sheenColor: 'sheenColor', specularColor: 'specularColor', attenuationColor: 'attenuationColor' };
/** A control's name for screen readers (and for keeping focus when the panel is rebuilt). */
const fieldName = (c, f) => (f.label === c.label ? c.label : f.label === 'Colour' ? (c.id === 'base' ? 'Base colour' : `${c.label} colour`) : ['Strength', 'Mode', 'Cutoff', 'Rotation'].includes(f.label) ? `${c.label} ${f.label.toLowerCase()}` : f.label);

// ---- layers (pure) ---------------------------------------------------------------------------------

/** The key a material's changes are kept under: its name, else its index in the file ("#3"). */
export function materialKey(material, index) {
  return material?.name ? material.name : `#${index ?? 0}`;
}

/** A scene's materials list ([{ name, ...changes }]) as changes by name; repeated names merge. */
export function patchesByName(list) {
  const out = {};
  for (const m of list ?? []) {
    if (!m?.name) continue;
    const { name, ...rest } = m;
    out[name] = composeLayers([{ patches: { [name]: out[name] ?? {} } }, { patches: { [name]: rest } }], name).patch;
  }
  return out;
}

/**
 * One material's changes from layers [{ origin, patches: { key: changes } }], later over earlier.
 * `origin` says which layer each field came from (`enabled.base`, `textures.map` for the nested ones).
 */
export function composeLayers(layers, key) {
  const patch = {};
  const origin = {};
  for (const layer of layers ?? []) {
    const p = layer?.patches?.[key];
    if (!p) continue;
    for (const [field, value] of Object.entries(p)) {
      if (value === undefined) continue;
      if (field === 'enabled' || field === 'textures') {
        patch[field] = { ...(patch[field] ?? {}), ...value };
        for (const k of Object.keys(value)) origin[`${field}.${k}`] = layer.origin;
      } else if (field === 'textured') {
        patch.textured = [...new Set([...(patch.textured ?? []), ...value])];
        origin.textured = layer.origin;
      } else {
        patch[field] = value;
        origin[field] = layer.origin;
      }
    }
  }
  return { patch, origin };
}

/**
 * The changes after setting `field` to `value` by hand: equal to what shows without the change
 * (`under`), the change is dropped, as the Look panel's withOverride does. Returns a new object, and
 * null when nothing is left.
 */
export function withMaterialOverride(patch, field, value, under) {
  const next = { ...(patch ?? {}) };
  const [head, sub] = field.split('.');
  if (sub) {
    const inner = { ...(next[head] ?? {}) };
    if (value === undefined || sameSetting(value, under)) delete inner[sub];
    else inner[sub] = value;
    if (Object.keys(inner).length) next[head] = inner;
    else delete next[head];
  } else if (value === undefined || sameValue(value, under)) delete next[field];
  else next[field] = value;
  return Object.keys(next).length ? next : null;
}
const sameValue = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-4 : typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : sameSetting(a, b));

/** A stored layer, kept only where it still makes sense: { key: changes (+ textures: { slot: ref }) }. */
export function cleanLayer(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !value || typeof value !== 'object') continue;
    const { textures, ...rest } = value;
    const patch = cleanMaterialPatch(rest);
    delete patch.textured;
    delete patch.matcap;
    if (textures && typeof textures === 'object') {
      const refs = {};
      for (const [slot, ref] of Object.entries(textures)) {
        if (MAP_SLOTS.includes(slot) && ref && typeof ref.id === 'string' && Number.isFinite(ref.at)) refs[slot] = { id: ref.id, at: ref.at, name: String(ref.name ?? 'image').slice(0, 200), width: Number(ref.width) || 0, height: Number(ref.height) || 0 };
      }
      if (Object.keys(refs).length) patch.textures = refs;
    }
    if (Object.keys(patch).length) out[key] = patch;
  }
  return out;
}

/** Which kept images to drop, oldest first, so `incoming` fits under `cap` with the rest. */
export function planEviction(records, incoming, cap = IMAGE_CAP) {
  if (incoming.bytes > cap) return { fits: false, drop: [] };
  const others = records.filter((r) => r.id !== incoming.id).sort((a, b) => a.at - b.at);
  let total = others.reduce((sum, r) => sum + r.bytes, 0) + incoming.bytes;
  const drop = [];
  for (const r of others) {
    if (total <= cap) break;
    drop.push(r.id);
    total -= r.bytes;
  }
  return { fits: true, drop };
}

/** Whether a file can be a texture here: by its type, or (no type given) by its name. */
export function acceptableImage(file) {
  if (!file) return false;
  if (file.type) return IMAGE_TYPES.includes(file.type);
  return /\.(png|jpe?g|webp|avif)$/i.test(file.name ?? '');
}

/** Width and height that fit `max` on the longest side, keeping the shape. */
export function fitSize(width, height, max) {
  const big = Math.max(width, height);
  if (!(big > max)) return { width, height, scaled: false };
  const k = max / big;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), scaled: true };
}

/** Keeps only one channel of RGBA pixels, as grey ('r', 'g', 'b', 'a'), or drops alpha ('rgb'). */
export function splitChannel(pixels, view) {
  if (view === 'rgba') return pixels;
  const out = new Uint8ClampedArray(pixels.length);
  const c = { r: 0, g: 1, b: 2, a: 3 }[view];
  for (let i = 0; i < pixels.length; i += 4) {
    if (c === undefined) {
      out[i] = pixels[i];
      out[i + 1] = pixels[i + 1];
      out[i + 2] = pixels[i + 2];
    } else out[i] = out[i + 1] = out[i + 2] = pixels[i + c];
    out[i + 3] = 255;
  }
  return out;
}

// ---- reading and writing a three material -----------------------------------------------------------

const hexOf = (colour) => `#${colour.getHexString()}`;

/** A field's value on a material, in the units of MATERIAL_FIELDS; undefined when it has no such thing. */
export function readField(THREE, m, field) {
  if (!m) return undefined;
  if (field in COLOUR_PROPS) return m[COLOUR_PROPS[field]]?.isColor ? hexOf(m[COLOUR_PROPS[field]]) : undefined;
  if (field in NUMBER_PROPS) return typeof m[NUMBER_PROPS[field]] === 'number' ? m[NUMBER_PROPS[field]] : undefined;
  switch (field) {
    case 'normalScale':
      return m.normalScale ? Math.abs(m.normalScale.x) : undefined;
    case 'clearcoatNormalScale':
      return m.clearcoatNormalScale ? Math.abs(m.clearcoatNormalScale.x) : undefined;
    case 'bumpScale':
      return typeof m.bumpScale === 'number' ? m.bumpScale : undefined;
    case 'anisotropyRotation':
      return typeof m.anisotropyRotation === 'number' ? (m.anisotropyRotation * 180) / Math.PI : undefined;
    case 'attenuationDistance':
      return typeof m.attenuationDistance === 'number' ? (Number.isFinite(m.attenuationDistance) ? m.attenuationDistance : 0) : undefined;
    case 'alphaMode':
      return m.blending === THREE.AdditiveBlending ? 'additive' : m.transparent ? 'blend' : m.alphaTest > 0 ? 'mask' : 'opaque';
    case 'alphaCutoff':
      return m.alphaTest > 0 ? m.alphaTest : 0.5;
    case 'occludeSpecular':
      return m.isMeshStandardMaterial ? !m.userData?.sf2lpNoSpecularOcclusion : undefined;
    case 'doubleSided':
      return m.side === THREE.DoubleSide;
    case 'flatShading':
      return Boolean(m.flatShading);
    case 'unlit':
      return Boolean(m.isMeshBasicMaterial);
    default:
      return undefined;
  }
}

/** Whether a channel draws on this material (before any switch says otherwise). */
export function channelPresent(THREE, m, id) {
  if (!m) return false;
  switch (id) {
    case 'base':
      return Boolean(m.color);
    case 'metalness':
      return 'metalness' in m;
    case 'roughness':
      return 'roughness' in m;
    case 'normal':
      return Boolean(m.normalMap);
    case 'bump':
      return Boolean(m.bumpMap);
    case 'ao':
      return Boolean(m.aoMap);
    case 'emission':
      return Boolean(m.emissiveMap) || Boolean(m.emissive && m.emissive.r + m.emissive.g + m.emissive.b > 0 && m.emissiveIntensity > 0);
    case 'opacity':
      return Boolean(m.transparent || m.alphaTest > 0 || m.alphaMap || m.blending === THREE.AdditiveBlending);
    case 'specular':
      return Boolean(m.isMeshPhysicalMaterial && (Math.abs(m.specularIntensity - 1) > 1e-4 || m.specularColor.getHex() !== 0xffffff || m.specularIntensityMap || m.specularColorMap));
    default:
      return CHANNEL[id]?.gate ? m[CHANNEL[id].gate] > 0 : false;
  }
}

/** Whether a channel can be shown for this material at all (a standard one can become physical). */
export function channelAvailable(m, id) {
  if (!m) return false;
  const c = CHANNEL[id];
  if (c.physical) return Boolean(m.isMeshStandardMaterial);
  if (id === 'base' || id === 'opacity') return 'color' in m || 'opacity' in m;
  return Boolean(m.isMeshStandardMaterial) || c.maps.some((map) => map.slot in m);
}

/** Whether these changes need MeshPhysicalMaterial (a physical-only channel switched on). */
export function needsPhysical(patch) {
  const p = patch ?? {};
  if (['transmission', 'clearcoat', 'sheen', 'anisotropy', 'iridescence'].some((k) => p[k] > 0)) return true;
  if (p.specularIntensity != null && Math.abs(p.specularIntensity - 1) > 1e-4) return true;
  if (p.specularColor && p.specularColor.toLowerCase() !== '#ffffff') return true;
  if (Object.keys(p.textures ?? {}).some((slot) => PHYSICAL_SLOTS.has(slot))) return true;
  return Object.entries(p.enabled ?? {}).some(([id, on]) => on && CHANNEL[id]?.physical);
}

function setScale(v2, value) {
  v2.set((Math.sign(v2.x) || 1) * value, (Math.sign(v2.y) || 1) * value);
}

/** What a channel is without its contribution. */
function switchOff(THREE, m, id) {
  for (const map of CHANNEL[id].maps) if (map.slot in m) m[map.slot] = null;
  switch (id) {
    case 'base':
      m.color?.set(0xffffff);
      break;
    case 'metalness':
      if ('metalness' in m) m.metalness = 0;
      break;
    case 'roughness':
      if ('roughness' in m) m.roughness = 1;
      break;
    case 'emission':
      m.emissive?.set(0x000000);
      break;
    case 'opacity':
      setAlpha(THREE, m, 'opaque');
      m.opacity = 1;
      break;
    case 'specular':
      if (m.isMeshPhysicalMaterial) {
        m.specularIntensity = 1;
        m.specularColor.set(0xffffff);
      }
      break;
    default:
      if (CHANNEL[id].gate && CHANNEL[id].gate in m) m[CHANNEL[id].gate] = 0;
  }
}

function setAlpha(THREE, m, mode, cutoff) {
  m.blending = mode === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;
  m.transparent = mode === 'blend' || mode === 'additive';
  m.depthWrite = !m.transparent;
  m.alphaTest = mode === 'mask' ? (cutoff ?? (m.alphaTest > 0 ? m.alphaTest : 0.5)) : 0;
}

const NO_SPEC_OCCLUSION = (THREE) => THREE.ShaderChunk.aomap_fragment.replace(/#if defined\( USE_ENVMAP \) && defined\( STANDARD \)[\s\S]*?#endif/, '');

/**
 * Writes `patch` onto `m` (already a fresh copy of the file's material). `texture(slot, ref)` gives
 * the texture for an image you picked, or null while it loads (the file's texture stays meanwhile).
 */
export function writePatch(THREE, m, patch, texture = () => null) {
  const p = patch ?? {};
  for (const [field, prop] of Object.entries(COLOUR_PROPS)) if (p[field] && m[prop]?.isColor) m[prop].set(p[field]);
  for (const [field, prop] of Object.entries(NUMBER_PROPS)) if (typeof p[field] === 'number' && typeof m[prop] === 'number') m[prop] = p[field];
  for (const [slot, ref] of Object.entries(p.textures ?? {})) {
    if (!(slot in m)) continue;
    const t = texture(slot, ref);
    if (t) m[slot] = t;
  }
  if (p.normalScale != null && m.normalScale) setScale(m.normalScale, p.normalScale);
  if (p.bumpScale != null) {
    if (m.bumpMap) m.bumpScale = p.bumpScale;
    else if (m.normalMap && m.normalScale && p.normalScale == null) setScale(m.normalScale, p.bumpScale); // a bump strength over the normal map the file has instead
  }
  if (p.clearcoatNormalScale != null && m.clearcoatNormalScale) setScale(m.clearcoatNormalScale, p.clearcoatNormalScale);
  if (p.anisotropyRotation != null && 'anisotropyRotation' in m) m.anisotropyRotation = (p.anisotropyRotation * Math.PI) / 180;
  if (p.attenuationDistance != null && 'attenuationDistance' in m) m.attenuationDistance = p.attenuationDistance > 0 ? p.attenuationDistance : Infinity;
  if (p.alphaMode) setAlpha(THREE, m, p.alphaMode, p.alphaCutoff);
  else if (p.alphaCutoff != null && m.alphaTest > 0) m.alphaTest = p.alphaCutoff;
  if (p.doubleSided != null) m.side = p.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
  if (p.flatShading != null && 'flatShading' in m) m.flatShading = p.flatShading;
  for (const [id, on] of Object.entries(p.enabled ?? {})) if (on === false && CHANNEL[id]) switchOff(THREE, m, id);
  // Occluding specular light is three's way; switched off, the occlusion map darkens diffuse light only.
  const noSpec = p.occludeSpecular === false && m.isMeshStandardMaterial && Boolean(m.aoMap);
  m.userData.sf2lpNoSpecularOcclusion = noSpec;
  if (noSpec) {
    m.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', NO_SPEC_OCCLUSION(THREE));
    };
    m.customProgramCacheKey = () => 'sf2lp-no-specular-occlusion';
  } else {
    delete m.onBeforeCompile; // back to the prototype's: the file material's shader is shared
    delete m.customProgramCacheKey;
  }
  return m;
}

/** What changes the shader three builds for a material: when it changes, needsUpdate. */
function programShape(m) {
  return [m.type, m.transparent, m.alphaTest > 0, m.blending, m.side, m.flatShading, m.depthWrite, m.vertexColors, m.userData?.sf2lpNoSpecularOcclusion, ...MAP_SLOTS.map((s) => (m[s] ? `${m[s].uuid}:${m[s].channel}` : '-'))].join('|');
}

/** The copy a pane draws: the file's material, made physical when the changes need it. */
function freshCopy(THREE, original, physical) {
  if (!physical) return original.clone();
  const m = new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(m, original);
  m.defines = { STANDARD: '', PHYSICAL: '' };
  return m;
}

/** Resets `m` (made by freshCopy) to the file's material again, without making a new one. */
function resetCopy(THREE, m, original, physical, template) {
  if (!physical) return m.copy(original);
  m.copy(template); // the physical fields back to their defaults
  THREE.MeshStandardMaterial.prototype.copy.call(m, original);
  m.defines = { STANDARD: '', PHYSICAL: '' };
  return m;
}

/** The unlit stand-in for "Shadeless": colour, texture and transparency only. */
function writeUnlit(THREE, basic, m) {
  basic.name = m.name;
  basic.color.copy(m.color ?? new THREE.Color(1, 1, 1));
  basic.map = m.map ?? null;
  basic.alphaMap = m.alphaMap ?? null;
  basic.aoMap = m.aoMap ?? null;
  basic.aoMapIntensity = m.aoMapIntensity ?? 1;
  basic.opacity = m.opacity;
  basic.transparent = m.transparent;
  basic.alphaTest = m.alphaTest;
  basic.blending = m.blending;
  basic.depthWrite = m.depthWrite;
  basic.side = m.side;
  basic.vertexColors = m.vertexColors;
  return basic;
}

/**
 * The materials one pane draws. Copies are made once and changed in place as you edit; the shader
 * is only rebuilt when something it depends on changes (a texture, the blending, a physical layer).
 */
export class PaneMaterials {
  constructor(THREE, slot, images = null) {
    this.T = THREE;
    this.slot = slot;
    this.images = images;
    this.entries = new Map(); // file material → { work, physical, shape, unlit?, unlitShape }
    this.keys = new Map(); // file material → its key
    this.textures = new Map(); // `${ref}|${slot}|${base}` → THREE.Texture made from an image you picked
    this.template = null;
  }

  keyOf(material) {
    let key = this.keys.get(material);
    if (key) return key;
    const index = this.slot.gltf?.parser?.associations?.get(material)?.materials;
    key = materialKey(material, index ?? this.keys.size);
    this.keys.set(material, key);
    return key;
  }

  /** The file's materials, grouped by key: [{ key, label, materials, meshes }] in the file's order. */
  groups() {
    if (this.grouped?.info === this.slot.info) return this.grouped.list;
    const byKey = new Map();
    for (const { material, meshes } of this.slot.info?.materials ?? []) {
      const key = this.keyOf(material);
      const group = byKey.get(key) ?? { key, label: material.name || `Material ${byKey.size + 1}`, materials: [], meshes: [] };
      group.materials.push(material);
      group.meshes.push(...meshes);
      byKey.set(key, group);
    }
    const list = [...byKey.values()];
    this.grouped = { info: this.slot.info, list };
    return list;
  }

  /** The material the pane draws now for this file material. */
  shown(original) {
    const entry = this.entries.get(original);
    return entry ? (entry.unlitOn ? entry.unlit : entry.work) : original;
  }

  /** Builds what every mesh draws from `layers`; returns how many materials differ from the file's. */
  apply(layers) {
    const T = this.T;
    const used = new Set();
    const usedTextures = new Set();
    const build = (original) => {
      const key = this.keyOf(original);
      const { patch } = composeLayers(layers, key);
      const effective = Object.keys(patch).filter((k) => !NOTE_FIELDS.has(k));
      if (!effective.length) return original;
      used.add(original);
      if (this.entries.get(original)?.round === this.round) return this.shown(original); // shared by several meshes: built once
      const physical = Boolean(original.isMeshStandardMaterial && !original.isMeshPhysicalMaterial && needsPhysical(patch));
      let entry = this.entries.get(original);
      if (entry && entry.physical !== physical) {
        this.disposeEntry(entry);
        entry = null;
      }
      if (!entry) {
        entry = { work: freshCopy(T, original, physical), physical, shape: null };
        this.entries.set(original, entry);
      } else resetCopy(T, entry.work, original, physical, physical ? (this.template ??= new T.MeshPhysicalMaterial()) : null);
      const m = entry.work;
      writePatch(T, m, patch, (slot, ref) => {
        const t = this.texture(ref, slot, original[slot] ?? null);
        if (t) usedTextures.add(t);
        return t;
      });
      const shape = programShape(m);
      if (shape !== entry.shape) {
        m.needsUpdate = true;
        entry.shape = shape;
      }
      entry.unlitOn = Boolean(patch.unlit);
      if (entry.unlitOn) {
        entry.unlit ??= new T.MeshBasicMaterial();
        writeUnlit(T, entry.unlit, m);
        const unlitShape = programShape(entry.unlit);
        if (unlitShape !== entry.unlitShape) {
          entry.unlit.needsUpdate = true;
          entry.unlitShape = unlitShape;
        }
      }
      entry.round = this.round;
      return this.shown(original);
    };
    this.round = (this.round ?? 0) + 1;
    for (const [mesh, original] of this.slot.pristine) this.slot.originals.set(mesh, Array.isArray(original) ? original.map(build) : build(original));
    for (const [original, entry] of this.entries) {
      if (used.has(original)) continue;
      this.disposeEntry(entry);
      this.entries.delete(original);
    }
    for (const [key, t] of this.textures) {
      if (usedTextures.has(t)) continue;
      t.dispose();
      this.textures.delete(key);
    }
    return used.size;
  }

  /** A texture for an image you picked, with the sampling of the one it stands in for. */
  texture(ref, slot, base) {
    const key = `${ref.id}@${ref.at}|${slot}|${base?.uuid ?? '-'}`;
    if (this.textures.has(key)) return this.textures.get(key);
    const bitmap = this.images?.bitmap(ref);
    if (!bitmap) return null;
    const T = this.T;
    const t = new T.Texture(bitmap);
    t.name = ref.name;
    t.flipY = false; // glTF's convention; an ImageBitmap can't be flipped on upload anyway
    t.colorSpace = MAP_DEFS[slot]?.srgb ? T.SRGBColorSpace : T.NoColorSpace;
    if (base) {
      for (const k of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'channel', 'rotation', 'matrixAutoUpdate']) t[k] = base[k];
      t.offset.copy(base.offset);
      t.repeat.copy(base.repeat);
      t.center.copy(base.center);
      if (!base.matrixAutoUpdate) t.matrix.copy(base.matrix);
    } else {
      t.wrapS = t.wrapT = T.RepeatWrapping; // glTF's default sampler
      t.anisotropy = 4;
    }
    t.needsUpdate = true;
    this.textures.set(key, t);
    return t;
  }

  disposeEntry(entry) {
    entry.work.dispose(); // the textures are the file's (or this pane's, freed apart)
    entry.unlit?.dispose();
  }

  dispose() {
    for (const entry of this.entries.values()) this.disposeEntry(entry);
    this.entries.clear();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.template?.dispose();
    this.template = null;
    this.keys.clear();
    this.grouped = null;
  }
}

// ---- describing a texture -------------------------------------------------------------------------

/** Width and height of a texture's image, whatever holds it (an ImageBitmap, KTX2 mipmaps, data). */
export function textureSize(texture) {
  const img = texture?.image ?? texture?.source?.data;
  const width = img?.width ?? img?.naturalWidth ?? img?.videoWidth ?? texture?.mipmaps?.[0]?.width ?? 0;
  const height = img?.height ?? img?.naturalHeight ?? img?.videoHeight ?? texture?.mipmaps?.[0]?.height ?? 0;
  return { width, height };
}

/** The facts a channel row shows about its texture. */
export function describeTexture(THREE, texture) {
  const { width, height } = textureSize(texture);
  const wrap = { [THREE.RepeatWrapping]: 'Repeat', [THREE.ClampToEdgeWrapping]: 'Clamp', [THREE.MirroredRepeatWrapping]: 'Mirror' };
  const wrapText = texture.wrapS === texture.wrapT ? wrap[texture.wrapS] ?? '—' : `${wrap[texture.wrapS] ?? '—'} × ${wrap[texture.wrapT] ?? '—'}`;
  const min = texture.minFilter;
  const filter =
    texture.magFilter === THREE.NearestFilter && (min === THREE.NearestFilter || min === THREE.NearestMipmapNearestFilter)
      ? 'Nearest'
      : min === THREE.LinearMipmapLinearFilter
        ? 'Trilinear'
        : min === THREE.LinearMipmapNearestFilter || min === THREE.NearestMipmapLinearFilter || min === THREE.NearestMipmapNearestFilter
          ? 'Mipmaps'
          : 'Linear, no mipmaps';
  const transformed = texture.offset.x !== 0 || texture.offset.y !== 0 || texture.repeat.x !== 1 || texture.repeat.y !== 1 || texture.rotation !== 0;
  return {
    name: texture.name || '',
    width,
    height,
    size: width && height ? `${width} × ${height}` : 'Size unknown',
    colorSpace: texture.colorSpace === THREE.SRGBColorSpace ? 'sRGB' : 'Linear',
    uv: `UV ${texture.channel ?? 0}`,
    wrap: wrapText,
    filter,
    compressed: Boolean(texture.isCompressedTexture),
    transformed,
  };
}

// ---- pictures of textures: drawn on the graphics card, read back small -----------------------------------
//
// Every kind of texture (ImageBitmap, KTX2, data) is drawn the same way: a quad samples it into a
// small target, which is read back. sRGB textures are sampled as linear light and turned back to sRGB,
// so the picture shows the stored values. Thumbnails are made when a row shows, a few per idle moment,
// and kept (by texture) until the viewer closes.

const QUAD_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const QUAD_FRAGMENT = `
uniform sampler2D map;
uniform bool srgb;
uniform bool flip;
varying vec2 vUv;
vec3 toSrgb(vec3 c) { return mix(c * 12.92, pow(c, vec3(1.0 / 2.4)) * 1.055 - 0.055, step(vec3(0.0031308), c)); }
void main() {
  vec4 t = texture2D(map, flip ? vec2(vUv.x, 1.0 - vUv.y) : vUv);
  gl_FragColor = vec4(srgb ? toSrgb(t.rgb) : t.rgb, t.a);
}`;

export class TexturePictures {
  constructor(THREE, renderer) {
    this.T = THREE;
    this.renderer = renderer;
    this.cache = new Map(); // texture → canvas (THUMB px on the long side)
    this.queue = [];
    this.waiting = new Map(); // texture → canvases to draw into
    this.scheduled = false;
    this.onTextureGone = (event) => this.forget([event.target]);
  }

  setup() {
    if (this.quad) return;
    const T = this.T;
    this.material = new T.ShaderMaterial({ uniforms: { map: { value: null }, srgb: { value: false }, flip: { value: false } }, vertexShader: QUAD_VERTEX, fragmentShader: QUAD_FRAGMENT, depthTest: false, depthWrite: false, toneMapped: false, blending: T.NoBlending });
    this.quad = new T.Mesh(new T.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene = new T.Scene();
    this.scene.add(this.quad);
    this.camera = new T.Camera();
  }

  /** The texture's pixels at width × height, top row first, as stored (sRGB values for sRGB data). */
  read(texture, width, height) {
    const T = this.T;
    const r = this.renderer;
    this.setup();
    const target = new T.WebGLRenderTarget(width, height, { depthBuffer: false, type: T.UnsignedByteType, format: T.RGBAFormat });
    const before = r.getRenderTarget();
    try {
      this.material.uniforms.map.value = texture;
      this.material.uniforms.srgb.value = texture.colorSpace === T.SRGBColorSpace;
      // glTF textures keep their first row at v = 0, and the target's first row read back is v = 0: the
      // picture comes out the right way up. A texture flipped on upload is turned back.
      this.material.uniforms.flip.value = Boolean(texture.flipY && !texture.isCompressedTexture);
      r.setRenderTarget(target);
      r.render(this.scene, this.camera);
      const pixels = new Uint8Array(width * height * 4);
      r.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      return new Uint8ClampedArray(pixels.buffer);
    } finally {
      r.setRenderTarget(before);
      this.material.uniforms.map.value = null;
      target.dispose();
    }
  }

  /** A canvas showing the texture, filled in when the browser is idle. */
  thumbnail(texture, className = 'vw-thumb-c') {
    const { width, height } = textureSize(texture);
    const fit = fitSize(width || THUMB, height || THUMB, THUMB);
    const canvas = document.createElement('canvas');
    canvas.className = className;
    canvas.width = fit.width;
    canvas.height = fit.height;
    canvas.setAttribute('aria-hidden', 'true');
    const done = this.cache.get(texture);
    if (done) canvas.getContext('2d').drawImage(done, 0, 0);
    else {
      if (!this.waiting.has(texture)) {
        this.waiting.set(texture, []);
        this.queue.push(texture);
      }
      this.waiting.get(texture).push(canvas);
      this.schedule();
    }
    return canvas;
  }

  schedule() {
    if (this.scheduled || this.disposed) return;
    this.scheduled = true;
    const idle = globalThis.requestIdleCallback ?? ((fn) => setTimeout(() => fn({ timeRemaining: () => 8 }), 16));
    idle(
      (deadline) => {
        this.scheduled = false;
        if (this.disposed) return;
        do {
          const texture = this.queue.shift();
          if (!texture) break;
          const targets = (this.waiting.get(texture) ?? []).filter((c) => c.isConnected);
          this.waiting.delete(texture);
          if (!targets.length) continue; // the row went away: nothing to make
          try {
            const { width, height } = textureSize(texture);
            const fit = fitSize(width || THUMB, height || THUMB, THUMB);
            const pixels = this.read(texture, fit.width, fit.height);
            const canvas = document.createElement('canvas');
            canvas.width = fit.width;
            canvas.height = fit.height;
            canvas.getContext('2d').putImageData(new ImageData(pixels, fit.width, fit.height), 0, 0);
            this.cache.set(texture, canvas);
            // A texture freed later (an image you picked, then replaced or reset) takes its picture along.
            texture.addEventListener('dispose', this.onTextureGone);
            for (const target of targets) target.getContext('2d').drawImage(canvas, 0, 0);
          } catch {
            for (const target of targets) target.classList.add('is-failed');
          }
        } while (deadline.timeRemaining() > 4);
        if (this.queue.length) this.schedule();
      },
      { timeout: 500 },
    );
  }

  /** Forgets the pictures of textures that are gone (a model was closed). */
  forget(textures) {
    for (const t of textures) {
      t.removeEventListener?.('dispose', this.onTextureGone);
      const c = this.cache.get(t);
      if (c) c.width = c.height = 0;
      this.cache.delete(t);
    }
  }

  dispose() {
    this.disposed = true;
    this.forget([...this.cache.keys()]);
    this.queue = [];
    this.waiting.clear();
    this.material?.dispose();
    this.quad?.geometry.dispose();
  }
}

// ---- images you pick: decoded here, kept in IndexedDB ------------------------------------------------

/** Decodes a picked file for a texture: as stored (no colour conversion), at most MAX_IMAGE px. */
export async function decodeImage(file, max = MAX_IMAGE, { checked = false } = {}) {
  if (!checked && !acceptableImage(file)) throw new Error('Pick a PNG, JPEG, WebP or AVIF image.');
  const options = { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'from-image' };
  let bitmap = await createImageBitmap(file, options);
  const original = { width: bitmap.width, height: bitmap.height };
  const fit = fitSize(bitmap.width, bitmap.height, max);
  if (fit.scaled) {
    const small = await createImageBitmap(bitmap, { ...options, resizeWidth: fit.width, resizeHeight: fit.height, resizeQuality: 'high' });
    bitmap.close();
    bitmap = small;
  }
  return { bitmap, width: bitmap.width, height: bitmap.height, original, scaled: fit.scaled };
}

/** A smaller copy to keep when the picked image was scaled down (PNG keeps alpha and data maps). */
async function encodeBitmap(bitmap) {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

export class ImageStore {
  constructor({ onLoaded = () => {}, onMissing = () => {} } = {}) {
    this.bitmaps = new Map(); // `${id}@${at}` → ImageBitmap
    this.loading = new Map();
    this.onLoaded = onLoaded;
    this.onMissing = onMissing;
  }

  refKey(ref) {
    return `${ref.id}@${ref.at}`;
  }

  /** The decoded image, or null (then it is fetched from IndexedDB and onLoaded is called). */
  bitmap(ref) {
    const key = this.refKey(ref);
    if (this.bitmaps.has(key)) return this.bitmaps.get(key);
    if (!this.loading.has(key) && !this.closed) this.loading.set(key, this.load(ref).finally(() => this.loading.delete(key)));
    return null;
  }

  /**
   * onMissing(ref, reason): 'storage-off' (the browser keeps nothing here: private mode, blocked site
   * data), 'gone' (let go to make room, or cleared) or 'unreadable'.
   */
  async load(ref) {
    let record;
    try {
      record = await this.get(ref.id);
    } catch {
      if (!this.closed) this.onMissing(ref, this.unavailable ? 'storage-off' : 'unreadable');
      return;
    }
    try {
      if (this.closed) return;
      if (!record?.blob || record.at !== ref.at) return this.onMissing(ref, 'gone');
      const { bitmap } = await decodeImage(record.blob, MAX_IMAGE, { checked: true });
      if (this.closed) return bitmap.close();
      this.bitmaps.set(this.refKey(ref), bitmap);
      this.onLoaded(ref);
    } catch {
      if (!this.closed) this.onMissing(ref, 'unreadable');
    }
  }

  ready(ref) {
    return this.bitmaps.has(this.refKey(ref));
  }

  /** Keeps a bitmap you just picked (decoded already) for this visit. */
  hold(ref, bitmap) {
    this.bitmaps.set(this.refKey(ref), bitmap);
  }

  /** Frees the decoded images of these refs (they were replaced or reset). */
  release(refs) {
    for (const ref of refs) {
      const key = this.refKey(ref);
      this.bitmaps.get(key)?.close?.();
      this.bitmaps.delete(key);
    }
  }

  /** The database; rejects, and sets `unavailable`, when the browser keeps nothing for this page. */
  db() {
    this.opening ??= new Promise((resolve, reject) => {
      let req;
      try {
        // Reading indexedDB itself throws in some private modes and with site data blocked.
        if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('No IndexedDB here.');
        req = indexedDB.open(IMAGE_DB, 1);
      } catch (error) {
        this.unavailable = true;
        return reject(error);
      }
      req.onupgradeneeded = () => req.result.createObjectStore('images', { keyPath: 'id' });
      req.onsuccess = () => ((this.unavailable = false), resolve(req.result));
      req.onerror = () => ((this.unavailable = true), reject(req.error));
      req.onblocked = () => reject(new Error('IndexedDB is busy.'));
    });
    this.opening.catch(() => (this.opening = null));
    return this.opening;
  }

  async run(mode, fn) {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('images', mode);
      const store = tx.objectStore('images');
      let result;
      Promise.resolve(fn(store)).then((r) => (result = r), reject);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Aborted.'));
    });
  }

  get(id) {
    return this.run('readonly', (store) => request(store.get(id)));
  }

  /** Stores an image; drops the oldest others to stay under IMAGE_CAP. → { kept, dropped: [ids] } */
  async put({ id, at, name, blob }) {
    const all = await this.run('readonly', (store) => request(store.getAll()));
    const plan = planEviction(all.map((r) => ({ id: r.id, at: r.at, bytes: r.bytes })), { id, bytes: blob.size });
    if (!plan.fits) return { kept: false, dropped: [] };
    await this.run('readwrite', (store) => {
      for (const old of plan.drop) store.delete(old);
      store.put({ id, at, name, bytes: blob.size, type: blob.type, blob });
    });
    return { kept: true, dropped: plan.drop };
  }

  remove(ids) {
    if (!ids.length) return Promise.resolve();
    return this.run('readwrite', (store) => {
      for (const id of ids) store.delete(id);
    }).catch(() => {});
  }

  dispose() {
    this.closed = true;
    for (const bitmap of this.bitmaps.values()) bitmap.close?.();
    this.bitmaps.clear();
  }
}
const request = (req) => new Promise((resolve, reject) => ((req.onsuccess = () => resolve(req.result)), (req.onerror = () => reject(req.error))));

// ---- stored layers --------------------------------------------------------------------------------------

function readLayers() {
  try {
    const value = JSON.parse(localStorage.getItem(LAYER_STORE) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
export function loadLayer(key) {
  const entry = key ? readLayers()[key] : null;
  return entry?.materials && typeof entry.materials === 'object' ? cleanLayer(entry.materials) : {};
}
export function saveLayer(key, patches) {
  if (!key) return;
  try {
    const all = readLayers();
    if (Object.keys(patches).length) all[key] = { materials: patches, at: Date.now() };
    else delete all[key];
    const keys = Object.keys(all);
    if (keys.length > LAYER_LIMIT) for (const old of keys.sort((a, b) => (all[a]?.at ?? 0) - (all[b]?.at ?? 0)).slice(0, keys.length - LAYER_LIMIT)) delete all[old];
    localStorage.setItem(LAYER_STORE, JSON.stringify(all));
  } catch {}
}

// ---- the panel ------------------------------------------------------------------------------------------

/**
 * The viewer's side of materials: the layers each pane draws, the edits, the panel, the preview.
 * `viewer` is web/viewer.js's Viewer; h and icon are its DOM helpers.
 */
export class MaterialsController {
  constructor({ THREE, viewer, h, icon }) {
    this.T = THREE;
    this.v = viewer;
    this.h = h;
    this.icon = icon;
    this.model = loadLayer(viewer.modelKey); // your changes for this model (panes drawing the default look)
    this.open = null; // the material whose channels show: its key
    this.images = new ImageStore({ onLoaded: () => this.imageLoaded(), onMissing: (ref, reason) => this.lostImage(ref, reason) });
    this.pictures = viewer.renderer ? new TexturePictures(THREE, viewer.renderer) : null;
    this.saveTimers = new Map();
  }

  forSlot(slot) {
    return new PaneMaterials(this.T, slot, this.images);
  }

  /** What a pane draws, in order: see the top of this file. */
  layersFor(slot) {
    const layers = [];
    const imported = this.v.imported?.materials;
    if (imported?.length) layers.push({ origin: 'imported', patches: patchesByName(imported) });
    layers.push({ origin: 'model', patches: this.model });
    const pane = slot.paneScene;
    if (pane?.active) {
      pane.sceneMaterials ??= patchesByName(pane.read.materials);
      layers.push({ origin: 'scene', patches: pane.sceneMaterials });
      layers.push({ origin: 'pane', patches: (pane.materials ??= loadLayer(pane.key)) });
    }
    return layers;
  }

  /** Where edits go: the Look panel's target pane's own settings, or this model's look. */
  editLayer() {
    const slot = this.v.paneEditing();
    if (slot) {
      const pane = slot.paneScene;
      pane.materials ??= loadLayer(pane.key);
      return { origin: 'pane', key: pane.key, patches: pane.materials, replace: (next) => (pane.materials = next) };
    }
    return { origin: 'model', key: this.v.modelKey, patches: this.model, replace: (next) => (this.model = next) };
  }

  save(layer) {
    clearTimeout(this.saveTimers.get(layer.key));
    this.saveTimers.set(
      layer.key,
      setTimeout(() => {
        this.saveTimers.delete(layer.key);
        saveLayer(layer.key, layer.patches);
      }, 300),
    );
  }

  flush() {
    for (const [key, timer] of this.saveTimers) {
      clearTimeout(timer);
      const layer = this.editLayerFor(key);
      if (layer) saveLayer(key, layer);
    }
    this.saveTimers.clear();
  }

  editLayerFor(key) {
    if (key === this.v.modelKey) return this.model;
    for (const slot of [this.v.a, this.v.b]) if (slot?.paneScene?.key === key) return slot.paneScene.materials;
    return null;
  }

  /** Draws every pane again from its layers. */
  reapply() {
    if (this.v.closed) return;
    for (const slot of [this.v.a, this.v.b]) if (slot?.model) this.v.applyMaterials(slot);
    this.v.dirty = true;
  }

  /** A kept image arrived from IndexedDB: draw it, and show it in the panel if it waited for it. */
  imageLoaded() {
    this.reapply();
    if (this.v.tab === 'materials' && this.rerenderOnLoad && !this.v.panelBody.contains(document.activeElement?.closest?.('input'))) {
      this.rerenderOnLoad = false;
      this.v.renderPanel();
    }
  }

  /** The target pane's file material, display material and composed changes for a key. */
  state(slot, key) {
    const group = slot.mats.groups().find((g) => g.key === key);
    if (!group) return null;
    const original = group.materials[0];
    const shown = slot.mats.shown(original);
    const work = slot.mats.entries.get(original)?.work ?? original;
    const { patch, origin } = composeLayers(this.layersFor(slot), key);
    return { group, original, shown, work, patch, origin };
  }

  /** What a field shows without the edit layer: the layers under it, else the file's own value. */
  under(slot, key, field) {
    const edit = this.editLayer().origin;
    const below = this.layersFor(slot).filter((l) => l.origin !== edit);
    const { patch } = composeLayers(below, key);
    if (patch[field] !== undefined) return patch[field];
    const original = slot.mats.groups().find((g) => g.key === key)?.materials[0];
    return readField(this.T, original, field);
  }

  /** Sets one field by hand (an override), or with value undefined drops it. Never throws. */
  setField(key, field, value) {
    try {
      const slot = this.v.lookSlot();
      const layer = this.editLayer();
      const next = withMaterialOverride(layer.patches[key], field, value, value === undefined ? undefined : this.under(slot, key, field));
      if (next) layer.patches[key] = next;
      else delete layer.patches[key];
      this.save(layer);
      this.reapply();
    } catch {
      this.v.flash('Couldn’t change that material.');
    }
  }

  hasOverride(key, field) {
    const p = this.editLayer().patches[key];
    const [head, sub] = field.split('.');
    return sub ? p?.[head]?.[sub] !== undefined : p?.[field] !== undefined;
  }

  channelOn(slot, key, id) {
    const s = this.state(slot, key);
    if (!s) return false;
    const switched = s.patch.enabled?.[id];
    return switched ?? channelPresent(this.T, s.work, id);
  }

  /** Switches a channel on or off; on, a physical layer at zero gets strength 1 so it shows. */
  toggleChannel(key, id) {
    try {
      const slot = this.v.lookSlot();
      const want = !this.channelOn(slot, key, id);
      const layer = this.editLayer();
      // Drop your own switch first: maybe what shows under it is already what you want.
      if (layer.patches[key]?.enabled?.[id] !== undefined) {
        const next = withMaterialOverride(layer.patches[key], `enabled.${id}`, undefined);
        if (next) layer.patches[key] = next;
        else delete layer.patches[key];
        this.reapply();
      }
      if (this.channelOn(slot, key, id) !== want) layer.patches[key] = { ...(layer.patches[key] ?? {}), enabled: { ...(layer.patches[key]?.enabled ?? {}), [id]: want } };
      const c = CHANNEL[id];
      if (want) {
        this.reapply();
        const s = this.state(slot, key);
        if (c.gate && !(readField(this.T, s.work, c.gate) > 0)) layer.patches[key] = { ...layer.patches[key], [c.gate]: 1 };
        if (id === 'opacity' && readField(this.T, s.work, 'alphaMode') === 'opaque') layer.patches[key] = { ...layer.patches[key], alphaMode: 'blend' };
      }
      this.save(layer);
      this.reapply();
    } catch {
      this.v.flash('Couldn’t switch that channel.');
    }
    this.v.renderPanel();
  }

  /** Puts an image you picked in a channel. */
  async swap(key, slotName, file) {
    const v = this.v;
    let decoded;
    try {
      decoded = await decodeImage(file);
    } catch (error) {
      v.flash(error?.message?.startsWith('Pick') ? error.message : 'Couldn’t read that image.');
      return;
    }
    if (v.closed) return decoded.bitmap.close();
    const layer = this.editLayer();
    const id = `${layer.key}|${key}|${slotName}`;
    const ref = { id, at: Date.now(), name: file.name || 'image', width: decoded.width, height: decoded.height };
    const old = layer.patches[key]?.textures?.[slotName];
    if (old) this.images.release([old]);
    this.images.hold(ref, decoded.bitmap);
    const patch = { ...(layer.patches[key] ?? {}) };
    patch.textures = { ...(patch.textures ?? {}), [slotName]: ref };
    layer.patches[key] = patch;
    const channel = MAP_DEFS[slotName].channel;
    const slot = v.lookSlot();
    this.reapply();
    if (!this.channelOn(slot, key, channel)) {
      layer.patches[key] = { ...layer.patches[key], enabled: { ...(layer.patches[key].enabled ?? {}), [channel]: true } };
      this.reapply();
      const c = CHANNEL[channel];
      const s = this.state(slot, key);
      if (c.gate && !(readField(this.T, s.work, c.gate) > 0)) layer.patches[key] = { ...layer.patches[key], [c.gate]: 1 };
    }
    this.save(layer);
    this.reapply();
    v.renderPanel();
    const scaled = decoded.scaled ? ` It was ${decoded.original.width} × ${decoded.original.height}, so it is shown at ${decoded.width} × ${decoded.height}.` : '';
    try {
      const blob = decoded.scaled ? ((await encodeBitmap(decoded.bitmap)) ?? file) : file;
      const result = await this.images.put({ id, at: ref.at, name: ref.name, blob });
      if (!result.kept) v.flash(`Using ${ref.name} until you close the viewer: it is too big to keep (over ${Math.round(IMAGE_CAP / 1048576)} MB).${scaled}`);
      else if (result.dropped.length) v.flash(`Using ${ref.name}. To stay under ${Math.round(IMAGE_CAP / 1048576)} MB, ${result.dropped.length === 1 ? 'the oldest kept image was' : `the ${result.dropped.length} oldest kept images were`} let go.${scaled}`);
      else v.flash(`Using ${ref.name} in this viewer only; the file is unchanged.${scaled}`);
    } catch {
      v.flash(
        this.images.unavailable
          ? `Using ${ref.name} until you close the viewer: browser storage is off here, so images you pick can’t be kept between sessions.${scaled}`
          : `Using ${ref.name} until you close the viewer: it couldn’t be kept for next time.${scaled}`,
      );
    }
  }

  /** Back to the file's own texture in that slot. */
  unswap(key, slotName) {
    const layer = this.editLayer();
    const ref = layer.patches[key]?.textures?.[slotName];
    if (!ref) return;
    const next = withMaterialOverride(layer.patches[key], `textures.${slotName}`, undefined);
    if (next) layer.patches[key] = next;
    else delete layer.patches[key];
    this.images.release([ref]);
    this.images.remove([ref.id]);
    this.save(layer);
    this.reapply();
    this.v.renderPanel();
  }

  /** An image that was kept is gone (let go to make room, or storage was cleared): the file's shows. */
  lostImage(ref, reason = 'gone') {
    let changed = false;
    for (const [key, patches] of [[this.v.modelKey, this.model], ...[this.v.a, this.v.b].filter((s) => s?.paneScene?.materials).map((s) => [s.paneScene.key, s.paneScene.materials])]) {
      for (const [name, patch] of Object.entries(patches)) {
        for (const [slotName, r] of Object.entries(patch.textures ?? {})) {
          if (r.id !== ref.id || r.at !== ref.at) continue;
          const next = withMaterialOverride(patch, `textures.${slotName}`, undefined);
          if (next) patches[name] = next;
          else delete patches[name];
          saveLayer(key, patches);
          changed = true;
        }
      }
    }
    if (!changed || this.v.closed) return;
    // Said once a visit for storage being off: every kept image goes the same way, for the same reason.
    if (reason !== 'storage-off' || !this.saidStorageOff) {
      this.v.flash(
        reason === 'storage-off'
          ? `Browser storage is off here, so images you picked can’t be kept between sessions; showing the file’s own textures.`
          : reason === 'unreadable'
            ? `${ref.name} couldn’t be read back; showing the file’s own texture.`
            : `${ref.name} is no longer kept (older images make room for newer ones); showing the file’s own texture.`,
      );
      if (reason === 'storage-off') this.saidStorageOff = true;
    }
    this.reapply();
    if (this.v.tab === 'materials') this.v.renderPanel();
  }

  resetMaterial(key) {
    const layer = this.editLayer();
    const refs = Object.values(layer.patches[key]?.textures ?? {});
    delete layer.patches[key];
    this.forgetImages(refs);
    this.save(layer);
    this.reapply();
    this.v.renderPanel();
  }

  resetAll() {
    const layer = this.editLayer();
    const refs = Object.values(layer.patches).flatMap((p) => Object.values(p.textures ?? {}));
    for (const key of Object.keys(layer.patches)) delete layer.patches[key];
    this.forgetImages(refs);
    this.save(layer);
    this.reapply();
    this.v.renderPanel();
    this.v.flash('Materials are back as the file has them.');
  }

  forgetImages(refs) {
    this.images.release(refs);
    this.images.remove(refs.map((r) => r.id));
  }

  /** Lights up a material's meshes in its pane (and nothing in the other). */
  highlight(slot, meshes) {
    for (const other of [this.v.a, this.v.b]) if (other !== slot) other.highlight([]);
    slot.highlight(meshes ?? []);
    this.v.dirty = true;
  }

  selectedMeshes(slot) {
    if (!this.open) return [];
    return slot.mats.groups().find((g) => g.key === this.open)?.meshes ?? [];
  }

  // The panel ---------------------------------------------------------------------------------------

  panel() {
    try {
      return this.buildPanel();
    } catch (error) {
      return this.h('p', { class: 'vw-muted vw-pad', text: `The materials couldn’t be listed: ${error?.message ?? error}` });
    }
  }

  buildPanel() {
    const { h, v } = this;
    const out = [];
    if (v.comparing()) out.push(v.targetsGroup());
    const slot = v.lookSlot();
    if (!slot.model) return [...out, h('p', { class: 'vw-muted vw-pad', text: slot.state === 'loading' ? 'The materials appear once the model is loaded.' : 'Nothing loaded.' })];
    const groups = slot.mats.groups();
    if (this.open && !groups.some((g) => g.key === this.open)) this.open = null;
    const editing = v.paneEditing();
    const sourceName = editing?.paneScene.label === 'Sketchfab settings' ? 'Sketchfab' : 'this file’s settings';
    const layer = this.editLayer();
    const edits = Object.keys(layer.patches).length;
    const fromScene = editing && groups.some((g) => Object.keys(editing.paneScene.sceneMaterials ?? patchesByName(editing.paneScene.read.materials)).includes(g.key));
    const sideWords = v.comparing() ? `the ${slot === v.b ? 'right' : 'left'} side` : 'this model';
    out.push(
      h(
        'section',
        { class: 'vw-section vw-presets' },
        h('p', { class: 'vw-muted', text: `Changes show in this viewer only; the files are never changed. ${editing ? `They go over ${sourceName === 'Sketchfab' ? 'Sketchfab’s' : 'the file’s'} material settings on ${sideWords} and are kept for this file.` : `They are kept for this model${v.comparing() ? ' and show on both sides drawing the default look' : ''}.`}` }),
        fromScene && h('p', { class: 'vw-muted vw-from-legend' }, h('span', { class: 'vw-from-dot', 'aria-hidden': 'true' }), ` marks a value from ${sourceName}.`),
        h('div', { class: 'vw-preset-row' }, h('button', { type: 'button', class: 'btn btn-text', text: 'Reset all materials', title: edits ? 'Drop every change you made here' : 'Nothing changed yet', disabled: !edits, onclick: () => this.resetAll() })),
      ),
    );
    const list = h('ul', { class: 'vw-list vw-mats', 'aria-label': 'Materials' });
    for (const group of groups) list.append(this.materialRow(slot, group, sourceName));
    out.push(h('section', { class: 'vw-section' }, h('h3', { text: `Materials (${groups.length})` }), h('p', { class: 'vw-muted', text: 'Point at one to see where it is; open it to change it.' }), list));
    // Keep the open material's meshes lit while the panel is rebuilt.
    if (this.open) this.highlight(slot, this.selectedMeshes(slot));
    return out;
  }

  mark(origin, field, sourceName) {
    const { h } = this;
    return origin[field] === 'scene' ? h('span', { class: 'vw-from', title: `From ${sourceName}` }, h('span', { class: 'vw-from-dot', 'aria-hidden': 'true' }), h('span', { class: 'vw-sr', text: ` (from ${sourceName})` })) : null;
  }

  materialRow(slot, group, sourceName) {
    const { h, T } = this;
    const s = this.state(slot, group.key);
    const open = this.open === group.key;
    const m = s.shown;
    const bodyId = `vw-mat-${slot.side}-${[...group.key].map((c) => c.charCodeAt(0).toString(36)).join('').slice(0, 40)}`;
    const edited = Boolean(this.editLayer().patches[group.key]);
    const facts = [
      s.work.isMeshPhysicalMaterial ? 'Physical' : m.type.replace(/^Mesh|Material$/g, ''),
      m.metalness != null && `metal ${m.metalness.toFixed(2)}`,
      m.roughness != null && `rough ${m.roughness.toFixed(2)}`,
      readField(T, m, 'alphaMode') !== 'opaque' && ALPHA_LABELS[readField(T, m, 'alphaMode')].toLowerCase(),
      m.side === T.DoubleSide && 'double-sided',
    ].filter(Boolean);
    const swatch = m.map ? this.pictures?.thumbnail(m.map, 'vw-mat-thumb') ?? h('span', { class: 'vw-swatch' }) : h('span', { class: 'vw-swatch', 'aria-hidden': 'true' });
    if (!m.map && m.color) swatch.style.background = `#${m.color.getHexString(T.SRGBColorSpace)}`;
    const head = h(
      'button',
      {
        type: 'button',
        class: 'vw-material vw-mat-head',
        'data-mat': group.key,
        'aria-expanded': String(open),
        'aria-controls': bodyId,
        'aria-current': open ? 'true' : null,
        onclick: () => {
          this.open = open ? null : group.key;
          this.highlight(slot, this.selectedMeshes(slot));
          this.v.renderPanel();
        },
        onpointerenter: () => this.highlight(slot, group.meshes),
        onpointerleave: () => this.highlight(slot, this.selectedMeshes(slot)),
        onfocus: () => this.highlight(slot, group.meshes),
        onblur: () => this.highlight(slot, this.selectedMeshes(slot)),
      },
      swatch,
      h(
        'span',
        { class: 'vw-material-words' },
        h('span', { class: 'vw-material-name' }, group.label, edited && h('span', { class: 'vw-edited', title: 'Changed by you' }, h('span', { class: 'vw-sr', text: ' (changed)' }))),
        h('span', { class: 'vw-muted', text: facts.map((f) => String(f).replace(/ /g, '\u00a0')).join(' · ') }),
      ),
      h('span', { class: 'vw-muted num', text: `${group.meshes.length} ${group.meshes.length === 1 ? 'mesh' : 'meshes'}` }),
    );
    return h('li', { class: `vw-mat${open ? ' is-open' : ''}` }, head, open ? this.materialBody(slot, group, s, bodyId, sourceName) : null);
  }

  materialBody(slot, group, s, id, sourceName) {
    const { h, T } = this;
    const key = group.key;
    const notes = [];
    if (s.patch.matcap && s.origin.matcap === 'scene') notes.push(`${sourceName === 'Sketchfab' ? 'Sketchfab draws' : 'The settings draw'} this material with a matcap (lighting painted on a sphere). The viewer keeps lighting it as PBR.`);
    if (s.origin.textured === 'scene') {
      const missing = s.patch.textured.filter((ch) => !CHANNEL[ch].maps.some((map) => s.original[map.slot]));
      if (missing.length) notes.push(`${sourceName === 'Sketchfab' ? 'Sketchfab uses' : 'The settings use'} a texture for ${missing.map((ch) => CHANNEL[ch].label.toLowerCase()).join(', ')} that this file doesn’t have. Its textures can’t be fetched, so the file’s own are kept.`);
    }
    if (s.work !== s.original && s.work.isMeshPhysicalMaterial && !s.original.isMeshPhysicalMaterial) notes.push('Drawn as a physical material here, for the layers you switched on.');
    if (s.patch.unlit) notes.push('Shadeless: drawn with its colour and texture only, without light.');
    const general = [
      this.switchEl({ label: 'Double-sided', hint: 'Draw the back faces too', get: () => readField(T, s.work, 'doubleSided'), put: (val) => this.setField(key, 'doubleSided', val), mark: this.mark(s.origin, 'doubleSided', sourceName), field: 'doubleSided', key }),
      'flatShading' in s.work && this.switchEl({ label: 'Flat shading', hint: 'Facets instead of smooth normals', get: () => readField(T, s.work, 'flatShading'), put: (val) => this.setField(key, 'flatShading', val), field: 'flatShading', key }),
      this.switchEl({ label: 'Shadeless', hint: 'No lighting: colour and texture only', get: () => Boolean(s.patch.unlit), put: (val) => this.setField(key, 'unlit', val), mark: this.mark(s.origin, 'unlit', sourceName), field: 'unlit', key }),
    ];
    const channels = CHANNELS.filter((c) => channelAvailable(s.work, c.id) || channelAvailable(s.original, c.id)).map((c) => this.channelRow(slot, key, c, s, sourceName));
    return h(
      'div',
      { class: 'vw-mat-body', id },
      notes.map((text) => h('p', { class: 'vw-mat-note', text })),
      h('div', { class: 'vw-mat-general' }, general, h('button', { type: 'button', class: 'btn btn-text', text: 'Reset this material', disabled: !this.editLayer().patches[key], onclick: () => this.resetMaterial(key) })),
      channels,
    );
  }

  channelRow(slot, key, c, s, sourceName) {
    const { h, T } = this;
    const on = this.channelOn(slot, key, c.id);
    const labelId = `vw-ch-${c.id}`;
    const work = s.work;
    const head = h(
      'div',
      { class: 'vw-ch-head' },
      h(
        'button',
        { type: 'button', role: 'switch', class: 'vw-switch', 'aria-checked': String(on), 'aria-label': c.label, onclick: () => this.toggleChannel(key, c.id) },
        h('span', { class: 'vw-switch-words' }, h('span', { id: labelId, class: 'vw-ch-label' }, c.label, this.mark(s.origin, `enabled.${c.id}`, sourceName)), !on && h('span', { class: 'vw-muted', text: c.physical && !work.isMeshPhysicalMaterial ? 'Off · switching it on draws a physical copy' : 'Off' })),
        h('span', { class: 'vw-switch-track', 'aria-hidden': 'true' }, h('i')),
      ),
      this.hasOverride(key, `enabled.${c.id}`) && this.resetButton(`${c.label} switch`, () => (this.setField(key, `enabled.${c.id}`, undefined), this.v.renderPanel())),
    );
    if (!on) return h('div', { class: 'vw-ch', role: 'group', 'aria-labelledby': labelId }, head);
    const maps = c.maps.filter((map, i) => i === 0 || work[map.slot] || s.patch.textures?.[map.slot]).map((map) => this.mapRow(key, c, map, work, s));
    const alphaMode = readField(T, work, 'alphaMode');
    const fields = c.fields.filter((f) => (!f.only || f.only === alphaMode) && (!f.unless || f.unless !== alphaMode) && readField(T, work, f.key) !== undefined).map((f) => this.fieldEl(slot, key, c, f, s, sourceName));
    return h('div', { class: 'vw-ch is-on', role: 'group', 'aria-labelledby': labelId }, head, maps, fields);
  }

  mapRow(key, c, map, work, s) {
    const { h, T } = this;
    const texture = work[map.slot];
    const swapped = s.patch.textures?.[map.slot];
    const pending = Boolean(swapped && !this.images.ready(swapped));
    if (pending) this.rerenderOnLoad = true;
    const facts = texture ? describeTexture(T, texture) : null;
    const thumb = texture
      ? h('button', { type: 'button', class: 'vw-thumb', 'data-thumb': `${key}|${map.slot}`, 'aria-label': `Preview the ${map.label.toLowerCase()} texture`, 'aria-haspopup': 'dialog', title: 'Look closer: channels and alpha', onclick: (event) => this.preview(texture, map, s.group.label, event.currentTarget, `${key}|${map.slot}`) }, this.pictures ? this.pictures.thumbnail(texture) : null)
      : h('span', { class: 'vw-thumb is-empty', 'aria-hidden': 'true' });
    const pick = h('input', {
      type: 'file',
      accept: IMAGE_TYPES.join(','),
      hidden: true,
      tabindex: '-1',
      'aria-hidden': 'true',
      onchange: (event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) this.swap(key, map.slot, file);
      },
    });
    const sameAs = texture && c.maps.length && CHANNELS.flatMap((other) => other.maps.filter((m) => m.slot !== map.slot && work[m.slot] === texture).map((m) => m.label));
    return h(
      'div',
      { class: 'vw-ch-map' },
      thumb,
      h(
        'div',
        { class: 'vw-ch-facts' },
        h('span', { class: 'vw-ch-map-name', text: c.maps.length > 1 || !texture ? `${map.label} texture${texture ? '' : ': none'}` : swapped ? `Your image: ${swapped.name}` : facts.name || `${map.label} texture` }),
        c.maps.length > 1 && swapped && h('span', { class: 'vw-muted', text: `Your image: ${swapped.name}` }),
        facts && h('span', { class: 'vw-muted num', text: [facts.size, facts.colorSpace, facts.uv].join(' · ') }),
        facts && h('span', { class: 'vw-muted', text: [facts.wrap, facts.filter, facts.compressed && 'GPU-compressed', facts.transformed && 'transformed', `reads ${map.reads}`].filter(Boolean).join(' · ') }),
        sameAs?.length ? h('span', { class: 'vw-muted', text: `Shared with ${sameAs.join(', ').toLowerCase()}` }) : null,
        pending && h('span', { class: 'vw-muted', text: 'Loading your image…' }),
        h(
          'span',
          { class: 'vw-ch-actions' },
          h('button', { type: 'button', class: 'btn btn-text btn-small', text: texture ? 'Replace…' : 'Add image…', 'aria-label': `${texture ? 'Replace' : 'Add'} the ${map.label.toLowerCase()} texture with an image`, onclick: () => pick.click() }),
          swapped && h('button', { type: 'button', class: 'btn btn-text btn-small', text: 'Use the file’s', 'aria-label': `Use the file’s own ${map.label.toLowerCase()} texture`, onclick: () => this.unswap(key, map.slot) }),
          pick,
        ),
      ),
    );
  }

  resetButton(label, onReset) {
    return this.h('button', { type: 'button', class: 'vw-reset-field', 'aria-label': `Reset ${label}`, title: 'Reset', onclick: onReset }, this.icon('reset', 14));
  }

  switchEl({ label, hint, get, put, mark = null, field, key }) {
    const { h } = this;
    return h(
      'div',
      { class: 'vw-field-switch' },
      h(
        'button',
        {
          type: 'button',
          role: 'switch',
          class: 'vw-switch',
          'aria-checked': String(Boolean(get())),
          onclick: () => {
            put(!get());
            this.v.renderPanel();
          },
        },
        h('span', { class: 'vw-switch-words' }, h('span', {}, label, mark), hint && h('span', { class: 'vw-muted', text: hint })),
        h('span', { class: 'vw-switch-track', 'aria-hidden': 'true' }, h('i')),
      ),
      field && this.hasOverride(key, field) && this.resetButton(label, () => (this.setField(key, field, undefined), this.v.renderPanel())),
    );
  }

  fieldEl(slot, key, c, f, s, sourceName) {
    const { h, T } = this;
    const mark = this.mark(s.origin, f.key, sourceName);
    const overridden = this.hasOverride(key, f.key);
    const reset = this.resetButton(fieldName(c, f).toLowerCase(), () => (this.setField(key, f.key, undefined), this.v.renderPanel()));
    reset.hidden = !overridden;
    const current = () => readField(T, this.state(slot, key)?.work ?? s.work, f.key);
    if (f.type === 'switch') return this.switchEl({ label: f.label, hint: f.hint, get: current, put: (val) => this.setField(key, f.key, val), mark, field: f.key, key });
    if (f.type === 'mode') {
      const value = current();
      return h(
        'div',
        { class: 'vw-field' },
        h('div', { class: 'vw-field-head' }, h('span', {}, f.label, mark), h('span', { class: 'vw-field-end' }, reset)),
        h(
          'div',
          { class: 'vw-seg vw-seg-fill', role: 'group', 'aria-label': `${c.label} mode` },
          ALPHA_MODES.map((mode) => h('button', { type: 'button', 'aria-pressed': String(value === mode), text: ALPHA_LABELS[mode], onclick: () => (this.setField(key, 'alphaMode', mode), this.v.renderPanel()) })),
        ),
      );
    }
    if (f.type === 'colour') {
      const input = h('input', {
        type: 'color',
        class: 'vw-color',
        value: current() ?? '#ffffff',
        'aria-label': fieldName(c, f),
        oninput: () => {
          this.setField(key, f.key, input.value);
          reset.hidden = !this.hasOverride(key, f.key);
        },
        onchange: () => this.v.renderPanel(),
      });
      return h('label', { class: 'vw-field vw-field-row' }, h('span', {}, f.label, mark), h('span', { class: 'vw-field-end' }, reset, input));
    }
    // A slider. Ranges in the model's units follow its size.
    const radius = Math.max(slot.info?.size?.x ?? 1, slot.info?.size?.y ?? 1, slot.info?.size?.z ?? 1) || 1;
    const nice = (x) => {
      const p = 10 ** Math.floor(Math.log10(x));
      return Math.ceil(x / p) * p;
    };
    const max = f.max === 'size' ? nice(radius) : f.max === 'size4' ? nice(radius * 4) : f.max;
    const step = f.step === 'size' || f.step === 'size4' ? max / 200 : f.step;
    const value = current() ?? 0;
    const digits = step >= 1 ? 0 : step >= 0.01 ? 2 : 3;
    const format = (x) => (f.zero && x === 0 ? f.zero : `${x.toFixed(digits)}${f.unit ?? ''}`);
    const out = h('output', { class: 'vw-out num', text: format(value) });
    const input = h('input', {
      type: 'range',
      class: 'vw-range',
      min: String(f.min),
      max: String(Math.max(max, value)),
      step: String(step),
      value: String(value),
      'aria-label': fieldName(c, f),
      oninput: () => {
        const x = Number(input.value);
        out.textContent = format(x);
        this.setField(key, f.key, x);
        reset.hidden = !this.hasOverride(key, f.key);
      },
      onchange: () => this.v.renderPanel(),
    });
    return h('div', { class: 'vw-field' }, h('div', { class: 'vw-field-head' }, h('span', {}, f.label, mark), h('span', { class: 'vw-field-end' }, reset, out)), input);
  }

  // The large preview ------------------------------------------------------------------------------

  preview(texture, map, materialName, returnTo, returnKey = null) {
    const { h, T } = this;
    this.closePreview({ focus: false });
    if (!this.pictures) return;
    const { width, height } = textureSize(texture);
    const fit = fitSize(width || PREVIEW, height || PREVIEW, PREVIEW);
    let pixels;
    try {
      pixels = this.pictures.read(texture, fit.width, fit.height);
    } catch {
      this.v.flash('Couldn’t draw that texture.');
      return;
    }
    const facts = describeTexture(T, texture);
    const canvas = h('canvas', { class: 'vw-preview-canvas', width: fit.width, height: fit.height, role: 'img', 'aria-label': `${map.label} texture of ${materialName}` });
    const ctx = canvas.getContext('2d');
    let view = map.view ?? 'rgba';
    const views = [
      ['rgba', 'RGBA', 'Colour with alpha over a checkerboard'],
      ['rgb', 'RGB', 'Colour without alpha'],
      ['r', 'R', 'Red channel'],
      ['g', 'G', 'Green channel'],
      ['b', 'B', 'Blue channel'],
      ['a', 'A', 'Alpha channel'],
    ];
    const seg = h('div', { class: 'vw-seg vw-seg-fill', role: 'group', 'aria-label': 'Channels' });
    const draw = () => {
      ctx.putImageData(new ImageData(splitChannel(pixels, view), fit.width, fit.height), 0, 0);
      for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.view === view));
    };
    seg.append(...views.map(([id, label, title]) => h('button', { type: 'button', text: label, title, 'aria-label': title, dataset: { view: id }, onclick: () => ((view = id), draw()) })));
    const titleId = 'vw-preview-title';
    const close = h('button', { type: 'button', class: 'vw-ibtn', 'aria-label': 'Close the preview', title: 'Close (Esc)', onclick: () => this.closePreview() }, this.icon('close'));
    const dialog = h(
      'div',
      { class: 'vw-preview', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h(
        'div',
        { class: 'vw-preview-card' },
        h('div', { class: 'vw-preview-head' }, h('div', {}, h('p', { class: 'vw-pop-title', id: titleId, text: `${map.label} · ${materialName}` }), h('p', { class: 'vw-muted', text: [facts.name, facts.size, facts.colorSpace, facts.uv, facts.wrap, facts.filter].filter(Boolean).join(' · ') })), close),
        h('div', { class: 'vw-checker vw-preview-frame' }, canvas),
        seg,
        h('p', { class: 'vw-muted', text: `This channel reads ${map.reads}. glTF packs occlusion in R, roughness in G and metalness in B of one texture.${fit.width < width ? ` Shown at ${fit.width} × ${fit.height}.` : ''}` }),
      ),
    );
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closePreview();
      } else if (event.key === 'Tab') {
        const focusable = [...dialog.querySelectorAll('button')];
        const i = focusable.indexOf(document.activeElement);
        event.preventDefault();
        event.stopPropagation();
        focusable[(i + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length].focus();
      } else event.stopPropagation(); // the viewer's shortcuts stay quiet under the dialog
    });
    dialog.addEventListener('pointerdown', (event) => event.target === dialog && this.closePreview());
    draw();
    this.v.root.append(dialog);
    this.previewEl = { dialog, returnTo, returnKey };
    close.focus({ preventScroll: true });
  }

  closePreview({ focus = true } = {}) {
    if (!this.previewEl) return false;
    const { dialog, returnTo, returnKey } = this.previewEl;
    this.previewEl = null;
    dialog.querySelector('canvas').width = 0; // let the pixels go
    dialog.remove();
    if (focus) this.returnFocus(returnTo, returnKey)?.focus({ preventScroll: true });
    return true;
  }

  /**
   * Where focus goes back to when the preview closes: the thumbnail that opened it; if the panel was
   * drawn again meanwhile, the thumbnail now standing for the same material and channel; if that is
   * gone too, its material, else the list of materials (else the panel).
   */
  returnFocus(returnTo, returnKey) {
    if (returnTo?.isConnected) return returnTo;
    const body = this.v.panelBody;
    if (!body?.isConnected) return null;
    const esc = (v) => (globalThis.CSS?.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));
    if (returnKey) {
      const thumb = body.querySelector(`[data-thumb="${esc(returnKey)}"]`);
      if (thumb) return thumb;
      const head = body.querySelector(`[data-mat="${esc(returnKey.slice(0, returnKey.lastIndexOf('|')))}"]`);
      if (head) return head;
    }
    const list = body.querySelector('.vw-mats');
    if (list) {
      if (!list.hasAttribute('tabindex')) list.setAttribute('tabindex', '-1');
      return list;
    }
    return body;
  }

  /** A model left a pane: forget its pictures. */
  forgetSlot(slot) {
    if (!this.pictures || !slot.info) return;
    const textures = new Set();
    for (const { material } of slot.info.materials) for (const s of MAP_SLOTS) if (material[s]?.isTexture) textures.add(material[s]);
    this.pictures.forget(textures);
  }

  dispose() {
    this.flush();
    this.closePreview({ focus: false });
    this.pictures?.dispose();
    this.images.dispose();
  }
}
