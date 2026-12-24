// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The 3D viewer: look at a model before, during and after its move, or two of them side by side.
//
//   openViewer({ title, sources, initial, compare, returnFocus, instant }) → Promise<{ close() }>
//     sources: [{ id, label, url, detail? }]   url answers with a GLB or glTF (see src/viewer.js)
//     initial: the source id to show first; compare: [idA, idB] to open comparing them
//
// Loaded on demand (import('/viewer.js')), so three.js costs nothing until a model is opened.
// Everything comes from this computer: three from /vendor/three, models from /api/view/….

import * as THREE from '/vendor/three/build/three.module.js';
import { OrbitControls } from '/vendor/three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from '/vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from '/vendor/three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from '/vendor/three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from '/vendor/three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from '/vendor/three/examples/jsm/environments/RoomEnvironment.js';
import { HorizontalBlurShader } from '/vendor/three/examples/jsm/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from '/vendor/three/examples/jsm/shaders/VerticalBlurShader.js';
import { HDRLoader } from '/vendor/three/examples/jsm/loaders/HDRLoader.js';
import { EffectComposer } from '/vendor/three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from '/vendor/three/examples/jsm/postprocessing/Pass.js';
import { GTAOPass } from '/vendor/three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from '/vendor/three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '/vendor/three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from '/vendor/three/examples/jsm/postprocessing/SMAAPass.js';
import { dropdown } from '/menu.js';
import { DEFAULT_LIGHTS, IDENTITY, MATCAP_IDS, SHADING_TYPES, SKETCHFAB_LIKE, cleanOrientation, fromSketchfabOptions, paneLook, presetIsOn, readScene, toHex, withOverride } from '/sketchfab-scene.js';
import { MaterialsController } from '/viewer-materials.js';
import { DOF_MAX_BLUR, QUALITY, balanceControls, createEffectPasses, effectControls, effectNeeds, grainFrame, setFinishUniforms } from '/viewer-effects.js';
import { Matcaps, SlotShading, fileOrientation, modelControls, orientPivot, pivotOrientation } from '/viewer-shading.js';

const LIBS = '/vendor/three/examples/jsm/libs';
const PENDING_AFTER = 300;
const PENDING_HOLD = 500;
const STORE = 'sf2lp.viewer';

// ---- small helpers --------------------------------------------------------------------------------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const ICONS = {
  close: '<path d="m5 5 10 10M15 5 5 15"/>',
  expand: '<path d="M3.5 7.5v-4h4M16.5 7.5v-4h-4M3.5 12.5v4h4M16.5 12.5v4h-4"/>',
  shrink: '<path d="M7.5 3.5v4h-4M12.5 3.5v4h4M7.5 16.5v-4h-4M12.5 16.5v-4h4"/>',
  camera: '<path d="M3 6.5h3l1.5-2h5l1.5 2h3v9H3z"/><circle cx="10" cy="11" r="2.75"/>',
  help: '<circle cx="10" cy="10" r="7"/><path d="M8 8a2 2 0 1 1 2.6 1.9c-.4.1-.6.5-.6.9v.7"/><path d="M10 13.6v.1"/>',
  sliders: '<path d="M4 6h8M15 6h1M4 14h1M8 14h8"/><circle cx="13.5" cy="6" r="1.5"/><circle cx="6.5" cy="14" r="1.5"/>',
  reset: '<path d="M4.5 8.5a6 6 0 1 1 .8 4.2"/><path d="M4 4.5v4h4"/>',
  frame: '<path d="M3.5 7V3.5H7M13 3.5h3.5V7M16.5 13v3.5H13M7 16.5H3.5V13"/><path d="m10 6.5 3 1.75v3.5L10 13.5 7 11.75v-3.5z"/>',
  ortho: '<path d="M4 6.5h9v9H4z"/><path d="m4 6.5 3-3h9v9l-3 3M13 6.5l3-3"/>',
  perspective: '<path d="m4 15.5 2.5-10h7l2.5 10z"/><path d="M6.5 5.5 10 15.5l3.5-10"/>',
  rotate: '<path d="M16 10a6 3 0 1 1-3.5-2.7"/><path d="m11 5.5 2 1.8-1.8 2"/>',
  ruler: '<path d="m3 13 10-10 4 4-10 10z"/><path d="m6.5 9.5 1.5 1.5M9 7l2 2M11.5 4.5 13 6"/>',
  wire: '<path d="M3.5 16.5 10 3.5l6.5 13z"/><path d="M6.75 10h6.5M10 16.5 6.75 10M10 16.5l3.25-6.5"/>',
  play: '<path d="M6.5 4.5v11l9-5.5z" fill="currentColor"/>',
  pause: '<path d="M6.5 4.5v11M13.5 4.5v11" stroke-width="2.4"/>',
  eye: '<path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.25"/>',
  eyeOff: '<path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z" opacity=".4"/><path d="m4 4 12 12"/>',
  chevron: '<path d="m8 6 4 4-4 4"/>',
  compare: '<path d="M3.5 4.5h13v11h-13z"/><path d="M10 2.5v15"/>',
  swap: '<path d="M4 7h11l-3-3M16 13H5l3 3"/>',
  check: '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
};
function icon(name, size = 20) {
  const span = h('span', { class: 'vw-ico', 'aria-hidden': 'true' });
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}
function iconButton(name, label, onclick, extra = {}) {
  return h('button', { type: 'button', class: `vw-ibtn ${extra.class ?? ''}`.trim(), 'aria-label': label, title: extra.title ?? label, onclick, ...extra.attrs }, icon(name));
}

function bytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
const count = (n) => (n == null ? '—' : n.toLocaleString());
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString());
function length(m) {
  const a = Math.abs(m);
  if (a < 0.01) return `${(m * 1000).toFixed(a < 0.001 ? 2 : 1)} mm`;
  if (a < 1) return `${(m * 100).toFixed(1)} cm`;
  if (a < 1000) return `${m.toFixed(2)} m`;
  return `${(m / 1000).toFixed(2)} km`;
}
const seconds = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 10))}`;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t) => 1 - (1 - t) ** 3;
function niceStep(x) {
  const p = 10 ** Math.floor(Math.log10(x));
  const f = x / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
/** A CSS colour (oklch, a token…) as a THREE.Color, through the browser's own parser. */
function cssColor(value, fallback = '#808080') {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const x = c.getContext('2d');
  x.fillStyle = fallback;
  x.fillStyle = value || fallback;
  x.fillRect(0, 0, 1, 1);
  const [r, g, b] = x.getImageData(0, 0, 1, 1).data;
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
}

/**
 * Rebuilding a part of the panel would drop the focus on <body>. This puts it back on the control
 * with the same name (or on the container). With `fn` it runs the rebuild; without, it returns the
 * function to call after it.
 */
function keepFocus(container, fn) {
  const active = document.activeElement;
  const inside = active && active !== container && container.contains(active);
  const name = inside ? active.getAttribute('aria-label') || active.textContent : null;
  const role = inside ? active.getAttribute('role') || active.tagName : null;
  const restore = () => {
    if (!inside || active.isConnected) return;
    const twin = [...container.querySelectorAll('button, input, [tabindex]')].find((el) => (el.getAttribute('role') || el.tagName) === role && (el.getAttribute('aria-label') || el.textContent) === name);
    (twin ?? container).focus({ preventScroll: true });
  };
  if (!fn) return restore;
  fn();
  restore();
}

const SCRATCH = new THREE.Vector3(); // for per-frame sums: no allocation while drawing

class ViewError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---- settings: a look per model, your default for the rest --------------------------------------------
//
// The look (light, effects, colour, camera lens, background) is kept per model: what you change is saved
// for that model alone, as the difference from where it started (your default, plus the model's own
// imported scene if it has one). "Save as my default" makes the current look the start for every model.
// Viewer preferences (grid, axes, comparison layout) are one setting for all models.

const MODEL_STORE = 'sf2lp.viewer.models';
// Your changes over a file's own settings (a Sketchfab model's), per file: kept apart from the model's
// look, so they never leak into the default look or the other pane.
const PANE_STORE = 'sf2lp.viewer.panes';
const MODEL_LIMIT = 200; // models remembered; the least recently changed go first

const DEFAULTS = {
  env: 'room',
  envRotation: 0,
  envIntensity: 1,
  envBlur: 0.35,
  exposure: 0, // EV
  toneMapping: 'neutral',
  background: 'neutral',
  bgColor: '#7a7570',
  shadow: true,
  shadowOpacity: 0.55,
  shadowSoftness: 0.5,
  lights: DEFAULT_LIGHTS,
  ao: false,
  aoIntensity: 0.5,
  aoRadius: 0.2, // of the model's bounding radius
  bloom: false,
  bloomStrength: 0.5,
  bloomRadius: 0.4,
  bloomThreshold: 0.9,
  sharpen: 0,
  vignette: false,
  vignetteAmount: 0.475,
  vignetteHardness: 0.725,
  smaa: true,
  saturation: 1,
  contrast: 0,
  brightness: 0,
  // Depth of field: focus is a point in the model's space (null: what the camera turns around).
  dof: false,
  dofFocus: null,
  dofAperture: 0.5,
  dofBlurNear: 0.5,
  dofBlurFar: 0.5,
  ssr: false,
  ssrIntensity: 1,
  grain: false,
  grainAmount: 0.15,
  grainAnimated: false,
  chromatic: false,
  chromaticAmount: 0.05,
  colorBalance: false,
  balanceShadows: [0, 0, 0],
  balanceMidtones: [0, 0, 0],
  balanceHighlights: [0, 0, 0],
  // Shading and the model (Sketchfab's 3D settings, General). Orientation null: as the file stands.
  shading: 'lit',
  matcap: 'clay',
  vertexColors: true,
  wireframe: false,
  wireColor: 'auto', // the theme's line colour
  wireOpacity: 0.32,
  pointSize: 1, // glTF's points are a pixel
  orientation: null,
  grid: false,
  axes: false,
  bounds: false,
  dimensions: false,
  mode: 'lit',
  fov: 35,
  autoRotate: false,
  layout: 'split',
};
const FX_KEYS = [
  'dof', 'dofFocus', 'dofAperture', 'dofBlurNear', 'dofBlurFar', 'ssr', 'ssrIntensity', 'grain', 'grainAmount', 'grainAnimated', 'chromatic', 'chromaticAmount',
  'colorBalance', 'balanceShadows', 'balanceMidtones', 'balanceHighlights',
];
const MODEL_KEYS = ['shading', 'matcap', 'vertexColors', 'wireframe', 'wireColor', 'wireOpacity', 'pointSize', 'orientation'];
const LOOK = [
  'env', 'envRotation', 'envIntensity', 'envBlur', 'exposure', 'toneMapping', 'background', 'bgColor', 'shadow', 'shadowOpacity', 'shadowSoftness', 'lights',
  'ao', 'aoIntensity', 'aoRadius', 'bloom', 'bloomStrength', 'bloomRadius', 'bloomThreshold', 'sharpen', 'vignette', 'vignetteAmount', 'vignetteHardness', 'smaa',
  'saturation', 'contrast', 'brightness', 'fov', ...FX_KEYS, ...MODEL_KEYS,
];
const PREFS = ['grid', 'axes', 'layout'];
const PRESET = readScene(SKETCHFAB_LIKE).settings; // "Sketchfab-like", as settings
const EFFECT_KEYS = ['ao', 'aoIntensity', 'aoRadius', 'bloom', 'bloomStrength', 'bloomRadius', 'bloomThreshold', 'sharpen', 'vignette', 'vignetteAmount', 'vignetteHardness', 'smaa', 'saturation', 'contrast', 'brightness', ...FX_KEYS];
const isShift = (v) => Array.isArray(v) && v.length === 3 && v.every((c) => Number.isFinite(c) && Math.abs(c) <= 1);
/** Look values whose type alone doesn't say they make sense (arrays, nullables, lists). */
const VALID = {
  orientation: (v) => v === null || cleanOrientation(v) !== undefined,
  dofFocus: (v) => v === null || (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)),
  balanceShadows: isShift,
  balanceMidtones: isShift,
  balanceHighlights: isShift,
  wireColor: (v) => v === 'auto' || toHex(v) === v,
  shading: (v) => SHADING_TYPES.includes(v),
  matcap: (v) => MATCAP_IDS.includes(v),
};

/** The ranges the Look panel's controls (and scene@1) allow: a saved value outside is brought inside. */
const RANGES = {
  fov: [10, 90], envIntensity: [0, 4], envBlur: [0, 1], exposure: [-3, 3], shadowOpacity: [0, 1], shadowSoftness: [0, 1],
  aoIntensity: [0, 1], aoRadius: [0.01, 1], bloomStrength: [0, 3], bloomRadius: [0, 1], bloomThreshold: [0, 4], sharpen: [0, 1],
  vignetteAmount: [0, 1], vignetteHardness: [0, 1], saturation: [0, 2], contrast: [-1, 1], brightness: [-0.5, 0.5],
  dofAperture: [0, 1], dofBlurNear: [0, 1], dofBlurFar: [0, 1], ssrIntensity: [0, 1], grainAmount: [0, 1], chromaticAmount: [0, 1],
  wireOpacity: [0, 1], pointSize: [0.5, 20],
};
const inRange = (key, v) => (RANGES[key] ? Math.min(RANGES[key][1], Math.max(RANGES[key][0], v)) : key === 'envRotation' ? ((v % 360) + 360) % 360 : v);
/** A saved light, if it makes sense: on or off, a '#rrggbb' colour, numbers in the panel's ranges. */
function cleanLight(l) {
  if (!l || typeof l !== 'object' || typeof l.enabled !== 'boolean' || ![l.intensity, l.azimuth, l.elevation].every(Number.isFinite)) return null;
  const color = toHex(l.color);
  if (!color) return null;
  const azimuth = ((((l.azimuth + 180) % 360) + 360) % 360) - 180;
  return { enabled: l.enabled, color, intensity: Math.min(20, Math.max(0, l.intensity)), azimuth: azimuth === -180 ? 180 : azimuth, elevation: Math.min(90, Math.max(-90, l.elevation)) };
}
const copy = (value) => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value);
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
function readStore(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}
/**
 * Saved look values, kept only when they still make sense (an old or hand-edited store is skipped):
 * names the viewer knows (not ones every object inherits, like "constructor"), numbers brought into
 * the panel's ranges.
 */
function cleanLook(saved, keys = LOOK) {
  const out = {};
  for (const key of keys) {
    if (!Object.hasOwn(saved, key)) continue;
    const value = saved[key];
    if (key === 'lights') {
      const lights = Array.isArray(value) && value.length === DEFAULT_LIGHTS.length ? value.map(cleanLight) : null;
      if (lights?.every(Boolean)) out.lights = lights;
    } else if (VALID[key]) {
      if (VALID[key](value)) out[key] = copy(value);
    } else if (key === 'env' || key === 'toneMapping' || key === 'background') {
      if (typeof value === 'string' && Object.hasOwn(key === 'env' ? ENVIRONMENTS : key === 'toneMapping' ? TONE_MAPPINGS : BACKGROUNDS, value)) out[key] = value;
    } else if (key === 'bgColor') {
      if (toHex(value)) out.bgColor = toHex(value);
    } else if (typeof value === typeof DEFAULTS[key] && (typeof value !== 'number' || Number.isFinite(value))) out[key] = typeof value === 'number' ? inRange(key, value) : value;
  }
  return out;
}
/** Built-in defaults with your saved default look and preferences over them. */
function loadBase() {
  return { ...copy(DEFAULTS), ...cleanLook(readStore(STORE), [...LOOK, ...PREFS]) };
}
function savePrefs(settings) {
  writeStore(STORE, { ...readStore(STORE), ...Object.fromEntries(PREFS.map((k) => [k, settings[k]])) });
}
function saveDefaultLook(settings) {
  writeStore(STORE, { ...readStore(STORE), ...Object.fromEntries(LOOK.map((k) => [k, copy(settings[k])])) });
}
function loadModelLook(key, store = MODEL_STORE) {
  const entry = key ? readStore(store)[key] : null;
  return entry?.look && typeof entry.look === 'object' && !Array.isArray(entry.look) ? cleanLook(entry.look) : {};
}
function saveModelLook(key, look, store = MODEL_STORE) {
  if (!key) return;
  const all = readStore(store);
  if (Object.keys(look).length) all[key] = { look, at: Date.now() };
  else delete all[key];
  const keys = Object.keys(all);
  if (keys.length > MODEL_LIMIT) for (const old of keys.sort((a, b) => (all[a]?.at ?? 0) - (all[b]?.at ?? 0)).slice(0, keys.length - MODEL_LIMIT)) delete all[old];
  writeStore(store, all);
}
/**
 * Which model the viewer shows, for its saved look: the caller's own key when it gives one, else from
 * the first file's address (/api/view/lepoly/<asset>/<version> is the asset, whichever version).
 */
function modelKeyOf(sources, given) {
  if (typeof given === 'string' && given) return given;
  const url = sources[0]?.url;
  if (!url) return null;
  const path = String(url).split(/[?#]/)[0];
  const lepoly = path.match(/^\/api\/view\/lepoly\/([^/]+)/);
  if (lepoly) return `lepoly:${lepoly[1]}`;
  const sketchfab = path.match(/^\/api\/view\/sketchfab\/([^/]+)/);
  if (sketchfab) return `sketchfab:${sketchfab[1]}`;
  return path;
}

const TONE_MAPPINGS = {
  neutral: { label: 'Neutral', hint: 'Khronos PBR Neutral: true to the colours', value: THREE.NeutralToneMapping },
  agx: { label: 'AgX', hint: 'Soft highlights, film-like', value: THREE.AgXToneMapping },
  aces: { label: 'ACES Filmic', hint: 'Punchy contrast', value: THREE.ACESFilmicToneMapping },
  reinhard: { label: 'Reinhard', hint: 'Gentle, flattens bright parts', value: THREE.ReinhardToneMapping },
  cineon: { label: 'Filmic (Cineon)', hint: 'Hejl and Burgess-Dawson’s curve: Sketchfab’s Filmic', value: THREE.CineonToneMapping },
  linear: { label: 'Linear', hint: 'Exposure, then clipped', value: THREE.LinearToneMapping },
  none: { label: 'None', hint: 'No curve and no exposure, clipped', value: THREE.NoToneMapping },
};
const BACKGROUNDS = {
  neutral: 'Neutral',
  gradient: 'Gradient',
  environment: 'Environment',
  color: 'Solid colour',
  transparent: 'Transparent',
};
const MODES = [
  { value: 'lit', label: 'Lit', hint: 'Materials as authored (PBR)' },
  { value: 'clay', label: 'Clay', hint: 'Shape only, lit by the environment' },
  { value: 'matcap', label: 'Matcap', hint: 'Shape only, studio sphere' },
  { value: 'normals', label: 'Normals', hint: 'Surface direction as colour' },
  { value: 'uv', label: 'UV checker', hint: 'Stretching and seams' },
  { value: 'wireframe', label: 'Wireframe only', hint: 'Every edge' },
  { value: 'base', label: 'Base colour', hint: 'Channel', separator: true },
  { value: 'metalness', label: 'Metalness', hint: 'Channel' },
  { value: 'roughness', label: 'Roughness', hint: 'Channel' },
  { value: 'normalmap', label: 'Normal map', hint: 'Channel' },
  { value: 'ao', label: 'Ambient occlusion', hint: 'Channel' },
  { value: 'emissive', label: 'Emissive', hint: 'Channel' },
];
const VIEWS = [
  { value: 'front', label: 'Front', key: '1', dir: [0, 0, 1] },
  { value: 'back', label: 'Back', key: '2', dir: [0, 0, -1] },
  { value: 'left', label: 'Left', key: '3', dir: [-1, 0, 0] },
  { value: 'right', label: 'Right', key: '4', dir: [1, 0, 0] },
  { value: 'top', label: 'Top', key: '5', dir: [0, 1, 0.0001] },
  { value: 'bottom', label: 'Bottom', key: '6', dir: [0, -1, 0.0001] },
  { value: 'three-quarter', label: 'Three-quarter', key: '0', dir: [1, 0.55, 1.35] },
];
const TEXTURE_SLOTS = [
  ['map', 'Base colour'],
  ['normalMap', 'Normal'],
  ['roughnessMap', 'Roughness'],
  ['metalnessMap', 'Metalness'],
  ['aoMap', 'Occlusion'],
  ['emissiveMap', 'Emissive'],
  ['alphaMap', 'Alpha'],
  ['clearcoatMap', 'Clearcoat'],
  ['clearcoatNormalMap', 'Clearcoat normal'],
  ['clearcoatRoughnessMap', 'Clearcoat roughness'],
  ['sheenColorMap', 'Sheen colour'],
  ['sheenRoughnessMap', 'Sheen roughness'],
  ['transmissionMap', 'Transmission'],
  ['thicknessMap', 'Thickness'],
  ['specularIntensityMap', 'Specular'],
  ['specularColorMap', 'Specular colour'],
  ['iridescenceMap', 'Iridescence'],
  ['anisotropyMap', 'Anisotropy'],
];

// ---- environments: built here, no files ---------------------------------------------------------

function panel(scene, { size, at, look = [0, 0, 0], color = 0xffffff, power = 1, round = false }) {
  const geometry = round ? new THREE.CircleGeometry(size[0] / 2, 32) : new THREE.PlaneGeometry(...size);
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...at);
  mesh.lookAt(...look);
  scene.add(mesh);
  return mesh;
}
/** A sky dome: colours by height, from below the horizon to the zenith. */
function dome(scene, stops) {
  const geometry = new THREE.SphereGeometry(40, 48, 24);
  const colors = [];
  const position = geometry.attributes.position;
  const c = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i) / 40;
    let k = 0;
    while (k < stops.length - 2 && y > stops[k + 1][0]) k++;
    const [y0, c0, p0] = stops[k];
    const [y1, c1, p1] = stops[k + 1];
    const t = THREE.MathUtils.clamp((y - y0) / (y1 - y0), 0, 1);
    c.set(c0).multiplyScalar(p0).lerp(new THREE.Color(c1).multiplyScalar(p1), t);
    colors.push(c.r, c.g, c.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  scene.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
}
function shell(scene, color, power) {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(30, 18, 30), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.BackSide })));
}
// The hdri-* ones are photographs (CC0, from Poly Haven; see web/env/README.md), loaded when picked.
const ENVIRONMENTS = {
  room: { label: 'Neutral room', hint: 'Even, soft light', build: () => new RoomEnvironment() },
  'hdri-studio': { label: 'Photo studio', hint: 'HDRI, softboxes in a small studio', file: '/env/studio_small_09_1k.hdr' },
  'hdri-overcast': { label: 'Overcast sky', hint: 'HDRI, open sky on a grey day', file: '/env/kloofendal_overcast_puresky_1k.hdr' },
  'hdri-interior': { label: 'Warm interior', hint: 'HDRI, a sunlit room', file: '/env/lebombo_1k.hdr' },
  studio: {
    label: 'Studio softboxes',
    hint: 'Key, fill and rim',
    build() {
      const s = new THREE.Scene();
      shell(s, 0x8a8580, 0.22);
      panel(s, { size: [9, 6], at: [-7, 6, 6], power: 7 }); // key
      panel(s, { size: [6, 8], at: [9, 3, 2], power: 2.2 }); // fill
      panel(s, { size: [4, 10], at: [0, 4, -10], power: 5 }); // rim
      panel(s, { size: [10, 10], at: [0, 8.9, 0], look: [0, 0, 0], power: 1.6 }); // top
      return s;
    },
  },
  contrast: {
    label: 'Studio, high contrast',
    hint: 'Dark room, strip lights',
    build() {
      const s = new THREE.Scene();
      shell(s, 0x302e2c, 0.08);
      panel(s, { size: [2, 12], at: [-8, 4, 4], power: 14 });
      panel(s, { size: [2, 12], at: [8, 4, -4], power: 9 });
      panel(s, { size: [8, 1.5], at: [0, 8.5, 2], look: [0, 0, 0], power: 4 });
      return s;
    },
  },
  outdoor: {
    label: 'Outdoor, sunny',
    hint: 'Blue sky and a hard sun',
    build() {
      const s = new THREE.Scene();
      dome(s, [[-1, 0x4a4239, 0.5], [-0.02, 0x8c8172, 0.8], [0.02, 0xd8e2ec, 1.4], [0.35, 0x8fb4e0, 1.1], [1, 0x3f6fb8, 0.9]]);
      panel(s, { size: [3, 3], at: [18, 26, 12], power: 90, color: 0xfff2dc, round: true });
      return s;
    },
  },
  overcast: {
    label: 'Overcast',
    hint: 'Soft light from everywhere',
    build() {
      const s = new THREE.Scene();
      dome(s, [[-1, 0x3b3936, 0.45], [0, 0xbfc3c6, 1.1], [1, 0xf2f3f4, 1.7]]);
      return s;
    },
  },
  sunset: {
    label: 'Sunset',
    hint: 'Warm, low sun',
    build() {
      const s = new THREE.Scene();
      dome(s, [[-1, 0x241c18, 0.35], [-0.02, 0x5a3a2a, 0.6], [0.03, 0xffa060, 1.8], [0.25, 0xd07a70, 0.9], [1, 0x2c3466, 0.6]]);
      panel(s, { size: [3.5, 3.5], at: [-34, 3, 14], power: 50, color: 0xffb070, round: true });
      return s;
    },
  },
};

// ---- generated textures -----------------------------------------------------------------------------

function canvasTexture(size, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
const makeMatcap = () =>
  canvasTexture(256, (x, s) => {
    const g = x.createRadialGradient(s * 0.38, s * 0.32, s * 0.02, s * 0.5, s * 0.5, s * 0.52);
    g.addColorStop(0, '#fbf8f4');
    g.addColorStop(0.35, '#c9c2b9');
    g.addColorStop(0.8, '#6d6760');
    g.addColorStop(1, '#2c2926');
    x.fillStyle = g;
    x.fillRect(0, 0, s, s);
  });
const makeChecker = () => {
  const texture = canvasTexture(1024, (x, s) => {
    const n = 8;
    const cell = s / n;
    x.font = `600 ${cell * 0.28}px ui-sans-serif, system-ui, sans-serif`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const hue = (i * 360) / n;
        const light = (i + j) % 2 ? 78 : 58;
        x.fillStyle = `hsl(${hue} 55% ${light}%)`;
        x.fillRect(i * cell, j * cell, cell, cell);
        x.fillStyle = (i + j) % 2 ? 'rgb(0 0 0 / 0.55)' : 'rgb(255 255 255 / 0.85)';
        x.fillText(`${String.fromCharCode(65 + i)}${n - j}`, i * cell + cell / 2, j * cell + cell / 2);
      }
    }
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
};

// Channel views show a texture's raw values, as Sketchfab's inspector does: what is stored, not lit.
const TO_LINEAR = `
vec3 vwToLinear( vec3 c ) {
  return mix( c * 0.0773993808, pow( c * 0.9478672986 + 0.0521327014, vec3( 2.4 ) ), vec3( greaterThan( c, vec3( 0.04045 ) ) ) );
}
`;
function channelMaterial(texture, swizzle, factor, source, { srgb = false } = {}) {
  const material = new THREE.MeshBasicMaterial({ map: texture ?? null, side: source.side, toneMapped: false });
  const value = new THREE.Vector3(...factor);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.vwFactor = { value };
    shader.fragmentShader = `uniform vec3 vwFactor;\n${TO_LINEAR}\n${shader.fragmentShader}`.replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
        vec4 vwTexel = texture2D( map, vMapUv );
        diffuseColor.rgb = vec3( vwTexel.${swizzle} );
      #else
        diffuseColor.rgb = vec3( 1.0 );
      #endif
      diffuseColor.rgb = clamp( diffuseColor.rgb * vwFactor, 0.0, 1.0 );
      ${srgb ? '' : 'diffuseColor.rgb = vwToLinear( diffuseColor.rgb );'}`,
    );
  };
  material.customProgramCacheKey = () => `vw-${swizzle}-${srgb}`;
  return material;
}

