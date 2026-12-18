// The viewer's screen effects (web/viewer-effects.js) and shading (web/viewer-shading.js): which passes a
// look needs, the numbers the shaders work with, the matcaps, the shading copies and the orientation
// pivot. With the npm three, no WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { BALANCE_SCALE, FinishShader, GRAIN_FPS, QUALITY, balanceWeights, cocPixels, createEffectPasses, effectNeeds, grainFrame, grainRunning, setFinishUniforms } from '../web/viewer-effects.js';
import { MATCAPS, Matcaps, SlotShading, fileOrientation, matcapPixels, orientPivot, shadingKey, turnedOrientation, zUpOrientation } from '../web/viewer-shading.js';
import { IDENTITY, MATCAP_IDS, Z_UP, isIdentity, pivotOrientation, quarterTurn, readScene } from '../web/sketchfab-scene.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

// The viewer's built-in look, as far as the effects read it (web/viewer.js DEFAULTS).
const LOOK = {
  ao: false, aoIntensity: 0.5, bloom: false, bloomStrength: 0.5, sharpen: 0, vignette: false, vignetteAmount: 0.475, vignetteHardness: 0.725, smaa: true,
  saturation: 1, contrast: 0, brightness: 0,
  dof: false, dofFocus: null, dofAperture: 0.5, dofBlurNear: 0.5, dofBlurFar: 0.5, ssr: false, ssrIntensity: 1,
  grain: false, grainAmount: 0.15, grainAnimated: false, chromatic: false, chromaticAmount: 0.05,
  colorBalance: false, balanceShadows: [0, 0, 0], balanceMidtones: [0, 0, 0], balanceHighlights: [0, 0, 0],
  shading: 'lit', matcap: 'clay', vertexColors: true, wireframe: false, wireColor: 'auto', wireOpacity: 0.32, pointSize: 1, orientation: null,
};
const look = (patch = {}) => ({ ...LOOK, ...patch });

test('effects: none on, no chain (the fast path stays)', () => {
  const n = effectNeeds(look());
  assert.equal(n.any, false);
  assert.equal(n.smaa, false, 'SMAA only rides along with an effect');
  // Switched on but with nothing to do is still off.
  assert.equal(effectNeeds(look({ grain: true, grainAmount: 0 })).any, false);
  assert.equal(effectNeeds(look({ dof: true, dofBlurNear: 0, dofBlurFar: 0 })).any, false);
  assert.equal(effectNeeds(look({ colorBalance: true })).any, false, 'a balance of zeros changes nothing');
  assert.equal(effectNeeds(look({ chromatic: true, chromaticAmount: 0 })).any, false);
});

test('effects: each one asks for what it needs', () => {
  const dof = effectNeeds(look({ dof: true }));
  assert.ok(dof.any && dof.dof && dof.depth && !dof.finish);
  const ssr = effectNeeds(look({ ssr: true }));
  assert.ok(ssr.ssr && ssr.depth);
  // Grain, aberration and colour balance are folded into the finish: one fullscreen pass.
  for (const patch of [{ grain: true }, { chromatic: true }, { colorBalance: true, balanceMidtones: [0.1, 0, 0] }]) {
    const n = effectNeeds(look(patch));
    assert.ok(n.finish && !n.depth && n.any, JSON.stringify(patch));
  }
  assert.equal(effectNeeds(look({ grain: true })).grain, true);
  assert.equal(effectNeeds(look({ colorBalance: true, balanceHighlights: [0, 0, -0.2] })).balance, true);
  // In a channel view (normals, UV…) no effect draws.
  assert.equal(effectNeeds(look({ dof: true, grain: true, ssr: true }), { shaded: false }).any, false);
});

test('effects: side by side, what reads the frame’s depth through the camera is off, with a reason', () => {
  const n = effectNeeds(look({ ao: true, ssr: true, dof: true }), { sideBySide: true });
  assert.equal(n.ao, false);
  assert.equal(n.ssr, false);
  assert.equal(n.dof, true, 'depth of field works on each pane’s own depth');
  assert.match(n.reasons.ssr, /side by side/);
  assert.match(n.reasons.ao, /side by side/);
  assert.deepEqual(effectNeeds(look({ ssr: true })).reasons, {});
});

