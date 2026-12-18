// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The viewer's scene format, "modelmover/scene@1", and a converter from Sketchfab's viewer options.
//
//   readScene(scene)               → { settings, camera, materials, ignored }   (throws SceneError)
//   fromSketchfabOptions(options)  → a scene@1 object (fromSketchfabMaterial: one material)
//   cleanMaterialPatch / MATERIAL_FIELDS / MATERIAL_CHANNELS — one material's changes
//   paneLook / withOverride / presetIsOn / sameSetting — how a pane's look is layered (see below)
//
// Pure on purpose: no DOM and no three.js, so it runs in the browser (the viewer imports it) and in
// Node's tests alike. The format itself is written up in docs/viewer-scene.md.

export const SCENE_FORMAT = 'modelmover/scene@1';

/** Environment presets the viewer knows. The hdri-* ones are files in web/env/. */
export const ENV_PRESETS = ['room', 'studio', 'contrast', 'outdoor', 'overcast', 'sunset', 'hdri-studio', 'hdri-overcast', 'hdri-interior'];
export const TONE_MAPPINGS = ['neutral', 'agx', 'aces', 'reinhard', 'cineon', 'linear', 'none'];
/** How the model is shaded (Sketchfab's shading.type), and the matcaps the viewer draws itself. */
export const SHADING_TYPES = ['lit', 'shadeless', 'matcap'];
export const MATCAP_IDS = ['clay', 'chrome', 'wax', 'jade'];
/** A 4×4 identity, column-major: the model as the file has it. */
export const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
export const BACKGROUNDS = ['neutral', 'gradient', 'environment', 'color', 'transparent'];
export const MAX_LIGHTS = 3;

/** The viewer's three lights when nothing says otherwise: placed like a key, a fill and a rim, but off. */
export const DEFAULT_LIGHTS = [
  { enabled: false, color: '#c7ccff', intensity: 2.4, azimuth: -40, elevation: 45 },
  { enabled: false, color: '#ffe0b5', intensity: 2.2, azimuth: 60, elevation: 15 },
  { enabled: false, color: '#6bbdff', intensity: 0.6, azimuth: 180, elevation: 35 },
];

/**
 * "Sketchfab-like": the look of a typical Sketchfab model page. A studio HDRI, a cool key, a warm fill
 * and a faint rim (from a real model's settings), soft ambient occlusion, a little sharpening and
 * Sketchfab's stronger colour. The background is left as it is.
 */
export const SKETCHFAB_LIKE = Object.freeze({
  format: SCENE_FORMAT,
  camera: { fov: 45 },
  environment: { preset: 'hdri-studio', rotation: 0, intensity: 1, blur: 0.1 },
  lights: [
    { enabled: true, color: '#c7ccff', intensity: 2.4, azimuth: -40, elevation: 45 },
    { enabled: true, color: '#ffe0b5', intensity: 2.2, azimuth: 60, elevation: 15 },
    { enabled: true, color: '#6bbdff', intensity: 0.6, azimuth: 180, elevation: 35 },
  ],
  effects: {
    ao: { enabled: true, intensity: 0.5, radius: 0.2 },
    bloom: { enabled: false },
    sharpen: 0.2,
    vignette: { enabled: false },
    antialias: true,
  },
  colour: { toneMapping: 'neutral', exposure: 0, saturation: 1.3, contrast: 0, brightness: 0 },
});

export class SceneError extends Error {}

// ---- small checks ----------------------------------------------------------------------------------

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const round = (v, digits = 4) => Math.round(v * 10 ** digits) / 10 ** digits;
/** Degrees folded into -180…180. */
const wrapDegrees = (deg) => {
  const d = ((((deg + 180) % 360) + 360) % 360) - 180;
  return d === -180 ? 180 : d;
};

/** '#rgb', '#rrggbb' or [r, g, b] in 0…1 (sRGB) → '#rrggbb', or undefined. */
export function toHex(value) {
  if (typeof value === 'string') {
    const m = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return undefined;
    const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    return `#${hex.toLowerCase()}`;
  }
  if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(isNumber)) {
    return `#${value
      .slice(0, 3)
      .map((c) => Math.round(clamp(c, 0, 1) * 255).toString(16).padStart(2, '0'))
      .join('')}`;
  }
  return undefined;
}

const vec3 = (v) => (Array.isArray(v) && v.length === 3 && v.every(isNumber) ? [...v] : undefined);

// ---- orientation: a model's corrective rotation ---------------------------------------------------------
//
// Kept as a 4×4, column-major (as three's Matrix4.fromArray reads it), rotation only: no translation (the
// viewer turns the model about its own centre) and no scale. Values are rounded so that quarter turns
// stay exact and compare equal.

/** 16 numbers → the nearest pure rotation (Gram–Schmidt on its axes), or undefined if it has none. */
export function cleanOrientation(m) {
  if (!Array.isArray(m) || m.length !== 16 || !m.every(isNumber)) return undefined;
  const norm = (v) => {
    const len = Math.hypot(...v);
    return len < 1e-9 ? null : v.map((c) => c / len);
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const x = norm([m[0], m[1], m[2]]);
  if (!x) return undefined;
  const yRaw = [m[4], m[5], m[6]];
  const y = norm(yRaw.map((c, i) => c - dot(yRaw, x) * x[i]));
  if (!y) return undefined;
  let z = cross(x, y);
  // A mirror (determinant < 0) isn't a rotation: keep its handedness out.
  if (dot(z, [m[8], m[9], m[10]]) < 0 && Math.hypot(m[8], m[9], m[10]) > 1e-9) return undefined;
  const r = (v) => {
    const out = round(v, 9);
    return out === 0 ? 0 : out; // never −0
  };
  return [...x.map(r), 0, ...y.map(r), 0, ...z.map(r), 0, 0, 0, 0, 1];
}

/** a × b, both 4×4 column-major rotations (the translation is ignored, and left at zero). */
export function multiplyOrientation(a, b) {
  const out = [...IDENTITY];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2];
  return cleanOrientation(out) ?? [...IDENTITY];
}

