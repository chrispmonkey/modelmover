// The viewer's scene format and the Sketchfab converter (web/sketchfab-scene.js): a real model's
// settings become a scene@1 the viewer can read, and a bad scene is skipped field by field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIGHTS, SCENE_FORMAT, SKETCHFAB_LIKE, SceneError, fromSketchfabOptions, lightDirection, readScene, toAzimuthElevation, toHex, zUpToYUp } from '../web/sketchfab-scene.js';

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
    { name: 'Glass', bumpScale: 0.8, doubleSided: false },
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
  assert.equal(fromSketchfabOptions({ orientation: { matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } }).extras.sketchfab.orientationNotApplied, true);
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
