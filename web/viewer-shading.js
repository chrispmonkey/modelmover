// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// How the viewer shades a model, per pane, as Sketchfab's 3D settings (General) do: lit, shadeless or
// matcap; vertex colours; a wireframe over it in a colour; the size of points; and the model's
// orientation. Everything goes on copies and on a pivot around the model, never on the file's own
// materials or nodes: web/viewer.js's Slot holds one SlotShading.
//
// The matcaps are drawn here, pixel by pixel (no image files: the app serves none, and these are ours
// to give away). Pure on the module's surface: three.js comes in as an argument, so the drawing and the
// orientation maths run in Node's tests without WebGL.

import { IDENTITY, MATCAP_IDS, Z_UP, bakedOrientation, isIdentity, multiplyOrientation, pivotOrientation, quarterTurn, sameSetting } from './sketchfab-scene.js';

// ---- matcaps ---------------------------------------------------------------------------------------
//
// A matcap is a picture of a lit sphere: the shader looks up each pixel's colour by where its normal
// points. Each one here is a small lighting model evaluated for the sphere's normals, in linear light,
// stored as sRGB.

const norm = ([x, y, z]) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const KEY = norm([-0.45, 0.6, 0.66]);
const FILL = norm([0.7, -0.1, 0.7]);
const HALF = norm([KEY[0], KEY[1], KEY[2] + 1]); // Blinn's half vector, the view along +Z

/** A lit sphere: base colour, wrapped diffuse, a highlight, a rim. */
const sphere = ({ base, fill = 0.25, wrap = 0.3, spec = 0.4, shine = 40, rim = 0.2, rimColour = [1, 1, 1], sheen = null }) => (n) => {
  const diffuse = Math.max(0, (dot(n, KEY) + wrap) / (1 + wrap));
  const fillLight = Math.max(0, dot(n, FILL)) * fill;
  const highlight = Math.pow(Math.max(0, dot(n, HALF)), shine) * spec;
  const edge = Math.pow(1 - Math.max(0, n[2]), 3) * rim;
  let c = base.map((b, i) => b * (0.06 + diffuse * 0.94 + fillLight) + highlight + edge * rimColour[i]);
  if (sheen) c = mix(c, sheen, Math.pow(1 - Math.max(0, n[2]), 2) * 0.35);
  return c;
};

/** Chrome: a reflected studio, sky above a sharp horizon, a dark floor, two softboxes. */
const chrome = (n) => {
  const r = [2 * n[2] * n[0], 2 * n[2] * n[1], 2 * n[2] * n[2] - 1]; // reflect(−view, n), view along −Z
  const y = r[1];
  let c = y > 0 ? mix([0.62, 0.66, 0.72], [0.16, 0.22, 0.34], smooth(0, 0.9, y)) : mix([0.3, 0.28, 0.26], [0.03, 0.03, 0.03], smooth(0, 0.6, -y));
  c = mix(c, [0.9, 0.92, 0.95], Math.exp(-Math.pow(y / 0.03, 2)) * 0.8); // the horizon's bright line
  const box = (dir, size, power) => Math.pow(Math.max(0, dot(r, norm(dir))), size) * power;
  const lights = box([-0.6, 0.55, 0.6], 60, 6) + box([0.75, 0.25, 0.4], 30, 1.6);
  return c.map((v) => v + lights);
};

export const MATCAPS = {
  clay: { label: 'Clay', hint: 'Warm grey, soft', shade: sphere({ base: [0.6, 0.53, 0.46], spec: 0.08, shine: 12, rim: 0.12, rimColour: [0.9, 0.85, 0.8] }) },
  chrome: { label: 'Chrome', hint: 'A mirror of a studio', shade: chrome },
  wax: { label: 'Wax', hint: 'Glossy red wax', shade: sphere({ base: [0.55, 0.04, 0.03], wrap: 0.6, spec: 0.9, shine: 70, rim: 0.25, rimColour: [1, 0.4, 0.35], fill: 0.15 }) },
  jade: { label: 'Jade', hint: 'Green stone, a soft sheen', shade: sphere({ base: [0.12, 0.42, 0.28], wrap: 0.5, spec: 0.5, shine: 30, rim: 0.3, rimColour: [0.6, 0.95, 0.8], sheen: [0.4, 0.75, 0.6] }) },
};