/** A quarter turn (or several) about a world axis, 'x' 'y' or 'z'; positive is counter-clockwise looking down the axis. */
export function quarterTurn(axis, turns = 1) {
  const k = ((Math.round(turns) % 4) + 4) % 4;
  const cos = [1, 0, -1, 0][k];
  const sin = [0, 1, 0, -1][k];
  const m = [...IDENTITY];
  const [i, j] = axis === 'x' ? [1, 2] : axis === 'y' ? [2, 0] : [0, 1];
  m[i * 4 + i] = cos;
  m[j * 4 + j] = cos;
  m[i * 4 + j] = sin; // column i, row j
  m[j * 4 + i] = 0 - sin;
  return m;
}

/** "Z is up": a model made with Z up, shown Y up (the same turn as Sketchfab's own downloads: −90° about X). */
export const Z_UP = Object.freeze(quarterTurn('x', -1));

/**
 * Sketchfab's orientation (options.orientation.matrix, in its Z-up world) → the same turn in the
 * downloaded model's Y-up space. With C the change of axes, (x, y, z) → (x, z, −y) (zUpToYUp), a
 * model shown in Sketchfab as M·p is, Y up, C·M·p = (C·M·C⁻¹)·(C·p): the turn is C·M·C⁻¹. Its
 * translation (Sketchfab centring the model) is dropped: the viewer turns about the model's centre.
 */
export function yUpOrientation(matrix) {
  const m = cleanOrientation(matrix);
  if (!m) return undefined;
  const C = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]; // columns: x→x, y→−z, z→y
  const Cinv = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
  return multiplyOrientation(multiplyOrientation(C, m), Cinv);
}

/** Whether a 16-number orientation leaves the model as it is. */
export const isIdentity = (m) => Array.isArray(m) && m.length === 16 && m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-6);

/** The inverse of a rotation: its transpose. */
export function invertOrientation(m) {
  const out = [...IDENTITY];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[c * 4 + r] = m[r * 4 + c];
  return cleanOrientation(out) ?? [...IDENTITY];
}

/**
 * The orientation a Sketchfab download already carries. Sketchfab's GLBs put the model under a root
 * node, "Sketchfab_model", whose matrix is C·M: the change to Y up and the model's orientation setting
 * together (seen on real downloads). Taking C away leaves M turned Y up, the same as yUpOrientation(M).
 * `rootMatrix` is that node's 16 numbers (column-major); anything unreadable counts as none (identity).
 */
export function bakedOrientation(rootMatrix) {
  const f = cleanOrientation(rootMatrix);
  if (!f) return [...IDENTITY];
  return multiplyOrientation(f, invertOrientation(Z_UP)); // F·C⁻¹ (Z_UP is C)
}

/**
 * The turn the viewer gives the model: the look's orientation (absolute, as Sketchfab means it: the
 * model in its Y-up world) less what the file already carries. `null` is the file as it is.
 */
export function pivotOrientation(orientation, baked = IDENTITY) {
  const m = orientation == null ? null : cleanOrientation(orientation);
  if (!m) return [...IDENTITY];
  return multiplyOrientation(m, invertOrientation(baked));
}

// ---- reading a scene@1 object -------------------------------------------------------------------------

/**
 * Turns a scene@1 object into viewer settings. Unknown or malformed fields are skipped and listed in
 * `ignored` (as paths like "effects.ao.intensity"); numbers out of range are clamped. Throws a
 * SceneError only when the whole thing is unusable: not an object, or another format.
 *
 *   settings  — a patch over the viewer's settings (env, lights, ao, saturation…)
 *   camera    — { fov?, position?, target? } in the model's own space (glTF: Y up, metres)
 *   materials — [{ name, ...changes }]: see MATERIAL_FIELDS (cleanMaterialPatch)
 */
