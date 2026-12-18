// The viewer's scene format and the Sketchfab converter (web/sketchfab-scene.js): a real model's
// settings become a scene@1 the viewer can read, and a bad scene is skipped field by field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIGHTS, IDENTITY, SCENE_FORMAT, SKETCHFAB_LIKE, SceneError, Z_UP, bakedOrientation, cleanMaterialPatch, cleanOrientation, invertOrientation, isIdentity, multiplyOrientation, pivotOrientation, quarterTurn, sketchfabWireColour, yUpOrientation, fromSketchfabMaterial, fromSketchfabOptions, lightDirection, linearToSrgb, paneLook, presetIsOn, readScene, sameSetting, scaleColour, srgbToLinear, toAzimuthElevation, toHex, withOverride, zUpToYUp } from '../web/sketchfab-scene.js';

const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

/** A column-major 4×4 whose Z axis is `z` (Sketchfab's Z-up world), as OSG.js stores a light. */
function matrixWithZ([x, y, z]) {
  const len = Math.hypot(x, y, z);
  const zAxis = [x / len, y / len, z / len];
  const up = Math.abs(zAxis[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const xAxis = cross(up, zAxis).map((v, _, arr) => v / Math.hypot(...arr));
  const yAxis = cross(zAxis, xAxis);
  return [...xAxis, 0, ...yAxis, 0, ...zAxis, 0, 0, 0, 0, 1];
}

// The settings of a real Sketchfab model (sketchfab.com/i/models/<uid>/options), trimmed.
const KEY_DIR = [-0.5, -0.6, 0.62]; // in front-left, above (Sketchfab: −Y is toward the viewer)
const FILL_DIR = [0.8, -0.4, 0.2];
const RIM_DIR = [0.1, 0.9, 0.4];
const SAMPLE = {
  uid: 'abc123',
  postProcess: {
    enable: true,
    taa: { enable: true },
    ssao: { enable: true, intensity: 0.5, bias: 0.9, radius: 5.03 },
    sharpen: { enable: true, factor: 0.2 },
    bloom: { enable: false, factor: 0.5, radius: 0.7, threshold: 0 },
    vignette: { enable: false, amount: 0.475, hardness: 0.725 },
    grain: { enable: false },
    chromaticAberration: { enable: false },
    dof: { enable: false },
    ssr: { enable: false },
    colorBalance: { enable: false },
    toneMapping: { enable: true, method: 'default', exposure: 1, contrast: 0, brightness: 0, saturation: 1.5 },
  },
  environment: { enable: true, uid: 'env-uid', rotation: 0, exposure: 1, blur: 0.1, lightIntensity: 3, shadowEnable: true },
  lighting: {
    enable: true,
    lights: [
      { type: 'DIRECTION', color: [0.78, 0.8, 1], intensity: 0.96, matrix: matrixWithZ(KEY_DIR), castShadows: false, hardness: 0.6 },
      { type: 'DIRECTION', color: [1, 0.88, 0.71], intensity: 1, matrix: matrixWithZ(FILL_DIR), castShadows: false, hardness: 0.6 },
      { type: 'DIRECTION', color: [0.42, 0.74, 1], intensity: 0.12, matrix: matrixWithZ(RIM_DIR), castShadows: false, hardness: 0.6 },
    ],
  },
  background: { enable: 'color', color: [1, 1, 1] },
  camera: { fov: 45, position: [0.5, -2, 1], target: [0, 0, 0.4] },
  materials: {
    m1: { name: 'Body', cullFace: 'DISABLE', channels: { BumpMap: { enable: true, factor: 0.35 }, EmitColor: { enable: true, factor: 2.5 } } },
    m2: { name: 'Glass', cullFace: 'BACK', channels: { NormalMap: { enable: true, factor: 0.8 }, EmitColor: { enable: false, factor: 9 } } },
    m3: { name: 'Untouched', channels: {} },
  },
};

test('colours: hex strings and 0…1 arrays', () => {
  assert.equal(toHex('#ABC'), '#aabbcc');
  assert.equal(toHex('#a0B1c2'), '#a0b1c2');
  assert.equal(toHex([1, 0.5, 0]), '#ff8000');
  assert.equal(toHex([2, -1, 0.2]), '#ff0033'); // clamped
  assert.equal(toHex('red'), undefined);
  assert.equal(toHex([1, 2]), undefined);
});

test('Z up to Y up: Sketchfab’s up is glTF’s up, its −Y is glTF’s front', () => {
  assert.deepEqual(zUpToYUp([0, 0, 1]), [0, 1, 0]);
  assert.deepEqual(zUpToYUp([0, -1, 0]), [0, 0, 1]);
  assert.deepEqual(zUpToYUp([1, 0, 0]), [1, 0, 0]);
});

test('a light matrix’s Z axis is the direction to the light, turned Y up', () => {
  const dir = lightDirection(matrixWithZ([0, 0, 1])); // straight above, in Sketchfab
  [0, 1, 0].forEach((v, i) => close(dir[i], v));
  assert.deepEqual(toAzimuthElevation(dir), { azimuth: 0, elevation: 90 });
  // From the front (Sketchfab −Y → glTF +Z), level.
  assert.deepEqual(toAzimuthElevation(lightDirection(matrixWithZ([0, -1, 0]))), { azimuth: 0, elevation: 0 });
  // From the right (+X), from behind (+Y in Sketchfab → −Z).
  assert.deepEqual(toAzimuthElevation(lightDirection(matrixWithZ([1, 0, 0]))), { azimuth: 90, elevation: 0 });
  assert.equal(Math.abs(toAzimuthElevation(lightDirection(matrixWithZ([0, 1, 0]))).azimuth), 180);
  assert.equal(lightDirection([1, 2, 3]), null);
  assert.equal(lightDirection(new Array(16).fill(0)), null);
});

test('fromSketchfabOptions: a real model’s settings', () => {
  const scene = fromSketchfabOptions(SAMPLE);
  assert.equal(scene.format, SCENE_FORMAT);
  assert.deepEqual(scene.source, { kind: 'sketchfab', uid: 'abc123' });

  // Effects: TAA → edge smoothing, SSAO at 0.5, sharpen 0.2, the rest off.
  assert.deepEqual(scene.effects.ao, { enabled: true, intensity: 0.5 });
  assert.equal(scene.effects.sharpen, 0.2);
  assert.deepEqual(scene.effects.bloom, { enabled: false, strength: 0.5, radius: 0.7, threshold: 0 });
  assert.deepEqual(scene.effects.vignette, { enabled: false, amount: 0.475, hardness: 0.725 });
  assert.equal(scene.effects.antialias, true);

  // Colour: Sketchfab's default tone mapping is near linear → Neutral; exposure 1 = 0 EV.
  assert.deepEqual(scene.colour, { toneMapping: 'neutral', exposure: 0, saturation: 1.5, contrast: 0, brightness: 0 });

  // Environment and background.
  assert.deepEqual(scene.environment, { preset: 'hdri-studio', rotation: 0, intensity: 1, blur: 0.1 });
  assert.deepEqual(scene.ground, { shadow: true });
  assert.deepEqual(scene.background, { type: 'color', color: '#ffffff' });

  // Lights: three, colours as hex, intensity × π, directions as azimuth and elevation.
  assert.equal(scene.lights.length, 3);
  const [key, fill, rim] = scene.lights;
  assert.equal(key.color, '#c7ccff');
  assert.equal(fill.color, '#ffe0b5');
  assert.equal(rim.color, '#6bbdff');
  close(key.intensity, 0.96 * Math.PI);
  close(fill.intensity, Math.PI);
  close(rim.intensity, 0.12 * Math.PI);
  for (const [light, dir] of [[key, KEY_DIR], [fill, FILL_DIR], [rim, RIM_DIR]]) {
    const [x, y, z] = zUpToYUp(dir.map((v) => v / Math.hypot(...dir)));
    close(light.elevation, (Math.asin(y) * 180) / Math.PI, 0.01);
    close(light.azimuth, (Math.atan2(x, z) * 180) / Math.PI, 0.01);
    assert.equal(light.enabled, true);
  }
  assert.ok(key.azimuth < 0 && key.elevation > 0, 'the key comes from the front left, above');

  // Camera, turned Y up.
  assert.deepEqual(scene.camera, { fov: 45, position: [0.5, 1, 2], target: [0, 0.4, 0] });

  // Materials by name.
  assert.deepEqual(scene.materials, [
    { name: 'Body', bumpScale: 0.35, emissiveIntensity: 2.5, doubleSided: true },
    { name: 'Glass', normalScale: 0.8, doubleSided: false },
  ]);

  // What can't be matched is kept aside, not applied.
  assert.equal(scene.extras.sketchfab.aoRadius, 5.03);
  assert.equal(scene.extras.sketchfab.environmentLightIntensity, 3);
});

test('the converted scene reads back as viewer settings, with nothing ignored', () => {
  const { settings, camera, materials, ignored } = readScene(fromSketchfabOptions(SAMPLE));
  assert.deepEqual(ignored, []);
  assert.equal(settings.ao, true);
  assert.equal(settings.aoIntensity, 0.5);
  assert.equal(settings.sharpen, 0.2);
  assert.equal(settings.smaa, true);
  assert.equal(settings.saturation, 1.5);
  assert.equal(settings.env, 'hdri-studio');
  assert.equal(settings.envBlur, 0.1);
  assert.equal(settings.background, 'color');
  assert.equal(settings.bgColor, '#ffffff');
  assert.equal(settings.fov, 45);
  assert.equal(settings.lights.length, 3);
  assert.ok(settings.lights.every((l) => l.enabled));
  assert.deepEqual(camera.position, [0.5, 1, 2]);
  assert.equal(materials.length, 2);
});

test('fromSketchfabOptions: switched-off post-processing, missing parts, odd input', () => {
  const off = fromSketchfabOptions({ ...SAMPLE, postProcess: { ...SAMPLE.postProcess, enable: false } });
  assert.equal(off.effects.ao.enabled, false);
  assert.equal(off.effects.sharpen, 0);
  assert.equal(off.effects.antialias, false);
  assert.deepEqual(off.colour, { toneMapping: 'neutral' });

  for (const odd of [null, undefined, 42, 'x', [], {}]) {
    const scene = fromSketchfabOptions(odd);
    assert.equal(scene.format, SCENE_FORMAT);
    assert.deepEqual(readScene(scene).ignored, []);
  }

  // Point and spot lights have no counterpart; a fourth directional light is one too many.
  const many = fromSketchfabOptions({
    lighting: { lights: [{ type: 'POINT' }, ...SAMPLE.lighting.lights, SAMPLE.lighting.lights[0]] },
  });
  assert.equal(many.lights.length, 3);
  assert.deepEqual(many.extras.sketchfab.skippedLights, ['POINT', 'DIRECTION']);

  // Rotation in radians (as Sketchfab stores it) or degrees; the environment switched off.
  assert.equal(fromSketchfabOptions({ environment: { rotation: Math.PI / 2 } }).environment.rotation, 90);
  assert.equal(fromSketchfabOptions({ environment: { rotation: 200 } }).environment.rotation, 200);
  assert.equal(fromSketchfabOptions({ environment: { enable: false } }).environment.intensity, 0);
  assert.deepEqual(fromSketchfabOptions({ background: { enable: 'environment' } }).background, { type: 'environment' });
  // A quarter turn about Sketchfab's up (Z) is a quarter turn about glTF's up (Y), and is applied.
  assert.deepEqual(fromSketchfabOptions({ orientation: { matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } }).model.orientation, quarterTurn('y', 1));
});

test('readScene: unknown or malformed fields are skipped, numbers clamped', () => {
  const { settings, camera, materials, ignored } = readScene({
    format: SCENE_FORMAT,
    future: { thing: 1 },
    camera: { fov: 200, position: [0, 1, 2] }, // a position without a target is dropped
    background: { type: 'plaid', color: '#fff' },
    environment: { preset: 'hdri-overcast', rotation: -90, intensity: 'bright', blur: 3 },
    lights: [{ color: 'blue', intensity: 50, azimuth: 270, elevation: 10 }, 'nope'],
    effects: { ao: { enabled: 'yes', intensity: 0.7 }, sharpen: -1, vignette: true, antialias: false },
    colour: { toneMapping: 'filmic', saturation: 1.2, contrast: 5 },
    materials: [{ name: 'A', bumpScale: 2, doubleSided: 'sometimes' }, { bumpScale: 1 }, { name: 'B' }],
  });
  assert.equal(settings.fov, 90);
  assert.deepEqual(camera, { fov: 90 });
  assert.equal(settings.background, undefined);
  assert.equal(settings.bgColor, '#ffffff');
  assert.equal(settings.env, 'hdri-overcast');
  assert.equal(settings.envRotation, 270);
  assert.equal(settings.envIntensity, undefined);
  assert.equal(settings.envBlur, 1);
  assert.equal(settings.lights.length, 3);
  assert.deepEqual(settings.lights[0], { ...DEFAULT_LIGHTS[0], enabled: true, intensity: 20, azimuth: -90, elevation: 10 });
  assert.equal(settings.lights[1].enabled, false);
  assert.equal(settings.lights[2].enabled, false);
  assert.equal(settings.ao, undefined);
  assert.equal(settings.aoIntensity, 0.7);
  assert.equal(settings.sharpen, 0);
  assert.equal(settings.smaa, false);
  assert.equal(settings.toneMapping, undefined);
  assert.equal(settings.saturation, 1.2);
  assert.equal(settings.contrast, 1);
  assert.deepEqual(materials, [{ name: 'A', bumpScale: 2 }]);
  for (const path of ['future', 'camera.position', 'background.type', 'environment.intensity', 'lights[0].color', 'lights[1]', 'effects.ao.enabled', 'effects.vignette', 'colour.toneMapping', 'materials[0].doubleSided', 'materials[1]']) {
    assert.ok(ignored.includes(path), `ignored should list ${path}: ${ignored.join(', ')}`);
  }
});

test('readScene: only a scene@1 object is a scene', () => {
  for (const bad of [null, 'scene', [], {}, { format: 'modelmover/scene@2' }]) assert.throws(() => readScene(bad), SceneError);
  assert.deepEqual(readScene({ format: SCENE_FORMAT }), { settings: {}, camera: {}, materials: [], ignored: [] });
});

test('the Sketchfab-like preset is a valid scene', () => {
  const { settings, ignored } = readScene(SKETCHFAB_LIKE);
  assert.deepEqual(ignored, []);
  assert.equal(settings.ao, true);
  assert.equal(settings.aoIntensity, 0.5);
  assert.equal(settings.sharpen, 0.2);
  assert.ok(settings.saturation >= 1.2 && settings.saturation <= 1.5);
  assert.equal(settings.env, 'hdri-studio');
  assert.equal(settings.fov, 45);
  assert.equal(settings.lights.filter((l) => l.enabled).length, 3);
  assert.equal(settings.background, undefined, 'the preset leaves the background alone');
});

// As Sketchfab really sends them: post-processing inside options.scene, a ground, the light rig's
// matrices with their translation in elements 12–14 (the light sits along its Z axis).
const REAL = {
  scene: { postProcess: SAMPLE.postProcess, sssProfiles: [] },
  environment: { ...SAMPLE.environment, rotation: Math.PI, backgroundExposure: 1 },
  lighting: {
    enable: true,
    lights: [
      { type: 'DIRECTION', color: [0.78, 0.8, 1], intensity: 0.96, castShadows: false, intensityGround: 1, ground: [0.3, 0.2, 0.2],
        matrix: [-0.98158, 0.19099, -0.00467, 0, 0.13548, 0.71311, 0.68783, 0, 0.1347, 0.67453, -0.72585, 0, 19.4, 90.26, -90.41, 1] },
      { type: 'DIRECTION', color: [1, 0.88, 0.71], intensity: 1, castShadows: false, matrix: SAMPLE.lighting.lights[1].matrix },
      { type: 'DIRECTION', color: [0.42, 0.74, 1], intensity: 0.12, castShadows: false, intensityGround: 0.06, ground: [0.96, 0.65, 0.26], matrix: SAMPLE.lighting.lights[2].matrix },
    ],
  },
  background: { enable: 'color', color: [1, 1, 1] },
  camera: { fov: 45 },
  ground: { enable: true, opacity: 1, shadowMode: 'BakedAO' },
};

test('fromSketchfabOptions: post-processing inside options.scene, as Sketchfab sends it', () => {
  const { settings, ignored } = readScene(fromSketchfabOptions(REAL));
  assert.deepEqual(ignored, []);
  // Every field the viewer can draw is there.
  assert.equal(settings.ao, true);
  assert.equal(settings.aoIntensity, 0.5);
  assert.equal(settings.sharpen, 0.2);
  assert.equal(settings.smaa, true);
  assert.equal(settings.bloom, false);
  assert.equal(settings.vignette, false);
  assert.equal(settings.saturation, 1.5);
  assert.equal(settings.contrast, 0);
  assert.equal(settings.brightness, 0);
  assert.equal(settings.exposure, 0);
  assert.equal(settings.toneMapping, 'neutral');
  assert.equal(settings.envBlur, 0.1);
  assert.equal(settings.envIntensity, 1);
  assert.equal(settings.envRotation, 180);
  assert.equal(settings.fov, 45);
  assert.equal(settings.background, 'color');
  assert.equal(settings.bgColor, '#ffffff');
  assert.equal(settings.shadow, true);
  assert.equal(settings.lights.filter((l) => l.enabled).length, 3);
  close(settings.lights[2].intensity, 0.12 * Math.PI);
  // The first light's matrix: Z axis (0.135, 0.675, −0.726), translation along it → above, behind-ish.
  const dir = zUpToYUp([0.1347, 0.67453, -0.72585]);
  close(settings.lights[0].elevation, (Math.asin(dir[1] / Math.hypot(...dir)) * 180) / Math.PI, 0.05);

  // Sketchfab with its lights switched off lights by the environment alone: so does the pane.
  const off = readScene(fromSketchfabOptions({ ...REAL, lighting: { ...REAL.lighting, enable: false } })).settings;
  assert.ok(off.lights.every((l) => !l.enabled));
  // No ground under the model: no ground shadow, whatever the environment says.
  assert.equal(readScene(fromSketchfabOptions({ ...REAL, ground: { enable: false } })).settings.shadow, false);
});

test('a pane’s look: base, then the file’s settings, then your changes', () => {
  const base = { saturation: 1, sharpen: 0, fov: 35, background: 'neutral', grid: true };
  const scene = { saturation: 1.5, fov: 45 };
  const { look, origin } = paneLook(base, scene, { sharpen: 0.4 });
  assert.deepEqual(look, { saturation: 1.5, sharpen: 0.4, fov: 45, background: 'neutral', grid: true });
  assert.deepEqual(origin, { saturation: 'scene', fov: 'scene', sharpen: 'override' });
  assert.deepEqual(base, { saturation: 1, sharpen: 0, fov: 35, background: 'neutral', grid: true }, 'the base is untouched');

  // An edit over a value from the file is an override; set back to that value, the override goes.
  let overrides = withOverride({}, 'saturation', 1.2, scene, base);
  assert.deepEqual(overrides, { saturation: 1.2 });
  assert.equal(paneLook(base, scene, overrides).origin.saturation, 'override');
  overrides = withOverride(overrides, 'saturation', 1.5, scene, base);
  assert.deepEqual(overrides, {});
  assert.equal(paneLook(base, scene, overrides).origin.saturation, 'scene');
  // A field the file doesn't set: equal to the base, no override.
  assert.deepEqual(withOverride({}, 'background', 'neutral', scene, base), {});
  assert.deepEqual(withOverride({}, 'background', 'color', scene, base), { background: 'color' });
  // Lights compare as values, not as arrays by identity.
  const lights = DEFAULT_LIGHTS.map((l) => ({ ...l }));
  assert.deepEqual(withOverride({}, 'lights', lights, { lights: DEFAULT_LIGHTS }, base), {});

  // Reset: no overrides is the file's look exactly.
  assert.deepEqual(paneLook(base, scene, {}).look, { ...base, ...scene });
});

test('"Sketchfab-like" is on exactly when the look has every preset value', () => {
  const preset = readScene(SKETCHFAB_LIKE).settings;
  const look = { ...preset, background: 'color', grid: false };
  assert.equal(presetIsOn(look, preset), true);
  assert.equal(presetIsOn({ ...look, saturation: 1.31 }, preset), false, 'a tweak turns it off by itself');
  assert.equal(presetIsOn({ ...look, saturation: 1.3 + 1e-9 }, preset), true);
  const lights = preset.lights.map((l, i) => (i === 1 ? { ...l, azimuth: l.azimuth + 5 } : l));
  assert.equal(presetIsOn({ ...look, lights }, preset), false);
  assert.equal(presetIsOn(look, {}), false);
  assert.equal(sameSetting([1, { a: 2 }], [1, { a: 2 }]), true);
  assert.equal(sameSetting({ a: 1 }, { a: 1, b: 2 }), false);
});

// ---- materials: Sketchfab's channels, by material name ---------------------------------------------

// The owner's model, material "material_0", as Sketchfab's options hold it (texture uids made up).
const MATERIAL_0 = {
  name: 'material_0',
  cullFace: 'DISABLE',
  shadeless: false,
  channels: {
    Matcap: { enable: true, factor: 1, texture: { uid: 'm1' } },
    BumpMap: { enable: true, factor: 2.57, texture: { uid: 'b1' } },
    Opacity: { enable: true, factor: 1, type: 'alphaBlending' },
    AlbedoPBR: { enable: true, factor: 1, texture: { uid: 'a1' } },
    EmitColor: { enable: true, factor: 0.5, texture: { uid: 'e1' } },
    SpecularF0: { enable: true, factor: 0.032 },
    DiffuseColor: { enable: true, factor: 1, color: [0.8, 0.8, 0.8] },
    MetalnessPBR: { enable: true, factor: 0 },
    RoughnessPBR: { enable: true, factor: 1 },
    ClearCoat: { enable: false, factor: 1 },
    ClearCoatRoughness: { enable: true, factor: 0.04 },
    NormalMap: { enable: false, factor: 1 },
    AOPBR: { enable: false, factor: 1, occludeSpecular: false },
  },
};

test('Sketchfab material: the owner’s material_0', () => {
  const m = fromSketchfabMaterial(MATERIAL_0);
  assert.deepEqual(m, {
    name: 'material_0',
    color: '#ffffff', // AlbedoPBR wins over DiffuseColor; textured, so the factor is the colour (×1: white)
    metalness: 0,
    roughness: 1,
    specularIntensity: 0.064, // F0 = 0.08 × 0.032; three's 4 % × 0.064
    bumpScale: 2.57,
    emissiveIntensity: 0.5,
    emissive: '#ffffff', // a textured emission: the texture × the factor
    clearcoatRoughness: 0.04, // kept, but draws nothing while the clear coat is off
    matcap: true, // a note only
    doubleSided: true,
    textured: ['base', 'bump', 'emission'],
  });
  // Opaque blending (factor 1, no texture) is left opaque; disabled channels map to nothing.
  assert.equal(m.alphaMode, undefined);
  assert.equal(m.normalScale, undefined);
  assert.equal(m.aoIntensity, undefined);
  // It reads back through the scene format with nothing skipped.
  const read = readScene({ format: SCENE_FORMAT, materials: [m] });
  assert.deepEqual(read.ignored, []);
  assert.deepEqual(read.materials[0], m);
});

test('Sketchfab material: colours, glossiness, occlusion, opacity types and the physical layers', () => {
  const m = fromSketchfabMaterial({
    name: 'Paint',
    cullFace: 'BACK',
    shadeless: true,
    channels: {
      AlbedoPBR: { enable: true, factor: 0.5, color: [1, 0.5, 0] },
      GlossinessPBR: { enable: true, factor: 0.8 },
      NormalMap: { enable: true, factor: 0.6, texture: { uid: 'n' } },
      AOPBR: { enable: true, factor: 0.7, occludeSpecular: true, texture: { uid: 'o' } },
      EmitColor: { enable: true, factor: 3, color: [0, 1, 0] },
      Opacity: { enable: true, factor: 0.25, type: 'additive' },
      ClearCoat: { enable: true, factor: 0.9 },
      ClearCoatRoughness: { enable: true, factor: 0.1 },
      ClearCoatNormalMap: { enable: true, factor: 0.5, texture: { uid: 'c' } },
      Sheen: { enable: true, factor: 0.4, color: [1, 1, 1] },
      SheenRoughness: { enable: true, factor: 0.3 },
      Anisotropy: { enable: true, factor: 0.6, direction: 45 },
    },
  });
  assert.equal(m.color, scaleColour([1, 0.5, 0], 0.5)); // colour × factor, in linear light
  assert.equal(m.color, '#bc5c00');
  close(m.roughness, 0.2); // glossiness turned round
  assert.equal(m.normalScale, 0.6);
  assert.equal(m.aoIntensity, 0.7);
  assert.equal(m.occludeSpecular, true);
  assert.equal(m.emissive, '#00ff00');
  assert.equal(m.emissiveIntensity, 3);
  assert.equal(m.alphaMode, 'additive');
  assert.equal(m.opacity, 0.25);
  assert.equal(m.clearcoat, 0.9);
  assert.equal(m.clearcoatRoughness, 0.1);
  assert.equal(m.clearcoatNormalScale, 0.5);
  assert.equal(m.sheen, 0.4);
  assert.equal(m.sheenColor, '#ffffff');
  assert.equal(m.sheenRoughness, 0.3);
  assert.equal(m.anisotropy, 0.6);
  assert.equal(m.anisotropyRotation, 45);
  assert.equal(m.unlit, true);
  assert.equal(m.doubleSided, false);
  assert.deepEqual(m.textured, ['normal', 'ao', 'clearcoat']);

  const glass = fromSketchfabMaterial({ name: 'Glass', channels: { Opacity: { enable: true, factor: 0.1, type: 'refraction', refractionIOR: 1.5 } } });
  close(glass.transmission, 0.9);
  assert.equal(glass.ior, 1.5);
  assert.equal(glass.alphaMode, undefined);
  const decal = fromSketchfabMaterial({ name: 'Decal', channels: { Opacity: { enable: true, factor: 1, type: 'alphaBlending', texture: { uid: 't' } } } });
  assert.deepEqual([decal.alphaMode, decal.opacity, decal.textured], ['blend', 1, ['opacity']]);
  const leaf = fromSketchfabMaterial({ name: 'Leaf', channels: { Opacity: { enable: true, type: 'alphaMask', alphaCutoff: 0.3 } } });
  assert.deepEqual([leaf.alphaMode, leaf.alphaCutoff], ['mask', 0.3]);
  // Diffuse only when the PBR channel is off; a textured diffuse is grey for its factor.
  assert.equal(fromSketchfabMaterial({ name: 'D', channels: { AlbedoPBR: { enable: false }, DiffuseColor: { enable: true, factor: 0.5, texture: { uid: 'd' } } } }).color, toHex([linearToSrgb(0.5), linearToSrgb(0.5), linearToSrgb(0.5)]));
  // Out of range: clamped. No name: nothing.
  assert.equal(fromSketchfabMaterial({ name: 'X', channels: { MetalnessPBR: { enable: true, factor: 4 }, SpecularF0: { enable: true, factor: 0.9 } } }).metalness, 1);
  assert.equal(fromSketchfabMaterial({ name: 'X', channels: { SpecularF0: { enable: true, factor: 0.9 } } }).specularIntensity, 1);
  assert.equal(fromSketchfabMaterial({ channels: {} }), null);
  assert.equal(fromSketchfabMaterial('nope'), null);
});

test('fromSketchfabOptions keeps materials with something to say, by name', () => {
  const scene = fromSketchfabOptions({ materials: { a: MATERIAL_0, b: { name: 'Plain', channels: { AlbedoPBR: { enable: false } } } } });
  assert.deepEqual(scene.materials.map((m) => m.name), ['material_0']);
});

test('material changes are cleaned field by field', () => {
  const ignored = [];
  const out = cleanMaterialPatch(
    { color: '#ABC', metalness: 3, roughness: 'rough', alphaMode: 'glass', opacity: 0.5, enabled: { base: false, nope: true, ao: 'yes' }, textured: ['base', 'x'], future: 1, ior: 9, doubleSided: 1 },
    'm.',
    ignored,
  );
  assert.deepEqual(out, { color: '#aabbcc', metalness: 1, opacity: 0.5, enabled: { base: false }, textured: ['base'], ior: 2.333 });
  assert.deepEqual(ignored.sort(), ['m.alphaMode', 'm.doubleSided', 'm.future', 'm.roughness']);
  assert.deepEqual(cleanMaterialPatch(null), {});
});

test('sRGB and linear light, both ways', () => {
  for (const c of [0, 0.002, 0.04, 0.2, 0.5, 0.735, 1]) close(linearToSrgb(srgbToLinear(c)), c, 2e-3);
  close(srgbToLinear(0.5), 0.214, 1e-3);
  assert.equal(scaleColour('#ffffff', 1), '#ffffff');
  assert.equal(scaleColour('#ffffff', 0), '#000000');
  assert.equal(scaleColour('nope', 1), undefined);
});

// ---- Sketchfab's other 3D settings: the effects, shading, wireframe and orientation ----------------------

// The owner's model (sketchfab.com/i/models/51a339fde3ed4ac0beb57c736d94cd0e/options), as its app answers:
// the post-processing it doesn't use yet, and its orientation.
const OWNER_ORIENTATION = [0.9411355170349699, -0.33747737055776494, 0.019312248360483536, 0, 0.22264850661811256, 0.5758933516782518, -0.7866222028353342, 0, 0.2543453971984637, 0.7446179368335191, 0.617132519860807, 0, 0.8065468904209467, 25.707289121358144, 8.582085443686992, 1];
// The root node ("Sketchfab_model") of the same model's GLB, as Sketchfab's download has it.
const OWNER_ROOT = [0.9411355257034302, 0.019312247633933945, 0.33747735619544983, 0, 0.2226485013961792, -0.7866222262382506, -0.5758933424949648, 0, 0.2543453872203827, 0.6171325445175172, -0.7446179389953612, 0, 0, 0, 0, 1];
const OWNER = {
  scene: {
    postProcess: {
      enable: true,
      dof: { enable: false, blurFar: 0.5, blurNear: 0.5, focusPoint: [0, 0, 0] },
      ssr: { enable: false, factor: 1 },
      grain: { enable: false, factor: 0.15, animated: false },
      chromaticAberration: { enable: false, factor: 0.05 },
      colorBalance: { low: [0, 0, 0], mid: [0, 0, 0], high: [0, 0, 0], enable: false },
      toneMapping: { enable: true, method: 'default', contrast: 0, exposure: 1, brightness: 0, saturation: 1.5 },
    },
  },
  shading: { type: 'lit', renderer: 'pbr', pointSize: 2, vertexColor: { enable: false, useAlpha: false, colorSpace: 'srgb' } },
  wireframe: { color: '000000FF', enable: false },
  orientation: { matrix: OWNER_ORIENTATION },
};

test('fromSketchfabOptions: the owner’s depth of field, reflections, grain, aberration and colour balance', () => {
  const scene = fromSketchfabOptions(OWNER);
  assert.deepEqual(scene.effects.dof, { enabled: false, near: 0.5, far: 0.5, focus: [0, 0, 0] });
  assert.deepEqual(scene.effects.ssr, { enabled: false, intensity: 1 });
  assert.deepEqual(scene.effects.grain, { enabled: false, amount: 0.15, animated: false });
  assert.deepEqual(scene.effects.chromaticAberration, { enabled: false, amount: 0.05 });
  assert.deepEqual(scene.effects.colorBalance, { enabled: false, shadows: [0, 0, 0], midtones: [0, 0, 0], highlights: [0, 0, 0] });
  assert.equal(scene.colour.toneMapping, 'neutral');
  assert.deepEqual(scene.shading, { type: 'lit', vertexColors: false, pointSize: 2 });
  assert.deepEqual(scene.wireframe, { enabled: false, color: '#000000', opacity: 1 });
  assert.equal(scene.extras?.sketchfab?.unsupportedEffects, undefined, 'nothing is left unmapped');

  const { settings, ignored } = readScene(scene);
  assert.deepEqual(ignored, []);
  assert.equal(settings.dof, false);
  assert.equal(settings.dofBlurNear, 0.5);
  assert.equal(settings.dofBlurFar, 0.5);
  assert.deepEqual(settings.dofFocus, [0, 0, 0]);
  assert.equal(settings.ssr, false);
  assert.equal(settings.ssrIntensity, 1);
  assert.equal(settings.grain, false);
  assert.equal(settings.grainAmount, 0.15);
  assert.equal(settings.grainAnimated, false);
  assert.equal(settings.chromatic, false);
  assert.equal(settings.chromaticAmount, 0.05);
  assert.equal(settings.colorBalance, false);
  assert.deepEqual(settings.balanceShadows, [0, 0, 0]);
  assert.equal(settings.shading, 'lit');
  assert.equal(settings.vertexColors, false);
  assert.equal(settings.pointSize, 2);
  assert.equal(settings.wireframe, false);
  assert.equal(settings.wireColor, '#000000');
  assert.equal(settings.wireOpacity, 1);
  assert.equal(settings.orientation.length, 16);
});

test('fromSketchfabOptions: effects switched on, and off with all post-processing', () => {
  const on = {
    scene: {
      postProcess: {
        enable: true,
        dof: { enable: true, blurFar: 0.8, blurNear: 0.2, focusPoint: [1, 2, 3] },
        ssr: { enable: true, factor: 0.4 },
        grain: { enable: true, factor: 0.3, animated: true },
        chromaticAberration: { enable: true, factor: 2 }, // clamped
        colorBalance: { enable: true, low: [0.1, 0, -0.2], mid: [0, 0.05, 0], high: [3, 0, 0] },
      },
    },
  };
  const { settings, ignored } = readScene(fromSketchfabOptions(on));
  assert.deepEqual(ignored, []);
  assert.equal(settings.dof, true);
  assert.deepEqual(settings.dofFocus, zUpToYUp([1, 2, 3]), 'the focus point turns Y up like the camera');
  assert.equal(settings.dofBlurNear, 0.2);
  assert.equal(settings.dofBlurFar, 0.8);
  assert.equal(settings.ssr, true);
  assert.equal(settings.ssrIntensity, 0.4);
  assert.equal(settings.grain, true);
  assert.equal(settings.grainAnimated, true);
  assert.equal(settings.chromaticAmount, 1);
  assert.deepEqual(settings.balanceShadows, [0.1, 0, -0.2]);
  assert.deepEqual(settings.balanceHighlights, [1, 0, 0]);

  const off = readScene(fromSketchfabOptions({ scene: { postProcess: { ...on.scene.postProcess, enable: false } } })).settings;
  for (const key of ['dof', 'ssr', 'grain', 'chromatic', 'colorBalance']) assert.equal(off[key], false, key);
});

test('tone mapping: Sketchfab’s methods, nearest of three’s', () => {
  const method = (m) => readScene(fromSketchfabOptions({ postProcess: { toneMapping: { enable: true, method: m } } })).settings.toneMapping;
  assert.equal(method('default'), 'neutral');
  assert.equal(method('linear'), 'linear');
  assert.equal(method('filmic'), 'cineon');
  assert.equal(method('hejl'), 'cineon');
  assert.equal(method('aces'), 'aces');
  assert.equal(method('reinhard'), 'reinhard');
  assert.equal(method('something-new'), 'neutral');
  for (const t of ['neutral', 'agx', 'aces', 'reinhard', 'cineon', 'linear', 'none']) assert.equal(readScene({ format: SCENE_FORMAT, colour: { toneMapping: t } }).settings.toneMapping, t);
});

test('shading and wireframe: Sketchfab’s types and its RRGGBBAA colour', () => {
  const shading = (type) => readScene(fromSketchfabOptions({ shading: { type } })).settings.shading;
  assert.equal(shading('lit'), 'lit');
  assert.equal(shading('shadeless'), 'shadeless');
  assert.equal(shading('matcap'), 'matcap');
  assert.equal(shading('mystery'), undefined);
  assert.deepEqual(sketchfabWireColour('FF8000FF'), { color: '#ff8000', opacity: 1 });
  assert.deepEqual(sketchfabWireColour('#00ff0080'), { color: '#00ff00', opacity: 0.502 });
  assert.deepEqual(sketchfabWireColour('336699'), { color: '#336699', opacity: 1 });
  assert.deepEqual(sketchfabWireColour([1, 0, 0, 0.5]), { color: '#ff0000', opacity: 0.5 });
  assert.equal(sketchfabWireColour('red'), null);
  const { settings, ignored } = readScene({ format: SCENE_FORMAT, shading: { type: 'matcap', matcap: 'jade', pointSize: 99, vertexColors: 'no' }, wireframe: { enabled: true, color: '#abc', opacity: 2 } });
  assert.equal(settings.shading, 'matcap');
  assert.equal(settings.matcap, 'jade');
  assert.equal(settings.pointSize, 20);
  assert.equal(settings.wireColor, '#aabbcc');
  assert.equal(settings.wireOpacity, 1);
  assert.ok(ignored.includes('shading.vertexColors'));
});

test('orientation: quarter turns are exact, and compose', () => {
  for (const axis of ['x', 'y', 'z']) {
    assert.ok(isIdentity(multiplyOrientation(quarterTurn(axis, 1), quarterTurn(axis, -1))), axis);
    assert.ok(isIdentity(multiplyOrientation(quarterTurn(axis, 2), quarterTurn(axis, 2))), axis);
    assert.ok(quarterTurn(axis, 1).every((v) => [-1, 0, 1].includes(v)), 'only whole numbers');
    assert.ok(quarterTurn(axis, 1).every((v) => !Object.is(v, -0)), 'never −0');
  }
  // +90° about Y takes +X to −Z (counter-clockwise looking down from +Y).
  const m = quarterTurn('y', 1);
  assert.deepEqual([m[0], m[1], m[2]], [0, 0, -1]);
  // "Z is up" stands +Z up: +Z goes to +Y; it is the same change of axes as zUpToYUp.
  assert.deepEqual([Z_UP[8], Z_UP[9], Z_UP[10]], [0, 1, 0]);
  assert.deepEqual([Z_UP[4], Z_UP[5], Z_UP[6]], [0, 0, -1]);
  assert.ok(isIdentity(multiplyOrientation(Z_UP, invertOrientation(Z_UP))));
  // Cleaning: scale and translation go, a mirror or nothing is refused.
  assert.deepEqual(cleanOrientation([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 6, 7, 1]), [...IDENTITY]);
  assert.equal(cleanOrientation([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]), undefined);
  assert.equal(cleanOrientation([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), undefined);
  assert.equal(cleanOrientation('turn'), undefined);
});

test('orientation: Sketchfab’s Z-up turn, Y up, and what its download already carries', () => {
  // A turn about Sketchfab's up (Z) is a turn about glTF's up (Y): same angle.
  const aboutZ = (deg) => {
    const r = (deg * Math.PI) / 180;
    return [Math.cos(r), Math.sin(r), 0, 0, -Math.sin(r), Math.cos(r), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  };
  const turned = yUpOrientation(aboutZ(30));
  close(turned[0], Math.cos(Math.PI / 6));
  close(turned[5], 1); // Y stays put
  // The turn moves directions as the light conversion does: C·M·v = R·C·v.
  const v = [0.3, -0.5, 0.8];
  const M = OWNER_ORIENTATION;
  const apply = (m, [x, y, z]) => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
  const R = yUpOrientation(M);
  zUpToYUp(apply(M, v)).forEach((c, i) => close(c, apply(R, zUpToYUp(v))[i], 1e-6));
  // The owner's download carries exactly that turn in its root node: nothing more to turn.
  const baked = bakedOrientation(OWNER_ROOT);
  R.forEach((c, i) => close(c, baked[i], 1e-6));
  assert.ok(isIdentity(pivotOrientation(R, baked)));
  // A download from a model never turned carries only the change of axes: nothing either.
  assert.ok(isIdentity(bakedOrientation(Z_UP)));
  // A file that carries nothing gets the whole turn; null is the file as it is.
  pivotOrientation(R, IDENTITY).forEach((c, i) => close(c, R[i], 1e-6));
  assert.ok(isIdentity(pivotOrientation(null, baked)));
  // A quarter turn on top of Sketchfab's, on its download: just the quarter turn.
  pivotOrientation(multiplyOrientation(quarterTurn('x', 1), R), baked).forEach((c, i) => close(c, quarterTurn('x', 1)[i], 1e-6));
});

test('readScene: the model’s orientation, the ground’s softness, depth of field’s focus', () => {
  const { settings, ignored } = readScene({
    format: SCENE_FORMAT,
    model: { orientation: quarterTurn('x', -1), scale: 2 },
    ground: { shadowSoftness: 3 },
    effects: { dof: { enabled: true, focus: null, aperture: 0.7 }, colorBalance: { shadows: [1, 2] } },
  });
  assert.deepEqual(settings.orientation, Z_UP);
  assert.equal(settings.shadowSoftness, 1);
  assert.equal(settings.dofFocus, null);
  assert.equal(settings.dofAperture, 0.7);
  assert.ok(ignored.includes('model.scale'));
  assert.ok(ignored.includes('effects.colorBalance.shadows'));
  assert.ok(readScene({ format: SCENE_FORMAT, model: { orientation: [1, 2, 3] } }).ignored.includes('model.orientation'));
});