test('animated grain: the only loop, and only while it shows and motion is welcome', () => {
  const on = look({ grain: true, grainAnimated: true });
  assert.equal(grainRunning([look(), on]), true);
  assert.equal(grainRunning([look({ grain: true })]), false, 'still grain draws once');
  assert.equal(grainRunning([on], { reducedMotion: true }), false);
  assert.equal(grainRunning([on], { visible: false }), false);
  assert.equal(grainRunning([null, look({ grain: true, grainAnimated: true, grainAmount: 0 })]), false);
  // 24 new patterns a second, whatever the display's rate.
  const frames = new Set();
  for (let t = 0; t < 1000; t += 1000 / 144) frames.add(grainFrame(t));
  assert.equal(frames.size, GRAIN_FPS);
});

test('depth of field: blur by distance from the focus', () => {
  const opts = { near: 0.5, far: 1, radius: 20 };
  assert.equal(cocPixels(2, 2, opts), 0, 'sharp at the focus');
  assert.ok(cocPixels(4, 2, opts) > 0 && cocPixels(1.5, 2, opts) > 0);
  // Far blur grows toward a limit (the far amount × the largest blur); near blur quickly.
  assert.ok(cocPixels(1e6, 2, opts) <= 20 + 1e-9);
  close(cocPixels(1e9, 2, opts), 20, 1e-3);
  close(cocPixels(1, 2, opts), 10, 1e-9, 'half the focus distance: the whole near amount');
  assert.equal(cocPixels(4, 2, { ...opts, far: 0 }), 0, 'no blur behind');
  assert.equal(cocPixels(1, 2, { ...opts, near: 0 }), 0, 'no blur in front');
  // A lens as wide as the model: its far side (one radius behind the focus) is nearly fully blurred,
  // whatever the model's size or distance.
  for (const [focus, span] of [[5, 1], [500, 100], [0.05, 0.01]]) close(cocPixels(focus + span, focus, { far: 1, radius: 1, span }), focus / (focus + span));
  // Orthographic: by distance over the model's span, not over the distance.
  close(cocPixels(3, 2, { ...opts, ortho: true, span: 4 }), 5);
});

test('colour balance: every tone belongs to shadows, midtones and highlights, in sum 1', () => {
  for (const l of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1, -1, 2]) {
    const w = balanceWeights(l);
    close(w[0] + w[1] + w[2], 1);
    assert.ok(w.every((v) => v >= -1e-9 && v <= 1 + 1e-9));
  }
  assert.deepEqual(balanceWeights(0), [1, 0, 0]);
  assert.deepEqual(balanceWeights(0.5), [0, 1, 0]);
  assert.deepEqual(balanceWeights(1), [0, 0, 1]);
  assert.ok(FinishShader.fragmentShader.includes(BALANCE_SCALE.toFixed(4)));
});

test('the finish’s uniforms follow the look, with nothing made per frame', () => {
  const { FinishPass } = createEffectPasses({ THREE, Pass, FullScreenQuad });
  const pass = new FinishPass();
  const u = pass.uniforms;
  const objects = [u.texel.value, u.background.value, u.balanceLow.value, u.balanceMid.value, u.balanceHigh.value];
  const s = look({ sharpen: 0.2, grain: true, grainAmount: 0.3, chromatic: true, chromaticAmount: 0.4, colorBalance: true, balanceShadows: [0.1, -0.2, 0.3], saturation: 1.5 });
  const stage = [new THREE.Color(1, 1, 1), 1];
  setFinishUniforms(u, s, { needs: effectNeeds(s), width: 2000, height: 1000, reach: 2, stage, grainSeed: 7, grainScale: 2 });
  assert.equal(u.sharpen.value, 0.2);
  assert.equal(u.saturation.value, 1.5);
  assert.equal(u.grain.value, 0.3);
  assert.equal(u.grainSeed.value, 7);
  assert.equal(u.grainScale.value, 2);
  assert.equal(u.chromatic.value, 0.4);
  assert.deepEqual(u.balanceLow.value.toArray(), [0.1, -0.2, 0.3]);
  assert.deepEqual(u.balanceMid.value.toArray(), [0, 0, 0]);
  close(u.texel.value.x, 0.001);
  assert.equal(u.backgroundAlpha.value, 1);
  // Off: the same objects, back to nothing.
  setFinishUniforms(u, look(), { needs: effectNeeds(look()), width: 100, height: 100, stage });
  assert.equal(u.grain.value, 0);
  assert.equal(u.chromatic.value, 0);
  assert.deepEqual(u.balanceLow.value.toArray(), [0, 0, 0]);
  [u.texel.value, u.background.value, u.balanceLow.value, u.balanceMid.value, u.balanceHigh.value].forEach((o, i) => assert.equal(o, objects[i]));
  // Every uniform the shader declares is one the pass has.
  for (const name of Object.keys(FinishShader.uniforms)) assert.ok(FinishShader.fragmentShader.includes(name), name);
  pass.dispose();
});