export function readScene(scene) {
  if (!isObject(scene)) throw new SceneError('A scene is an object.');
  if (scene.format !== SCENE_FORMAT) throw new SceneError(`Unknown scene format: ${typeof scene.format === 'string' ? scene.format : 'none'}.`);
  const settings = {};
  const ignored = [];
  const known = new Set(['format', 'camera', 'background', 'ground', 'environment', 'lights', 'effects', 'colour', 'color', 'shading', 'wireframe', 'model', 'materials', 'source', 'extras']);
  for (const key of Object.keys(scene)) if (!known.has(key)) ignored.push(key);

  // Reads one field: `check` returns the value to use, or undefined to skip it.
  const take = (parent, path, key, check, to) => {
    if (!isObject(parent) || !(key in parent)) return;
    const value = check(parent[key]);
    if (value === undefined) ignored.push(`${path}${key}`);
    else settings[to] = value;
  };
  const number = (min, max) => (v) => (isNumber(v) ? round(clamp(v, min, max), 6) : undefined);
  const oneOf = (list) => (v) => (list.includes(v) ? v : undefined);
  const bool = (v) => (typeof v === 'boolean' ? v : undefined);
  const section = (key) => {
    const value = scene[key];
    if (value === undefined) return null;
    if (!isObject(value)) return ignored.push(key), null;
    return value;
  };
  const only = (obj, path, keys) => {
    if (obj) for (const key of Object.keys(obj)) if (!keys.includes(key)) ignored.push(`${path}${key}`);
  };

  // Camera: fov goes to the settings; where it stands is returned apart, for the first framing.
  const camera = {};
  const cam = section('camera');
  if (cam) {
    only(cam, 'camera.', ['fov', 'position', 'target']);
    take(cam, 'camera.', 'fov', number(10, 90), 'fov');
    for (const key of ['position', 'target']) {
      if (!(key in cam)) continue;
      const v = vec3(cam[key]);
      if (v) camera[key] = v;
      else ignored.push(`camera.${key}`);
    }
    if (!camera.position !== !camera.target) {
      ignored.push(camera.position ? 'camera.position' : 'camera.target');
      delete camera.position;
      delete camera.target;
    }
    if ('fov' in settings) camera.fov = settings.fov;
  }

  const bg = section('background');
  if (bg) {
    only(bg, 'background.', ['type', 'color']);
    take(bg, 'background.', 'type', oneOf(BACKGROUNDS), 'background');
    take(bg, 'background.', 'color', toHex, 'bgColor');
  }

  const ground = section('ground');
  if (ground) {
    only(ground, 'ground.', ['shadow', 'shadowOpacity', 'shadowSoftness']);
    take(ground, 'ground.', 'shadow', bool, 'shadow');
    take(ground, 'ground.', 'shadowOpacity', number(0, 1), 'shadowOpacity');
    take(ground, 'ground.', 'shadowSoftness', number(0, 1), 'shadowSoftness');
  }

  const env = section('environment');
  if (env) {
    only(env, 'environment.', ['preset', 'rotation', 'intensity', 'blur']);
    take(env, 'environment.', 'preset', oneOf(ENV_PRESETS), 'env');
    take(env, 'environment.', 'rotation', (v) => (isNumber(v) ? round((((v % 360) + 360) % 360), 3) : undefined), 'envRotation');
    take(env, 'environment.', 'intensity', number(0, 4), 'envIntensity');
    take(env, 'environment.', 'blur', number(0, 1), 'envBlur');
  }

  if ('lights' in scene) {
    if (!Array.isArray(scene.lights)) ignored.push('lights');
    else {
      if (scene.lights.length > MAX_LIGHTS) ignored.push(`lights[${MAX_LIGHTS}…]`);
      // Lights not given are switched off, so the scene's lighting is exactly what it describes.
      settings.lights = DEFAULT_LIGHTS.map((light, i) => {
        const given = scene.lights[i];
        if (given === undefined) return { ...light, enabled: false };
        if (!isObject(given)) return ignored.push(`lights[${i}]`), { ...light, enabled: false };
        const out = { ...light, enabled: true };
        const field = (key, check) => {
          if (!(key in given)) return;
          const v = check(given[key]);
          if (v === undefined) ignored.push(`lights[${i}].${key}`);
          else out[key] = v;
        };
        only(given, `lights[${i}].`, ['enabled', 'color', 'intensity', 'azimuth', 'elevation']);
        field('enabled', bool);
        field('color', toHex);
        field('intensity', number(0, 20));
        field('azimuth', (v) => (isNumber(v) ? round(wrapDegrees(v), 3) : undefined));
        field('elevation', number(-90, 90));
        return out;
      });
    }
  }

  const fx = section('effects');
  if (fx) {
    only(fx, 'effects.', ['ao', 'bloom', 'sharpen', 'vignette', 'antialias', 'dof', 'ssr', 'grain', 'chromaticAberration', 'colorBalance']);
    const sub = (key) => {
      if (!(key in fx)) return null;
      if (isObject(fx[key])) return fx[key];
      ignored.push(`effects.${key}`);
      return null;
    };
    const ao = sub('ao');
    only(ao, 'effects.ao.', ['enabled', 'intensity', 'radius']);
    take(ao, 'effects.ao.', 'enabled', bool, 'ao');
    take(ao, 'effects.ao.', 'intensity', number(0, 1), 'aoIntensity');
    take(ao, 'effects.ao.', 'radius', number(0.01, 1), 'aoRadius');
    const bloom = sub('bloom');
    only(bloom, 'effects.bloom.', ['enabled', 'strength', 'radius', 'threshold']);
    take(bloom, 'effects.bloom.', 'enabled', bool, 'bloom');
    take(bloom, 'effects.bloom.', 'strength', number(0, 3), 'bloomStrength');
    take(bloom, 'effects.bloom.', 'radius', number(0, 1), 'bloomRadius');
    take(bloom, 'effects.bloom.', 'threshold', number(0, 4), 'bloomThreshold');
    take(fx, 'effects.', 'sharpen', number(0, 1), 'sharpen');
    const vignette = sub('vignette');
    only(vignette, 'effects.vignette.', ['enabled', 'amount', 'hardness']);
    take(vignette, 'effects.vignette.', 'enabled', bool, 'vignette');
    take(vignette, 'effects.vignette.', 'amount', number(0, 1), 'vignetteAmount');
    take(vignette, 'effects.vignette.', 'hardness', number(0, 1), 'vignetteHardness');
    take(fx, 'effects.', 'antialias', bool, 'smaa');
    const dof = sub('dof');
    only(dof, 'effects.dof.', ['enabled', 'focus', 'aperture', 'near', 'far']);
    take(dof, 'effects.dof.', 'enabled', bool, 'dof');
    take(dof, 'effects.dof.', 'focus', (v) => (v === null ? null : vec3(v)?.map((c) => round(c, 6))), 'dofFocus');
    take(dof, 'effects.dof.', 'aperture', number(0, 1), 'dofAperture');
    take(dof, 'effects.dof.', 'near', number(0, 1), 'dofBlurNear');
    take(dof, 'effects.dof.', 'far', number(0, 1), 'dofBlurFar');
    const ssr = sub('ssr');
    only(ssr, 'effects.ssr.', ['enabled', 'intensity']);
    take(ssr, 'effects.ssr.', 'enabled', bool, 'ssr');
    take(ssr, 'effects.ssr.', 'intensity', number(0, 1), 'ssrIntensity');
    const grain = sub('grain');
    only(grain, 'effects.grain.', ['enabled', 'amount', 'animated']);
    take(grain, 'effects.grain.', 'enabled', bool, 'grain');
    take(grain, 'effects.grain.', 'amount', number(0, 1), 'grainAmount');
    take(grain, 'effects.grain.', 'animated', bool, 'grainAnimated');
    const ca = sub('chromaticAberration');
    only(ca, 'effects.chromaticAberration.', ['enabled', 'amount']);
    take(ca, 'effects.chromaticAberration.', 'enabled', bool, 'chromatic');
    take(ca, 'effects.chromaticAberration.', 'amount', number(0, 1), 'chromaticAmount');
    const balance = sub('colorBalance');
    only(balance, 'effects.colorBalance.', ['enabled', 'shadows', 'midtones', 'highlights']);
    take(balance, 'effects.colorBalance.', 'enabled', bool, 'colorBalance');
    const shift = (v) => vec3(v)?.map((c) => round(clamp(c, -1, 1), 4));
    take(balance, 'effects.colorBalance.', 'shadows', shift, 'balanceShadows');
    take(balance, 'effects.colorBalance.', 'midtones', shift, 'balanceMidtones');
    take(balance, 'effects.colorBalance.', 'highlights', shift, 'balanceHighlights');
  }

  const shading = section('shading');
  if (shading) {
    only(shading, 'shading.', ['type', 'matcap', 'vertexColors', 'pointSize']);
    take(shading, 'shading.', 'type', oneOf(SHADING_TYPES), 'shading');
    take(shading, 'shading.', 'matcap', oneOf(MATCAP_IDS), 'matcap');
    take(shading, 'shading.', 'vertexColors', bool, 'vertexColors');
    take(shading, 'shading.', 'pointSize', number(0.5, 20), 'pointSize');
  }

  const wire = section('wireframe');
  if (wire) {
    only(wire, 'wireframe.', ['enabled', 'color', 'opacity']);
    take(wire, 'wireframe.', 'enabled', bool, 'wireframe');
    take(wire, 'wireframe.', 'color', toHex, 'wireColor');
    take(wire, 'wireframe.', 'opacity', number(0, 1), 'wireOpacity');
  }

  const model = section('model');
  if (model) {
    only(model, 'model.', ['orientation']);
    take(model, 'model.', 'orientation', cleanOrientation, 'orientation');
  }

  const colourKey = 'colour' in scene ? 'colour' : 'color';
  const colour = section(colourKey);
  if (colour) {
    const path = `${colourKey}.`;
    only(colour, path, ['toneMapping', 'exposure', 'saturation', 'contrast', 'brightness']);
    take(colour, path, 'toneMapping', oneOf(TONE_MAPPINGS), 'toneMapping');
    take(colour, path, 'exposure', number(-3, 3), 'exposure');
    take(colour, path, 'saturation', number(0, 2), 'saturation');
    take(colour, path, 'contrast', number(-1, 1), 'contrast');
    take(colour, path, 'brightness', number(-0.5, 0.5), 'brightness');
  }

  const materials = [];
  if ('materials' in scene) {
    if (!Array.isArray(scene.materials)) ignored.push('materials');
    else
      scene.materials.forEach((m, i) => {
        if (!isObject(m) || typeof m.name !== 'string' || !m.name) return ignored.push(`materials[${i}]`);
        const { name, ...rest } = m;
        const out = { name, ...cleanMaterialPatch(rest, `materials[${i}].`, ignored) };
        if (Object.keys(out).length > 1) materials.push(out);
      });
  }

  return { settings, camera, materials, ignored };
}