const toSrgb8 = (c) => {
  const v = Math.min(1, Math.max(0, c));
  return Math.round((v < 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255);
};

/**
 * A matcap's pixels, RGBA sRGB, `size` × `size`, row 0 at the bottom (as a DataTexture holds them: the
 * shader's v = 0). Outside the sphere a pixel takes its rim's colour, so filtering never shows a seam.
 */
const known = (id) => (Object.hasOwn(MATCAPS, id) ? id : 'clay');

export function matcapPixels(id, size = 128) {
  const shade = MATCAPS[known(id)].shade;
  const out = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let x = ((i + 0.5) / size) * 2 - 1;
      let y = ((j + 0.5) / size) * 2 - 1;
      const d = Math.hypot(x, y);
      if (d > 0.999) {
        x = (x / d) * 0.999;
        y = (y / d) * 0.999;
      }
      const n = [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
      const c = shade(n);
      const k = (j * size + i) * 4;
      out[k] = toSrgb8(c[0]);
      out[k + 1] = toSrgb8(c[1]);
      out[k + 2] = toSrgb8(c[2]);
      out[k + 3] = 255;
    }
  }
  return out;
}

/** The matcap textures, made when first used and shared by both panes. */
export class Matcaps {
  constructor(THREE, size = 128) {
    this.T = THREE;
    this.size = size;
    this.textures = new Map();
  }

  get(id) {
    const key = known(id);
    if (this.textures.has(key)) return this.textures.get(key);
    const T = this.T;
    const texture = new T.DataTexture(matcapPixels(key, this.size), this.size, this.size, T.RGBAFormat);
    texture.colorSpace = T.SRGBColorSpace;
    texture.magFilter = T.LinearFilter;
    texture.minFilter = T.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.name = `matcap-${key}`;
    texture.needsUpdate = true;
    this.textures.set(key, texture);
    return texture;
  }

  /** A small picture of a matcap, for the panel's swatches (a canvas). */
  static swatch(id, size = 40) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const x = canvas.getContext('2d');
    const pixels = matcapPixels(id, size);
    const image = x.createImageData(size, size);
    // Canvas rows go down, the texture's up.
    for (let j = 0; j < size; j++) image.data.set(pixels.subarray((size - 1 - j) * size * 4, (size - j) * size * 4), j * size * 4);
    x.putImageData(image, 0, 0);
    return canvas;
  }

  has(texture) {
    return [...this.textures.values()].includes(texture);
  }

  dispose() {
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
  }
}

// ---- a pane's shading ----------------------------------------------------------------------------

/** The variant of a lit material a look wants: what makes it differ from the lit one. */
export function shadingKey(look, lit) {
  const type = look.shading === 'shadeless' || look.shading === 'matcap' ? look.shading : 'lit';
  const vc = Boolean(lit?.vertexColors) && look.vertexColors !== false;
  return { type, vc, key: `${type}|${type === 'matcap' ? look.matcap : ''}|${vc}`, same: type === 'lit' && vc === Boolean(lit?.vertexColors) };
}

/**
 * One pane's shading: copies of its lit materials for shadeless, matcap and vertex colours off; copies of
 * its points' materials at their size; its wireframe overlay's material; and the turn of its pivot.
 */
export class SlotShading {
  constructor(THREE, matcaps) {
    this.T = THREE;
    this.matcaps = matcaps;
    this.variants = new Map(); // lit material → Map(key → material)
    this.points = new Map(); // Points → { file, copy }
    this.wire = null;
    this.turn = null; // the pivot's turn now, 16 numbers
  }

  /** The material a mesh shows for this look, given the material Lit mode would show (`lit`). */
  material(lit, look) {
    if (!lit) return lit;
    const want = shadingKey(look, lit);
    if (want.same) return lit;
    let byKey = this.variants.get(lit);
    if (!byKey) this.variants.set(lit, (byKey = new Map()));
    if (byKey.has(want.key)) return byKey.get(want.key);
    const T = this.T;
    const common = { side: lit.side, alphaMap: lit.alphaMap ?? null, transparent: lit.transparent, opacity: lit.opacity, alphaTest: lit.alphaTest, vertexColors: want.vc, name: lit.name };
    let made;
    if (want.type === 'shadeless') made = new T.MeshBasicMaterial({ ...common, map: lit.map ?? null, color: lit.color ?? 0xffffff });
    else if (want.type === 'matcap') {
      const normal = lit.normalMap ? { normalMap: lit.normalMap, normalScale: lit.normalScale, normalMapType: lit.normalMapType } : {};
      made = new T.MeshMatcapMaterial({ ...common, ...normal, matcap: this.matcaps.get(look.matcap), flatShading: Boolean(lit.flatShading) });
    } else {
      made = lit.clone(); // the textures are shared, not copied
      made.vertexColors = want.vc;
      made.onBeforeCompile = lit.onBeforeCompile; // a material change's shader tweak (web/viewer-materials.js)
      made.customProgramCacheKey = lit.customProgramCacheKey;
    }
    made.userData.vwShading = true;
    byKey.set(want.key, made);
    return made;
  }