test('the finish frames each pane: side by side, the vignette and the aberration centre on the pane, not the canvas', () => {
  const { FinishPass } = createEffectPasses({ THREE, Pass, FullScreenQuad });
  const pass = new FinishPass();
  const u = pass.uniforms;
  const s = look({ vignette: true, vignetteAmount: 1, chromatic: true, chromaticAmount: 0.5 });
  const stage = [new THREE.Color(1, 1, 1), 1];
  const rect = u.rect.value;
  // One pane, or split (both panes see the whole frame): the whole canvas.
  setFinishUniforms(u, s, { needs: effectNeeds(s), width: 1000, height: 500, stage });
  assert.deepEqual(rect.toArray(), [0, 0, 1, 1]);
  // The right half, side by side (viewport in the same units as width and height).
  setFinishUniforms(u, s, { needs: effectNeeds(s), width: 1000, height: 500, stage, viewport: [500, 0, 500, 500] });
  assert.deepEqual(rect.toArray(), [0.5, 0, 0.5, 1]);
  assert.equal(u.rect.value, rect, 'no allocation per frame');
  // The shader measures the vignette and the aberration in the pane's own coordinates.
  assert.match(FinishShader.fragmentShader, /vec2 paneUv = \( vUv - rect\.xy \) \/ rect\.zw/);
  assert.doesNotMatch(FinishShader.fragmentShader, /length\( vUv - 0\.5 \)|\( vUv - 0\.5 \) \* chromatic/);
  pass.dispose();
});

test('the passes: made with the viewer’s three, sized with the composer, and they never touch depth', () => {
  const { FinishPass, DepthTarget, DepthOfFieldPass, ReflectionsPass } = createEffectPasses({ THREE, Pass, FullScreenQuad });
  const depth = new DepthTarget();
  depth.setSize(800, 600);
  assert.equal(depth.target.width, 800);
  assert.equal(depth.target.depthTexture, depth.depthTexture);
  const dof = new DepthOfFieldPass({ taps: QUALITY.heavy.dofTaps });
  dof.setSize(800, 600);
  assert.deepEqual(dof.uniforms.resolution.value.toArray(), [800, 600]);
  assert.equal(dof.material.defines.TAPS, QUALITY.heavy.dofTaps);
  const ssr = new ReflectionsPass({ steps: QUALITY.normal.ssrSteps });
  ssr.setSize(800, 600);
  assert.equal(ssr.target.width, 400, 'reflections are traced at half resolution');
  assert.equal(ssr.trace.defines.STEPS, QUALITY.normal.ssrSteps);
  for (const m of [new FinishPass().material, depth.copy, dof.material, ssr.trace, ssr.composite]) {
    assert.equal(m.depthTest, false, m.name);
    assert.equal(m.depthWrite, false, m.name);
  }
  assert.ok(QUALITY.heavy.dofTaps < QUALITY.normal.dofTaps && QUALITY.heavy.ssrSteps < QUALITY.normal.ssrSteps);
  for (const p of [dof, ssr, depth]) p.dispose();
});

// ---- shading ---------------------------------------------------------------------------------------