// ---- material changes ------------------------------------------------------------------------------
//
// One material's changes, by field. The same shape is used by a scene's `materials[]`, by what
// fromSketchfabOptions maps from Sketchfab, and by the viewer's own material edits (which add
// `textures`: images you picked, see web/viewer-materials.js). Colours are sRGB '#rrggbb'.

/** The material channels, in the order an editor lists them. */
export const MATERIAL_CHANNELS = ['base', 'metalness', 'roughness', 'normal', 'bump', 'ao', 'emission', 'opacity', 'transmission', 'clearcoat', 'sheen', 'anisotropy', 'specular', 'iridescence'];
export const ALPHA_MODES = ['opaque', 'blend', 'mask', 'additive'];

/** Each field: [kind, min, max] for numbers, or its kind. */
export const MATERIAL_FIELDS = {
  color: ['colour'],
  metalness: ['number', 0, 1],
  roughness: ['number', 0, 1],
  normalScale: ['number', -10, 10],
  bumpScale: ['number', -10, 10],
  aoIntensity: ['number', 0, 1],
  occludeSpecular: ['bool'],
  emissive: ['colour'],
  emissiveIntensity: ['number', 0, 100],
  alphaMode: ['oneOf', ALPHA_MODES],
  opacity: ['number', 0, 1],
  alphaCutoff: ['number', 0, 1],
  transmission: ['number', 0, 1],
  ior: ['number', 1, 2.333],
  thickness: ['number', 0, 1e4],
  attenuationColor: ['colour'],
  attenuationDistance: ['number', 0, 1e6], // 0: no attenuation (infinitely far)
  clearcoat: ['number', 0, 1],
  clearcoatRoughness: ['number', 0, 1],
  clearcoatNormalScale: ['number', -10, 10],
  sheen: ['number', 0, 1],
  sheenColor: ['colour'],
  sheenRoughness: ['number', 0, 1],
  anisotropy: ['number', 0, 1],
  anisotropyRotation: ['number', -360, 360], // degrees
  specularIntensity: ['number', 0, 1],
  specularColor: ['colour'],
  iridescence: ['number', 0, 1],
  iridescenceIOR: ['number', 1, 2.333],
  doubleSided: ['bool'],
  flatShading: ['bool'],
  unlit: ['bool'],
  matcap: ['bool'], // the source draws it with a matcap: a note, nothing is changed
  enabled: ['channels'], // { channel: true | false }: a channel switched on or off
  textured: ['channelList'], // the source uses a texture for these channels (a note when the file has none)
};

/**
 * One material's changes with only the fields that make sense: numbers clamped, the rest skipped and
 * listed in `ignored` (as `${path}field`). `name` and unknown fields are skipped too. Never throws.
 */
export function cleanMaterialPatch(m, path = '', ignored = []) {
  const out = {};
  if (!isObject(m)) return out;
  for (const [key, value] of Object.entries(m)) {
    const spec = MATERIAL_FIELDS[key];
    if (!spec) {
      ignored.push(`${path}${key}`);
      continue;
    }
    let v;
    if (spec[0] === 'number') v = isNumber(value) ? round(clamp(value, spec[1], spec[2]), 6) : undefined;
    else if (spec[0] === 'colour') v = toHex(value);
    else if (spec[0] === 'bool') v = typeof value === 'boolean' ? value : undefined;
    else if (spec[0] === 'oneOf') v = spec[1].includes(value) ? value : undefined;
    else if (spec[0] === 'channels') {
      if (isObject(value)) {
        v = {};
        for (const [id, on] of Object.entries(value)) if (MATERIAL_CHANNELS.includes(id) && typeof on === 'boolean') v[id] = on;
        if (!Object.keys(v).length) v = undefined;
      }
    } else if (spec[0] === 'channelList') {
      if (Array.isArray(value)) {
        v = [...new Set(value.filter((id) => MATERIAL_CHANNELS.includes(id)))];
        if (!v.length) v = undefined;
      }
    }
    if (v === undefined) ignored.push(`${path}${key}`);
    else out[key] = v;
  }
  return out;
}