  /** Points at the look's size (glTF's points are a pixel: sizeAttenuation off), vertex colours as the look says. */
  applyPoints(model, look) {
    if (!model) return 0;
    let n = 0;
    model.traverse((o) => {
      if (!o.isPoints || Array.isArray(o.material)) return;
      let entry = this.points.get(o);
      if (!entry) this.points.set(o, (entry = { file: o.material, copy: null }));
      const file = entry.file;
      const size = look.pointSize ?? file.size;
      const vc = Boolean(file.vertexColors) && look.vertexColors !== false;
      if (Math.abs(size - file.size) < 1e-6 && vc === Boolean(file.vertexColors)) o.material = file;
      else {
        entry.copy ??= file.clone();
        entry.copy.size = size;
        entry.copy.vertexColors = vc;
        o.material = entry.copy;
      }
      n++;
    });
    return n;
  }

  /** The wireframe overlay's material, in the look's colour (`auto`: the theme's) and opacity. */
  wireMaterial(look, themeColour) {
    const T = this.T;
    this.wire ??= new T.MeshBasicMaterial({ wireframe: true, transparent: true, depthWrite: false, toneMapped: false });
    // Runs per frame: a colour string is parsed only when it changes.
    const wanted = look.wireColor && look.wireColor !== 'auto' ? look.wireColor : null;
    if (wanted) {
      if (wanted !== this.wireHex) this.wire.color.set(wanted);
      this.wireHex = wanted;
    } else if (themeColour) {
      this.wire.color.copy(themeColour);
      this.wireHex = null;
    }
    this.wire.opacity = look.wireOpacity ?? 0.32;
    return this.wire;
  }

  /** Drops the copies of lit materials (the file's materials changed: they are made again from the new ones). */
  clearVariants() {
    for (const byKey of this.variants.values()) for (const m of byKey.values()) m.dispose();
    this.variants.clear();
  }

  dispose() {
    this.clearVariants();
    for (const [o, entry] of this.points) {
      o.material = entry.file;
      entry.copy?.dispose();
    }
    this.points.clear();
    this.wire?.dispose();
    this.wire = null;
    this.turn = null;
  }
}

// ---- orientation ------------------------------------------------------------------------------------

/**
 * The orientation a file already carries: a Sketchfab download's root node ("Sketchfab_model", made
 * by a "Sketchfab-…" generator) holds the change to Y up and the model's orientation setting together.
 * Any other file carries none. `gltf` is GLTFLoader's result.
 */
export function fileOrientation(THREE, gltf) {
  const generator = gltf?.parser?.json?.asset?.generator ?? '';
  if (!/^sketchfab/i.test(generator)) return [...IDENTITY];
  const root = gltf.scene?.children?.find((o) => o.name === 'Sketchfab_model');
  if (!root) return [...IDENTITY];
  const m = new THREE.Matrix4().compose(new THREE.Vector3(), root.quaternion, new THREE.Vector3(1, 1, 1));
  return bakedOrientation(m.toArray());
}

/**
 * Turns `pivot` by `turn` (16 numbers) about the centre of `box` (the file's own bounds), and returns
 * the turned bounds. `precise` measures the turned model vertex by vertex (exact, slower on heavy ones).
 */
export function orientPivot(THREE, pivot, box, turn, { precise = true } = {}) {
  const centre = box.getCenter(new THREE.Vector3());
  const rotation = new THREE.Matrix4().fromArray(turn);
  pivot.matrixAutoUpdate = false;
  pivot.matrix.makeTranslation(centre.x, centre.y, centre.z).multiply(rotation).multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  pivot.matrixWorldNeedsUpdate = true;
  pivot.updateMatrixWorld(true);
  if (isIdentity(turn)) return box.clone();
  return new THREE.Box3().setFromObject(pivot, precise);
}

/** The look's orientation after a quarter turn about a world axis (from where it is now). */
export function turnedOrientation(current, baked, axis, turns) {
  const now = current == null ? baked : current;
  return multiplyOrientation(quarterTurn(axis, turns), now);
}

/** "Z is up" for this file: the file's own turn, then a model made Z up stood upright. */
export const zUpOrientation = (baked) => multiplyOrientation(Z_UP, baked);

export { pivotOrientation };

// ---- the Look panel's Model section ------------------------------------------------------------------

const SHADING_OPTIONS = [
  { value: 'lit', label: 'Lit', hint: 'Materials and light, as authored' },
  { value: 'shadeless', label: 'Shadeless', hint: 'Base colour only, no light' },
  { value: 'matcap', label: 'Matcap', hint: 'A lit sphere’s colours, by surface direction' },
];