// ---- contact shadow (after three.js's webgl_shadow_contact) ---------------------------------------

class ContactShadow {
  constructor() {
    this.target = new THREE.WebGLRenderTarget(512, 512);
    this.target.texture.generateMipmaps = false;
    this.blurTarget = new THREE.WebGLRenderTarget(512, 512);
    this.blurTarget.texture.generateMipmaps = false;
    this.group = new THREE.Group();
    this.geometry = new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2);
    this.material = new THREE.MeshBasicMaterial({ map: this.target.texture, transparent: true, depthWrite: false, opacity: 0.55 });
    this.plane = new THREE.Mesh(this.geometry, this.material);
    this.plane.renderOrder = 1;
    this.plane.scale.y = -1;
    this.blurPlane = new THREE.Mesh(this.geometry);
    this.blurPlane.visible = false;
    this.blur = 2.2;
    this.group.add(this.plane, this.blurPlane);
    this.camera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0, 1);
    this.camera.rotation.x = Math.PI / 2;
    this.group.add(this.camera);
    this.depth = new THREE.MeshDepthMaterial({ depthTest: false, depthWrite: false });
    this.depth.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );', 'gl_FragColor = vec4( vec3( 0.0 ), ( 1.0 - fragCoordZ ) * 1.15 );');
    };
    this.hBlur = new THREE.ShaderMaterial({ ...HorizontalBlurShader, uniforms: THREE.UniformsUtils.clone(HorizontalBlurShader.uniforms), depthTest: false });
    this.vBlur = new THREE.ShaderMaterial({ ...VerticalBlurShader, uniforms: THREE.UniformsUtils.clone(VerticalBlurShader.uniforms), depthTest: false });
  }

  fit(box) {
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z, size.y * 0.5) * 1.9 + 1e-6;
    this.group.position.set((box.min.x + box.max.x) / 2, box.min.y + size.y * 0.0005, (box.min.z + box.max.z) / 2);
    this.plane.scale.set(span, -1, span);
    this.blurPlane.scale.set(span, 1, span);
    Object.assign(this.camera, { left: -span / 2, right: span / 2, top: span / 2, bottom: -span / 2, near: 0, far: Math.max(size.y, 1e-4) * 1.05 });
    this.camera.updateProjectionMatrix();
  }

  /** Softness 0…1 → the blur's reach: 0.5 is the shadow as it always was. */
  static blurFor(softness) {
    return 2.2 * 4 ** ((Number.isFinite(softness) ? softness : 0.5) * 2 - 1);
  }

  render(renderer, scene) {
    const background = scene.background;
    scene.background = null;
    this.plane.visible = false;
    scene.overrideMaterial = this.depth;
    const clearColor = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    const scissor = renderer.getScissorTest();
    renderer.setScissorTest(false);
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, this.camera);
    scene.overrideMaterial = null;
    this.blurPass(renderer, this.blur);
    this.blurPass(renderer, this.blur * 0.4);
    renderer.setRenderTarget(null);
    renderer.setClearColor(clearColor, clearAlpha);
    renderer.setScissorTest(scissor);
    scene.background = background;
    this.plane.visible = true;
  }

  blurPass(renderer, amount) {
    this.blurPlane.visible = true;
    this.blurPlane.material = this.hBlur;
    this.hBlur.uniforms.tDiffuse.value = this.target.texture;
    this.hBlur.uniforms.h.value = amount / 256;
    renderer.setRenderTarget(this.blurTarget);
    renderer.render(this.blurPlane, this.camera);
    this.blurPlane.material = this.vBlur;
    this.vBlur.uniforms.tDiffuse.value = this.blurTarget.texture;
    this.vBlur.uniforms.v.value = amount / 256;
    renderer.setRenderTarget(this.target);
    renderer.render(this.blurPlane, this.camera);
    this.blurPlane.visible = false;
  }

  dispose() {
    this.target.dispose();
    this.blurTarget.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.depth.dispose();
    this.hBlur.dispose();
    this.vBlur.dispose();
  }
}

// ---- post-processing: Sketchfab-style effects ------------------------------------------------------
//
// With every effect off the viewer draws straight to the canvas, as it always has (the fast path, with
// the graphics card's own edge smoothing). With any on, it draws through three's EffectComposer, into
// half-float targets so the light stays linear and unclipped until the end:
//
//   the views (one model, or two compared) → ambient occlusion (GTAO) → reflections (SSR)
//     → depth of field → bloom
//     → OutputPass: tone mapping and sRGB, once
//     → the finish: sharpen, colour (saturation, contrast, brightness, colour balance), the background,
//       chromatic aberration, vignette, grain
//     → SMAA edge smoothing
//
// Reflections and depth of field read the scene's depth: then the views draw into a target with a depth
// texture of its own (see ViewsPass). Each pass is made only when a pane needs it, and freed with it.
//
// Colour is graded after tone mapping, on display values, as Sketchfab does; edge smoothing runs last,
// on the final image, where SMAA expects it.
//
// Why SMAA and not TAA: TAA builds a smooth image over many frames from a jittered camera, so it needs
// the camera to hold still and the viewer to keep drawing after every change; this viewer only draws
// when something changes, and while orbiting TAA smears or flickers back to jagged. SMAA is one pass,
// gives the same result moving or still, and screenshots need no warm-up frames.
//
// The scene is drawn with a clear, transparent background and the stage colour goes in under it at the
// finish, so tone mapping and grading never shift the colour you picked, exactly as on the fast path.

// The finish (sharpen, colour, colour balance, chromatic aberration, vignette, grain), depth of field and
// reflections are in web/viewer-effects.js.

/**
 * The composer's first pass: the viewer's own drawing (one model or two), into the composer's buffer.
 * With `depth` (a DepthTarget, when depth of field or reflections are on) it draws into that target,
 * whose depth texture the later passes read, and copies the colour into the composer's buffer.
 */
class ViewsPass extends Pass {
  constructor(viewer, depth = null) {
    super();
    this.viewer = viewer;
    this.depth = depth;
    this.needsSwap = false;
  }

  setSize(width, height) {
    this.depth?.setSize(width, height);
  }

  render(renderer, writeBuffer, readBuffer) {
    const viewer = this.viewer;
    if (!this.depth) return viewer.drawView(viewer.composedView, viewer.frameWidth, viewer.frameHeight, readBuffer);
    viewer.drawView(viewer.composedView, viewer.frameWidth, viewer.frameHeight, this.depth.target);
    this.depth.copyTo(renderer, readBuffer);
  }

  dispose() {
    this.depth?.dispose();
  }
}

/**
 * GTAO that leaves the ground shadow out of its depth (it's a see-through plane, and would darken the
 * floor around the model), and can run at a lower resolution for heavy models.
 */
class ViewerGTAO extends GTAOPass {
  constructor(scene, camera, { scale = 1, hidden = () => [] } = {}) {
    super(scene, camera, 1, 1);
    this.scale = scale;
    this.hidden = hidden;
  }

  setSize(width, height) {
    super.setSize(Math.max(1, Math.round(width * (this.scale ?? 1))), Math.max(1, Math.round(height * (this.scale ?? 1))));
  }

  _overrideVisibility() {
    super._overrideVisibility();
    for (const object of this.hidden()) {
      if (!object.visible) continue;
      object.visible = false;
      this._visibilityCache.push(object);
    }
  }

  // three's GTAOPass.dispose frees neither of these two (each effect toggle would leak a program's worth).
  dispose() {
    super.dispose();
    this.gtaoMaterial?.dispose();
    this.blendMaterial?.dispose();
  }
}

// ---- reading a model ------------------------------------------------------------------------------