/** sRGB ↔ linear, one channel in 0…1 (the IEC 61966-2-1 curve three.js uses). */
export const srgbToLinear = (c) => (c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4));
export const linearToSrgb = (c) => (c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 0.41666) - 0.055);

/** An sRGB colour ([r, g, b] 0…1 or '#hex') times a factor applied in linear light → '#rrggbb'. */
export function scaleColour(colour, factor = 1) {
  const hex = toHex(colour);
  if (!hex) return undefined;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return toHex(rgb.map((c) => linearToSrgb(clamp(srgbToLinear(c) * factor, 0, 1))));
}

// ---- from Sketchfab ----------------------------------------------------------------------------------

/**
 * Sketchfab's world is Z up; glTF (and three.js) is Y up. Sketchfab's own glTF downloads turn the
 * model the same way (a root node rotated −90° about X), so a point (x, y, z) in Sketchfab's world is
 * (x, z, −y) in the downloaded model's space.
 */
export const zUpToYUp = ([x, y, z]) => [x, z, 0 - y]; // 0 - y: never −0

/**
 * A Sketchfab light's 4×4 matrix (16 numbers, column-major as in OSG.js) → the direction toward the
 * light, Y up. A directional light in OSG.js sits at (0, 0, 1, 0) in its own frame, at infinity along
 * its Z axis, and shines back along −Z; so the matrix's Z axis (elements 8, 9, 10) points at the light.
 * In three.js a DirectionalLight shines from its position to its target, so this vector is where the
 * light goes, relative to what it lights.
 */
export function lightDirection(matrix) {
  if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(isNumber)) return null;
  const z = zUpToYUp([matrix[8], matrix[9], matrix[10]]);
  const len = Math.hypot(...z);
  if (len < 1e-9) return null;
  return z.map((c) => c / len);
}

/**
 * A direction toward a light (Y up) → azimuth and elevation in degrees, as the viewer's controls
 * show them: azimuth 0 is in front of the model (+Z), 90 to its right (+X), ±180 behind; elevation 90
 * is straight above, negative is from below.
 */
export function toAzimuthElevation([x, y, z]) {
  const elevation = (Math.asin(clamp(y, -1, 1)) * 180) / Math.PI;
  const flat = Math.hypot(x, z);
  const azimuth = flat < 1e-9 ? 0 : (Math.atan2(x, z) * 180) / Math.PI;
  return { azimuth: round(wrapDegrees(azimuth), 2), elevation: round(elevation, 2) };
}

/**
 * Sketchfab's tone mapping methods → the nearest of three's. Its 'default' is close to linear up to the
 * highlights, as Neutral is (and Neutral doesn't clip them); 'filmic' is Hejl and Burgess-Dawson's
 * curve, which is three's Cineon.
 */
const SKETCHFAB_TONE = { default: 'neutral', linear: 'linear', filmic: 'cineon', hejl: 'cineon', aces: 'aces', reinhard: 'reinhard' };
/** Sketchfab's shading.type → the viewer's. */
const SKETCHFAB_SHADING = { lit: 'lit', pbr: 'lit', classic: 'lit', shadeless: 'shadeless', unlit: 'shadeless', matcap: 'matcap' };