test('matcaps: four, drawn here, lit from the upper left, no seam at the rim', () => {
  assert.deepEqual(Object.keys(MATCAPS), MATCAP_IDS);
  const size = 64;
  for (const id of MATCAP_IDS) {
    const px = matcapPixels(id, size);
    assert.equal(px.length, size * size * 4);
    const at = (i, j) => {
      const k = (j * size + i) * 4;
      return (px[k] + px[k + 1] + px[k + 2]) / 3;
    };
    for (let k = 3; k < px.length; k += 4) assert.equal(px[k], 255);
    // Row 0 is the bottom (a DataTexture's v = 0): the upper left is brighter than the lower right.
    assert.ok(at(20, 44) > at(44, 20), `${id}: lit from the upper left`);
    // Past the rim a pixel repeats the rim, so the two corners at one side match their edge.
    assert.ok(Math.abs(at(0, 0) - at(5, 5)) < 60, `${id}: no hard seam`);
  }
  // Different materials look different.
  const mean = (id) => [0, 1, 2].map((c) => matcapPixels(id, 16).filter((_, i) => i % 4 === c).reduce((a, b) => a + b, 0));
  assert.ok(mean('wax')[0] > mean('wax')[1] * 1.5, 'red wax is red');
  assert.ok(mean('jade')[1] > mean('jade')[0], 'jade is green');
});

test('matcap textures: sRGB, mipmapped, made once and shared', () => {
  const matcaps = new Matcaps(THREE, 32);
  const t = matcaps.get('chrome');
  assert.equal(t.colorSpace, THREE.SRGBColorSpace);
  assert.equal(t.generateMipmaps, true);
  assert.equal(matcaps.get('chrome'), t);
  assert.equal(matcaps.get('nope'), matcaps.get('clay'), 'an unknown matcap is clay');
  // Names an object inherits are not matcaps either (a hand-edited look can't break the drawing).
  for (const name of ['constructor', 'toString', '__proto__']) {
    assert.equal(matcaps.get(name), matcaps.get('clay'), name);
    assert.deepEqual(matcapPixels(name, 4), matcapPixels('clay', 4), name);
  }
  assert.ok(matcaps.has(t));
  matcaps.dispose();
  assert.equal(matcaps.textures.size, 0);
});

test('shading: copies for shadeless, matcap and vertex colours off; the lit material itself otherwise', () => {
  const shading = new SlotShading(THREE, new Matcaps(THREE, 16));
  const map = new THREE.Texture();
  const normalMap = new THREE.Texture();
  const lit = new THREE.MeshStandardMaterial({ name: 'Body', map, normalMap, color: 0xff0000, side: THREE.DoubleSide, vertexColors: true });
  assert.equal(shading.material(lit, look()), lit, 'Lit with vertex colours as the file: the material itself');
  const flat = shading.material(lit, look({ shading: 'shadeless' }));
  assert.ok(flat.isMeshBasicMaterial);
  assert.equal(flat.map, map, 'the base colour texture is shared, not copied');
  assert.equal(flat.color.getHex(), 0xff0000);
  assert.equal(flat.side, THREE.DoubleSide);
  assert.equal(flat.vertexColors, true);
  assert.equal(shading.material(lit, look({ shading: 'shadeless' })), flat, 'made once');
  const cap = shading.material(lit, look({ shading: 'matcap', matcap: 'jade' }));
  assert.ok(cap.isMeshMatcapMaterial);
  assert.equal(cap.normalMap, normalMap);
  assert.equal(cap.matcap.name, 'matcap-jade');
  assert.notEqual(shading.material(lit, look({ shading: 'matcap', matcap: 'wax' })), cap);
  const noVc = shading.material(lit, look({ vertexColors: false }));
  assert.ok(noVc.isMeshStandardMaterial && noVc !== lit);
  assert.equal(noVc.vertexColors, false);
  assert.equal(lit.vertexColors, true, 'the file’s material is untouched');
  // Without vertex colours in the file, switching them off changes nothing.
  const plain = new THREE.MeshStandardMaterial();
  assert.equal(shading.material(plain, look({ vertexColors: false })), plain);
  assert.equal(shadingKey(look({ shading: 'weird' }), plain).type, 'lit');
  shading.clearVariants();
  assert.equal(shading.variants.size, 0);
});