async function fetchModel(url, { signal, onProgress }) {
  let res;
  try {
    res = await fetch(url, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ViewError('OFFLINE', 'The app in your terminal is not answering. Is it still running?');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ViewError(data?.error?.code ?? `HTTP_${res.status}`, data?.error?.message ?? `The app answered ${res.status}.`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
  // Unpacked on the way through, a file has no length; the zip's own record of its size still lets
  // the bar fill. It is only used for progress, never to size the buffer.
  const expected = total || Number(res.headers.get('x-view-expected-bytes')) || 0;
  const reader = res.body.getReader();
  let received = 0;
  let buffer = total ? new Uint8Array(total) : null;
  const chunks = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (buffer && received + value.length <= total) buffer.set(value, received);
    else chunks.push(value);
    received += value.length;
    onProgress(received, expected);
  }
  if (!buffer || received !== total) {
    const all = new Uint8Array(received);
    let at = 0;
    if (buffer) {
      all.set(buffer.subarray(0, Math.min(received, total)));
      at = Math.min(received, total);
    }
    for (const chunk of chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    buffer = all;
  }
  return {
    buffer: buffer.buffer,
    bytes: received,
    origin: res.headers.get('x-view-origin'),
    file: res.headers.get('x-view-file'),
    packedBytes: Number(res.headers.get('x-view-packed-bytes')) || null,
  };
}

/** Counts, sizes and names: everything the Info panel shows. */
function analyze(gltf, fetched) {
  const json = gltf.parser.json ?? {};
  const scene = gltf.scene;
  const stats = { triangles: 0, vertices: 0, meshes: 0, lines: 0, points: 0, instanced: 0, skinned: 0, morphs: 0, nodes: 0 };
  const materials = new Map();
  const textures = new Map();
  scene.traverse((o) => {
    stats.nodes++;
    if (!o.isMesh && !o.isLine && !o.isPoints) return;
    const g = o.geometry;
    const position = g.attributes.position;
    if (!position) return;
    const instances = o.isInstancedMesh ? o.count : 1;
    if (o.isMesh) {
      stats.meshes++;
      const indices = g.index ? g.index.count : position.count;
      const drawn = Math.min(indices, g.drawRange.count);
      stats.triangles += Math.floor(drawn / 3) * instances;
      if (o.isInstancedMesh) stats.instanced++;
      if (o.isSkinnedMesh) stats.skinned++;
      if (g.morphAttributes.position?.length) stats.morphs++;
    } else if (o.isLine) stats.lines++;
    else stats.points++;
    stats.vertices += position.count * instances;
    for (const material of [].concat(o.material)) {
      const entry = materials.get(material) ?? { material, meshes: [] };
      entry.meshes.push(o);
      materials.set(material, entry);
      for (const [slot, label] of TEXTURE_SLOTS) {
        const texture = material[slot];
        if (!texture?.isTexture) continue;
        const known = textures.get(texture) ?? { texture, slots: new Set() };
        known.slots.add(label);
        textures.set(texture, known);
      }
    }
  });
  let gpuBytes = 0;
  const list = [...textures.values()].map(({ texture, slots }) => {
    const image = texture.image ?? texture.source?.data ?? {};
    const width = image.width ?? image.naturalWidth ?? 0;
    const height = image.height ?? image.naturalHeight ?? 0;
    const index = gltf.parser.associations.get(texture)?.textures;
    const def = index != null ? json.textures?.[index] : null;
    const sourceIndex = def?.extensions?.KHR_texture_basisu?.source ?? def?.extensions?.EXT_texture_webp?.source ?? def?.extensions?.EXT_texture_avif?.source ?? def?.source;
    const img = sourceIndex != null ? json.images?.[sourceIndex] : null;
    const fromUri = img?.uri?.match(/^data:([^;,]+)/)?.[1] ?? img?.uri?.match(/\.(\w+)(?:\?|$)/)?.[1];
    const mime = img?.mimeType ?? fromUri ?? (texture.isCompressedTexture ? 'image/ktx2' : '');
    const format = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/avif': 'AVIF', 'image/ktx2': 'KTX2', png: 'PNG', jpg: 'JPEG', jpeg: 'JPEG', webp: 'WebP', ktx2: 'KTX2' }[mime] ?? (mime || '—');
    const byteLength = img?.bufferView != null ? json.bufferViews?.[img.bufferView]?.byteLength : img?.uri?.startsWith('data:') ? Math.round((img.uri.length - img.uri.indexOf(',') - 1) * 0.75) : null;
    const gpu = width * height * (texture.isCompressedTexture ? 1 : 4) * (4 / 3);
    gpuBytes += gpu;
    return { name: texture.name || img?.name || (index != null ? `Texture ${index}` : 'Texture'), slots: [...slots], width, height, format, byteLength, gpu };
  });
  list.sort((a, b) => b.width * b.height - a.width * a.height);
  const box = new THREE.Box3().setFromObject(scene, true);
  return {
    stats,
    materials: [...materials.values()],
    textures: list,
    gpuBytes,
    animations: gltf.animations.map((clip) => ({ name: clip.name || 'Untitled', duration: clip.duration })),
    box,
    size: box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3()),
    generator: json.asset?.generator ?? null,
    version: json.asset?.version ?? null,
    extensionsUsed: json.extensionsUsed ?? [],
    extensionsRequired: json.extensionsRequired ?? [],
    fileBytes: fetched.bytes,
    packedBytes: fetched.packedBytes,
    container: fetched.isGlb ? 'GLB' : 'glTF',
  };
}

function disposeMaterial(material, seen) {
  if (!material || seen.has(material)) return;
  seen.add(material);
  for (const value of Object.values(material)) if (value?.isTexture && !seen.has(value)) (seen.add(value), value.dispose());
  material.dispose();
}
function disposeTree(root, seen = new Set()) {
  root?.traverse((o) => {
    if (o.geometry && !seen.has(o.geometry)) (seen.add(o.geometry), o.geometry.dispose());
    for (const material of [].concat(o.material ?? [])) disposeMaterial(material, seen);
    if (o.isSkinnedMesh) o.skeleton?.boneTexture?.dispose();
  });
}

// ---- one model in its own scene -------------------------------------------------------------------

class Slot {
  constructor(viewer, side) {
    this.viewer = viewer;
    this.side = side; // 'a' · 'b'
    this.scene = new THREE.Scene();
    this.helpers = new THREE.Scene();
    this.shadow = new ContactShadow();
    this.scene.add(this.shadow.group);
    // The model hangs from a pivot, which the look's orientation turns (the file's nodes stay as they are).
    this.pivot = new THREE.Group();
    this.pivot.name = 'vw-pivot';
    this.scene.add(this.pivot);
    this.shading = new SlotShading(THREE, viewer.matcaps); // shadeless, matcap, vertex colours, points, wireframe
    this.baked = null; // the orientation the file already carries (a Sketchfab download's)
    // Up to three directional lights over the environment; they cast no shadows (the ground shadow does).
    this.lights = DEFAULT_LIGHTS.map(() => {
      const light = new THREE.DirectionalLight(0xffffff, 0);
      light.visible = false;
      this.scene.add(light);
      return light;
    });
    this.source = null;
    this.model = null;
    this.gltf = null;
    this.info = null;
    this.mixer = null;
    this.action = null;
    this.pristine = new Map(); // mesh → the file's own material(s)
    this.originals = new Map(); // mesh → what Lit mode shows: the file's, or copies with material changes
    this.mats = viewer.materialsCtl.forSlot(this); // those copies (web/viewer-materials.js)
    this.modeMaterials = new Map(); // material → { mode → material }
    this.highlighted = new Set();
    this.measures = [];
    this.labels = [];
    this.shadowDirty = true;
    this.controller = null;
    this.state = 'empty'; // empty · loading · ready · error · stopped
    this.status = h('div', { class: 'vw-status', hidden: true, role: 'status' });
    this.caption = h('div', { class: `vw-caption vw-caption-${side}`, hidden: true });
    // A pane's own scene (a Sketchfab model's settings): { read, active, label, key, overrides }.
    // overrides are your changes over it, kept per file under key (see Viewer.setLook).
    this.paneScene = null;
    this.look = null; // the settings this pane is drawn with
    this.clear = [new THREE.Color(0), 0];
    this.note = h('div', { class: 'vw-note', hidden: true, role: 'status' });
    this.badge = h('div', { class: 'vw-badge', hidden: true });
  }

  /** A small note over this pane, with a button to put it away. */
  showNote(text) {
    this.note.hidden = false;
    this.note.replaceChildren(h('span', { text }), h('button', { type: 'button', class: 'vw-note-x', 'aria-label': 'Dismiss', title: 'Dismiss', onclick: () => (this.note.hidden = true) }, icon('close', 14)));
  }

  async load(source) {
    this.unload();
    this.source = source;
    this.state = 'loading';
    // The file's own scene, if it has one, comes alongside the model and never holds it up.
    if (source.scene) this.viewer.loadPaneScene(this, source);
    const controller = (this.controller = new AbortController());
    const shownAt = { t: 0 };
    const progress = { received: 0, total: 0, phase: 'download' };
    const paint = () => this.paintLoading(progress);
    const reveal = setTimeout(() => {
      shownAt.t = performance.now();
      this.status.hidden = false;
      paint();
    }, PENDING_AFTER);
    this.paintCaption();
    try {
      const fetched = await fetchModel(source.url, {
        signal: controller.signal,
        onProgress: (received, total) => {
          Object.assign(progress, { received, total });
          if (shownAt.t) paint();
        },
      });
      progress.phase = 'parse';
      if (shownAt.t) paint();
      const head = new Uint8Array(fetched.buffer, 0, Math.min(4, fetched.buffer.byteLength));
      fetched.isGlb = String.fromCharCode(...head) === 'glTF';
      let gltf;
      try {
        gltf = await this.viewer.loader.parseAsync(fetched.isGlb ? fetched.buffer : new TextDecoder().decode(fetched.buffer), '');
      } catch (error) {
        const message = String(error?.message ?? error);
        if (/Failed to (load|fetch)|404/.test(message)) throw new ViewError('EXTERNAL_FILES', 'This glTF points to files beside it, which the viewer can’t reach. Export it as a GLB to view it here.');
        throw new ViewError('UNREADABLE', `The file isn’t a model the viewer can read: ${message}`);
      }
      if (controller.signal.aborted) return disposeTree(gltf.scene);
      this.gltf = gltf;
      this.model = gltf.scene;
      this.info = analyze(gltf, fetched);
      this.origin = fetched;
      this.model.traverse((o) => {
        if (o.geometry?.attributes?.color) this.info.vertexColors = true;
        if (!o.isMesh) return;
        this.pristine.set(o, o.material);
        this.originals.set(o, o.material);
      });
      this.info.fileBox = this.info.box.clone();
      this.info.fileSize = this.info.size.clone();
      this.baked = fileOrientation(THREE, gltf);
      this.pivot.add(this.model);
      if (gltf.animations.length) {
        this.mixer = new THREE.AnimationMixer(this.model);
      }
      this.shadow.fit(this.info.box);
      if (shownAt.t) await new Promise((r) => setTimeout(r, Math.max(0, PENDING_HOLD - (performance.now() - shownAt.t))));
      if (controller.signal.aborted) return;
      this.state = 'ready';
      this.status.hidden = true;
      this.paintCaption();
      this.viewer.onSlotReady(this);
    } catch (error) {
      if (controller.signal.aborted) return;
      this.state = 'error';
      if (shownAt.t) await new Promise((r) => setTimeout(r, Math.max(0, PENDING_HOLD - (performance.now() - shownAt.t))));
      this.paintError(error);
      this.viewer.onSlotChanged(this);
    } finally {
      clearTimeout(reveal);
    }
  }

  cancel() {
    if (this.state !== 'loading') return;
    this.controller?.abort();
    this.state = 'stopped';
    this.status.hidden = false;
    this.status.replaceChildren(
      h('p', { class: 'vw-status-title', text: `Stopped loading ${this.source.label}.` }),
      h('div', { class: 'vw-status-actions' }, h('button', { type: 'button', class: 'btn', text: 'Load again', onclick: () => this.load(this.source) })),
    );
    this.viewer.onSlotChanged(this);
  }

  /**
   * The loading card is built once per phase and then only updated, so the bar keeps its place (and a
   * bar of unknown length keeps sliding) instead of starting over with every chunk that arrives.
   */
  paintLoading({ received, total, phase }) {
    const name = this.source.label;
    const known = Boolean(total) && phase !== 'parse';
    const key = `${phase}:${known}`;
    if (this.loadingCard?.key !== key || !this.status.contains(this.loadingCard.bar)) {
      const title = h('p', { class: 'vw-status-title', text: phase === 'parse' ? `Reading ${name}…` : `Loading ${name}` });
      const meta = h('p', { class: 'vw-status-meta num' });
      const bar = h('div', { class: `vw-bar${known ? '' : ' is-working'}`, role: 'progressbar', 'aria-label': `Loading ${name}` }, h('i'));
      const actions = phase === 'parse' ? [] : [h('div', { class: 'vw-status-actions' }, h('button', { type: 'button', class: 'btn btn-text', text: 'Cancel', onclick: () => this.cancel() }))];
      this.status.replaceChildren(title, meta, bar, ...actions);
      this.loadingCard = { key, meta, bar };
    }
    const { meta, bar } = this.loadingCard;
    if (phase === 'parse') meta.textContent = `${bytes(received)} · decoding meshes and textures`;
    else meta.textContent = total ? `${bytes(Math.min(received, total))} of ${bytes(total)}` : received ? `${bytes(received)} received` : 'Waiting for the file…';
    if (known) {
      const share = Math.min(1, received / total);
      bar.firstChild.style.transform = `scaleX(${share})`;
      bar.setAttribute('aria-valuenow', String(Math.round(share * 100)));
    }
  }

  paintError(error) {
    this.status.hidden = false;
    this.status.classList.add('is-error');
    this.status.setAttribute('role', 'alert');
    this.status.replaceChildren(
      ...[
        h('p', { class: 'vw-status-title', text: `Couldn’t open ${this.source.label}` }),
        h('p', { class: 'vw-status-meta', text: error.message || String(error) }),
        error.code && h('p', { class: 'vw-status-code mono', text: error.code }),
        h('div', { class: 'vw-status-actions' }, h('button', { type: 'button', class: 'btn', text: 'Try again', onclick: () => this.load(this.source) })),
      ].filter(Boolean),
    );
  }

  paintCaption() {
    if (!this.source) return (this.caption.hidden = true);
    const size = this.info ? bytes(this.info.fileBytes) : '';
    const tris = this.info ? `${compact(this.info.stats.triangles)} triangles` : '';
    this.caption.replaceChildren(h('b', { text: this.source.label }), h('span', { class: 'num', text: [size, tris].filter(Boolean).join(' · ') }));
  }

  /** Where the file came from, in words. */
  originText() {
    const o = this.origin;
    if (!o) return this.source?.detail ?? '';
    if (o.origin === 'local') return 'From the copy on this computer';
    if (o.origin === 'sketchfab') return 'Downloaded from Sketchfab; a copy is kept in the export folder for next time';
    if (o.origin === 'lepoly') return o.file === 'original' ? `The version’s original file, from lepoly${o.packedBytes ? ` (${bytes(o.packedBytes)} packed)` : ''}` : 'lepoly’s GLB of this version';
    return this.source?.detail ?? '';
  }

  // Render modes ------------------------------------------------------------------------------

  modeMaterial(source, mode) {
    let byMode = this.modeMaterials.get(source);
    if (!byMode) this.modeMaterials.set(source, (byMode = new Map()));
    if (byMode.has(mode)) return byMode.get(mode);
    const shared = this.viewer.shared;
    const side = source.side ?? THREE.FrontSide;
    const normal = source.normalMap ? { normalMap: source.normalMap, normalScale: source.normalScale, normalMapType: source.normalMapType } : {};
    let made;
    switch (mode) {
      case 'clay':
        made = new THREE.MeshStandardMaterial({ color: 0xc9c1b6, roughness: 0.72, metalness: 0, side, ...normal });
        break;
      case 'matcap':
        made = new THREE.MeshMatcapMaterial({ matcap: shared.matcap, side, ...normal });
        break;
      case 'normals':
        made = new THREE.MeshNormalMaterial({ side, ...normal });
        break;
      case 'uv':
        made = new THREE.MeshBasicMaterial({ map: shared.checker, side });
        break;
      case 'wireframe':
        made = shared.wireOnly;
        break;
      case 'base':
        made = new THREE.MeshBasicMaterial({ map: source.map ?? null, color: source.color ?? 0xffffff, vertexColors: source.vertexColors, side, alphaTest: source.alphaTest, transparent: source.transparent, opacity: source.opacity, toneMapped: false });
        break;
      case 'metalness':
        made = channelMaterial(source.metalnessMap, 'bbb', [source.metalness ?? 0, source.metalness ?? 0, source.metalness ?? 0], source);
        break;
      case 'roughness':
        made = channelMaterial(source.roughnessMap, 'ggg', [source.roughness ?? 1, source.roughness ?? 1, source.roughness ?? 1], source);
        break;
      case 'ao':
        made = channelMaterial(source.aoMap, 'rrr', [1, 1, 1], source);
        break;
      case 'normalmap':
        made = channelMaterial(source.normalMap, 'rgb', source.normalMap ? [1, 1, 1] : [0.5, 0.5, 1], source);
        break;
      case 'emissive': {
        const e = (source.emissive ?? new THREE.Color(0)).clone().multiplyScalar(source.emissiveIntensity ?? 1);
        made = channelMaterial(source.emissiveMap, 'rgb', [e.r, e.g, e.b], source, { srgb: true });
        break;
      }
      default:
        made = source;
    }
    byMode.set(mode, made);
    return made;
  }

  applyMode(mode) {
    this.mode = mode;
    const look = this.look ?? this.viewer.settings;
    for (const [mesh, lit] of this.originals) {
      const original = this.pristine.get(mesh);
      if (mode === 'lit') mesh.material = Array.isArray(lit) ? lit.map((m) => this.shading.material(m, look)) : this.shading.material(lit, look);
      else mesh.material = Array.isArray(original) ? original.map((m) => this.modeMaterial(m, mode)) : this.modeMaterial(original, mode);
    }
  }

  /** The look's shading (lit, shadeless, matcap; vertex colours; point size), when it changed. */
  applyShading(look) {
    const sig = `${look.shading}|${look.matcap}|${look.vertexColors}|${look.pointSize}`;
    if (sig === this.shadingSig || !this.model) return;
    this.shadingSig = sig;
    this.applyMode(this.mode ?? 'lit');
    this.shading.applyPoints(this.model, look);
  }

  /**
   * Turns the model to the look's orientation, less what the file already carries; its bounds, ground
   * shadow and helpers follow. Returns whether it turned (the viewer then frames it again).
   */
  applyOrientation(look) {
    if (!this.model) return false;
    const turn = pivotOrientation(look.orientation, this.baked ?? undefined);
    if (this.shading.turn && turn.every((v, i) => Math.abs(v - this.shading.turn[i]) < 1e-9)) return false;
    const first = !this.shading.turn;
    this.shading.turn = turn;
    const box = orientPivot(THREE, this.pivot, this.info.fileBox, turn, { precise: this.info.stats.vertices < 1.5e6 });
    this.info.box = box;
    this.info.size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
    this.shadow.fit(box);
    this.shadowDirty = true;
    this.buildHelpers(this.viewer.settings, this.viewer.theme);
    return !(first && turn.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-9));
  }

  /**
   * Material changes, by material name, in layers (a saved scene's, Sketchfab's, yours: see
   * web/viewer-materials.js). Each changed material is a copy, so the file's own materials (and any
   * other model or view sharing them) stay as they were. Returns how many materials changed.
   */
  tweakMaterials(layers) {
    const changed = this.mats.apply(layers ?? []);
    this.shading.clearVariants(); // made again from the new materials
    this.applyMode(this.mode ?? 'lit');
    this.shadowDirty = true;
    return changed;
  }

  // Helpers -----------------------------------------------------------------------------------------

  buildHelpers(settings, theme) {
    for (const child of [...this.helpers.children]) {
      if (child.userData.measure) continue;
      this.helpers.remove(child);
      child.traverse((o) => (o.geometry?.dispose(), o.material?.dispose?.()));
    }
    this.labels = this.labels.filter((label) => label.measure);
    if (!this.info || this.info.box.isEmpty()) return;
    const { box, size } = this.info;
    const span = Math.max(size.x, size.z) * 3 || 1;
    if (settings.grid) {
      const cell = niceStep(span / 24);
      const divisions = Math.max(2, Math.ceil(span / cell / 2) * 2);
      const grid = new THREE.GridHelper(cell * divisions, divisions, theme.gridStrong, theme.grid);
      grid.material.transparent = true;
      grid.material.opacity = 0.7;
      grid.material.depthWrite = false;
      grid.position.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2);
      grid.userData.cell = cell;
      this.helpers.add(grid);
      this.gridCell = cell;
    } else this.gridCell = null;
    if (settings.axes) {
      const axes = new THREE.AxesHelper(Math.max(size.x, size.y, size.z) * 0.75 || 1);
      axes.material.depthTest = false;
      axes.renderOrder = 2;
      this.helpers.add(axes);
    }
    if (settings.bounds || settings.dimensions) {
      const helper = new THREE.Box3Helper(box, theme.lines);
      helper.material.transparent = true;
      helper.material.opacity = 0.8;
      this.helpers.add(helper);
    }
    if (settings.dimensions) {
      const { min, max } = box;
      const cx = (min.x + max.x) / 2;
      const cy = (min.y + max.y) / 2;
      const cz = (min.z + max.z) / 2;
      this.labels.push(
        { at: new THREE.Vector3(cx, min.y, max.z), text: `W ${length(size.x)}`, kind: 'dim' },
        { at: new THREE.Vector3(max.x, cy, max.z), text: `H ${length(size.y)}`, kind: 'dim' },
        { at: new THREE.Vector3(max.x, min.y, cz), text: `D ${length(size.z)}`, kind: 'dim' },
      );
    }
  }

  // Measuring ---------------------------------------------------------------------------------------

  addMeasurePoint(point, theme) {
    const last = this.measures.at(-1);
    const marker = new THREE.Sprite(this.viewer.shared.dot);
    marker.scale.setScalar(0.014);
    marker.position.copy(point);
    marker.renderOrder = 5;
    marker.userData.measure = true;
    this.helpers.add(marker);
    if (last && !last.b) {
      last.b = point.clone();
      last.markers.push(marker);
      const geometry = new THREE.BufferGeometry().setFromPoints([last.a, last.b]);
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: theme.measure, depthTest: false, transparent: true }));
      line.renderOrder = 4;
      line.userData.measure = true;
      this.helpers.add(line);
      last.line = line;
      const distance = last.a.distanceTo(last.b);
      last.distance = distance;
      this.labels.push({ at: last.a.clone().lerp(last.b, 0.5), text: length(distance), kind: 'measure', measure: true });
      return distance;
    }
    this.measures.push({ a: point.clone(), b: null, markers: [marker], line: null });
    return null;
  }

  clearMeasures() {
    for (const m of this.measures) {
      for (const marker of m.markers) this.helpers.remove(marker);
      if (m.line) {
        this.helpers.remove(m.line);
        m.line.geometry.dispose();
        m.line.material.dispose();
      }
    }
    this.measures = [];
    this.labels = this.labels.filter((label) => !label.measure);
  }

  // Highlight -------------------------------------------------------------------------------------

  highlight(meshes) {
    for (const mesh of this.highlighted) mesh.layers.disable(1);
    this.highlighted = new Set(meshes);
    for (const mesh of this.highlighted) mesh.layers.enable(1);
  }

  // Animation ---------------------------------------------------------------------------------------

  playClip(name, { play = true } = {}) {
    if (!this.mixer) return null;
    const clip = this.gltf.animations.find((c) => (c.name || 'Untitled') === name) ?? this.gltf.animations[0];
    this.mixer.stopAllAction();
    this.action = this.mixer.clipAction(clip);
    this.action.reset();
    this.action.play();
    this.action.paused = !play;
    this.mixer.update(0);
    this.shadowDirty = true;
    return this.action;
  }

  unload() {
    this.controller?.abort();
    this.controller = null;
    this.sceneController?.abort();
    this.sceneController = null;
    this.paneScene = null;
    // "Sketchfab-like" off goes back to the look before it was on: for this pane's file, not the next one.
    this.viewer.presetBefore?.delete(this);
    this.note.hidden = true;
    this.badge.hidden = true;
    this.clearMeasures();
    this.highlight([]);
    this.viewer.materialsCtl?.forgetSlot(this);
    if (this.model) {
      // The shading's copies go first, and the meshes back to the file's materials, so freeing the
      // file's never reaches the shared matcaps.
      this.shading.dispose();
      for (const [mesh, original] of this.pristine) mesh.material = original;
      this.pivot.remove(this.model);
      this.pivot.matrix.identity();
      this.pivot.updateMatrixWorld(true);
      this.shadingSig = null;
      this.baked = null;
      this.mixer?.stopAllAction();
      if (this.mixer) this.mixer.uncacheRoot(this.model);
      const seen = new Set([this.viewer.shared.wireOnly]);
      for (const byMode of this.modeMaterials.values()) for (const m of byMode.values()) disposeMaterial(m, seen);
      // Generated textures are shared: keep them.
      seen.add(this.viewer.shared.matcap).add(this.viewer.shared.checker);
      for (const original of this.pristine.values()) for (const m of [].concat(original)) disposeMaterial(m, seen);
      disposeTree(this.model, seen);
    }
    this.mats.dispose(); // the copies (their textures are the file's, freed above, or its own)
    this.modeMaterials.clear();
    this.pristine.clear();
    this.originals.clear();
    this.model = this.gltf = this.info = this.mixer = this.action = this.origin = null;
    this.state = 'empty';
    this.source = null;
    this.status.hidden = true;
    this.status.classList.remove('is-error');
    this.status.setAttribute('role', 'status');
    this.caption.hidden = true;
    this.buildHelpers({}, {});
  }

  dispose() {
    this.unload();
    this.shadow.dispose();
    for (const light of this.lights) light.dispose();
  }
}

// ---- the viewer ---------------------------------------------------------------------------------------

let current = null;

/** Whether this browser can show 3D at all (WebGL 2). */
export function viewerSupported() {
  try {
    return Boolean(document.createElement('canvas').getContext('webgl2'));
  } catch {
    return false;
  }
}

// The stylesheet starts loading with this module; the viewer waits for it, because it reads its stage
// colours (light or dark) from the CSS.
const cssReady = new Promise((resolve) => {
  const existing = document.querySelector('link[href="/viewer.css"]');
  if (existing?.sheet) return resolve();
  const link = existing ?? h('link', { rel: 'stylesheet', href: '/viewer.css' });
  link.addEventListener('load', resolve, { once: true });
  link.addEventListener('error', resolve, { once: true }); // unstyled beats not opening
  if (!existing) document.head.append(link);
});

export async function openViewer(options) {
  await cssReady;
  current?.close({ instant: true });
  current = new Viewer(options);
  return current;
}

/**
 * Applies a model's imported scene ("modelmover/scene@1", see docs/viewer-scene.md) as its starting
 * look, in the viewer that is open (or the one given). `null` takes an applied scene away again.
 * What you changed by hand for this model still wins over the scene.
 *
 * Never throws: a scene that can't be used leaves the normal look and a small note in the viewer.
 * Returns { ok, ignored } — ignored lists the fields that were skipped — or { ok: false, error }.
 * With { side: 'a' | 'b' } it goes to that pane alone (as a Sketchfab file's own settings do).
 *
 * The same can be passed when opening: openViewer({ ..., scene, modelKey }).
 */
export function applyModelScene(scene, { side = null, viewer = current } = {}) {
  if (!viewer || viewer.closed) return { ok: false, error: 'No viewer is open.' };
  if (side === 'a' || side === 'b') {
    if (!viewer.renderer) return { ok: false, error: 'The viewer has no 3D view.' };
    if (scene == null) {
      const slot = viewer[side];
      slot.paneScene = null;
      viewer.refreshLooks();
      viewer.applyMaterials(slot);
      return { ok: true, ignored: [] };
    }
    return viewer.applyPaneScene(viewer[side], scene, { label: 'Own settings' });
  }
  return viewer.applyScene(scene);
}

class Viewer {
  constructor({ title = 'Model', sources = [], initial, compare, returnFocus, instant = false, scene = null, modelKey = null }) {
    this.title = title;
    this.sources = sources.filter((s) => s?.url);
    this.returnFocus = returnFocus ?? document.activeElement;
    this.modelKey = modelKeyOf(this.sources, modelKey);
    this.base = loadBase();
    this.imported = null; // the model's own scene, read
    this.modelLook = loadModelLook(this.modelKey);
    this.settings = this.composeSettings();
    if (matchMedia('(max-width: 760px)').matches) this.settings.layout = 'split'; // two models side by side are too small on a phone
    this.split = 0.5;
    this.speed = 1;
    this.playing = false;
    this.measuring = false;
    this.dirty = true;
    this.closed = false;
    this.cleanups = [];
    this.envCache = new Map();
    this.sceneSide = 'a';
    this.lookSide = 'a'; // which pane the Look panel shows and edits, when comparing
    this.presetBefore = new Map(); // target → its look before "Sketchfab-like" was switched on
    this.buildDom();
    this.inertPage();
    // The page behind keeps its scroll position but can't scroll, and its scrollbar doesn't show through.
    this.pageOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.append(this.root);
    if (!instant && !reduceMotion()) {
      this.root.classList.add('vw-entering');
      requestAnimationFrame(() => requestAnimationFrame(() => this.root.classList.remove('vw-entering')));
    }
    this.stage.focus({ preventScroll: true });

    if (!viewerSupported()) {
      this.stageMessage('This browser can’t show 3D here: WebGL 2 is turned off or not supported. Try a current Chrome, Edge, Firefox or Safari.');
      return;
    }
    try {
      this.setupThree();
    } catch (error) {
      this.stageMessage(`3D couldn’t start: ${error.message}`);
      return;
    }
    if (scene != null) this.applyScene(scene);
    const first = this.sources.find((s) => s.id === (compare?.[0] ?? initial)) ?? this.sources[0];
    const second = compare && this.sources.find((s) => s.id === compare[1] && s !== first);
    if (!first) return this.stageMessage('There is nothing to show for this model.');
    this.a.load(first);
    if (second) this.setCompare(second);
    this.syncTop();
  }

  // ---- three ------------------------------------------------------------------------------------