/** Sketchfab's wireframe colour, 'RRGGBBAA' (or '#RRGGBB', or [r, g, b, a] 0…1) → { color, opacity }. */
export function sketchfabWireColour(value) {
  if (typeof value === 'string') {
    const m = value.trim().match(/^#?([0-9a-f]{6})([0-9a-f]{2})?$/i);
    if (!m) return null;
    return { color: `#${m[1].toLowerCase()}`, opacity: m[2] ? round(parseInt(m[2], 16) / 255, 4) : 1 };
  }
  const color = toHex(value);
  if (!color) return null;
  return { color, opacity: isNumber(value[3]) ? round(clamp(value[3], 0, 1), 4) : 1 };
}

const enabled = (v) => isObject(v) && v.enable !== false && v.enabled !== false;

/**
 * Sketchfab's viewer options (sketchfab.com/i/models/<uid>/options) → a scene@1 object.
 *
 * What it assumes (see docs/viewer-scene.md for the reasons):
 *   · Directions and positions turn from Sketchfab's Z up to glTF's Y up as (x, y, z) → (x, z, −y); a
 *     model's own orientation setting (options.orientation) is turned the same way and applied to it.
 *   · A light's direction is its matrix's Z axis, pointing at the light.
 *   · Light intensities are multiplied by π: three.js divides diffuse light by π (physically based),
 *     Sketchfab's lights do not.
 *   · Environment rotation is in radians when it is within ±2π, degrees otherwise.
 *   · The ambient occlusion radius is in Sketchfab's scene units, which mean nothing next to the
 *     downloaded file's size; the viewer's own relative radius is kept, Sketchfab's goes in extras.
 *   · Which HDRI Sketchfab used can't be matched, so the viewer's studio HDRI stands in for it; the
 *     environment's own sun light (lightIntensity, shadowEnable) has no counterpart.
 *   · Colours are taken as sRGB values in 0…1.
 */
export function fromSketchfabOptions(options) {
  const o = isObject(options) ? options : {};
  const scene = { format: SCENE_FORMAT, source: { kind: 'sketchfab' } };
  const extras = {};
  if (typeof o.uid === 'string') scene.source.uid = o.uid;

  // Camera.
  const cam = isObject(o.camera) ? o.camera : null;
  if (cam) {
    const camera = {};
    if (isNumber(cam.fov) && cam.fov > 0) camera.fov = round(clamp(cam.fov, 10, 90), 3);
    const position = vec3(cam.position);
    const target = vec3(cam.target);
    if (position && target) {
      camera.position = zUpToYUp(position).map((v) => round(v, 6));
      camera.target = zUpToYUp(target).map((v) => round(v, 6));
    }
    if (Object.keys(camera).length) scene.camera = camera;
  }

  // Background.
  const bg = isObject(o.background) ? o.background : null;
  if (bg) {
    const kind = typeof bg.enable === 'string' ? bg.enable : null;
    const color = toHex(bg.color);
    if (kind === 'environment') scene.background = { type: 'environment' };
    else if (kind === 'transparent') scene.background = { type: 'transparent' };
    else if (color && (kind === null || kind === 'color')) scene.background = { type: 'color', color };
  }

  // Environment.
  const env = isObject(o.environment) ? o.environment : null;
  if (env) {
    const environment = { preset: 'hdri-studio' };
    if (isNumber(env.rotation)) {
      const degrees = Math.abs(env.rotation) <= 2 * Math.PI + 1e-6 ? (env.rotation * 180) / Math.PI : env.rotation;
      environment.rotation = round((((degrees % 360) + 360) % 360), 3);
    }
    if (env.enable === false) environment.intensity = 0;
    else if (isNumber(env.exposure)) environment.intensity = round(clamp(env.exposure, 0, 4), 4);
    if (isNumber(env.blur)) environment.blur = round(clamp(env.blur, 0, 1), 4);
    scene.environment = environment;
    if (typeof env.shadowEnable === 'boolean') scene.ground = { shadow: env.shadowEnable };
    if (typeof env.uid === 'string') extras.environmentUid = env.uid;
    if (isNumber(env.lightIntensity)) extras.environmentLightIntensity = env.lightIntensity;
  }

  // The ground under the model (its baked shadow or shadow catcher) is the viewer's ground shadow; it
  // says more about what shows than the environment's shadowEnable does, so it wins when it is there.
  if (isObject(o.ground) && typeof o.ground.enable === 'boolean') scene.ground = { shadow: o.ground.enable };

  // Lights: up to three directional ones.
  const lighting = isObject(o.lighting) ? o.lighting : null;
  const lightList = Array.isArray(lighting?.lights) ? lighting.lights : null;
  if (lightList) {
    const lights = [];
    const skipped = [];
    for (const light of lightList) {
      if (!isObject(light)) continue;
      const type = String(light.type ?? '').toUpperCase();
      if (type !== 'DIRECTION' && type !== 'DIRECTIONAL') {
        skipped.push(type || 'unknown');
        continue;
      }
      if (lights.length >= MAX_LIGHTS) {
        skipped.push(type);
        continue;
      }
      const direction = lightDirection(light.matrix);
      const out = { enabled: lighting.enable !== false && light.enable !== false };
      const color = toHex(light.color);
      if (color) out.color = color;
      if (isNumber(light.intensity)) out.intensity = round(clamp(light.intensity * Math.PI, 0, 20), 4);
      if (direction) Object.assign(out, toAzimuthElevation(direction));
      lights.push(out);
    }
    if (lights.length) scene.lights = lights;
    if (skipped.length) extras.skippedLights = skipped;
  }

  // Post-processing. Sketchfab keeps it in options.scene.postProcess; a top-level postProcess (older
  // exports, hand-written options) is read too.
  const pp = isObject(o.scene?.postProcess) ? o.scene.postProcess : isObject(o.postProcess) ? o.postProcess : null;
  if (pp) {
    const all = pp.enable !== false;
    const effects = {};
    const ssao = isObject(pp.ssao) ? pp.ssao : null;
    if (ssao) {
      effects.ao = { enabled: all && enabled(ssao) };
      if (isNumber(ssao.intensity)) effects.ao.intensity = round(clamp(ssao.intensity, 0, 1), 4);
      if (isNumber(ssao.radius)) extras.aoRadius = ssao.radius;
    }
    const bloom = isObject(pp.bloom) ? pp.bloom : null;
    if (bloom) {
      effects.bloom = { enabled: all && enabled(bloom) };
      if (isNumber(bloom.factor)) effects.bloom.strength = round(clamp(bloom.factor, 0, 3), 4);
      if (isNumber(bloom.radius)) effects.bloom.radius = round(clamp(bloom.radius, 0, 1), 4);
      if (isNumber(bloom.threshold)) effects.bloom.threshold = round(clamp(bloom.threshold, 0, 4), 4);
    }
    const sharpen = isObject(pp.sharpen) ? pp.sharpen : null;
    if (sharpen) effects.sharpen = all && enabled(sharpen) && isNumber(sharpen.factor) ? round(clamp(sharpen.factor, 0, 1), 4) : 0;
    const vignette = isObject(pp.vignette) ? pp.vignette : null;
    if (vignette) {
      effects.vignette = { enabled: all && enabled(vignette) };
      if (isNumber(vignette.amount)) effects.vignette.amount = round(clamp(vignette.amount, 0, 1), 4);
      if (isNumber(vignette.hardness)) effects.vignette.hardness = round(clamp(vignette.hardness, 0, 1), 4);
    }
    // TAA (or Sketchfab's FXAA) becomes the viewer's edge smoothing.
    if (isObject(pp.taa) || isObject(pp.fxaa)) effects.antialias = all && (enabled(pp.taa) || enabled(pp.fxaa));
    // Depth of field: Sketchfab's focus point is in its Z-up world, turned Y up like the camera.
    const dof = isObject(pp.dof) ? pp.dof : null;
    if (dof) {
      effects.dof = { enabled: all && enabled(dof) };
      if (isNumber(dof.blurNear)) effects.dof.near = round(clamp(dof.blurNear, 0, 1), 4);
      if (isNumber(dof.blurFar)) effects.dof.far = round(clamp(dof.blurFar, 0, 1), 4);
      const focus = vec3(dof.focusPoint);
      if (focus) effects.dof.focus = zUpToYUp(focus).map((v) => round(v, 6));
    }
    const ssr = isObject(pp.ssr) ? pp.ssr : null;
    if (ssr) {
      effects.ssr = { enabled: all && enabled(ssr) };
      if (isNumber(ssr.factor)) effects.ssr.intensity = round(clamp(ssr.factor, 0, 1), 4);
    }
    const grain = isObject(pp.grain) ? pp.grain : null;
    if (grain) {
      effects.grain = { enabled: all && enabled(grain) };
      if (isNumber(grain.factor)) effects.grain.amount = round(clamp(grain.factor, 0, 1), 4);
      if (typeof grain.animated === 'boolean') effects.grain.animated = grain.animated;
    }
    const ca = isObject(pp.chromaticAberration) ? pp.chromaticAberration : null;
    if (ca) {
      effects.chromaticAberration = { enabled: all && enabled(ca) };
      if (isNumber(ca.factor)) effects.chromaticAberration.amount = round(clamp(ca.factor, 0, 1), 4);
    }
    const balance = isObject(pp.colorBalance) ? pp.colorBalance : null;
    if (balance) {
      effects.colorBalance = { enabled: all && enabled(balance) };
      for (const [from, to] of [['low', 'shadows'], ['mid', 'midtones'], ['high', 'highlights']]) {
        const v = vec3(balance[from]);
        if (v) effects.colorBalance[to] = v.map((c) => round(clamp(c, -1, 1), 4));
      }
    }
    if (Object.keys(effects).length) scene.effects = effects;

    const tone = isObject(pp.toneMapping) ? pp.toneMapping : null;
    if (tone) {
      const colour = {};
      const on = all && enabled(tone);
      colour.toneMapping = on ? SKETCHFAB_TONE[String(tone.method ?? 'default').toLowerCase()] ?? 'neutral' : 'neutral';
      if (on) {
        if (isNumber(tone.exposure) && tone.exposure > 0) colour.exposure = round(clamp(Math.log2(tone.exposure), -3, 3), 4);
        if (isNumber(tone.saturation)) colour.saturation = round(clamp(tone.saturation, 0, 2), 4);
        if (isNumber(tone.contrast)) colour.contrast = round(clamp(tone.contrast, -1, 1), 4);
        if (isNumber(tone.brightness)) colour.brightness = round(clamp(tone.brightness, -0.5, 0.5), 4);
      }
      scene.colour = colour;
    }
  }

  // Materials, by name.
  const list = Array.isArray(o.materials) ? o.materials : isObject(o.materials) ? Object.values(o.materials) : [];
  const materials = [];
  for (const m of list) {
    const out = fromSketchfabMaterial(m);
    if (out && Object.keys(out).length > 1) materials.push(out);
  }
  if (materials.length) scene.materials = materials;

  // Shading, vertex colours and point size (Sketchfab's 3D settings, General).
  const shading = isObject(o.shading) ? o.shading : null;
  if (shading) {
    const out = {};
    const type = SKETCHFAB_SHADING[String(shading.type ?? '').toLowerCase()];
    if (type) out.type = type;
    if (isObject(shading.vertexColor) && typeof shading.vertexColor.enable === 'boolean') out.vertexColors = shading.vertexColor.enable;
    if (isNumber(shading.pointSize) && shading.pointSize > 0) out.pointSize = round(clamp(shading.pointSize, 0.5, 20), 4);
    if (Object.keys(out).length) scene.shading = out;
  }
  const wire = isObject(o.wireframe) ? o.wireframe : null;
  if (wire) {
    const out = {};
    if (typeof wire.enable === 'boolean') out.enabled = wire.enable;
    const colour = sketchfabWireColour(wire.color);
    if (colour) Object.assign(out, colour);
    if (Object.keys(out).length) scene.wireframe = out;
  }

  // The model's orientation in Sketchfab's 3D settings: the same turn, Y up (see yUpOrientation). Its
  // lights, camera and focus point are in the turned world. A Sketchfab download already carries the
  // turn in its root node, so the viewer applies only what the file lacks (pivotOrientation).
  if (isObject(o.orientation) && Array.isArray(o.orientation.matrix)) {
    const turn = yUpOrientation(o.orientation.matrix);
    if (turn) scene.model = { orientation: turn };
    else extras.orientationUnreadable = true;
  }
  if (Object.keys(extras).length) scene.extras = { sketchfab: extras };
  return scene;
}

/**
 * One Sketchfab material (an entry of options.materials) → a scene@1 material change, by name; null
 * when it has no name. Sketchfab's textures are uids that can't be fetched, so a textured channel keeps
 * the file's own texture: the factor becomes the multiplier over it (the colour is then the factor as
 * grey, as Sketchfab ignores the colour of a textured channel), and the channel is listed in `textured`
 * so the viewer can say when the file has no texture there. See docs/viewer-scene.md for the table.
 */
export function fromSketchfabMaterial(m) {
  if (!isObject(m) || typeof m.name !== 'string' || !m.name) return null;
  const channels = isObject(m.channels) ? m.channels : m;
  const out = { name: m.name };
  const textured = [];
  const on = (key) => (enabled(channels[key]) ? channels[key] : null);
  const factor = (c, fallback = null) => (isNumber(c?.factor) ? c.factor : fallback);
  const hasTexture = (c) => isObject(c?.texture);
  const unit = (v) => round(clamp(v, 0, 1), 4);
  const grey = (f) => toHex([1, 1, 1].map(() => linearToSrgb(clamp(f, 0, 1))));

  // Base colour: the PBR channel, else the classic diffuse one.
  const albedo = on('AlbedoPBR') ?? on('DiffuseColor');
  if (albedo) {
    const f = factor(albedo, 1);
    if (hasTexture(albedo)) {
      out.color = grey(f);
      textured.push('base');
    } else if (toHex(albedo.color)) out.color = scaleColour(albedo.color, f);
    else if (isNumber(albedo.factor)) out.color = grey(f);
  }
  const metal = on('MetalnessPBR');
  if (metal) {
    if (isNumber(metal.factor)) out.metalness = unit(metal.factor);
    if (hasTexture(metal)) textured.push('metalness');
  }
  // Roughness, else glossiness turned round (its texture can't be inverted: the file's map is kept).
  const rough = on('RoughnessPBR');
  const gloss = rough ? null : on('GlossinessPBR');
  if (rough || gloss) {
    if (isNumber((rough ?? gloss).factor)) out.roughness = unit(rough ? rough.factor : 1 - gloss.factor);
    if (hasTexture(rough ?? gloss)) textured.push('roughness');
  }
  // Specular F0 as Sketchfab means it: 0.5 is a plain dielectric's 4 %, so F0 = 0.08 × factor, which is
  // three's specularIntensity (over its 4 % at IOR 1.5) × 0.04.
  const f0 = on('SpecularF0');
  if (f0 && isNumber(f0.factor)) out.specularIntensity = unit(f0.factor * 2);
  const normal = on('NormalMap');
  if (normal) {
    if (isNumber(normal.factor)) out.normalScale = round(clamp(normal.factor, -10, 10), 4);
    if (hasTexture(normal)) textured.push('normal');
  }
  const bump = on('BumpMap');
  if (bump) {
    if (isNumber(bump.factor)) out.bumpScale = round(clamp(bump.factor, -10, 10), 4);
    if (hasTexture(bump)) textured.push('bump');
  }
  const ao = on('AOPBR');
  if (ao) {
    if (isNumber(ao.factor)) out.aoIntensity = unit(ao.factor);
    if (typeof ao.occludeSpecular === 'boolean') out.occludeSpecular = ao.occludeSpecular;
    if (hasTexture(ao)) textured.push('ao');
  }
  const emit = on('EmitColor');
  if (emit) {
    if (isNumber(emit.factor)) out.emissiveIntensity = round(clamp(emit.factor, 0, 100), 4);
    if (hasTexture(emit)) {
      out.emissive = '#ffffff';
      textured.push('emission');
    } else if (toHex(emit.color)) out.emissive = toHex(emit.color);
  }
  // Opacity: blending, additive, a mask, or refraction (glass: transmission with an IOR). Fully opaque
  // blending with no texture draws like opaque, and is left opaque (blending would sort the model).
  const opacity = on('Opacity');
  if (opacity) {
    const type = String(opacity.type ?? 'alphaBlending').toLowerCase();
    const f = factor(opacity, 1);
    const tex = hasTexture(opacity);
    if (type.includes('refraction')) {
      out.transmission = unit(1 - f);
      if (isNumber(opacity.refractionIOR)) out.ior = round(clamp(opacity.refractionIOR, 1, 2.333), 4);
    } else if (type.includes('additive')) {
      out.alphaMode = 'additive';
      out.opacity = unit(f);
    } else if (type.includes('mask')) {
      out.alphaMode = 'mask';
      if (isNumber(opacity.alphaCutoff ?? opacity.cutoff)) out.alphaCutoff = unit(opacity.alphaCutoff ?? opacity.cutoff);
    } else if (f < 1 || tex) {
      out.alphaMode = 'blend';
      out.opacity = unit(f);
    }
    if (tex) textured.push('opacity');
  }
  const coat = on('ClearCoat');
  if (coat) out.clearcoat = unit(factor(coat, 1));
  const coatRough = on('ClearCoatRoughness');
  if (coatRough && isNumber(coatRough.factor)) out.clearcoatRoughness = unit(coatRough.factor);
  const coatNormal = on('ClearCoatNormalMap');
  if (coatNormal) {
    if (isNumber(coatNormal.factor)) out.clearcoatNormalScale = round(clamp(coatNormal.factor, -10, 10), 4);
    if (hasTexture(coatNormal)) textured.push('clearcoat');
  }
  const sheen = on('Sheen');
  if (sheen) {
    out.sheen = unit(factor(sheen, 1));
    if (toHex(sheen.color)) out.sheenColor = toHex(sheen.color);
    if (hasTexture(sheen)) textured.push('sheen');
  }
  const sheenRough = on('SheenRoughness');
  if (sheenRough && isNumber(sheenRough.factor)) out.sheenRoughness = unit(sheenRough.factor);
  const aniso = on('Anisotropy');
  if (aniso) {
    out.anisotropy = unit(factor(aniso, 1));
    if (isNumber(aniso.direction)) out.anisotropyRotation = round(clamp(aniso.direction, -360, 360), 3);
    if (hasTexture(aniso)) textured.push('anisotropy');
  }
  if (on('Matcap')) out.matcap = true;
  if (m.shadeless === true) out.unlit = true;
  const cull = typeof m.cullFace === 'string' ? m.cullFace.toUpperCase() : null;
  if (cull === 'DISABLE' || cull === 'NONE') out.doubleSided = true;
  else if (cull === 'BACK') out.doubleSided = false;
  if (textured.length) out.textured = textured;
  return out;
}

// ---- a pane's look, in layers -------------------------------------------------------------------------
//
// A pane that shows a model's own settings (a Sketchfab file's) is drawn with three layers:
//   base       the viewer's look (your default, plus what you changed for this model)
//   scene      the settings read from the model's scene (readScene(...).settings)
//   overrides  what you changed by hand for that pane, over the scene
// The Look panel shows and edits exactly this, so what you see in the controls is what the pane draws.

/** Settings values alike: numbers within 1e-6, arrays and objects field by field. */
export function sameSetting(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameSetting(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && sameSetting(a[k], b[k]));
  }
  return a === b;
}

/**
 * The look a pane draws: base, the scene's settings over it, the overrides over those. `origin` says
 * where each value that isn't the base's came from: 'scene' or 'override'.
 */
export function paneLook(base, scene = {}, overrides = {}) {
  const look = { ...base };
  const origin = {};
  for (const key of Object.keys(scene ?? {})) {
    look[key] = scene[key];
    origin[key] = 'scene';
  }
  for (const key of Object.keys(overrides ?? {})) {
    look[key] = overrides[key];
    origin[key] = 'override';
  }
  return { look, origin };
}

/**
 * The overrides after setting `key` to `value` by hand: a value equal to what the pane would show
 * without an override (the scene's, else the base's) drops the override, so the field goes back to
 * following the scene. Returns a new object.
 */
export function withOverride(overrides, key, value, scene = {}, base = {}) {
  const next = { ...overrides };
  const under = scene && key in scene ? scene[key] : base[key];
  if (sameSetting(value, under)) delete next[key];
  else next[key] = value;
  return next;
}

/** Whether a look is a preset's: every field the preset sets has the preset's value. */
export function presetIsOn(look, preset) {
  const keys = Object.keys(preset ?? {});
  return keys.length > 0 && keys.every((key) => sameSetting(look?.[key], preset[key]));
}