/**
 * The Model section: shading, matcap, vertex colours, wireframe, point size, orientation. `ui` is the
 * Look panel's kit (see web/viewer-effects.js); `model` says what the target pane's file has.
 */
export function modelControls(ui, { s, model, baked, themeWire }) {
  const { h, icon, keyRange, toggle, pick, mark, put, start, cur, resetButton, same } = ui;
  const out = [pick('Shading', 'shading', SHADING_OPTIONS, () => ui.rerender())];
  if (s.shading === 'matcap') {
    out.push(
      h(
        'div',
        { class: 'vw-field' },
        h('div', { class: 'vw-field-head' }, h('span', {}, 'Matcap', mark('matcap')), h('span', { class: 'vw-field-end' }, resetButton('matcap', same(s.matcap, start.matcap), () => (put({ matcap: start.matcap }), ui.rerender())))),
        h(
          'div',
          { class: 'vw-swatches', role: 'group', 'aria-label': 'Matcap' },
          MATCAP_IDS.map((id) =>
            h('button', { type: 'button', class: 'vw-swatch', 'aria-pressed': String(s.matcap === id), 'aria-label': MATCAPS[id].label, title: `${MATCAPS[id].label}: ${MATCAPS[id].hint}`, onclick: () => (put({ matcap: id }), ui.rerender()) }, Matcaps.swatch(id), h('span', { text: MATCAPS[id].label })),
          ),
        ),
      ),
    );
  }
  out.push(toggle('Vertex colours', 'vertexColors', model.vertexColors ? 'Colours stored on the vertices' : 'This model has none', false));
  // Wireframe over the model.
  out.push(toggle('Wireframe', 'wireframe', 'Every edge, over the model (W)', true));
  if (s.wireframe) {
    const value = s.wireColor && s.wireColor !== 'auto' ? s.wireColor : themeWire;
    const colour = h('input', { type: 'color', class: 'vw-color', value, 'aria-label': 'Wireframe colour', oninput: (event) => put({ wireColor: event.target.value }) });
    out.push(
      h('label', { class: 'vw-field vw-field-row' }, h('span', {}, 'Colour', mark('wireColor')), h('span', { class: 'vw-field-end' }, resetButton('Wireframe colour', same(s.wireColor, start.wireColor), () => (put({ wireColor: start.wireColor }), ui.rerender())), colour)),
      keyRange('wireOpacity', 'Wireframe opacity', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`),
    );
  }
  if (model.points) out.push(keyRange('pointSize', 'Point size', 0.5, 20, 0.5, (v) => `${v.toFixed(1)} px`));
  // Orientation.
  const turned = s.orientation != null && !isIdentity(pivotOrientation(s.orientation, baked));
  const zUp = zUpOrientation(baked);
  const isZUp = s.orientation != null && sameSetting(s.orientation, zUp);
  const step = (axis, turns, label) =>
    h('button', { type: 'button', class: 'btn vw-turn', 'aria-label': `Turn ${turns > 0 ? '+' : '−'}90° about ${axis.toUpperCase()}`, title: `Turn the model a quarter about ${axis.toUpperCase()}`, onclick: () => (put({ orientation: turnedOrientation(cur().orientation, baked, axis, turns) }), ui.rerender()) }, label);
  out.push(
    h(
      'div',
      { class: 'vw-field' },
      h('div', { class: 'vw-field-head' }, h('span', {}, 'Orientation', mark('orientation')), h('span', { class: 'vw-field-end' }, resetButton('orientation', same(s.orientation, start.orientation), () => (put({ orientation: start.orientation }), ui.rerender())))),
      h('p', { class: 'vw-muted', text: turned ? 'Turned here; the file is unchanged.' : s.orientation != null ? 'As set, which is how the file already stands.' : 'As the file stands.' }),
      h(
        'div',
        { class: 'vw-turns', role: 'group', 'aria-label': 'Turn the model' },
        ['x', 'y', 'z'].map((axis) => h('div', { class: 'vw-turn-row' }, h('span', { class: 'vw-turn-axis', text: axis.toUpperCase() }), step(axis, -1, '−90°'), step(axis, 1, '+90°'))),
      ),
      h(
        'div',
        { class: 'vw-row-buttons' },
        h('button', { type: 'button', class: 'btn', 'aria-pressed': String(isZUp), title: 'For a model made with Z up: stand it upright', onclick: () => (put({ orientation: isZUp ? null : zUp }), ui.rerender()) }, isZUp && icon('check', 16), 'Z is up'),
        h('button', { type: 'button', class: 'btn btn-text', text: 'As the file', disabled: s.orientation == null, title: 'The model as the file stands, with no turn', onclick: () => (put({ orientation: null }), ui.rerender()) }),
      ),
    ),
  );
  return out;
}