test('shading: points at the look’s size on a copy; the wireframe in its colour', () => {
  const shading = new SlotShading(THREE, new Matcaps(THREE, 16));
  const file = new THREE.PointsMaterial({ size: 1, sizeAttenuation: false });
  const points = new THREE.Points(new THREE.BufferGeometry(), file);
  const model = new THREE.Group().add(points);
  assert.equal(shading.applyPoints(model, look({ pointSize: 1 })), 1);
  assert.equal(points.material, file, 'the file’s size: the file’s material');
  shading.applyPoints(model, look({ pointSize: 2 }));
  assert.notEqual(points.material, file);
  assert.equal(points.material.size, 2);
  assert.equal(file.size, 1);
  const copy = points.material;
  shading.applyPoints(model, look({ pointSize: 4 }));
  assert.equal(points.material, copy, 'the same copy, resized');
  shading.applyPoints(model, look({ pointSize: 1 }));
  assert.equal(points.material, file);

  const theme = new THREE.Color(0.1, 0.2, 0.3);
  const wire = shading.wireMaterial(look(), theme);
  assert.ok(wire.wireframe && wire.transparent && !wire.depthWrite);
  assert.ok(wire.color.equals(theme), 'auto: the theme’s colour');
  assert.equal(wire.opacity, 0.32);
  assert.equal(shading.wireMaterial(look({ wireColor: '#ff0000', wireOpacity: 1 }), theme), wire, 'one material, changed in place');
  assert.equal(wire.color.getHexString(THREE.SRGBColorSpace), 'ff0000');
  assert.equal(wire.opacity, 1);
  shading.dispose();
  assert.equal(points.material, file, 'freed: back to the file’s');
});

test('orientation: a Sketchfab download carries its turn; other files none', () => {
  const root = new THREE.Object3D();
  root.name = 'Sketchfab_model';
  root.quaternion.setFromRotationMatrix(new THREE.Matrix4().fromArray(Z_UP).multiply(new THREE.Matrix4().fromArray(quarterTurn('y', 1))));
  const scene = new THREE.Group().add(root);
  const sketchfab = { scene, parser: { json: { asset: { generator: 'Sketchfab-15.38.0' } } } };
  const baked = fileOrientation(THREE, sketchfab);
  // root = C·M with M a Z-up turn; here M was built Y up as R·C… so the baked turn is C·R·C⁻¹… check it lines up:
  // the pivot for the look's own value of that turn is nothing.
  assert.ok(isIdentity(pivotOrientation(baked, baked)));
  assert.equal(isIdentity(baked), false);
  assert.ok(isIdentity(fileOrientation(THREE, { ...sketchfab, parser: { json: { asset: { generator: 'Blender' } } } })), 'only Sketchfab’s downloads');
  assert.ok(isIdentity(fileOrientation(THREE, { scene: new THREE.Group(), parser: { json: { asset: { generator: 'Sketchfab' } } } })), 'no root node: none');
});

test('orientation: the pivot turns about the model’s centre, and the bounds follow', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 6));
  mesh.position.set(10, 0, 0);
  const pivot = new THREE.Group().add(mesh);
  pivot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(pivot, true);
  const turned = orientPivot(THREE, pivot, box, quarterTurn('x', 1));
  const size = turned.getSize(new THREE.Vector3());
  close(size.x, 2);
  close(size.y, 6, 1e-5);
  close(size.z, 4, 1e-5);
  const centre = turned.getCenter(new THREE.Vector3());
  close(centre.x, 10);
  close(centre.y, 0, 1e-5);
  assert.equal(mesh.position.x, 10, 'the file’s node is untouched');
  // Back to the file.
  const back = orientPivot(THREE, pivot, box, [...IDENTITY]);
  assert.ok(back.equals(box));
});

test('orientation steps: from where it is, Z-up for this file, back to the file', () => {
  const baked = [...IDENTITY];
  const once = turnedOrientation(null, baked, 'y', 1);
  assert.deepEqual(once, quarterTurn('y', 1));
  const twice = turnedOrientation(once, baked, 'y', 1);
  assert.deepEqual(twice, quarterTurn('y', 2));
  assert.ok(isIdentity(turnedOrientation(twice, baked, 'y', 2)));
  assert.deepEqual(zUpOrientation(baked), [...Z_UP]);
  // On a Sketchfab download, a step goes on top of what the file carries: the pivot is just the step.
  const sketchfabBaked = quarterTurn('z', 1);
  const step = turnedOrientation(null, sketchfabBaked, 'x', 1);
  pivotOrientation(step, sketchfabBaked).forEach((v, i) => close(v, quarterTurn('x', 1)[i], 1e-9));
  // A scene can carry the result.
  assert.deepEqual(readScene({ format: 'modelmover/scene@1', model: { orientation: step } }).settings.orientation, step);
});
