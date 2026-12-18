// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The viewer's scene format, "modelmover/scene@1", and a converter from Sketchfab's viewer options.
//
//   readScene(scene)               → { settings, camera, materials, ignored }   (throws SceneError)
//   fromSketchfabOptions(options)  → a scene@1 object
//
// Pure on purpose: no DOM and no three.js, so it runs in the browser (the viewer imports it) and in
// Node's tests alike. The format itself is written up in docs/viewer-scene.md.

export const SCENE_FORMAT = 'modelmover/scene@1';

/** Environment presets the viewer knows. The hdri-* ones are files in web/env/. */
export const ENV_PRESETS = ['room', 'studio', 'contrast', 'outdoor', 'overcast', 'sunset', 'hdri-studio', 'hdri-overcast', 'hdri-interior'];
export const TONE_MAPPINGS = ['neutral', 'agx', 'aces', 'none'];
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

// ---- reading a scene@1 object -------------------------------------------------------------------------

/**
 * Turns a scene@1 object into viewer settings. Unknown or malformed fields are skipped and listed in
 * `ignored` (as paths like "effects.ao.intensity"); numbers out of range are clamped. Throws a
 * SceneError only when the whole thing is unusable: not an object, or another format.
 *
 *   settings  — a patch over the viewer's settings (env, lights, ao, saturation…)
 *   camera    — { fov?, position?, target? } in the model's own space (glTF: Y up, metres)
 *   materials — [{ name, bumpScale?, emissiveIntensity?, doubleSided? }]
 */
export function readScene(scene) {
  if (!isObject(scene)) throw new SceneError('A scene is an object.');
  if (scene.format !== SCENE_FORMAT) throw new SceneError(`Unknown scene format: ${typeof scene.format === 'string' ? scene.format : 'none'}.`);
  const settings = {};
  const ignored = [];
  const known = new Set(['format', 'camera', 'background', 'ground', 'environment', 'lights', 'effects', 'colour', 'color', 'materials', 'source', 'extras']);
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
    only(ground, 'ground.', ['shadow', 'shadowOpacity']);
    take(ground, 'ground.', 'shadow', bool, 'shadow');
    take(ground, 'ground.', 'shadowOpacity', number(0, 1), 'shadowOpacity');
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
    only(fx, 'effects.', ['ao', 'bloom', 'sharpen', 'vignette', 'antialias']);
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
        only(m, `materials[${i}].`, ['name', 'bumpScale', 'emissiveIntensity', 'doubleSided']);
        const out = { name: m.name };
        if ('bumpScale' in m) isNumber(m.bumpScale) ? (out.bumpScale = clamp(m.bumpScale, -10, 10)) : ignored.push(`materials[${i}].bumpScale`);
        if ('emissiveIntensity' in m) isNumber(m.emissiveIntensity) ? (out.emissiveIntensity = clamp(m.emissiveIntensity, 0, 100)) : ignored.push(`materials[${i}].emissiveIntensity`);
        if ('doubleSided' in m) typeof m.doubleSided === 'boolean' ? (out.doubleSided = m.doubleSided) : ignored.push(`materials[${i}].doubleSided`);
        if (Object.keys(out).length > 1) materials.push(out);
      });
  }

  return { settings, camera, materials, ignored };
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

/** Sketchfab's tone mapping methods, nearest first. Its 'default' is close to linear, as Neutral is. */
const SKETCHFAB_TONE = { default: 'neutral', linear: 'neutral', filmic: 'aces', hejl: 'aces', aces: 'aces', reinhard: 'agx' };

const enabled = (v) => isObject(v) && v.enable !== false && v.enabled !== false;

/**
 * Sketchfab's viewer options (sketchfab.com/i/models/<uid>/options) → a scene@1 object.
 *
 * What it assumes (see docs/viewer-scene.md for the reasons):
 *   · Directions and positions turn from Sketchfab's Z up to glTF's Y up as (x, y, z) → (x, z, −y), and
 *     a model's own orientation setting (options.orientation) is not undone.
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

  // Post-processing.
  const pp = isObject(o.postProcess) ? o.postProcess : null;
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
    if (Object.keys(effects).length) scene.effects = effects;
    const unsupported = ['grain', 'chromaticAberration', 'dof', 'ssr', 'colorBalance'].filter((k) => all && enabled(pp[k]));
    if (unsupported.length) extras.unsupportedEffects = unsupported;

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
    if (!isObject(m) || typeof m.name !== 'string' || !m.name) continue;
    const channels = isObject(m.channels) ? m.channels : m;
    const out = { name: m.name };
    const bump = [channels.BumpMap, channels.NormalMap].find((c) => enabled(c) && isNumber(c.factor));
    if (bump) out.bumpScale = round(bump.factor, 4);
    const emit = channels.EmitColor;
    if (enabled(emit) && isNumber(emit.factor)) out.emissiveIntensity = round(Math.max(0, emit.factor), 4);
    const cull = typeof m.cullFace === 'string' ? m.cullFace.toUpperCase() : null;
    if (cull === 'DISABLE' || cull === 'NONE') out.doubleSided = true;
    else if (cull === 'BACK') out.doubleSided = false;
    if (Object.keys(out).length > 1) materials.push(out);
  }
  if (materials.length) scene.materials = materials;

  if (isObject(o.orientation) && Array.isArray(o.orientation.matrix)) {
    const m = o.orientation.matrix;
    const identity = m.length === 16 && m.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-6);
    if (!identity) extras.orientationNotApplied = true;
  }
  if (Object.keys(extras).length) scene.extras = { sketchfab: extras };
  return scene;
}