  setupThree() {
    const renderer = (this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.autoClear = false;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.persp = new THREE.PerspectiveCamera(this.settings.fov, 1, 0.01, 1000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 1000);
    this.camera = this.persp;
    this.persp.position.set(1, 0.6, 1.4);
    const controls = (this.controls = new OrbitControls(this.camera, this.canvas));
    controls.enableDamping = !reduceMotion();
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.zoomToCursor = true;
    controls.autoRotateSpeed = 1.2;
    controls.addEventListener('change', () => (this.dirty = true));
    controls.addEventListener('start', () => {
      this.tween = null;
      this.userMoved = true;
      this.root.classList.add('vw-dragging');
    });
    controls.addEventListener('end', () => this.root.classList.remove('vw-dragging'));

    const draco = (this.draco = new DRACOLoader().setDecoderPath(`${LIBS}/draco/gltf/`));
    const ktx2 = (this.ktx2 = new KTX2Loader().setTranscoderPath(`${LIBS}/basis/`).detectSupport(renderer));
    this.loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);

    this.shared = {
      matcap: makeMatcap(),
      checker: makeChecker(),
      wireOnly: new THREE.MeshBasicMaterial({ wireframe: true, color: 0x000000 }),
      highlight: new THREE.MeshBasicMaterial({ color: 0x3d7bff, transparent: true, opacity: 0.4, depthWrite: false, depthFunc: THREE.LessEqualDepth, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
      dot: new THREE.SpriteMaterial({ map: canvasTexture(64, (x) => ((x.fillStyle = '#fff'), x.beginPath(), x.arc(32, 32, 24, 0, Math.PI * 2), x.fill(), (x.lineWidth = 8), (x.strokeStyle = '#1b1a19'), x.stroke())), sizeAttenuation: false, depthTest: false, transparent: true }),
    };
    this.materialsCtl = new MaterialsController({ THREE, viewer: this, h, icon });
    this.matcaps = new Matcaps(THREE);
    this.fx = createEffectPasses({ THREE, Pass, FullScreenQuad });
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.grainSeed = 0;
    this.a = new Slot(this, 'a');
    this.b = new Slot(this, 'b');
    this.stage.append(this.a.status, this.b.status, this.a.caption, this.b.caption, this.a.badge, this.b.badge, this.a.note, this.b.note);
    this.viewNote = h('div', { class: 'vw-note vw-note-wide', hidden: true, role: 'status' });
    this.stage.append(this.viewNote);

    this.readTheme();
    this.applyLook();
    this.raycaster = new THREE.Raycaster();

    // Sizing a canvas clears it, and an observer runs just before the paint: draw here, not on the next
    // animation frame, or every step of a window resize shows a blank stage first.
    const resize = new ResizeObserver(() => {
      this.resize();
      if (!this.closed) this.draw();
    });
    resize.observe(this.stage);
    this.cleanups.push(() => resize.disconnect());
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => {
      this.readTheme();
      this.applyLook();
      for (const slot of [this.a, this.b]) slot.buildHelpers(this.settings, this.theme);
    };
    scheme.addEventListener('change', onScheme);
    this.cleanups.push(() => scheme.removeEventListener('change', onScheme));
    const onFullscreen = () => this.syncTop();
    document.addEventListener('fullscreenchange', onFullscreen);
    this.cleanups.push(() => document.removeEventListener('fullscreenchange', onFullscreen));
    // The window moved to a screen of another pixel density (or the page zoom changed): the canvas's
    // size in CSS pixels may not change, so the ResizeObserver would not say so.
    let density = null;
    const watchDensity = () => {
      density?.removeEventListener('change', onDensity);
      density = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
      density.addEventListener('change', onDensity);
    };
    const onDensity = () => {
      watchDensity();
      this.resize();
    };
    watchDensity();
    this.cleanups.push(() => density?.removeEventListener('change', onDensity));
    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.stageMessage('The graphics card dropped this view (it may be busy or out of memory). Close the viewer and open it again.');
    });
    this.resize();
    this.last = performance.now();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  readTheme() {
    const style = getComputedStyle(this.root);
    const read = (name, fallback) => cssColor(style.getPropertyValue(name).trim(), fallback);
    this.theme = {
      stage: read('--vw-stage', '#e9e7e4'),
      stageTop: read('--vw-stage-top', '#f4f2ef'),
      stageBottom: read('--vw-stage-bottom', '#d9d5d0'),
      grid: read('--vw-grid', '#bdb8b2'),
      gridStrong: read('--vw-grid-strong', '#8f8a84'),
      lines: read('--vw-lines', '#55524e'),
      wire: read('--vw-wire', '#1b1a19'),
      measure: read('--vw-measure', '#2f6bff'),
    };
    if (this.shared) {
      this.shared.wireOnly.color.copy(this.theme.wire);
      this.shared.highlight.color.copy(this.theme.measure);
    }
  }

  /**
   * The lighting environment for `key`, as a PMREM texture. Built-in ones are made on the spot; HDRIs
   * load in the background, and until one arrives the pane keeps the light it had. Only environments a
   * pane shows are kept; the rest are freed (see pruneEnvironments).
   */
  environment(key, slot) {
    const spec = Object.hasOwn(ENVIRONMENTS, key) ? key : 'room';
    if (this.envCache.has(spec)) return { key: spec, texture: this.envCache.get(spec).texture };
    if (ENVIRONMENTS[spec].file) {
      this.loadEnvironment(spec);
      if (slot.envKey && this.envCache.has(slot.envKey)) return { key: slot.envKey, texture: this.envCache.get(slot.envKey).texture };
      return this.environment('room', slot);
    }
    const scene = ENVIRONMENTS[spec].build();
    const target = this.pmrem.fromScene(scene, 0.04);
    scene.traverse((o) => (o.geometry?.dispose(), o.material?.dispose?.()));
    this.envCache.set(spec, target);
    return { key: spec, texture: target.texture };
  }

  loadEnvironment(key) {
    this.envLoading ??= new Set();
    if (this.envLoading.has(key)) return;
    this.envLoading.add(key);
    const { file, label } = ENVIRONMENTS[key];
    new HDRLoader()
      .loadAsync(file)
      .then((equirect) => {
        if (this.closed || !this.renderer) return equirect.dispose();
        const target = this.pmrem.fromEquirectangular(equirect);
        equirect.dispose();
        this.envCache.set(key, target);
        this.applyLook();
      })
      .catch(() => !this.closed && this.flash(`Couldn’t load the ${label.toLowerCase()} light; keeping the one before.`))
      .finally(() => this.envLoading?.delete(key));
  }

  /** Frees the environments no pane is lit by. */
  pruneEnvironments() {
    const used = new Set([this.a.envKey, this.b.envKey]);
    for (const [key, target] of this.envCache) {
      if (used.has(key)) continue;
      target.dispose();
      this.envCache.delete(key);
    }
  }

  /**
   * What each pane shows: the viewer's look, or that look with the pane's own scene over it (applyLook
   * works that out), the lens, and the labels that say so.
   */
  refreshLooks() {
    this.applyLook();
    this.syncFov();
    this.composerStale = true;
    this.syncBadges();
    this.syncLookHead?.();
  }

  /** The field of view framing works with: the left pane's (the one the camera starts from). */
  lensFov() {
    return (this.a?.look ?? this.settings).fov;
  }

  /** The lens between frames: the left pane's (each view sets its own as it draws: see setAspect). */
  syncFov() {
    if (!this.persp) return;
    const fov = (this.a.look ?? this.settings).fov;
    if (this.persp.fov === fov) return;
    this.persp.fov = fov;
    this.persp.updateProjectionMatrix();
    this.dirty = true;
  }

  applyLook() {
    if (!this.renderer) return;
    const gradientWanted = [this.a, this.b].some((slot) => (slot.look ?? this.settings).background === 'gradient');
    if (!gradientWanted || this.gradientTheme !== this.theme) {
      this.gradient?.dispose();
      this.gradient = null;
    }
    if (gradientWanted && !this.gradient) {
      const top = `#${this.theme.stageTop.getHexString(THREE.SRGBColorSpace)}`;
      const bottom = `#${this.theme.stageBottom.getHexString(THREE.SRGBColorSpace)}`;
      this.gradient = canvasTexture(256, (x, n) => {
        const g = x.createLinearGradient(0, 0, 0, n);
        g.addColorStop(0, top);
        g.addColorStop(1, bottom);
        x.fillStyle = g;
        x.fillRect(0, 0, n, n);
      });
      this.gradientTheme = this.theme;
    }
    let turned = false;
    for (const slot of [this.a, this.b]) {
      const pane = slot.paneScene;
      const s = (slot.look = pane?.active ? paneLook(this.settings, pane.read.settings, pane.overrides).look : this.settings);
      const env = this.environment(s.env, slot);
      slot.envKey = env.key;
      const scene = slot.scene;
      scene.environment = env.texture;
      scene.environmentIntensity = s.envIntensity;
      scene.background = s.background === 'environment' ? env.texture : s.background === 'gradient' ? this.gradient : null;
      scene.backgroundBlurriness = s.background === 'environment' ? s.envBlur : 0;
      const rotation = THREE.MathUtils.degToRad(s.envRotation);
      scene.environmentRotation.set(0, rotation, 0);
      scene.backgroundRotation.set(0, rotation, 0);
      slot.clear = s.background === 'transparent' ? [new THREE.Color(0), 0] : s.background === 'color' ? [cssColor(s.bgColor), 1] : [this.theme.stage, 1];
      slot.shadow.group.visible = s.shadow;
      slot.shadow.material.opacity = s.shadowOpacity;
      const blur = ContactShadow.blurFor(s.shadowSoftness);
      if (blur !== slot.shadow.blur) {
        slot.shadow.blur = blur;
        slot.shadowDirty = true;
      }
      slot.applyShading(s);
      if (slot.applyOrientation(s) && this.home) turned = true;
      s.lights.forEach((spec, i) => {
        const light = slot.lights[i];
        if (!light) return;
        light.visible = spec.enabled && spec.intensity > 0;
        light.color.set(spec.color);
        light.intensity = spec.intensity;
        // Only the direction matters: the light shines from here toward its target, at the origin.
        const az = THREE.MathUtils.degToRad(spec.azimuth);
        const el = THREE.MathUtils.degToRad(spec.elevation);
        light.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
      });
    }
    this.pruneEnvironments();
    if (turned) {
      // A turned model has other bounds: frame it again, from where the camera looks.
      this.fitClipping(Math.max(this.framing(new THREE.Vector3(0, 0, 1))?.radius ?? this.radius ?? 1, 1e-4));
      this.frame();
    }
    const transparent = [this.a, this.b].some((slot) => slot.source && slot.look.background === 'transparent');
    this.stage.classList.toggle('is-transparent', transparent);
    this.composerStale = true;
    this.dirty = true;
  }

  resize() {
    if (!this.renderer) return;
    const width = Math.max(1, this.stage.clientWidth);
    const height = Math.max(1, this.stage.clientHeight);
    // Very heavy models get a lighter pixel ratio so orbiting stays smooth, and lighter effects.
    const heavy = (this.a.info?.stats.triangles ?? 0) + (this.b.info?.stats.triangles ?? 0) > 3e6;
    if (heavy !== this.heavy) this.composerStale = true;
    this.heavy = heavy;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, heavy ? 1.5 : 2));
    this.renderer.setSize(width, height, false);
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    this.composer?.setSize(width, height);
    this.size = { width, height };
    this.layoutStatus();
    this.dirty = true;
  }

  /** The panel's width: dragged on its left edge, or with the arrow keys there; remembered. */
  bindDivider() {
    const KEY = 'sf2lp.viewer.panelWidth';
    const DEFAULT = () => (matchMedia('(max-width: 1080px)').matches ? 280 : 320);
    const MIN = 280;
    const max = () => Math.max(MIN, Math.round((this.root.clientWidth || innerWidth) * 0.5));
    let width = null; // null: the default
    try {
      const stored = Number(localStorage.getItem(KEY));
      if (stored >= MIN) width = stored;
    } catch {}
    let frame = 0;
    const apply = () => {
      frame = 0;
      const w = width == null ? DEFAULT() : Math.min(max(), Math.max(MIN, width));
      if (width == null) this.root.style.removeProperty('--vw-panel-w');
      else this.root.style.setProperty('--vw-panel-w', `${w}px`);
      this.divider.setAttribute('aria-valuemin', String(MIN));
      this.divider.setAttribute('aria-valuemax', String(max()));
      this.divider.setAttribute('aria-valuenow', String(w));
      // The stage's ResizeObserver resizes the renderer and composer.
    };
    const set = (w, save = true) => {
      width = w == null ? null : Math.round(Math.min(max(), Math.max(MIN, w)));
      if (save) {
        try {
          if (width == null) localStorage.removeItem(KEY);
          else localStorage.setItem(KEY, String(width));
        } catch {}
      }
      frame ||= requestAnimationFrame(apply);
    };
    const current = () => this.panelEl.getBoundingClientRect().width;
    let drag = null;
    this.divider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      this.divider.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, w: current() };
      this.root.classList.add('is-resizing');
    });
    this.divider.addEventListener('pointermove', (event) => {
      if (drag) set(drag.w + (drag.x - event.clientX), false);
    });
    const end = (event) => {
      if (!drag) return;
      drag = null;
      this.divider.releasePointerCapture?.(event.pointerId);
      this.root.classList.remove('is-resizing');
      set(width);
    };
    this.divider.addEventListener('pointerup', end);
    this.divider.addEventListener('pointercancel', end);
    this.divider.addEventListener('dblclick', () => set(null));
    this.divider.addEventListener('keydown', (event) => {
      const w = current();
      const step = event.shiftKey ? 64 : 16;
      const to = { ArrowLeft: w + step, ArrowRight: w - step, Home: max(), End: MIN }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      event.stopPropagation(); // not the viewer's own arrow keys
      set(to);
    });
    const onWindow = () => (frame ||= requestAnimationFrame(apply));
    addEventListener('resize', onWindow);
    this.cleanups.push(() => (removeEventListener('resize', onWindow), cancelAnimationFrame(frame)));
    apply();
  }

  comparing() {
    return Boolean(this.b?.source);
  }

  /** The rectangles each slot draws into: { slot, viewport: [x, y, w, h], scissor: [x, y, w, h] }. */
  views(width = this.size.width, height = this.size.height) {
    if (!this.comparing()) return [{ slot: this.a, viewport: [0, 0, width, height], scissor: [0, 0, width, height] }];
    if (this.settings.layout === 'side') {
      const half = Math.floor(width / 2);
      return [
        { slot: this.a, viewport: [0, 0, half, height], scissor: [0, 0, half, height] },
        { slot: this.b, viewport: [half, 0, width - half, height], scissor: [half, 0, width - half, height] },
      ];
    }
    const at = Math.round(width * this.split);
    return [
      { slot: this.a, viewport: [0, 0, width, height], scissor: [0, 0, at, height] },
      { slot: this.b, viewport: [0, 0, width, height], scissor: [at, 0, width - at, height] },
    ];
  }

  /**
   * The lens for a view: its aspect, and the field of view of the pane's look (each pane draws with its
   * own, so a pane showing Sketchfab's 45° looks as it does there). No allocation: this runs per frame.
   */
  setAspect(aspect, slot = null) {
    const fov = slot ? (slot.look ?? this.settings).fov : this.persp.fov;
    if (this.persp.aspect !== aspect || this.persp.fov !== fov) {
      this.persp.aspect = aspect;
      this.persp.fov = fov;
      this.persp.updateProjectionMatrix();
    }
    const halfHeight = this.orthoHalf ?? 1;
    if (this.ortho.right !== halfHeight * aspect || this.ortho.top !== halfHeight) {
      Object.assign(this.ortho, { left: -halfHeight * aspect, right: halfHeight * aspect, top: halfHeight, bottom: -halfHeight });
      this.ortho.updateProjectionMatrix();
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------

  /** Whether a pane's look needs the post-processing chain, and which effects. */
  effectsFor(view) {
    // Ambient occlusion and reflections read the depth of the whole frame through the camera: right for
    // one model, or for the split comparison (both panes see through the full frame); not side by side.
    return effectNeeds(view.slot.look ?? this.settings, { shaded: this.shaded(), sideBySide: this.comparing() && this.settings.layout === 'side' });
  }

  /** Whether the render mode shows the model's lighting (effects apply), rather than a channel. */
  shaded() {
    return this.settings.mode === 'lit' || this.settings.mode === 'clay';
  }

  /** Builds, rebuilds or frees the composer to fit what the panes need. */
  syncComposer() {
    this.composerStale = false;
    const views = this.views();
    const needs = views.map((view) => this.effectsFor(view));
    const want = Object.fromEntries(['ao', 'bloom', 'dof', 'ssr', 'depth', 'smaa', 'any'].map((k) => [k, needs.some((n) => n[k])]));
    // Animated grain is the one effect that keeps the view drawing (see loop).
    this.grainWanted = views.some((view, i) => view.slot.model && needs[i].grain && (view.slot.look ?? this.settings).grainAnimated);
    const shape = want.any && !this.effectsBroken && `${want.ao}|${want.bloom}|${want.dof}|${want.ssr}|${want.smaa}|${this.camera.isOrthographicCamera}|${this.heavy}`;
    if (shape === this.composerShape) return;
    this.disposeComposer();
    this.composerShape = shape;
    if (!shape) return;
    const r = this.renderer;
    const composer = new EffectComposer(r); // half-float targets, the canvas's size and pixel ratio
    composer.setPixelRatio(r.getPixelRatio());
    composer.setSize(this.size.width, this.size.height);
    const quality = this.heavy ? QUALITY.heavy : QUALITY.normal;
    const passes = { views: new ViewsPass(this, want.depth ? new this.fx.DepthTarget() : null) };
    composer.addPass(passes.views);
    if (want.ao) {
      this.aoHidden = [];
      passes.ao = new ViewerGTAO(this.a.scene, this.camera, { scale: this.heavy ? 0.5 : 1, hidden: () => this.aoHidden });
      passes.ao.updateGtaoMaterial({ samples: this.heavy ? 8 : 16 });
      passes.ao.updatePdMaterial({ samples: this.heavy ? 8 : 16 });
      composer.addPass(passes.ao);
    }
    if (want.ssr) {
      passes.ssr = new this.fx.ReflectionsPass({ steps: quality.ssrSteps });
      passes.ssr.depth = passes.views.depth.depthTexture;
      composer.addPass(passes.ssr);
    }
    if (want.dof) {
      passes.dof = new this.fx.DepthOfFieldPass({ taps: quality.dofTaps });
      passes.dof.depth = passes.views.depth.depthTexture;
      composer.addPass(passes.dof);
    }
    if (want.bloom) composer.addPass((passes.bloom = new UnrealBloomPass(new THREE.Vector2(this.size.width, this.size.height), 0.5, 0.4, 0.9)));
    composer.addPass((passes.output = new OutputPass()));
    composer.addPass((passes.finish = new this.fx.FinishPass()));
    if (want.smaa) composer.addPass((passes.smaa = new SMAAPass()));
    this.composer = composer;
    this.passes = passes;
  }

  disposeComposer() {
    if (!this.composer) return;
    for (const pass of Object.values(this.passes)) pass.dispose?.();
    this.composer.dispose();
    this.composer = this.passes = null;
    this.composerShape = null;
  }

  /** Points the composer's passes at one pane: its scene, its look. No allocation: this runs per frame. */
  setPasses(view, needs, width) {
    const s = view.slot.look ?? this.settings;
    const { ao, bloom, finish, smaa, dof, ssr } = this.passes;
    const cam = this.camera;
    if (ao) {
      ao.enabled = needs.ao;
      ao.scene = view.slot.scene;
      ao.camera = this.camera;
      this.aoHidden[0] = view.slot.shadow.group;
      // The radius is a share of the model's size, so the effect looks alike on a ring and on a house.
      const radius = Math.max(1e-4, s.aoRadius * (this.radius ?? 1));
      ao.updateGtaoMaterial({ radius, thickness: radius, distanceFallOff: 1, scale: 1 });
      ao.blendIntensity = s.aoIntensity;
    }
    if (bloom) {
      bloom.enabled = needs.bloom;
      bloom.strength = s.bloomStrength;
      bloom.radius = s.bloomRadius;
      bloom.threshold = s.bloomThreshold;
    }
    if (smaa) smaa.enabled = needs.smaa;
    const target = this.composer.readBuffer;
    const radius = this.radius ?? 1;
    if (dof) {
      dof.enabled = needs.dof;
      const u = dof.uniforms;
      u.cameraNear.value = cam.near;
      u.cameraFar.value = cam.far;
      u.ortho.value = cam.isOrthographicCamera ? 1 : 0;
      u.span.value = radius;
      // The focus: how far in front of the camera the focus point is (or what the camera turns around).
      cam.updateMatrixWorld();
      const focus = s.dofFocus ? SCRATCH.fromArray(s.dofFocus) : SCRATCH.copy(this.controls.target);
      u.focus.value = -focus.applyMatrix4(cam.matrixWorldInverse).z;
      u.blurNear.value = s.dofBlurNear;
      u.blurFar.value = s.dofBlurFar;
      // A share of the image's height, so a screenshot of any size blurs alike.
      u.radius.value = s.dofAperture * DOF_MAX_BLUR * target.height;
    }
    if (ssr) {
      ssr.enabled = needs.ssr;
      const u = ssr.uniforms;
      u.proj.value = cam.projectionMatrix; // read as it is when the pass runs: this pane's (see drawView)
      u.projInv.value = cam.projectionMatrixInverse;
      u.ortho.value = cam.isOrthographicCamera ? 1 : 0;
      u.maxDistance.value = radius * 1.5;
      u.thickness.value = radius * 0.03;
      ssr.composite.uniforms.intensity.value = s.ssrIntensity;
    }
    // Sharpening and grain reach the same distance on screen in a screenshot bigger than the view.
    const reach = Math.max(1, target.width / Math.max(1, width * this.renderer.getPixelRatio())) * (this.shotScale ?? 1);
    // The pane's rectangle in buffer pixels: side by side, the vignette and aberration frame the pane.
    const k = target.width / Math.max(1, width);
    const viewport = (this.finishViewport ??= [0, 0, 1, 1]);
    for (let i = 0; i < 4; i++) viewport[i] = view.viewport[i] * k;
    setFinishUniforms(finish.uniforms, s, { needs, width: target.width, height: target.height, reach, stage: view.slot.clear, grainSeed: this.grainSeed, grainScale: reach, viewport });
  }

  render(width = this.size.width, height = this.size.height) {
    const r = this.renderer;
    if (this.composerStale) this.syncComposer();
    for (const slot of [this.a, this.b]) {
      if (slot.model && slot.shadowDirty && (slot.look ?? this.settings).shadow) {
        slot.shadow.render(r, slot.scene);
        slot.shadowDirty = false;
      }
    }
    this.frameWidth = width;
    this.frameHeight = height;
    r.setRenderTarget(null);
    r.setScissorTest(true);
    // The whole canvas first, so a gap between viewports is never stale.
    r.setViewport(0, 0, width, height);
    r.setScissor(0, 0, width, height);
    r.setClearColor(this.a.clear[0], this.a.clear[1]);
    r.clear();
    for (const view of this.views(width, height)) {
      const s = view.slot.look ?? this.settings;
      r.toneMapping = TONE_MAPPINGS[s.toneMapping]?.value ?? THREE.NeutralToneMapping;
      r.toneMappingExposure = 2 ** s.exposure;
      const needs = this.composer && view.slot.model ? this.effectsFor(view) : null;
      if (!needs?.any) {
        this.drawView(view, width, height, null);
        continue;
      }
      // Through the effects: the chain draws this pane into its buffers, and its last pass onto the
      // canvas, clipped to the pane.
      this.setPasses(view, needs, width);
      this.composedView = view;
      r.setRenderTarget(null);
      r.setViewport(0, 0, width, height);
      r.setScissor(...view.scissor);
      r.setScissorTest(true);
      this.composer.render();
    }
    r.setRenderTarget(null);
    r.setScissorTest(false);
  }

  /**
   * Draws one pane: its model, the wireframe and highlight over it, and the helpers. Onto the canvas
   * (target null), or into a composer buffer, whose rectangles are in its own pixels.
   */
  drawView(view = this.composedView, width = this.frameWidth, height = this.frameHeight, target = null) {
    const r = this.renderer;
    const { slot, viewport, scissor } = view;
    const cam = this.camera;
    this.setAspect(viewport[2] / viewport[3], slot);
    if (target) {
      // The buffer is reused between panes: clear all of it, transparent (the finish adds the stage).
      const k = target.width / width;
      target.viewport.set(0, 0, target.width, target.height);
      target.scissorTest = false;
      r.setRenderTarget(target);
      r.setClearColor(0x000000, 0);
      r.clear();
      target.viewport.set(Math.round(viewport[0] * k), Math.round(viewport[1] * k), Math.round(viewport[2] * k), Math.round(viewport[3] * k));
      target.scissor.set(Math.round(scissor[0] * k), Math.round(scissor[1] * k), Math.round(scissor[2] * k), Math.round(scissor[3] * k));
      target.scissorTest = true;
      r.setRenderTarget(target);
    } else {
      r.setViewport(...viewport);
      r.setScissor(...scissor);
      r.setClearColor(slot.clear[0], slot.clear[1]);
      r.clear();
    }
    if (slot.model) {
      r.render(slot.scene, cam);
      const background = slot.scene.background;
      const look = slot.look ?? this.settings;
      if (look.wireframe && this.settings.mode !== 'wireframe') {
        slot.scene.background = null;
        slot.shadow.group.visible = false;
        slot.scene.overrideMaterial = slot.shading.wireMaterial(look, this.theme.wire);
        r.render(slot.scene, cam);
        slot.scene.overrideMaterial = null;
        slot.shadow.group.visible = (slot.look ?? this.settings).shadow;
      }
      if (slot.highlighted.size) {
        slot.scene.background = null;
        cam.layers.set(1);
        slot.scene.overrideMaterial = this.shared.highlight;
        r.render(slot.scene, cam);
        slot.scene.overrideMaterial = null;
        cam.layers.set(0);
      }
      slot.scene.background = background;
      if (slot.helpers.children.length) r.render(slot.helpers, cam);
    }
    if (target) {
      // Leave the buffer whole for the passes after this one.
      target.viewport.set(0, 0, target.width, target.height);
      target.scissor.set(0, 0, target.width, target.height);
      target.scissorTest = false;
    }
  }

  loop(now) {
    if (this.closed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    let changed = this.dirty;
    if (this.tween) {
      const t = Math.min(1, (now - this.tween.start) / this.tween.duration);
      const k = easeOut(t);
      this.camera.position.lerpVectors(this.tween.from.position, this.tween.to.position, k);
      this.controls.target.lerpVectors(this.tween.from.target, this.tween.to.target, k);
      if (this.camera.isOrthographicCamera) {
        this.camera.zoom = THREE.MathUtils.lerp(this.tween.from.zoom, this.tween.to.zoom, k);
        this.camera.updateProjectionMatrix();
      }
      if (t >= 1) this.tween = null;
      changed = true;
    }
    if (this.controls.update(dt)) changed = true;
    if (this.playing) {
      for (const slot of [this.a, this.b]) {
        if (!slot.mixer) continue;
        slot.mixer.update(dt * this.speed);
        slot.shadowDirty = true;
      }
      changed = true;
      this.paintScrubber();
    }
    // Animated grain: a new pattern 24 times a second, only while the tab shows and motion is welcome.
    if (this.grainWanted && !this.motion.matches && document.visibilityState === 'visible') {
      const frame = grainFrame(now);
      if (frame !== this.grainSeed) {
        this.grainSeed = frame;
        changed = true;
      }
    }
    if (changed) this.draw();
  }

  draw() {
    // Cleared first: a frame that throws must not be retried on every animation frame.
    this.dirty = false;
    try {
      this.render();
      this.paintLabels();
    } catch (error) {
      this.renderFailed(error);
    }
  }

  /**
   * A frame threw. Through the effects: drop them (the plain drawing stays) and say so, then draw once
   * more. Otherwise leave the canvas as it is until the next change, rather than throwing every frame.
   */
  renderFailed(error) {
    console.error('[viewer] drawing failed', error);
    try {
      this.renderer?.setRenderTarget(null);
      this.renderer?.setScissorTest(false);
    } catch {}
    if (!this.composer || this.effectsBroken) return;
    this.effectsBroken = true;
    this.disposeComposer();
    this.showViewNote('The screen effects failed on this device and are off for now; the model still shows.');
    this.dirty = true;
  }

  // ---- camera -------------------------------------------------------------------------------------

  union() {
    const box = new THREE.Box3();
    for (const slot of [this.a, this.b]) if (slot.info && !slot.info.box.isEmpty()) box.union(slot.info.box);
    return box;
  }

  /** Where the camera goes to see the whole model from `direction`. */
  framing(direction) {
    const box = this.union();
    if (box.isEmpty()) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 1e-4);
    const aspect = this.comparing() && this.settings.layout === 'side' ? this.size.width / 2 / this.size.height : this.size.width / this.size.height;
    const vfov = THREE.MathUtils.degToRad(this.lensFov());
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
    const distance = (radius / Math.sin(Math.min(vfov, hfov) / 2)) * 1.08;
    const target = sphere.center.clone();
    const position = target.clone().add(direction.clone().normalize().multiplyScalar(distance));
    return { position, target, radius, distance, zoom: 1, halfHeight: radius * 1.08 / Math.min(1, aspect) };
  }

  fitClipping(radius) {
    this.persp.near = radius / 200;
    this.persp.far = radius * 400;
    this.persp.updateProjectionMatrix();
    this.ortho.near = -radius * 50;
    this.ortho.far = radius * 50;
    this.ortho.updateProjectionMatrix();
    this.controls.minDistance = radius * 0.02;
    this.controls.maxDistance = radius * 40;
    this.radius = radius;
  }

  moveTo(goal, { instant = false } = {}) {
    if (!goal) return;
    if (this.camera.isOrthographicCamera && goal.halfHeight) {
      this.orthoHalf = goal.halfHeight;
      this.setAspect(this.persp.aspect);
    }
    const from = { position: this.camera.position.clone(), target: this.controls.target.clone(), zoom: this.camera.zoom };
    const to = { position: goal.position, target: goal.target, zoom: goal.zoom ?? this.camera.zoom };
    if (instant || reduceMotion()) {
      this.camera.position.copy(to.position);
      this.controls.target.copy(to.target);
      if (this.camera.isOrthographicCamera) {
        this.camera.zoom = to.zoom;
        this.camera.updateProjectionMatrix();
      }
      this.tween = null;
      this.controls.update();
    } else this.tween = { from, to, start: performance.now(), duration: 450 };
    this.dirty = true;
  }

  frame({ instant = false } = {}) {
    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 0.55, 1.35);
    const goal = this.framing(direction);
    if (goal) this.moveTo(goal, { instant });
  }

  resetView({ instant = false } = {}) {
    const goal = this.framing(new THREE.Vector3(...VIEWS.at(-1).dir));
    if (!goal) return;
    this.fitClipping(goal.radius);
    this.home = goal;
    this.moveTo(goal, { instant });
  }

  view(name) {
    const preset = VIEWS.find((v) => v.value === name);
    const goal = preset && this.framing(new THREE.Vector3(...preset.dir));
    if (goal) this.moveTo(goal);
  }

  setProjection(ortho) {
    if (ortho === this.camera.isOrthographicCamera) return;
    const target = this.controls.target;
    const offset = this.camera.position.clone().sub(target);
    const vfov = THREE.MathUtils.degToRad(this.lensFov());
    if (ortho) {
      const distance = offset.length();
      this.orthoHalf = distance * Math.tan(vfov / 2);
      this.ortho.zoom = 1;
      this.ortho.position.copy(this.persp.position);
      this.ortho.quaternion.copy(this.persp.quaternion);
      this.camera = this.ortho;
    } else {
      const distance = (this.orthoHalf / this.ortho.zoom) / Math.tan(vfov / 2);
      this.persp.position.copy(target).add(offset.normalize().multiplyScalar(distance));
      this.persp.quaternion.copy(this.ortho.quaternion);
      this.camera = this.persp;
    }
    this.setAspect(this.persp.aspect);
    this.camera.updateProjectionMatrix();
    this.controls.object = this.camera;
    this.controls.update();
    this.tween = null;
    this.composerStale = true;
    this.syncToolbar();
    this.dirty = true;
  }

  orbit(dTheta, dPhi) {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta += dTheta;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi + dPhi, 0.01, Math.PI - 0.01);
    offset.setFromSpherical(spherical);
    this.moveTo({ position: this.controls.target.clone().add(offset), target: this.controls.target.clone() });
  }

  pan(dx, dy) {
    const distance = this.camera.isOrthographicCamera ? this.orthoHalf / this.camera.zoom : this.camera.position.distanceTo(this.controls.target) * Math.tan(THREE.MathUtils.degToRad(this.lensFov()) / 2);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0).multiplyScalar(dx * distance * 0.2);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1).multiplyScalar(dy * distance * 0.2);
    const move = right.add(up);
    this.moveTo({ position: this.camera.position.clone().add(move), target: this.controls.target.clone().add(move) });
  }

  dolly(factor) {
    if (this.camera.isOrthographicCamera) return this.moveTo({ position: this.camera.position.clone(), target: this.controls.target.clone(), zoom: this.camera.zoom / factor });
    const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    const len = THREE.MathUtils.clamp(offset.length(), this.controls.minDistance, this.controls.maxDistance);
    offset.setLength(len);
    this.moveTo({ position: this.controls.target.clone().add(offset), target: this.controls.target.clone() });
  }

  // ---- picking ------------------------------------------------------------------------------------

  /** The slot under a point of the stage, and the point in that slot's normalized device coordinates. */
  pick(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (const { slot, viewport, scissor } of this.views(rect.width, rect.height)) {
      const [sx, , sw] = scissor;
      if (x < sx || x > sx + sw) continue;
      const [vx, , vw, vh] = viewport;
      this.setAspect(vw / vh, slot);
      const ndc = new THREE.Vector2(((x - vx) / vw) * 2 - 1, -(y / vh) * 2 + 1);
      return { slot, ndc };
    }
    return null;
  }

  hit(clientX, clientY) {
    const at = this.pick(clientX, clientY);
    if (!at?.slot.model) return null;
    this.raycaster.setFromCamera(at.ndc, this.camera);
    const visible = (o) => {
      for (let p = o; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    const hit = this.raycaster.intersectObject(at.slot.model, true).find((i) => visible(i.object));
    return hit ? { slot: at.slot, point: hit.point, object: hit.object } : { slot: at.slot, point: null };
  }

  // ---- labels over the canvas ----------------------------------------------------------------------

  paintLabels() {
    const all = [];
    const rect = { width: this.size.width, height: this.size.height };
    for (const { slot, viewport, scissor } of this.views(rect.width, rect.height)) {
      if (!slot.model) continue;
      const [vx, , vw, vh] = viewport;
      const [sx, , sw] = scissor;
      this.setAspect(vw / vh, slot);
      this.camera.updateMatrixWorld();
      for (const label of slot.labels) {
        const p = label.at.clone().project(this.camera);
        const x = vx + ((p.x + 1) / 2) * vw;
        const y = ((1 - p.y) / 2) * vh;
        const shown = p.z < 1 && x >= sx && x <= sx + sw && y >= 0 && y <= vh;
        all.push({ label, x, y, shown });
      }
    }
    while (this.labelLayer.children.length < all.length) this.labelLayer.append(h('span', { class: 'vw-label num' }));
    [...this.labelLayer.children].forEach((el, i) => {
      const item = all[i];
      el.hidden = !item?.shown;
      if (!item?.shown) return;
      el.textContent = item.label.text;
      el.className = `vw-label num vw-label-${item.label.kind}`;
      el.style.transform = `translate(${Math.round(item.x)}px, ${Math.round(item.y)}px) translate(-50%, -50%)`;
    });
  }

  layoutStatus() {
    const width = this.size?.width ?? 1;
    const views = this.views();
    for (const { slot, scissor } of views) {
      const [sx, , sw] = scissor;
      for (const el of [slot.status, slot.note, slot.badge]) {
        el.style.left = `${(sx / width) * 100}%`;
        el.style.width = `${(sw / width) * 100}%`;
      }
    }
    const comparing = this.comparing();
    if (!comparing) {
      this.b.note.hidden = true;
      this.b.badge.hidden = true;
    }
    this.b.status.hidden ||= !comparing;
    this.a.caption.hidden = !comparing || !this.a.source;
    this.b.caption.hidden = !comparing || !this.b.source;
    this.splitter.hidden = !comparing || this.settings.layout !== 'split';
    this.splitter.style.left = `${this.split * 100}%`;
    this.splitter.setAttribute('aria-valuenow', String(Math.round(this.split * 100)));
    this.stage.classList.toggle('is-side', comparing && this.settings.layout === 'side');
  }

  // ---- scenes: a model's saved look, a file's own settings --------------------------------------------

  /** The look a model starts from: your default, with the model's imported scene over it. */
  startLook() {
    return { ...copy(this.base), ...copy(this.imported?.settings ?? {}) };
  }

  /** Settings from scratch: the start, then what you changed for this model; preferences as they are. */
  composeSettings() {
    const keep = this.settings ? Object.fromEntries(Object.keys(DEFAULTS).filter((k) => !LOOK.includes(k)).map((k) => [k, this.settings[k]])) : {};
    return { ...this.startLook(), ...copy(this.modelLook), ...keep };
  }

  /** Saves what differs from the start, for this model; a little after the last change. */
  saveLook({ now = false } = {}) {
    clearTimeout(this.saveTimer);
    const write = () => {
      const start = this.startLook();
      this.modelLook = Object.fromEntries(LOOK.filter((k) => !same(this.settings[k], start[k])).map((k) => [k, copy(this.settings[k])]));
      saveModelLook(this.modelKey, this.modelLook);
      this.saveTimer = null;
      this.syncLookHead?.(); // "Reset" follows what is now kept
    };
    if (now) return write();
    this.saveTimer = setTimeout(write, 300);
  }

  /**
   * Reads the saved looks again: your default look, this model's changes and each pane's changes over
   * its own settings. For an embedder whose other view of the same model changed them (the phone app's
   * model page after its full-screen viewer); the desktop has one viewer at a time and doesn't need it.
   */
  reloadSavedLooks() {
    this.base = loadBase();
    this.modelLook = loadModelLook(this.modelKey);
    for (const slot of [this.a, this.b]) {
      if (slot.paneScene) slot.paneScene.overrides = loadModelLook(slot.paneScene.key, PANE_STORE);
    }
    this.replaceSettings(this.composeSettings());
  }

  /** Swaps the whole settings object (a scene came or went, a reset) and redraws everything from it. */
  replaceSettings(settings) {
    this.settings = settings;
    if (!this.renderer) return;
    for (const slot of [this.a, this.b]) {
      slot.applyMode(this.settings.mode);
      slot.buildHelpers(this.settings, this.theme);
    }
    this.controls.autoRotate = this.settings.autoRotate;
    this.refreshLooks();
    this.syncToolbar();
    this.renderPanel();
  }

  /** The viewer-wide imported scene: see applyModelScene. Never throws. */
  applyScene(scene) {
    this.viewNote.hidden = true;
    try {
      this.imported = scene == null ? null : readScene(scene);
      this.replaceSettings(this.composeSettings());
      if (this.renderer) for (const slot of [this.a, this.b]) if (slot.model) this.applyMaterials(slot);
      if (this.imported?.camera?.position && this.a.model && !this.userMoved) this.startCamera();
      return { ok: true, ignored: this.imported?.ignored ?? [] };
    } catch (error) {
      this.imported = null;
      try {
        this.replaceSettings(this.composeSettings());
        for (const slot of [this.a, this.b]) if (slot.model) this.applyMaterials(slot);
      } catch {}
      this.showViewNote('Couldn’t apply this model’s saved scene; showing the default look.');
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  showViewNote(text) {
    if (!this.viewNote) return;
    this.viewNote.hidden = false;
    this.viewNote.replaceChildren(h('span', { text }), h('button', { type: 'button', class: 'vw-note-x', 'aria-label': 'Dismiss', title: 'Dismiss', onclick: () => (this.viewNote.hidden = true) }, icon('close', 14)));
  }

  /**
   * A file's own settings (source.scene: a URL answering { options, reason }), fetched beside the
   * model. Applied to its pane only. Anything that goes wrong leaves the pane's normal look and says so
   * on the pane; a model that simply has no settings says nothing.
   */
  async loadPaneScene(slot, source) {
    const controller = (slot.sceneController = new AbortController());
    let timedOut = false;
    const timer = setTimeout(() => ((timedOut = true), controller.abort()), 8000);
    const fail = (why) => {
      if (slot.source !== source || this.closed) return;
      slot.showNote(`Couldn’t load this model’s Sketchfab settings; showing the default look.${why ? ` ${String(why).trim().replace(/([^.!?])$/, '$1.')}` : ''}`);
      this.layoutStatus();
    };
    let data;
    try {
      const res = await fetch(source.scene, { signal: controller.signal, headers: { accept: 'application/json' } });
      data = await res.json();
    } catch {
      if (controller.signal.aborted && !timedOut) return; // the pane moved on
      return fail(timedOut ? 'The app took too long to answer.' : null);
    } finally {
      clearTimeout(timer);
    }
    if (slot.source !== source || this.closed) return;
    if (!data || typeof data !== 'object') return fail(null);
    if (data.options == null) {
      const reason = typeof data.reason === 'string' ? data.reason : '';
      // A model with no settings of its own is normal, not a failure.
      if (data.none === true || !reason || /\b(has|have) no\b|\bno (saved |viewer |sketchfab )?settings\b|\bhas none\b|\bnone (were|was) (set|saved)\b/i.test(reason)) return;
      return fail(reason);
    }
    let scene;
    try {
      scene = fromSketchfabOptions(data.options);
    } catch {
      return fail(null);
    }
    const result = this.applyPaneScene(slot, scene, { label: 'Sketchfab settings' });
    if (!result.ok) fail(null);
  }

  /** Applies a scene@1 to one pane only (its look goes over the viewer's). Never throws. */
  applyPaneScene(slot, scene, { label = 'Own settings' } = {}) {
    try {
      const read = readScene(scene);
      const key = slot.source?.scene ? `file:${String(slot.source.scene).split(/[?#]/)[0]}` : null;
      slot.paneScene = { read, active: true, label, key, overrides: loadModelLook(key, PANE_STORE) };
      this.refreshLooks();
      if (slot.model) {
        this.applyMaterials(slot);
        if (slot === this.a && read.camera?.position && !this.userMoved) this.startCamera();
      }
      this.renderPanel();
      return { ok: true, ignored: read.ignored };
    } catch (error) {
      slot.paneScene = null;
      try {
        this.refreshLooks();
        if (slot.model) this.applyMaterials(slot);
      } catch {}
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  /** Switches a pane between its own settings and the viewer's look; the Look panel follows that pane. */
  setPaneActive(slot, active) {
    if (!slot.paneScene) return;
    slot.paneScene.active = active;
    if (this.comparing()) this.lookSide = slot === this.b ? 'b' : 'a';
    try {
      this.refreshLooks();
      this.applyMaterials(slot);
    } catch {
      slot.showNote('Couldn’t switch this pane’s look.');
    }
    this.renderPanel();
  }

  /**
   * The material changes a pane shows: the model's imported scene's, your changes for this model,
   * then (on a pane drawing its own settings) the file's, and your changes for that file.
   */
  applyMaterials(slot) {
    try {
      slot.tweakMaterials(this.materialsCtl.layersFor(slot));
    } catch {
      try {
        slot.tweakMaterials([]);
      } catch {}
      this.showViewNote('Couldn’t apply this model’s material changes; showing its materials as they are.');
    }
    this.dirty = true;
  }

  /**
   * Starts the camera where a scene put it, if that makes sense for this model (a scene for another
   * size or place of the model would put the camera inside it or far away): otherwise the usual framing.
   */
  startCamera() {
    const pane = this.a.paneScene?.active ? this.a.paneScene.read.camera : null;
    const cam = pane?.position ? pane : this.imported?.camera;
    if (!cam?.position) return false;
    const box = this.union();
    if (box.isEmpty()) return false;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-4);
    const position = new THREE.Vector3(...cam.position);
    const target = new THREE.Vector3(...cam.target);
    const distance = position.distanceTo(target);
    if (target.distanceTo(sphere.center) > r * 3 || distance < r * 0.05 || distance > r * 60) return false;
    this.fitClipping(Math.max(r, distance / 20));
    this.moveTo({ position, target }, { instant: true });
    this.home = { position, target, radius: r, zoom: 1 };
    return true;
  }

  /** The label on a pane that shows its own settings, with the way back to the normal look. */
  syncBadges() {
    for (const slot of [this.a, this.b]) {
      const pane = slot.paneScene;
      slot.badge.hidden = !pane || !slot.source;
      if (slot.badge.hidden) continue;
      slot.badge.replaceChildren(
        h('button', {
          type: 'button',
          class: 'vw-badge-text',
          title: 'Show this side’s settings in the Look panel',
          text: pane.active ? pane.label : 'Default look',
          onclick: () => this.selectLookSide(slot, { open: true }),
        }),
        h('button', {
          type: 'button',
          class: 'vw-badge-btn',
          'aria-pressed': String(pane.active),
          title: pane.active ? `Show this side with the viewer’s own look` : `Show this side with its ${pane.label}`,
          text: pane.active ? 'Use default look' : `Use ${pane.label}`,
          onclick: () => this.setPaneActive(slot, !pane.active),
        }),
      );
    }
    this.syncTarget();
    this.layoutStatus?.();
  }

  // ---- the Look panel's target: the one look it shows and edits ------------------------------------

  /** The pane the Look panel edits: the left one, or the one picked when comparing. */
  lookSlot() {
    return this.comparing() && this.lookSide === 'b' ? this.b : this.a;
  }

  /** That pane, when it draws its own settings (then edits go over them); else null (the viewer's look). */
  paneEditing() {
    const slot = this.lookSlot();
    return slot?.source && slot.paneScene?.active ? slot : null;
  }

  /** Whether the two sides can look different at all (then the panel says which one it edits). */
  hasTargets() {
    return this.comparing() && [this.a, this.b].some((slot) => slot.source && slot.paneScene);
  }

  /** The look the panel shows: exactly what its target pane draws. */
  targetLook() {
    const slot = this.paneEditing();
    return slot ? paneLook(this.settings, slot.paneScene.read.settings, slot.paneScene.overrides) : { look: this.settings, origin: {} };
  }

  selectLookSide(slot, { open = false } = {}) {
    const side = slot === this.b ? 'b' : 'a';
    if (!this.comparing() || (this.lookSide === side && !open)) return;
    this.lookSide = side;
    this.syncTarget();
    if (open && this.tab !== 'look' && this.tab !== 'materials') return this.showTab('look');
    if (this.tab === 'look' || this.tab === 'materials') this.renderPanel();
  }

  /**
   * "Settings for: Left · Right": which pane the Look and Materials panels show and edit. Look shows it
   * when the sides can look different; Materials whenever there are two sides (each has its materials).
   */
  targetsGroup() {
    const target = this.lookSlot();
    const sideName = (slot) => (slot === this.b ? 'Right' : 'Left');
    const lookName = (slot) => (slot.paneScene?.active ? slot.paneScene.label : 'Default look');
    return h(
      'div',
      { class: 'vw-targets', role: 'group', 'aria-label': 'Settings for' },
      [this.a, this.b].map((slot) =>
        h(
          'button',
          { type: 'button', 'aria-pressed': String(slot === target), title: slot.source?.label ?? '', onclick: () => this.selectLookSide(slot) },
          h('span', { class: 'vw-target-side', text: sideName(slot) }),
          h('span', { class: 'vw-target-look', text: lookName(slot) }),
        ),
      ),
    );
  }

  /** Marks the targeted pane's caption, when the panel could be editing either. */
  syncTarget() {
    const show = this.hasTargets?.();
    for (const slot of [this.a, this.b]) slot?.caption.classList.toggle('is-target', Boolean(show && slot === this.lookSlot()));
  }

  /**
   * Changes the look the panel edits. On a pane with its own settings, the change goes over those
   * settings for that pane alone, and is kept for that file; otherwise it is the viewer's look (set).
   */
  setLook(patch) {
    const slot = this.paneEditing();
    if (!slot) return this.set(patch);
    const pane = slot.paneScene;
    const rest = {};
    for (const [key, value] of Object.entries(patch)) {
      if (LOOK.includes(key)) pane.overrides = withOverride(pane.overrides, key, copy(value), pane.read.settings, this.settings);
      else rest[key] = value;
    }
    this.savePaneLook(slot);
    if (Object.keys(rest).length) this.set(rest);
    this.refreshLooks();
    this.dirty = true;
  }

  savePaneLook(slot, { now = false } = {}) {
    const pane = slot.paneScene;
    clearTimeout(pane.saveTimer);
    const write = () => saveModelLook(pane.key, pane.overrides, PANE_STORE);
    if (now) return write();
    pane.saveTimer = setTimeout(write, 300);
  }

  /** Back to the pane's own settings: your changes over them are dropped. */
  resetPane(slot = this.paneEditing()) {
    if (!slot) return;
    slot.paneScene.overrides = {};
    this.savePaneLook(slot, { now: true });
    this.refreshLooks();
    this.renderPanel();
  }

  /** "Sketchfab-like" is on when the target's look has every value of the preset. */
  presetOn() {
    return presetIsOn(this.targetLook().look, PRESET);
  }

  /**
   * Switches "Sketchfab-like" on or off for the panel's target. Off puts back the look the target had
   * before it was switched on (or, with none remembered, its starting look).
   */
  togglePreset() {
    const slot = this.paneEditing();
    const id = slot ?? 'view';
    if (!this.presetOn()) {
      this.presetBefore.set(id, slot ? copy(slot.paneScene.overrides) : Object.fromEntries(LOOK.map((k) => [k, copy(this.settings[k])])));
      this.setLook(copy(PRESET));
      this.flash('Sketchfab-like is on.');
    } else {
      const before = this.presetBefore.get(id);
      this.presetBefore.delete(id);
      if (slot) {
        slot.paneScene.overrides = before ?? {};
        this.savePaneLook(slot);
        this.refreshLooks();
      } else if (before) this.set(before);
      else return this.resetLook();
      this.flash('Sketchfab-like is off: back to the look before.');
    }
    this.renderPanel();
  }

  flash(text) {
    if (this.measuring) return;
    this.say(text);
    clearTimeout(this.sayTimer);
    this.sayTimer = setTimeout(() => !this.measuring && (this.hint.hidden = true), 2400);
  }

  // ---- slots ------------------------------------------------------------------------------------------

  onSlotReady(slot) {
    if (this.closed) return;
    // Turned and shaded as its look says before it is framed, so the first view fits the turned model.
    const look = slot.look ?? this.settings;
    slot.applyOrientation(look);
    slot.applyShading(look);
    slot.applyMode(this.settings.mode);
    this.applyMaterials(slot);
    slot.buildHelpers(this.settings, this.theme);
    const firstModel = !this.home;
    if (firstModel || slot === this.a) this.resetView({ instant: firstModel });
    if (firstModel && slot === this.a) this.startCamera();
    else this.fitClipping(Math.max(this.radius ?? 0, this.framing(new THREE.Vector3(0, 0, 1))?.radius ?? 0));
    if (slot.mixer) {
      const name = this.clipName ?? slot.info.animations[0]?.name;
      slot.playClip(name, { play: false });
      if (slot === this.a && !this.clipName) {
        this.clipName = name;
        this.playing = !reduceMotion();
      }
      if (slot.action) slot.action.paused = false;
    }
    this.resize();
    this.onSlotChanged(slot);
  }

  onSlotChanged() {
    if (this.closed) return;
    this.refreshLooks();
    this.syncTop();
    this.syncToolbar();
    this.renderAnimationBar();
    this.renderPanel();
    this.layoutStatus();
    this.dirty = true;
  }

  setCompare(source) {
    if (!source) {
      this.b.unload();
      this.onSlotChanged(this.b);
      return;
    }
    if (this.b.source?.id === source.id) return;
    this.b.load(source);
    this.onSlotChanged(this.b);
  }

  chooseSource(side, id) {
    const source = this.sources.find((s) => s.id === id);
    if (!source) return;
    const slot = side === 'a' ? this.a : this.b;
    const other = side === 'a' ? this.b : this.a;
    if (other.source?.id === id) {
      // Picking the other side's model: swap them.
      const mine = slot.source;
      this.swap();
      if (!mine) return;
      return;
    }
    slot.load(source);
    this.onSlotChanged(slot);
  }

  swap() {
    [this.a, this.b] = [this.b, this.a];
    this.a.side = 'a';
    this.b.side = 'b';
    this.a.caption.className = 'vw-caption vw-caption-a';
    this.b.caption.className = 'vw-caption vw-caption-b';
    this.onSlotChanged(this.a);
  }

  // ---- settings ------------------------------------------------------------------------------------

  set(patch) {
    Object.assign(this.settings, patch);
    const keys = Object.keys(patch);
    if (keys.some((k) => LOOK.includes(k))) this.saveLook();
    if (keys.some((k) => PREFS.includes(k))) savePrefs(this.settings);
    if ('mode' in patch) for (const slot of [this.a, this.b]) slot.applyMode(this.settings.mode);
    if (['grid', 'axes', 'bounds', 'dimensions'].some((k) => k in patch)) for (const slot of [this.a, this.b]) slot.buildHelpers(this.settings, this.theme);
    if (keys.some((k) => LOOK.includes(k))) this.refreshLooks();
    if (keys.some((k) => EFFECT_KEYS.includes(k) || k === 'mode')) this.composerStale = true;
    if ('autoRotate' in patch) {
      this.controls.autoRotate = this.settings.autoRotate;
      // Turning by itself only ever starts when asked; with reduced motion it goes slowly.
      this.controls.autoRotateSpeed = reduceMotion() ? 0.4 : 1.2;
    }
    if ('layout' in patch) {
      this.composerStale = true;
      this.resize();
      this.frame();
    }
    this.syncToolbar();
    this.dirty = true;
  }

  /** Makes the current look the starting look for every model, and this model's own look that. */
  saveAsDefault() {
    const slot = this.paneEditing();
    if (slot) {
      // The look this side draws (its Sketchfab settings with your changes) becomes the start for other
      // models; this model keeps both its looks as they are.
      saveDefaultLook(this.targetLook().look);
      this.base = loadBase();
      this.saveLook({ now: true });
      this.flash('Saved this side’s look as your default. Models you haven’t changed open with it.');
      return this.renderPanel();
    }
    saveDefaultLook(this.settings);
    this.base = loadBase();
    this.saveLook({ now: true });
    this.flash('Saved as your default look. Models you haven’t changed open with it.');
    this.renderPanel();
  }

  /** Back to where this model starts: your default (and its imported scene, if it has one). */
  resetLook({ builtIn = false } = {}) {
    if (builtIn) {
      this.set(Object.fromEntries(LOOK.map((k) => [k, copy(DEFAULTS[k])])));
    } else {
      this.modelLook = {};
      saveModelLook(this.modelKey, {});
      this.replaceSettings(this.composeSettings());
    }
    this.renderPanel();
  }

  // ---- DOM ------------------------------------------------------------------------------------------

  buildDom() {
    const titleId = `vw-title-${Math.random().toString(36).slice(2, 8)}`;
    this.titleEl = h('h2', { class: 'vw-title', id: titleId, text: this.title });
    this.originEl = h('p', { class: 'vw-origin' });
    this.sourceBox = h('div', { class: 'vw-sources' });
    this.fullscreenBtn = iconButton('expand', 'Full screen', () => this.toggleFullscreen(), { title: 'Full screen (Shift F)' });
    this.shotBtn = iconButton('camera', 'Screenshot', (event) => this.toggleShot(event), { title: 'Screenshot (P)', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' } });
    this.helpBtn = iconButton('help', 'Keyboard shortcuts', (event) => this.toggleHelp(event), { title: 'Keyboard shortcuts (?)', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' } });
    this.sheetBtn = iconButton('sliders', 'Controls', () => this.toggleSheet(), { class: 'vw-sheet-btn', attrs: { 'aria-expanded': 'false' } });
    this.closeBtn = iconButton('close', 'Close viewer', () => this.close(), { title: 'Close (Esc)' });
    const top = h(
      'header',
      { class: 'vw-top' },
      h('div', { class: 'vw-heading' }, this.titleEl, this.originEl),
      this.sourceBox,
      h('div', { class: 'vw-actions' }, this.shotBtn, this.fullscreenBtn, this.helpBtn, this.sheetBtn, this.closeBtn),
    );

    this.canvas = h('canvas', { class: 'vw-canvas' });
    this.labelLayer = h('div', { class: 'vw-labels', 'aria-hidden': 'true' });
    this.splitter = h('div', {
      class: 'vw-splitter',
      role: 'slider',
      tabindex: '0',
      'aria-label': 'Divide the comparison',
      'aria-valuemin': '5',
      'aria-valuemax': '95',
      'aria-valuenow': '50',
      hidden: true,
    }, h('span', { class: 'vw-splitter-knob' }, icon('swap', 16)));
    this.hint = h('div', { class: 'vw-hint', hidden: true, role: 'status' });
    this.toolbar = h('div', { class: 'vw-toolbar', role: 'toolbar', 'aria-label': 'View' });
    this.animBar = h('div', { class: 'vw-anim', hidden: true });
    this.stage = h(
      'div',
      { class: 'vw-stage', tabindex: '0', 'aria-label': `${this.title}, 3D view. Drag to turn, scroll or pinch to zoom, right-drag to move. Press ? for shortcuts.` },
      this.canvas,
      this.labelLayer,
      this.splitter,
      this.hint,
      h('div', { class: 'vw-dock' }, this.animBar, this.toolbar),
    );
    this.tabs = h('div', { class: 'vw-tabs', role: 'tablist', 'aria-label': 'Panels' });
    this.panelBody = h('div', { class: 'vw-panel-body', role: 'tabpanel', tabindex: '-1' });
    this.divider = h('div', { class: 'vw-divider', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Panel width', title: 'Drag to resize the panel; double-click to reset' });
    this.panelEl = h('aside', { class: 'vw-panel', 'aria-label': 'Controls' }, this.divider, h('div', { class: 'vw-grab', 'aria-hidden': 'true' }), this.tabs, this.panelBody);
    this.root = h(
      'div',
      { class: 'vw-root', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      top,
      h('div', { class: 'vw-body' }, this.stage, this.panelEl),
    );
    this.tab = 'look';
    this.buildToolbar();
    this.bindStage();
    this.bindDivider();
    // Keys are heard on the document while the viewer is open, so they work even when focus has
    // dropped to <body>. The dropdown lists handle their own keys.
    const onKey = (event) => !event.target.closest?.('.dd-list') && (this.root.contains(event.target) || event.target === document.body) && this.onKey(event);
    document.addEventListener('keydown', onKey);
    this.cleanups.push(() => document.removeEventListener('keydown', onKey));
    this.renderTabs();
    // On phones the file pickers live at the top of the sheet; the top bar keeps only the title.
    const narrow = matchMedia('(max-width: 760px)');
    const place = () => (narrow.matches ? this.panelEl.insertBefore(this.sourceBox, this.tabs) : top.insertBefore(this.sourceBox, top.querySelector('.vw-actions')));
    place();
    narrow.addEventListener('change', place);
    this.cleanups.push(() => narrow.removeEventListener('change', place));
  }

  stageMessage(text) {
    this.stage.append(h('div', { class: 'vw-status is-error vw-status-wide', role: 'alert' }, h('p', { class: 'vw-status-title', text: 'The viewer can’t show this' }), h('p', { class: 'vw-status-meta', text })));
  }

  inertPage() {
    this.inerted = [];
    for (const el of document.body.children) {
      if (el === this.root || el.classList.contains('dd-list') || el.inert) continue;
      el.inert = true;
      this.inerted.push(el);
    }
  }

  // Top bar: the model's name, where the file came from, and which file(s) are shown.
  syncTop() {
    if (this.closed) return;
    const comparing = this.comparing();
    this.originEl.textContent = comparing ? 'Comparing two files with the camera linked' : this.a?.originText() ?? '';
    const restore = keepFocus(this.sourceBox);
    this.sourceBox.replaceChildren();
    const many = this.sources.length > 1;
    const options = (side) =>
      this.sources.map((s) => ({ value: s.id, label: s.label, hint: s.detail }));
    if (many) {
      const pickA = dropdown({ label: comparing ? 'Left' : 'Showing', value: this.a?.source?.id ?? null, options: options('a'), size: 'small', onChange: (id) => this.chooseSource('a', id) });
      if (comparing) this.sourceBox.append(h('span', { class: 'vw-side-tag', text: 'Left' }));
      this.sourceBox.append(pickA);
      if (comparing) {
        const pickB = dropdown({ label: 'Right', value: this.b.source?.id ?? null, options: options('b'), size: 'small', onChange: (id) => this.chooseSource('b', id) });
        const layout = h(
          'div',
          { class: 'vw-seg', role: 'group', 'aria-label': 'Comparison layout' },
          h('button', { type: 'button', 'aria-pressed': String(this.settings.layout === 'split'), text: 'Split', onclick: () => this.set({ layout: 'split' }) || this.syncTop() }),
          h('button', { type: 'button', 'aria-pressed': String(this.settings.layout === 'side'), text: 'Side by side', onclick: () => this.set({ layout: 'side' }) || this.syncTop() }),
        );
        this.sourceBox.append(h('span', { class: 'vw-side-tag', text: 'Right' }), pickB, layout);
      }
      this.sourceBox.append(
        h('button', {
          type: 'button',
          class: 'btn vw-compare-btn',
          'aria-pressed': String(comparing),
          title: 'Compare (C)',
          onclick: () => this.toggleCompare(),
        }, icon('compare', 16), comparing ? 'Stop comparing' : 'Compare'),
      );
    } else if (this.a?.source) {
      this.sourceBox.append(h('span', { class: 'vw-source-name', text: this.a.source.label }));
    }
    restore();
    const full = Boolean(document.fullscreenElement);
    this.fullscreenBtn.replaceChildren(icon(full ? 'shrink' : 'expand'));
    this.fullscreenBtn.setAttribute('aria-label', full ? 'Leave full screen' : 'Full screen');
  }

  toggleCompare() {
    if (this.comparing()) return this.setCompare(null);
    const other = this.sources.find((s) => s.id !== this.a.source?.id);
    if (other) this.setCompare(other);
  }

  buildToolbar() {
    this.viewMenu = dropdown({
      label: 'Camera view',
      text: 'View',
      mode: 'menu',
      size: 'small',
      className: 'vw-dd',
      options: [
        ...VIEWS.map((v) => ({ value: v.value, label: v.label, hint: `Key ${v.key}` })),
        { value: 'frame', label: 'Frame the model', hint: 'Key F', separator: true },
        { value: 'reset', label: 'Reset view', hint: 'Key R' },
      ],
      onChange: (value) => (value === 'frame' ? this.frame() : value === 'reset' ? this.resetView() : this.view(value)),
    });
    this.modeMenu = dropdown({
      label: 'Render mode',
      value: this.settings.mode,
      size: 'small',
      className: 'vw-dd',
      options: MODES,
      onChange: (mode) => this.set({ mode }),
    });
    this.projBtn = h('button', { type: 'button', class: 'vw-tbtn', 'aria-pressed': 'false', title: 'Orthographic (O)', onclick: () => this.setProjection(!this.camera.isOrthographicCamera) });
    this.rotateBtn = h('button', { type: 'button', class: 'vw-tbtn', 'aria-pressed': 'false', title: 'Turn by itself (A)', 'aria-label': 'Turn by itself', onclick: () => this.set({ autoRotate: !this.settings.autoRotate }) }, icon('rotate'));
    this.wireBtn = h('button', { type: 'button', class: 'vw-tbtn', 'aria-pressed': 'false', title: 'Wireframe over the model (W)', 'aria-label': 'Wireframe overlay', onclick: () => this.toggleWire() }, icon('wire'));
    this.measureBtn = h('button', { type: 'button', class: 'vw-tbtn', 'aria-pressed': 'false', title: 'Measure between two points (T)', 'aria-label': 'Measure', onclick: () => this.toggleMeasure() }, icon('ruler'));
    this.resetBtn = h('button', { type: 'button', class: 'vw-tbtn vw-reset', title: 'Reset view (R)', 'aria-label': 'Reset view', onclick: () => this.resetView() }, icon('reset'));
    this.toolbar.append(this.viewMenu, this.resetBtn, this.projBtn, this.rotateBtn, h('span', { class: 'vw-tsep', 'aria-hidden': 'true' }), this.modeMenu, this.wireBtn, this.measureBtn);
  }

  syncToolbar() {
    if (!this.projBtn) return;
    const ortho = Boolean(this.camera?.isOrthographicCamera);
    this.projBtn.replaceChildren(icon(ortho ? 'ortho' : 'perspective'));
    this.projBtn.setAttribute('aria-pressed', String(ortho));
    this.projBtn.setAttribute('aria-label', ortho ? 'Orthographic: on' : 'Orthographic: off');
    this.rotateBtn.setAttribute('aria-pressed', String(this.settings.autoRotate));
    this.wireBtn.setAttribute('aria-pressed', String(Boolean(this.targetLook().look.wireframe)));
    this.wireBtn.disabled = this.settings.mode === 'wireframe';
    this.measureBtn.setAttribute('aria-pressed', String(this.measuring));
    this.modeMenu.setValue(this.settings.mode);
  }

  bindStage() {
    let down = null;
    this.canvas.addEventListener('pointerdown', (event) => {
      down = { x: event.clientX, y: event.clientY, t: performance.now() };
    });
    this.canvas.addEventListener('pointerup', (event) => {
      if (!down) return;
      const still = Math.hypot(event.clientX - down.x, event.clientY - down.y) < 5 && performance.now() - down.t < 600;
      down = null;
      if (!still) return;
      if (this.focusPicking) {
        const found = this.hit(event.clientX, event.clientY);
        if (!found?.point) return this.say('Click on the model itself to focus there. Esc to stop.');
        if (this.hasTargets() && found.slot !== this.lookSlot()) this.selectLookSide(found.slot);
        this.setLook({ dofFocus: found.point.toArray().map((v) => Math.round(v * 1e6) / 1e6) });
        this.toggleFocusPick(false);
        this.flash('Focused there.');
        return;
      }
      // A click on a pane (not a drag) makes it the one the Look panel shows.
      if (!this.measuring) {
        if (this.hasTargets()) {
          const at = this.pick(event.clientX, event.clientY);
          if (at) this.selectLookSide(at.slot);
        }
        return;
      }
      const found = this.hit(event.clientX, event.clientY);
      if (!found?.point) return this.say('Click on the model itself to place a point.');
      const distance = found.slot.addMeasurePoint(found.point, this.theme);
      this.say(distance == null ? 'Now click a second point.' : `${length(distance)} between the two points. Click again to start another.`);
      this.dirty = true;
    });
    this.canvas.addEventListener('dblclick', (event) => {
      if (this.measuring) return;
      const found = this.hit(event.clientX, event.clientY);
      if (!found) return;
      if (!found.point) return this.frame();
      // Focus on that point: keep the camera's distance and angle, move what it looks at.
      const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(0.7);
      this.moveTo({ position: found.point.clone().add(offset), target: found.point.clone() });
    });

    // The split divider: drag it, or use the arrow keys.
    const moveSplit = (clientX) => {
      const rect = this.stage.getBoundingClientRect();
      this.split = THREE.MathUtils.clamp((clientX - rect.left) / rect.width, 0.05, 0.95);
      this.layoutStatus();
      this.dirty = true;
    };
    this.splitter.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.splitter.setPointerCapture(event.pointerId);
      this.splitter.classList.add('is-dragging');
      const move = (e) => moveSplit(e.clientX);
      const up = () => {
        this.splitter.classList.remove('is-dragging');
        this.splitter.removeEventListener('pointermove', move);
        this.splitter.removeEventListener('pointerup', up);
        this.splitter.removeEventListener('pointercancel', up);
      };
      this.splitter.addEventListener('pointermove', move);
      this.splitter.addEventListener('pointerup', up);
      this.splitter.addEventListener('pointercancel', up);
    });
    this.splitter.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 0.1 : 0.02;
      const keys = { ArrowLeft: -step, ArrowRight: step, Home: -1, End: 1 };
      if (!(event.key in keys)) return;
      event.preventDefault();
      event.stopPropagation();
      this.split = THREE.MathUtils.clamp(this.split + keys[event.key], 0.05, 0.95);
      this.layoutStatus();
      this.dirty = true;
    });
  }

  say(text) {
    this.hint.hidden = false;
    this.hint.replaceChildren(
      ...[
        h('span', { text }),
        this.measuring && h('button', { type: 'button', class: 'btn btn-text', text: 'Clear', onclick: () => this.clearMeasures() }),
        this.measuring && h('button', { type: 'button', class: 'btn btn-text', text: 'Done', onclick: () => this.toggleMeasure(false) }),
      ].filter(Boolean),
    );
  }

  clearMeasures() {
    this.a.clearMeasures();
    this.b.clearMeasures();
    this.say('Click two points on the model to measure between them.');
    this.dirty = true;
  }

  toggleMeasure(on = !this.measuring) {
    if (on && this.focusPicking) this.toggleFocusPick(false);
    this.measuring = on;
    this.stage.classList.toggle('is-measuring', on);
    if (on) {
      this.set({ autoRotate: false });
      this.say('Click two points on the model to measure between them.');
    } else {
      // Measurements belong to measuring: leaving it clears them, so nothing lingers on the model.
      this.a.clearMeasures();
      this.b.clearMeasures();
      this.hint.hidden = true;
      this.dirty = true;
    }
    this.syncToolbar();
  }

  // ---- animation ----------------------------------------------------------------------------------

  renderAnimationBar() {
    const slot = this.a;
    const clips = slot.info?.animations ?? [];
    this.animBar.hidden = !clips.length;
    if (!clips.length) return this.animBar.replaceChildren();
    const play = h('button', { type: 'button', class: 'vw-tbtn', 'aria-label': this.playing ? 'Pause' : 'Play', title: 'Play or pause (Space)', onclick: () => this.togglePlay() }, icon(this.playing ? 'pause' : 'play'));
    const clip = dropdown({
      label: 'Animation',
      value: this.clipName,
      size: 'small',
      className: 'vw-dd',
      options: clips.map((c) => ({ value: c.name, label: c.name, hint: `${c.duration.toFixed(1)} s` })),
      onChange: (name) => {
        this.clipName = name;
        for (const s of [this.a, this.b]) s.playClip(name, { play: this.playing });
        this.paintScrubber();
        this.dirty = true;
      },
    });
    this.scrubber = h('input', {
      type: 'range',
      class: 'vw-range vw-scrub',
      min: '0',
      max: '1000',
      value: '0',
      'aria-label': 'Animation time',
      oninput: () => {
        const action = this.a.action;
        if (!action) return;
        const t = (Number(this.scrubber.value) / 1000) * action.getClip().duration;
        for (const s of [this.a, this.b]) {
          if (!s.action) continue;
          s.action.time = Math.min(t, s.action.getClip().duration);
          s.mixer.update(0);
          s.shadowDirty = true;
        }
        this.paintScrubber(true);
        this.dirty = true;
      },
    });
    this.timeEl = h('span', { class: 'vw-time num' });
    const speed = dropdown({
      label: 'Speed',
      value: this.speed,
      size: 'small',
      className: 'vw-dd vw-dd-speed',
      options: [0.25, 0.5, 1, 1.5, 2].map((v) => ({ value: v, label: `${v}×` })),
      onChange: (v) => (this.speed = v),
    });
    this.playBtn = play;
    this.animBar.replaceChildren(play, clips.length > 1 ? clip : h('span', { class: 'vw-clip-name', text: clips[0].name }), this.scrubber, this.timeEl, speed);
    this.paintScrubber();
  }

  togglePlay() {
    if (!this.a.action) return;
    this.playing = !this.playing;
    for (const s of [this.a, this.b]) if (s.action) s.action.paused = !this.playing;
    this.playBtn?.replaceChildren(icon(this.playing ? 'pause' : 'play'));
    this.playBtn?.setAttribute('aria-label', this.playing ? 'Pause' : 'Play');
  }

  paintScrubber(fromInput = false) {
    const action = this.a.action;
    if (!action || !this.scrubber) return;
    const duration = action.getClip().duration || 1;
    const t = action.time % duration;
    if (!fromInput) this.scrubber.value = String(Math.round((t / duration) * 1000));
    this.timeEl.textContent = `${seconds(t)} / ${seconds(duration)}`;
  }

  // ---- the panel: Look · Info · Scene -------------------------------------------------------------

  renderTabs() {
    const tabs = [
      ['look', 'Look'],
      ['materials', 'Materials'],
      ['info', 'Info'],
      ['scene', 'Scene'],
    ];
    if (this.tabs.children.length) {
      // Update in place, so the tab that has focus keeps it.
      for (const el of this.tabs.children) {
        const selected = el.id === `vw-tab-${this.tab}`;
        el.setAttribute('aria-selected', String(selected));
        el.tabIndex = selected ? 0 : -1;
      }
      this.panelBody.setAttribute('aria-labelledby', `vw-tab-${this.tab}`);
      return;
    }
    this.tabs.replaceChildren(
      ...tabs.map(([id, label]) =>
        h('button', {
          type: 'button',
          role: 'tab',
          class: 'vw-tab',
          id: `vw-tab-${id}`,
          'aria-selected': String(this.tab === id),
          tabindex: this.tab === id ? '0' : '-1',
          text: label,
          onclick: () => this.showTab(id),
          onkeydown: (event) => {
            const i = tabs.findIndex(([t]) => t === id);
            const next = event.key === 'ArrowRight' ? i + 1 : event.key === 'ArrowLeft' ? i - 1 : null;
            if (next === null) return;
            event.preventDefault();
            const [target] = tabs[(next + tabs.length) % tabs.length];
            this.showTab(target);
            this.tabs.querySelector(`#vw-tab-${target}`)?.focus();
          },
        }),
      ),
    );
    this.panelBody.setAttribute('aria-labelledby', `vw-tab-${this.tab}`);
  }

  showTab(id) {
    if (this.tab === 'materials' && id !== 'materials' && this.renderer) {
      // A material lit up in the Materials panel goes dark with it.
      for (const slot of [this.a, this.b]) slot.highlight([]);
      this.dirty = true;
    }
    this.tab = id;
    this.renderTabs();
    this.renderPanel();
    this.panelBody.scrollTop = 0;
  }

  renderPanel() {
    if (this.closed) return;
    const body = this.tab === 'look' ? this.lookPanel() : this.tab === 'materials' ? (this.materialsCtl?.panel() ?? h('p', { class: 'vw-muted vw-pad', text: 'No 3D view.' })) : this.tab === 'info' ? this.infoPanel() : this.scenePanel();
    keepFocus(this.panelBody, () => this.panelBody.replaceChildren(...[].concat(body).filter(Boolean)));
  }

  lookPanel() {
    // The panel shows one target's look: the viewer's, or (when the target pane draws its own settings)
    // that pane's, layered. Every control reads and writes that look, so they show what the pane draws.
    const editing = this.paneEditing();
    const { look: s, origin } = this.targetLook();
    const cur = () => this.targetLook().look; // fresh, for controls that read again after a change
    const start = editing ? paneLook(this.settings, editing.paneScene.read.settings).look : this.startLook(); // what each control resets to
    const sourceName = editing?.paneScene.label === 'Sketchfab settings' ? 'Sketchfab' : 'this file’s settings';
    // A quiet mark on a value that comes from the file's own settings (not colour alone: a dot, words
    // for screen readers, a tooltip).
    const mark = (...keys) =>
      editing && keys.some((k) => origin[k] === 'scene')
        ? h('span', { class: 'vw-from', title: `From ${sourceName}` }, h('span', { class: 'vw-from-dot', 'aria-hidden': 'true' }), h('span', { class: 'vw-sr', text: ` (from ${sourceName})` }))
        : null;
    const near = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : same(a, b));
    const resetButton = (label, isDefault, onReset) =>
      h('button', { type: 'button', class: 'vw-reset-field', 'aria-label': `Reset ${label}`, title: 'Reset', hidden: isDefault, onclick: onReset }, icon('reset', 14));
    // A slider. get/put read and write the value (put saves it); base is where its reset goes.
    // Sliders whose short label repeats in the panel get a full name for screen readers.
    const SPOKEN = { aoIntensity: 'Ambient occlusion strength', bloomStrength: 'Bloom strength', ssrIntensity: 'Reflections strength', vignetteAmount: 'Vignette amount', grainAmount: 'Grain amount', chromaticAmount: 'Aberration amount' };
    const range = ({ label, min, max, step, get, put, base, format, key, name = SPOKEN[key] ?? label }) => {
      const value = get();
      const out = h('output', { class: 'vw-out num', text: format(value) });
      const reset = resetButton(name, near(value, base), () => (put(base), this.renderPanel()));
      const input = h('input', {
        type: 'range',
        class: 'vw-range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(value),
        'aria-label': name,
        oninput: () => {
          const v = Number(input.value);
          out.textContent = format(v);
          reset.hidden = near(v, base);
          put(v);
        },
      });
      return h('div', { class: 'vw-field' }, h('div', { class: 'vw-field-head' }, h('span', {}, label, key && mark(key)), h('span', { class: 'vw-field-end' }, reset, out)), input);
    };
    const keyRange = (key, label, min, max, step, format) => range({ label, min, max, step, get: () => cur()[key], put: (v) => this.setLook({ [key]: v }), base: start[key], format, key });
    const switchEl = ({ label, hint, get, put, rerender = false, marked = null }) =>
      h(
        'button',
        {
          type: 'button',
          role: 'switch',
          class: 'vw-switch',
          'aria-checked': String(Boolean(get())),
          onclick: (event) => {
            put(!get());
            event.currentTarget.setAttribute('aria-checked', String(Boolean(get())));
            if (rerender) this.renderPanel();
          },
        },
        h('span', { class: 'vw-switch-words' }, h('span', {}, label, marked), hint && h('span', { class: 'vw-muted', text: hint })),
        h('span', { class: 'vw-switch-track', 'aria-hidden': 'true' }, h('i')),
      );
    const toggle = (label, key, hint, rerender = false) => switchEl({ label, hint, get: () => cur()[key], put: (v) => this.setLook({ [key]: v }), rerender, marked: mark(key) });
    const pick = (label, key, options, after) =>
      h(
        'div',
        { class: 'vw-field' },
        h('div', { class: 'vw-field-head' }, h('span', { class: 'vw-field-label' }, label, mark(key)), h('span', { class: 'vw-field-end' }, resetButton(label, same(s[key], start[key]), () => (this.setLook({ [key]: start[key] }), this.renderPanel())))),
        dropdown({ label, value: s[key], options, onChange: (v) => (this.setLook({ [key]: v }), after?.()), size: 'small', className: 'vw-dd vw-dd-wide' }),
      );
    const signed = (digits, unit = '') => (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}${unit}`;
    const percent = (v) => `${Math.round(v * 100)}%`;
    const times = (v) => `${v.toFixed(2)}×`;
    const degrees = (v) => `${Math.round(v)}°`;

    // Lights: on or off, colour, strength, and where they come from.
    const LIGHT_NAMES = ['Key light', 'Fill light', 'Rim light'];
    const putLight = (i, field, value) => this.setLook({ lights: cur().lights.map((l, j) => (j === i ? { ...l, [field]: value } : l)) });
    const lightBlock = (light, i) => {
      const name = LIGHT_NAMES[i];
      const base = start.lights[i];
      const colour = h('input', { type: 'color', class: 'vw-color', value: light.color, 'aria-label': `${name} colour`, oninput: (event) => putLight(i, 'color', event.target.value) });
      return h(
        'div',
        { class: `vw-light${light.enabled ? ' is-on' : ''}` },
        switchEl({ label: name, hint: light.enabled ? null : 'Off', get: () => cur().lights[i].enabled, put: (v) => putLight(i, 'enabled', v), rerender: true, marked: mark('lights') }),
        light.enabled && [
          h('label', { class: 'vw-field vw-field-row' }, h('span', { text: 'Colour' }), h('span', { class: 'vw-field-end' }, resetButton(`${name} colour`, same(light.color, base.color), () => (putLight(i, 'color', base.color), this.renderPanel())), colour)),
          range({ label: 'Strength', name: `${name} strength`, min: 0, max: 10, step: 0.05, get: () => cur().lights[i].intensity, put: (v) => putLight(i, 'intensity', v), base: base.intensity, format: (v) => v.toFixed(2) }),
          range({ label: 'From the side', name: `${name} from the side`, min: -180, max: 180, step: 1, get: () => cur().lights[i].azimuth, put: (v) => putLight(i, 'azimuth', v), base: base.azimuth, format: (v) => `${Math.round(v)}° ${Math.abs(v) < 1 ? 'front' : Math.abs(v) > 179 ? 'back' : v > 0 ? 'right' : 'left'}` }),
          range({ label: 'Height', name: `${name} height`, min: -90, max: 90, step: 1, get: () => cur().lights[i].elevation, put: (v) => putLight(i, 'elevation', v), base: base.elevation, format: (v) => `${Math.round(v)}°` }),
        ],
      );
    };

    const comparing = this.comparing();
    const sideBySide = comparing && s.layout === 'side';
    const heavy = this.heavy;
    const hasOwnNow = () => Object.keys(this.modelLook ?? {}).length > 0;
    const overridesNow = () => Object.keys(editing?.paneScene?.overrides ?? {}).length;
    const hasOwn = hasOwnNow();
    const builtInDiffers = LOOK.some((k) => !same(this.startLook()[k], DEFAULTS[k]));
    const target = this.lookSlot();
    const sideName = (slot) => (slot === this.b ? 'Right' : 'Left');
    const overrides = overridesNow();
    const fromScene = editing && Object.values(origin).includes('scene');
    const describe = (hasOwn, overrides) => editing
      ? `${comparing ? `The ${sideName(target).toLowerCase()} side` : 'This file'} shows its ${editing.paneScene.label}${overrides ? `, with ${overrides === 1 ? 'one change' : `${overrides} changes`} of yours` : ''}; anything they don’t set comes from your look. Changes here are kept for this file alone.`
      : hasOwn
        ? 'This model has its own look; changes here are kept for it.'
        : this.imported
          ? 'This model starts from its own saved scene.'
          : builtInDiffers
            ? 'Your default look. Changes here are kept for this model.'
            : 'The standard look. Changes here are kept for this model.';
    const whereFrom = describe(hasOwn, overrides);
    const colour = h('input', { type: 'color', class: 'vw-color', value: s.bgColor, 'aria-label': 'Background colour', oninput: (event) => this.setLook({ bgColor: event.target.value }) });
    const gridNote = this.a.gridCell ? `Squares of ${length(this.a.gridCell)}` : null;
    const presetOn = this.presetOn();
    // The panel's head (where the look comes from, "Sketchfab-like", the resets) follows every change,
    // a slider's included, without rebuilding the panel under the pointer.
    const head = {};
    const paintPreset = (on) => {
      head.preset.className = `btn vw-preset${on ? ' is-on' : ''}`;
      head.preset.setAttribute('aria-pressed', String(on));
      head.preset.title = on ? 'On: this look is Sketchfab-like. Press to go back to the look before.' : 'Studio light, soft shadows in the corners, a little sharpening and stronger colour';
      head.preset.replaceChildren(...[on && icon('check', 16), h('span', { text: on ? 'Sketchfab-like · On' : 'Sketchfab-like' })].filter(Boolean));
    };
    this.syncLookHead = () => {
      // The panel's target changed (a pane's file switched, its settings turned off): it is drawn anew.
      if (!head.preset?.isConnected || this.paneEditing() !== editing) return;
      const own = hasOwnNow();
      const changes = overridesNow();
      paintPreset(this.presetOn());
      head.reset.disabled = !own;
      if (head.resetPane) head.resetPane.disabled = !changes;
      head.where.textContent = describe(own, changes);
    };
    head.preset = h('button', { type: 'button', class: 'btn vw-preset', onclick: () => this.togglePreset() });
    paintPreset(presetOn);

    // The kit the effect and model controls are built with (web/viewer-effects.js, web/viewer-shading.js).
    const ui = {
      h, icon, range, keyRange, toggle, pick, switchEl, resetButton, mark, cur, start, same,
      put: (patch) => this.setLook(patch),
      rerender: () => this.renderPanel(),
      reducedMotion: () => Boolean(this.motion?.matches ?? reduceMotion()),
    };
    const needs = effectNeeds(s, { shaded: this.shaded(), sideBySide });
    const focusInfo = () => {
      // The camera as it is now: read on every call, so the slider follows orbiting, a switch of lens
      // and a turn of the model after the panel was drawn.
      const live = () => {
        const cam = this.camera;
        return {
          centre: this.controls?.target ?? new THREE.Vector3(),
          forward: cam ? cam.getWorldDirection(new THREE.Vector3()) : new THREE.Vector3(0, 0, -1),
          from: cam?.position.clone() ?? new THREE.Vector3(),
        };
      };
      const along = (p) => {
        const { from, forward } = live();
        return p.clone().sub(from).dot(forward);
      };
      const pointOf = (f) => (f ? new THREE.Vector3().fromArray(f) : live().centre.clone());
      const centre = live().centre;
      const now = along(pointOf(cur().dofFocus));
      const base = along(centre);
      const r = this.radius ?? 1;
      const min = Math.max(1e-4, r * 0.02);
      const max = Math.max(base * 3, now * 1.25, r * 4);
      return {
        text: cur().dofFocus ? `On a point you picked, ${length(Math.max(0, now))} in front of the camera.` : `On the centre of the view, ${length(Math.max(0, base))} away; it follows as you move.`,
        min,
        max,
        step: (max - min) / 500,
        distance: () => THREE.MathUtils.clamp(along(pointOf(cur().dofFocus)), min, max),
        pointAt: (d) => {
          const { from, forward } = live();
          return from.add(forward.multiplyScalar(d)).toArray().map((v) => Math.round(v * 1e6) / 1e6);
        },
        baseDistance: THREE.MathUtils.clamp(base, min, max),
        format: (d) => length(d),
      };
    };
    const modelInfo = { vertexColors: Boolean(target.info?.vertexColors), points: (target.info?.stats.points ?? 0) > 0 };

    return [
      this.hasTargets() && this.targetsGroup(),
      h(
        'section',
        { class: 'vw-section vw-presets' },
        (head.where = h('p', { class: 'vw-muted', text: whereFrom })),
        fromScene && h('p', { class: 'vw-muted vw-from-legend' }, h('span', { class: 'vw-from-dot', 'aria-hidden': 'true' }), ` marks a value from ${sourceName}.`),
        target.source && target.paneScene && switchEl({
          label: target.paneScene.label,
          hint: target.paneScene.active ? 'On: this side draws them, with your changes' : 'Off: this side draws your default look',
          get: () => target.paneScene.active,
          put: (v) => this.setPaneActive(target, v),
        }),
        h(
          'div',
          { class: 'vw-preset-row' },
          head.preset,
          h('button', {
            type: 'button',
            class: 'btn',
            text: 'Save as my default',
            title: editing ? 'Saves the look this side shows (its Sketchfab settings with your changes) as the starting look for other models. This model’s default look stays as it is.' : 'Makes this look the starting look for every model you haven’t changed',
            onclick: () => this.saveAsDefault(),
          }),
          editing && (head.resetPane = h('button', { type: 'button', class: 'btn btn-text', text: `Reset to ${editing.paneScene.label}`, title: `Drop your changes on this side and show its ${editing.paneScene.label} as they are`, disabled: !overrides, onclick: () => this.resetPane() })),
          (head.reset = h('button', { type: 'button', class: 'btn btn-text', text: 'Reset', title: this.imported ? 'Back to this model’s saved scene' : editing ? 'Back to your default look for this model (what the other side shows, and what Sketchfab’s settings don’t set here)' : 'Back to your default look', disabled: !hasOwn, onclick: () => this.resetLook() })),
        ),
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Lighting' }),
        pick('Environment', 'env', Object.entries(ENVIRONMENTS).map(([value, e]) => ({ value, label: e.label, hint: e.hint, separator: value === 'hdri-studio' }))),
        keyRange('envIntensity', 'Environment strength', 0, 4, 0.05, times),
        keyRange('envRotation', 'Rotate the light', 0, 360, 1, degrees),
        h('div', { class: 'vw-lights' }, s.lights.map(lightBlock)),
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Model' }),
        this.settings.mode !== 'lit' && h('p', { class: 'vw-muted', text: 'The render mode in the toolbar shows something else; shading shows in Lit.' }),
        modelControls(ui, { s, model: modelInfo, baked: target.baked ?? IDENTITY, themeWire: `#${this.theme?.wire.getHexString(THREE.SRGBColorSpace) ?? '1b1a19'}` }),
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Effects' }),
        toggle('Ambient occlusion', 'ao', sideBySide ? 'Not shown side by side; use Split' : 'Soft shadow in creases and corners', true),
        s.ao && [keyRange('aoIntensity', 'Strength', 0, 1, 0.05, percent), keyRange('aoRadius', 'Reach', 0.02, 1, 0.01, (v) => `${Math.round(v * 100)}% of the model`)],
        heavy && s.ao && h('p', { class: 'vw-muted', text: 'A heavy model: occlusion is worked out at half resolution to keep it smooth.' }),
        toggle('Bloom', 'bloom', 'Bright parts glow', true),
        s.bloom && [keyRange('bloomStrength', 'Strength', 0, 3, 0.05, times), keyRange('bloomRadius', 'Spread', 0, 1, 0.05, percent), keyRange('bloomThreshold', 'From brightness', 0, 4, 0.05, (v) => v.toFixed(2))],
        keyRange('sharpen', 'Sharpen', 0, 1, 0.05, percent),
        toggle('Vignette', 'vignette', 'Darker corners', true),
        s.vignette && [keyRange('vignetteAmount', 'Amount', 0, 1, 0.05, percent), keyRange('vignetteHardness', 'Hardness', 0, 1, 0.05, percent)],
        effectControls(ui, { s, needs, heavy, focusing: Boolean(this.focusPicking), onFocusPick: () => this.toggleFocusPick(), focusInfo }),
        toggle('Smooth edges (SMAA)', 'smaa', 'With effects on; without, the graphics card smooths edges'),
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Colour' }),
        keyRange('exposure', 'Exposure', -3, 3, 0.1, signed(1, ' EV')),
        pick('Tone mapping', 'toneMapping', Object.entries(TONE_MAPPINGS).map(([value, t]) => ({ value, label: t.label, hint: t.hint }))),
        keyRange('saturation', 'Saturation', 0, 2, 0.05, times),
        keyRange('contrast', 'Contrast', -1, 1, 0.05, signed(2)),
        keyRange('brightness', 'Brightness', -0.5, 0.5, 0.01, signed(2)),
        balanceControls(ui, { s, range: this.balanceRange, onRange: (r) => ((this.balanceRange = r), this.renderPanel()) }),
        h('p', { class: 'vw-muted', text: 'Applied after tone mapping, as on Sketchfab.' }),
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Camera' }),
        keyRange('fov', 'Field of view', 10, 90, 1, degrees),
        h('p', { class: 'vw-muted', text: 'Narrow looks like a long lens, wide exaggerates depth. Orthographic (O) removes perspective altogether.' }),
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Background' }),
        pick('Background', 'background', Object.entries(BACKGROUNDS).map(([value, label]) => ({ value, label, hint: value === 'transparent' ? 'For screenshots' : null })), () => this.renderPanel()),
        s.background === 'color' && h('label', { class: 'vw-field vw-field-row' }, h('span', {}, 'Colour', mark('bgColor')), h('span', { class: 'vw-field-end' }, resetButton('Background colour', same(s.bgColor, start.bgColor), () => (this.setLook({ bgColor: start.bgColor }), this.renderPanel())), colour)),
        s.background === 'environment' && keyRange('envBlur', 'Blur', 0, 1, 0.01, percent),
        toggle('Ground shadow', 'shadow', null, true),
        s.shadow && [keyRange('shadowOpacity', 'Shadow strength', 0, 1, 0.05, percent), keyRange('shadowSoftness', 'Shadow softness', 0, 1, 0.01, percent)],
      ),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: 'Helpers' }),
        toggle('Grid', 'grid', gridNote),
        toggle('Axes', 'axes', 'X red, Y green, Z blue, at the origin'),
        toggle('Bounding box', 'bounds'),
        toggle('Dimensions', 'dimensions', 'Width, height and depth of the box'),
      ),
      !editing && builtInDiffers && h('button', { type: 'button', class: 'btn btn-text vw-reset-look', text: 'Use the standard look', title: 'The viewer’s built-in look, for this model', onclick: () => this.resetLook({ builtIn: true }) }),
    ];
  }

  infoPanel() {
    const slots = [this.a, this.b].filter((s) => s.source);
    const ready = slots.filter((s) => s.info);
    if (!ready.length) return h('p', { class: 'vw-muted vw-pad', text: slots.some((s) => s.state === 'loading') ? 'The numbers appear once the model is loaded.' : 'Nothing loaded.' });
    const both = ready.length === 2;
    const row = (label, get, { better, fmt = (v) => v } = {}) => {
      const values = ready.map((s) => get(s.info, s));
      let delta = null;
      if (both && typeof values[0] === 'number' && typeof values[1] === 'number' && values[0] > 0 && values[0] !== values[1]) {
        const pct = Math.round(((values[1] - values[0]) / values[0]) * 100);
        delta = h('span', { class: `vw-delta${better === 'less' && pct < 0 ? ' is-less' : ''}`, text: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%` });
      }
      return h('tr', {}, h('th', { scope: 'row', text: label }), ...values.map((v, i) => h('td', { class: 'num' }, v == null || v === '' ? '—' : fmt(v), i === 1 ? delta : null)));
    };
    const size = (info) => `${length(info.size.x)} × ${length(info.size.y)} × ${length(info.size.z)}`;
    const summary = h(
      'table',
      { class: `vw-table${both ? ' is-two' : ''}` },
      both && h('thead', {}, h('tr', {}, h('td'), ...ready.map((s) => h('th', { scope: 'col', text: s.source.label })))),
      h(
        'tbody',
        {},
        row('File size', (i) => i.fileBytes, { better: 'less', fmt: bytes }),
        row('Format', (i) => (i.version ? `${i.container} · glTF ${i.version}` : i.container)),
        row('Triangles', (i) => i.stats.triangles, { better: 'less', fmt: count }),
        row('Vertices', (i) => i.stats.vertices, { better: 'less', fmt: count }),
        row('Meshes', (i) => i.stats.meshes, { fmt: count }),
        row('Nodes', (i) => i.stats.nodes, { fmt: count }),
        row('Materials', (i) => i.materials.length, { fmt: count }),
        row('Textures', (i) => i.textures.length, { fmt: count }),
        row('Texture memory', (i) => Math.round(i.gpuBytes), { better: 'less', fmt: (v) => `≈ ${bytes(v)}` }),
        row('Animations', (i) => i.animations.length, { fmt: count }),
        (ready.some((s) => s.info.stats.skinned) || ready.some((s) => s.info.stats.morphs)) && row('Rigged', (i) => [i.stats.skinned && `${i.stats.skinned} skinned`, i.stats.morphs && `${i.stats.morphs} with morphs`].filter(Boolean).join(', ') || 'No'),
        row('Size (W × H × D)', (i) => size(i)),
        row('Made with', (i) => i.generator ?? '—'),
      ),
    );
    const sections = [h('section', { class: 'vw-section' }, h('h3', { text: 'Model' }), summary, h('p', { class: 'vw-muted', text: 'Sizes assume glTF’s unit, the metre. Texture memory is what the graphics card holds, mipmaps included.' }))];
    for (const slot of ready) {
      const { info } = slot;
      const prefix = both ? `${slot.source.label}: ` : '';
      sections.push(
        h(
          'section',
          { class: 'vw-section' },
          h('h3', { text: `${prefix}Textures` }),
          info.textures.length
            ? h(
                'ul',
                { class: 'vw-list' },
                info.textures.map((t) =>
                  h(
                    'li',
                    { class: 'vw-tex' },
                    h('span', { class: 'vw-tex-name', title: t.name, text: t.name }),
                    h('span', { class: 'vw-muted', text: t.slots.join(', ') }),
                    h('span', { class: 'num vw-tex-facts', text: [t.width && `${t.width} × ${t.height}`, t.format, t.byteLength ? bytes(t.byteLength) : null].filter(Boolean).join(' · ') }),
                  ),
                ),
              )
            : h('p', { class: 'vw-muted', text: 'No textures.' }),
        ),
      );
      if (info.animations.length) {
        sections.push(h('section', { class: 'vw-section' }, h('h3', { text: `${prefix}Animations` }), h('ul', { class: 'vw-list' }, info.animations.map((a) => h('li', { class: 'vw-row' }, h('span', { text: a.name }), h('span', { class: 'num vw-muted', text: `${a.duration.toFixed(2)} s` }))))));
      }
      const ext = [...new Set([...info.extensionsUsed, ...info.extensionsRequired])];
      sections.push(
        h(
          'section',
          { class: 'vw-section' },
          h('h3', { text: `${prefix}glTF extensions` }),
          ext.length ? h('ul', { class: 'vw-chips' }, ext.map((e) => h('li', { class: info.extensionsRequired.includes(e) ? 'is-required' : '', title: info.extensionsRequired.includes(e) ? 'Required to read the file' : 'Used', text: e }))) : h('p', { class: 'vw-muted', text: 'None: plain glTF 2.0.' }),
          h('p', { class: 'vw-muted', text: slot.originText() }),
        ),
      );
    }
    return sections;
  }

  scenePanel() {
    const comparing = this.comparing();
    const slot = comparing && this.sceneSide === 'b' ? this.b : this.a;
    const out = [];
    if (comparing) {
      out.push(
        h(
          'div',
          { class: 'vw-seg vw-seg-wide', role: 'group', 'aria-label': 'Which file' },
          [this.a, this.b].map((s, i) =>
            h('button', { type: 'button', 'aria-pressed': String(s === slot), text: s.source?.label ?? (i ? 'Right' : 'Left'), onclick: () => ((this.sceneSide = i ? 'b' : 'a'), this.renderPanel()) }),
          ),
        ),
      );
    }
    if (!slot.model) return [...out, h('p', { class: 'vw-muted vw-pad', text: 'The scene appears once the model is loaded.' })];
    const highlight = (meshes, button) => {
      const same = slot.highlighted.size && meshes.length === slot.highlighted.size && meshes.every((m) => slot.highlighted.has(m));
      for (const other of [this.a, this.b]) other.highlight([]);
      this.panelBody.querySelectorAll('[aria-current="true"]').forEach((el) => el.removeAttribute('aria-current'));
      if (!same) {
        slot.highlight(meshes);
        button?.setAttribute('aria-current', 'true');
      }
      this.dirty = true;
    };
    const meshesOf = (object) => {
      const list = [];
      object.traverse((o) => o.isMesh && list.push(o));
      return list;
    };

    // Nodes.
    const tree = h('ul', { class: 'vw-tree', role: 'tree', 'aria-label': 'Nodes' });
    const nodeEl = (object, depth) => {
      const children = object.children.filter((c) => !c.isBone || depth < 1);
      const kind = object.isSkinnedMesh ? 'Skinned mesh' : object.isMesh ? 'Mesh' : object.isBone ? 'Bone' : object.isCamera ? 'Camera' : object.isLight ? 'Light' : object.children.length ? 'Group' : 'Node';
      const list = h('ul', { role: 'group', hidden: depth >= 1 });
      let built = false;
      const build = () => {
        if (built) return;
        built = true;
        const shown = children.slice(0, 300);
        list.append(...shown.map((c) => nodeEl(c, depth + 1)));
        if (children.length > shown.length) list.append(h('li', { class: 'vw-muted vw-tree-more', text: `…and ${children.length - shown.length} more` }));
      };
      if (depth < 1) build();
      const expand = children.length
        ? h(
            'button',
            {
              type: 'button',
              class: 'vw-twist',
              'aria-label': `Show what ${object.name || kind} holds`,
              'aria-expanded': String(depth < 1),
              onclick: (event) => {
                const open = event.currentTarget.getAttribute('aria-expanded') !== 'true';
                event.currentTarget.setAttribute('aria-expanded', String(open));
                build();
                list.hidden = !open;
              },
            },
            icon('chevron', 14),
          )
        : h('span', { class: 'vw-twist-gap' });
      const eye = h(
        'button',
        {
          type: 'button',
          class: 'vw-eye',
          'aria-pressed': String(object.visible),
          'aria-label': `${object.visible ? 'Hide' : 'Show'} ${object.name || kind}`,
          onclick: (event) => {
            object.visible = !object.visible;
            event.currentTarget.setAttribute('aria-pressed', String(object.visible));
            event.currentTarget.setAttribute('aria-label', `${object.visible ? 'Hide' : 'Show'} ${object.name || kind}`);
            event.currentTarget.replaceChildren(icon(object.visible ? 'eye' : 'eyeOff', 16));
            slot.shadowDirty = true;
            this.dirty = true;
          },
        },
        icon(object.visible ? 'eye' : 'eyeOff', 16),
      );
      const name = h(
        'button',
        { type: 'button', class: 'vw-node-name', title: `${kind}${object.name ? `: ${object.name}` : ''}`, onclick: (event) => highlight(meshesOf(object), event.currentTarget) },
        h('span', { text: object.name || kind }),
        h('span', { class: 'vw-muted', text: object.isMesh ? `${compact(Math.floor((object.geometry.index?.count ?? object.geometry.attributes.position?.count ?? 0) / 3))} tris` : kind }),
      );
      return h('li', { role: 'treeitem', 'aria-expanded': children.length ? String(depth < 1) : null }, h('div', { class: 'vw-node' }, expand, eye, name), children.length ? list : null);
    };
    tree.append(nodeEl(slot.model, 0));

    return [
      ...out,
      h('section', { class: 'vw-section' }, h('h3', { text: 'Nodes' }), h('p', { class: 'vw-muted', text: 'Hide parts with the eye; pick a name to highlight it.' }), tree),
      h(
        'section',
        { class: 'vw-section' },
        h('h3', { text: `Materials (${slot.info.materials.length})` }),
        h('p', { class: 'vw-muted', text: 'Every material, its channels and textures are in the Materials panel, where you can also change them for this viewer.' }),
        h('button', { type: 'button', class: 'btn', text: 'Open Materials', onclick: () => {
            if (comparing && this.lookSlot() !== slot) this.selectLookSide(slot); // Materials shows this file
            this.showTab('materials');
            this.tabs.querySelector('#vw-tab-materials')?.focus();
          },
        }),
      ),
    ];
  }

  // ---- popovers: shortcuts, screenshot; the sheet on small screens ---------------------------------------

  popover(kind, anchor, build, { instant }) {
    this.closePopover({ returnFocus: false, instant: true });
    const el = h('div', { class: `vw-pop vw-pop-${kind}`, role: 'dialog', 'aria-label': kind === 'help' ? 'Keyboard shortcuts' : 'Screenshot' });
    el.append(...build());
    if (instant || reduceMotion()) el.classList.add('is-instant');
    this.root.append(el);
    this.pop = { kind, el, anchor };
    anchor.setAttribute('aria-expanded', 'true');
    (el.querySelector('button, input, [tabindex="0"]') ?? el).focus({ preventScroll: true });
    const outside = (event) => !el.contains(event.target) && !anchor.contains(event.target) && !event.target.closest?.('.dd-list') && this.closePopover({ returnFocus: false });
    setTimeout(() => this.root.addEventListener('pointerdown', outside), 0);
    this.pop.off = () => this.root.removeEventListener('pointerdown', outside);
  }

  closePopover({ returnFocus = true, instant = false } = {}) {
    if (!this.pop) return false;
    const { el, anchor, off } = this.pop;
    this.pop = null;
    off?.();
    anchor.setAttribute('aria-expanded', 'false');
    if (returnFocus) anchor.focus({ preventScroll: true });
    if (instant || reduceMotion()) el.remove();
    else {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 140);
    }
    return true;
  }

  toggleHelp(event) {
    if (this.pop?.kind === 'help') return this.closePopover();
    const rows = [
      ['Drag', 'Turn around the model'],
      ['Right-drag, Shift-drag, two fingers', 'Move'],
      ['Scroll, pinch', 'Zoom (toward the pointer)'],
      ['Double-click', 'Focus on that point; on empty space, frame the model'],
      ['← → ↑ ↓', 'Turn; with Shift, move'],
      ['+  −', 'Zoom'],
      ['1 2 3 4 5 6', 'Front, back, left, right, top, bottom'],
      ['0', 'Three-quarter view'],
      ['F', 'Frame the model'],
      ['R', 'Reset the view'],
      ['O', 'Orthographic on or off'],
      ['A', 'Turn by itself'],
      ['M, Shift M', 'Next or previous render mode'],
      ['W', 'Wireframe over the model'],
      ['G  X  B  D', 'Grid, axes, bounding box, dimensions'],
      ['T', 'Measure'],
      ['C', 'Compare'],
      ['Space', 'Play or pause the animation'],
      ['P', 'Screenshot'],
      ['Shift F', 'Full screen'],
      ['?', 'These shortcuts'],
      ['Esc', 'Close what’s on top'],
    ];
    this.popover(
      'help',
      this.helpBtn,
      () => [
        h('h3', { class: 'vw-pop-title', text: 'Keyboard and mouse' }),
        h('dl', { class: 'vw-keys' }, rows.flatMap(([keys, what]) => [h('dt', {}, h('kbd', { text: keys })), h('dd', { text: what })])),
      ],
      { instant: event?.detail === 0 },
    );
  }

  toggleShot(event) {
    if (this.pop?.kind === 'shot') return this.closePopover();
    if (!this.renderer) return;
    const max = Math.min(this.renderer.capabilities.maxTextureSize, 8192);
    const sizes = [
      { value: 'x1', label: `This view · ${this.size.width} × ${this.size.height}`, w: this.size.width, h: this.size.height },
      { value: 'x2', label: `This view, sharper · ${this.size.width * 2} × ${this.size.height * 2}`, w: this.size.width * 2, h: this.size.height * 2 },
      { value: 'hd', label: 'Wide · 1920 × 1080', w: 1920, h: 1080 },
      { value: '4k', label: 'Wide, 4K · 3840 × 2160', w: 3840, h: 2160 },
      { value: 'square', label: 'Square · 2048 × 2048', w: 2048, h: 2048 },
    ].filter((s) => s.w <= max && s.h <= max);
    let chosen = sizes[1] ?? sizes[0];
    let transparent = this.a.look?.background === 'transparent';
    const size = dropdown({ label: 'Size', value: chosen.value, options: sizes, size: 'small', className: 'vw-dd vw-dd-wide', onChange: (v) => (chosen = sizes.find((s) => s.value === v)) });
    const box = h('input', { type: 'checkbox', id: 'vw-shot-alpha', checked: transparent, onchange: (e) => (transparent = e.target.checked) });
    const save = h('button', {
      type: 'button',
      class: 'btn btn-primary',
      text: 'Save PNG',
      onclick: async () => {
        await this.screenshot({ width: chosen.w, height: chosen.h, transparent });
        this.closePopover();
      },
    });
    this.popover(
      'shot',
      this.shotBtn,
      () => [
        h('h3', { class: 'vw-pop-title', text: 'Screenshot' }),
        h('div', { class: 'vw-field' }, h('span', { class: 'vw-field-label', text: 'Size' }), size),
        h('label', { class: 'vw-check', for: 'vw-shot-alpha' }, box, h('span', { text: 'Transparent background' })),
        h('p', { class: 'vw-muted', text: 'What the view shows now, with its lighting and helpers; the labels over it are left out.' }),
        save,
      ],
      { instant: event?.detail === 0 },
    );
  }

  async screenshot({ width, height, transparent }) {
    const r = this.renderer;
    const pixelRatio = r.getPixelRatio();
    const keep = { clears: [this.a.clear, this.b.clear], backgrounds: [this.a.scene.background, this.b.scene.background] };
    if (transparent) {
      this.a.clear = this.b.clear = [new THREE.Color(0), 0];
      this.a.scene.background = this.b.scene.background = null;
    }
    // The same drawing as on screen, effects included, at the screenshot's size.
    r.setPixelRatio(1);
    r.setSize(width, height, false);
    if (this.composerStale) this.syncComposer();
    this.composer?.setPixelRatio(1);
    this.composer?.setSize(width, height);
    this.shotScale = Math.max(1, width / (this.size.width * pixelRatio));
    let blob = null;
    try {
      this.render(width, height);
      blob = await new Promise((resolve) => r.domElement.toBlob(resolve, 'image/png'));
    } finally {
      this.shotScale = 1;
      [this.a.clear, this.b.clear] = keep.clears;
      [this.a.scene.background, this.b.scene.background] = keep.backgrounds;
      r.setPixelRatio(pixelRatio);
      r.setSize(this.size.width, this.size.height, false);
      this.composer?.setPixelRatio(pixelRatio);
      this.composer?.setSize(this.size.width, this.size.height);
      this.render();
    }
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const name = `${(this.title || 'model').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'model'}-${new Date().toISOString().slice(0, 10)}.png`;
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  toggleFullscreen() {
    // The whole page goes full screen, not just the viewer, so the dropdown menus (which live on the
    // page) still show.
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  toggleSheet(open = !this.root.classList.contains('sheet-open')) {
    this.root.classList.toggle('sheet-open', open);
    this.sheetBtn.setAttribute('aria-expanded', String(open));
    if (open) this.tabs.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  }

  // ---- keys ---------------------------------------------------------------------------------------

  onKey(event) {
    event.stopPropagation(); // the viewer is modal: the page's own shortcuts stay quiet
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (this.closePopover()) return;
      if (this.root.classList.contains('sheet-open') && matchMedia('(max-width: 760px)').matches) return (this.toggleSheet(false), this.sheetBtn.focus());
      if (this.measuring) return this.toggleMeasure(false);
      if (this.focusPicking) return this.toggleFocusPick(false);
      return this.close();
    }
    if (event.key === 'Tab') return this.trapFocus(event);
    const target = event.target;
    if (target.closest?.('input, textarea, [contenteditable="true"], .dd-list, .dd') || event.metaKey || event.ctrlKey || event.altKey) return;
    const onControl = target.closest?.('button, [role="slider"], [role="tab"]');
    if (onControl && [' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    if (!this.renderer) return;
    const k = event.key;
    const step = THREE.MathUtils.degToRad(10);
    const actions = {
      ArrowLeft: () => (event.shiftKey ? this.pan(-1, 0) : this.orbit(-step, 0)),
      ArrowRight: () => (event.shiftKey ? this.pan(1, 0) : this.orbit(step, 0)),
      ArrowUp: () => (event.shiftKey ? this.pan(0, 1) : this.orbit(0, -step)),
      ArrowDown: () => (event.shiftKey ? this.pan(0, -1) : this.orbit(0, step)),
      '+': () => this.dolly(0.8),
      '=': () => this.dolly(0.8),
      '-': () => this.dolly(1.25),
      f: () => this.frame(),
      F: () => this.toggleFullscreen(),
      r: () => this.resetView(),
      o: () => this.setProjection(!this.camera.isOrthographicCamera),
      a: () => this.set({ autoRotate: !this.settings.autoRotate }),
      w: () => this.toggleWire(),
      m: () => this.cycleMode(1),
      M: () => this.cycleMode(-1),
      g: () => this.set({ grid: !this.settings.grid }) || this.refreshLook(),
      x: () => this.set({ axes: !this.settings.axes }) || this.refreshLook(),
      b: () => this.set({ bounds: !this.settings.bounds }) || this.refreshLook(),
      d: () => this.set({ dimensions: !this.settings.dimensions }) || this.refreshLook(),
      t: () => this.toggleMeasure(),
      c: () => this.sources.length > 1 && (this.toggleCompare(), this.syncTop()),
      ' ': () => this.togglePlay(),
      p: () => this.toggleShot({ detail: 0 }),
      '?': () => this.toggleHelp({ detail: 0 }),
    };
    for (const view of VIEWS) actions[view.key] = () => this.view(view.value);
    const action = actions[k];
    if (!action) return;
    event.preventDefault();
    action();
  }

  refreshLook() {
    if (this.tab === 'look') this.renderPanel();
  }

  /** The wireframe over the model, on the Look panel's target (W, the toolbar's button). */
  toggleWire() {
    this.setLook({ wireframe: !this.targetLook().look.wireframe });
    this.syncToolbar();
    this.refreshLook();
  }

  /** "Click to focus": the next click on the model sets depth of field's focus there. */
  toggleFocusPick(on = !this.focusPicking) {
    this.focusPicking = on;
    this.stage.classList.toggle('is-focusing', on);
    if (on) {
      if (this.measuring) this.toggleMeasure(false);
      this.set({ autoRotate: false });
      this.say('Click the model where it should be sharp. Esc to stop.');
    } else this.hint.hidden = true;
    if (this.tab === 'look') this.renderPanel();
  }

  cycleMode(direction) {
    const i = MODES.findIndex((m) => m.value === this.settings.mode);
    const next = MODES[(i + direction + MODES.length) % MODES.length];
    this.set({ mode: next.value });
    this.say(`${next.label}${next.hint === 'Channel' ? ' channel' : ''}`);
    clearTimeout(this.sayTimer);
    this.sayTimer = setTimeout(() => !this.measuring && (this.hint.hidden = true), 1600);
  }

  trapFocus(event) {
    const focusable = [...this.root.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && !el.closest('[hidden]') && el.getClientRects().length);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // ---- closing --------------------------------------------------------------------------------------

  close({ instant = false } = {}) {
    if (this.closed) return;
    this.closed = true;
    if (current === this) current = null;
    this.closePopover({ returnFocus: false, instant: true });
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    cancelAnimationFrame(this.raf);
    if (this.saveTimer) this.saveLook({ now: true });
    for (const fn of this.cleanups) fn();
    this.materialsCtl?.flush();
    this.a?.dispose();
    this.b?.dispose();
    this.materialsCtl?.dispose();
    if (this.renderer) {
      for (const target of this.envCache.values()) target.dispose();
      this.envCache.clear();
      this.gradient?.dispose();
      this.disposeComposer();
      this.matcaps.dispose();
      for (const key of ['matcap', 'checker']) this.shared[key].dispose();
      for (const key of ['wireOnly', 'highlight']) this.shared[key].dispose();
      this.shared.dot.map.dispose();
      this.shared.dot.dispose();
      this.pmrem.dispose();
      this.controls.dispose();
      this.draco.dispose();
      this.ktx2.dispose();
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer = null;
    }
    for (const el of this.inerted) el.inert = false;
    document.documentElement.style.overflow = this.pageOverflow ?? '';
    const done = () => {
      this.root.remove();
      if (this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
    };
    if (instant || reduceMotion()) return done();
    this.root.classList.add('vw-leaving');
    setTimeout(done, 150);
  }
}
