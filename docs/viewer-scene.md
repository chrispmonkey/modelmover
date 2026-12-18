# The viewer's scene format: `modelmover/scene@1`

A model can carry its own starting look for the 3D viewer: light, effects, colour, camera, background
and a few material changes. This page describes the JSON for that look. The code that reads it is
`readScene()` in `web/sketchfab-scene.js`, and the same file holds `fromSketchfabOptions()`, which turns
a Sketchfab model's viewer settings into one.

## Giving the viewer a scene

```js
import { openViewer, applyModelScene } from '/viewer.js';

// When opening: the scene is that model's starting look.
await openViewer({ title, sources, scene, modelKey });

// Later, in the open viewer (null takes it away again):
applyModelScene(scene);                  // the whole viewer: both panes when comparing
applyModelScene(scene, { side: 'a' });   // one pane only ('a' left, 'b' right)

// A source can also point at its own settings, fetched beside the model, for its pane only:
{ id: 'sketchfab', label: 'Sketchfab original', url: '/api/view/sketchfab/<uid>',
  scene: '/api/view/sketchfab/<uid>/scene' }   // answers { options } or { options: null, reason }
```

`applyModelScene` never throws. It returns `{ ok: true, ignored: [...] }`, where `ignored` lists the
fields it skipped (as paths such as `effects.ao.intensity`), or `{ ok: false, error }`. A scene that
can't be used at all (not an object, another `format`, or anything that fails while applying it) leaves
the normal look and a small note in the viewer: "Couldn't apply this model's saved scene; showing the
default look."

### Which look wins

For the viewer as a whole, from weakest to strongest:

1. The built-in defaults.
2. Your default look ("Save as my default").
3. The model's scene (`scene` / `applyModelScene(scene)`).
4. What you changed by hand for this model. It is saved per model, as the difference from 1–3, under
   `modelKey` (by default worked out from the first source's address: `lepoly:<asset>`,
   `sketchfab:<uid>`, or the address itself).

A pane's own scene (a `source.scene`, or `applyModelScene(scene, { side })`) goes over all of that for
that pane only. The pane shows a label ("Sketchfab settings") with a button to switch it back to the
normal look, so a comparison stays fair. The two panes share the camera's position, but each draws with
its own field of view, so a pane showing Sketchfab's 45° looks as it does on Sketchfab.

A pane with its own scene is drawn in three layers, worked out by `paneLook(base, scene, overrides)` in
`web/sketchfab-scene.js`:

1. **base**: the viewer's look, as above;
2. **scene**: the pane's scene's settings;
3. **overrides**: what you changed by hand while the Look panel was editing that pane.

### The Look panel edits one target

The Look panel always shows the look of exactly one pane, and every control shows what that pane draws.
When comparing two files and either has its own settings, a "Settings for" control at the top of the
panel picks the side ("Left · Sketchfab settings", "Right · Default look"); clicking a pane, or its
label, picks it too, and the picked pane's caption is outlined. In single view the one pane is the
target.

- On a pane drawing its own settings, values that come from them carry a small dot ("From Sketchfab",
  as a tooltip and as words for screen readers). A change goes into that pane's overrides
  (`withOverride`): setting a field back to the scene's value drops the override again. Overrides are
  saved per file under `sf2lp.viewer.panes` (key: the `source.scene` address), apart from the model's
  look, so they never change the other pane or your default look. "Reset to Sketchfab settings" clears
  them. A switch in the panel (and the button on the pane's label) turns the pane's settings on or off;
  the render and the panel change together, and switching back brings back the settings and your
  overrides.
- On a pane drawing the default look, the panel edits the model's look as before (`sf2lp.viewer.models`).
- "Save as my default" with a Sketchfab pane as target saves the look that pane draws (its settings with
  your changes) as the starting look for other models; this model's own look is kept as it was.
- "Sketchfab-like" is a toggle (`aria-pressed`, a tick and "· On" when on). It is on when the target's
  look holds every value of the preset (`presetIsOn`), so changing any of those values turns it off by
  itself. Switching it off puts back the target's look from before it was switched on (or, with none
  remembered, its starting look: the model's look, or the Sketchfab settings without overrides).

For `source.scene`: the URL is fetched alongside the model and never holds it up; after 8 seconds it is
given up. `{ options: null }` with no reason, with `none: true`, or with a reason that says the model
has no settings is silent. Any other failure (network, bad JSON, a reason, a converter error) keeps the
normal look and shows "Couldn't load this model's Sketchfab settings; showing the default look." on that
pane, with the reason if there is one.

## Reading rules

- `format` must be exactly `"modelmover/scene@1"`. Anything else is refused as a whole.
- Every other field is optional. Unknown fields are skipped (and listed in `ignored`). A field of the
  wrong type is skipped. A number out of range is clamped into it.
- Colours are `"#rrggbb"` or `"#rgb"` strings, sRGB.
- Positions are in the model's own space as loaded from its glTF: metres, **Y up**, +Z toward the
  front.
- `extras` and `source` are free-form and never read by the viewer. Put anything else there.

## Fields

### `camera`

| Field | Type | Unit, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `fov` | number | degrees, 10–90 | 35 | Vertical field of view. |
| `position` | `[x, y, z]` | metres | framed | Where the camera stands. Needs `target`. |
| `target` | `[x, y, z]` | metres | model centre | What it looks at. Needs `position`. |

The camera is used for the first view only, and only when it makes sense for the file. The target
must be within 3 bounding radii of the model's centre, and the distance must be between 0.05 and 60
radii. Otherwise the viewer frames the model as usual.

### `background`

| Field | Type | Values | Default |
| --- | --- | --- | --- |
| `type` | string | `neutral`, `gradient`, `environment`, `color`, `transparent` | `neutral` |
| `color` | colour | used when `type` is `color` | `#7a7570` |

### `ground`

| Field | Type | Range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `shadow` | boolean | | `true` | The soft contact shadow under the model. |
| `shadowOpacity` | number | 0–1 | 0.55 | How dark it is. |
| `shadowSoftness` | number | 0–1 | 0.5 | How soft its edge is: 0 crisp, 1 very soft (the blur's reach × 4^(2s − 1)). |

### `environment`

| Field | Type | Unit, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `preset` | string | see below | `room` | Which light surrounds the model. |
| `rotation` | number | degrees, any (taken modulo 360) | 0 | Turns the environment about the vertical axis. |
| `intensity` | number | 0–4 | 1 | Strength of the environment's light (three's `scene.environmentIntensity`). |
| `blur` | number | 0–1 | 0.35 | Blur of the environment when it is the background. |

Presets: `room`, `studio`, `contrast`, `outdoor`, `overcast` and `sunset` are built in, with no files.
`hdri-studio`, `hdri-overcast` and `hdri-interior` are photographed HDRIs in `web/env/` (CC0, Poly
Haven), loaded when used.

### `lights`

Up to three directional lights, in order key, fill, rim. They don't cast shadows. Lights the array
leaves out are switched off, so a scene's lighting is exactly what it lists.

| Field | Type | Unit, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `enabled` | boolean | | `true` | |
| `color` | colour | | key `#c7ccff`, fill `#ffe0b5`, rim `#6bbdff` | |
| `intensity` | number | 0–20, three.js units | 2.4, 2.2, 0.6 | Illuminance, as three.js's `DirectionalLight.intensity`. A white surface facing a light of π looks as bright as one lit by an environment of intensity 1. |
| `azimuth` | number | degrees, −180–180 | −40, 60, 180 | Where the light comes from, around the model: 0 front (+Z), 90 right (+X), ±180 behind. |
| `elevation` | number | degrees, −90–90 | 45, 15, 35 | Height: 90 straight above, negative from below. |

### `effects`

| Field | Type | Unit, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `ao.enabled` | boolean | | `false` | Ambient occlusion (three's GTAO). |
| `ao.intensity` | number | 0–1 | 0.5 | How dark the occlusion gets. |
| `ao.radius` | number | 0.01–1, share of the model's bounding radius | 0.2 | How far it reaches. Relative, so it reads the same on a ring and on a house. |
| `bloom.enabled` | boolean | | `false` | Glow around bright parts (three's UnrealBloomPass). |
| `bloom.strength` | number | 0–3 | 0.5 | |
| `bloom.radius` | number | 0–1 | 0.4 | Spread. |
| `bloom.threshold` | number | 0–4, linear light | 0.9 | Brightness from which parts glow. |
| `sharpen` | number | 0–1 | 0 | Unsharp mask after tone mapping. |
| `vignette.enabled` | boolean | | `false` | Darker corners. |
| `vignette.amount` | number | 0–1 | 0.475 | |
| `vignette.hardness` | number | 0–1 | 0.725 | Higher is a tighter edge. |
| `antialias` | boolean | | `true` | SMAA edge smoothing while effects are on. With every effect off, the graphics card smooths edges (MSAA). |
| `dof.enabled` | boolean | | `false` | Depth of field: sharp at the focus, blurred in front and behind. |
| `dof.focus` | `[x, y, z]` or `null` | metres, the model's space | `null` | The point in focus. `null`: what the camera turns around, following it. The panel's "Click to focus" sets it. |
| `dof.aperture` | number | 0–1 | 0.5 | The largest blur, as a share of 3 % of the image's height. |
| `dof.near`, `dof.far` | number | 0–1 | 0.5, 0.5 | Blur in front of the focus, and behind it. |
| `ssr.enabled` | boolean | | `false` | Screen-space reflections: what is on screen, mirrored in the surfaces facing it. |
| `ssr.intensity` | number | 0–1 | 1 | |
| `grain.enabled` | boolean | | `false` | Film grain. |
| `grain.amount` | number | 0–1 | 0.15 | |
| `grain.animated` | boolean | | `false` | A new grain 24 times a second. The only effect that keeps the viewer drawing; it holds still while the tab is hidden or when the system asks for reduced motion. |
| `chromaticAberration.enabled` | boolean | | `false` | Colour fringes toward the edges. |
| `chromaticAberration.amount` | number | 0–1 | 0.05 | 1 shifts red and blue by 5 % of the image at the corners. |
| `colorBalance.enabled` | boolean | | `false` | Colour balance by tone, as Sketchfab's low/mid/high. |
| `colorBalance.shadows`, `.midtones`, `.highlights` | `[r, g, b]` | −1–1 each | `[0, 0, 0]` | Shifts toward red (cyan), green (magenta), blue (yellow), weighted by the pixel's tone; ±1 is ±0.3 in display values. |

Ambient occlusion and reflections aren't drawn when two files are compared side by side (the panel
says so); both are drawn in the split comparison. Depth of field and reflections read the scene's
depth: the views then draw into a target with a depth texture of their own. Grain, chromatic
aberration and colour balance are folded into the one finishing pass. Every pass is made only while
some pane needs it, and freed when none does; with nothing on, the scene draws straight to the screen.
On heavy models (over 3 million triangles) ambient occlusion runs at half resolution, and depth of
field and reflections take fewer samples (24 taps, 16 steps; else 48 and 32). Reflections are always
traced at half resolution.

### `colour` (also read as `color`)

| Field | Type | Unit, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `toneMapping` | string | `neutral`, `agx`, `aces`, `reinhard`, `cineon`, `linear`, `none` | `neutral` | Khronos PBR Neutral, AgX, ACES Filmic, Reinhard, Cineon (Hejl and Burgess-Dawson's filmic curve), linear (exposure, then clipped), or none (no exposure either). |
| `exposure` | number | EV, −3–3 | 0 | Before tone mapping. |
| `saturation` | number | 0–2 (1 unchanged) | 1 | After tone mapping. |
| `contrast` | number | −1–1 (0 unchanged) | 0 | After tone mapping, around mid-grey. |
| `brightness` | number | −0.5–0.5 (0 unchanged) | 0 | After tone mapping, added. |

Order: exposure, then tone mapping and sRGB (once, in three's OutputPass), then sharpen and
chromatic aberration, then brightness, contrast, saturation and colour balance, then the background
goes in under the model, then the vignette, then grain.
The stage colour is therefore never shifted by tone mapping or grading.

### `shading`

| Field | Type | Values, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `type` | string | `lit`, `shadeless`, `matcap` | `lit` | Materials and light; base colour only; or a matcap (a lit sphere's colours, by surface direction). |
| `matcap` | string | `clay`, `chrome`, `wax`, `jade` | `clay` | Which matcap. They are drawn by the viewer itself (web/viewer-shading.js), not image files. |
| `vertexColors` | boolean | | `true` | Whether colours stored on the vertices show (when the file has them). |
| `pointSize` | number | pixels, 0.5–20 | 1 | Size of a point cloud's points. |

### `wireframe`

| Field | Type | Range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `enabled` | boolean | | `false` | Every edge, drawn over the model (the W key and the toolbar button switch it). |
| `color` | colour | | the theme's line colour | |
| `opacity` | number | 0–1 | 0.32 | |

### `model`

| Field | Type | Meaning |
| --- | --- | --- |
| `orientation` | 16 numbers (a column-major rotation) or absent | The model's turn, Y up, as Sketchfab's orientation setting means it: absolute, from the model as authored. Scale, translation and mirroring are dropped. |

The turn goes on a pivot around the model, about its centre; the file's nodes stay as they are. A
Sketchfab download already carries its model's orientation in its root node (`Sketchfab_model`, which
holds the change to Y up times the orientation): the viewer reads that, and turns the model only by the
difference, so a download from Sketchfab with its own settings isn't turned twice. The Look panel's
Model section turns it in quarter turns about X, Y and Z, has "Z is up" for models made Z up, and
"As the file" to drop the turn.

Shading, vertex colours, point size and the wireframe go on copies of the materials, never on the
file's own; the Materials tab's edits show through them.

### `materials`

Changes to materials by name, applied when the model is shown. The file's materials are never changed:
each changed material is a copy for that pane, made physical (`MeshPhysicalMaterial`) only when a
physical-only layer is switched on. Every field is optional; a field out of range is clamped, one of the
wrong type is skipped and listed in `ignored`. Colours are `#rrggbb` (sRGB).

| Field | Type | Range | Meaning |
| --- | --- | --- | --- |
| `name` | string | required | The glTF material's name. Every material with that name is changed. |
| `color` | colour | | Base colour factor (multiplies the base colour texture). |
| `metalness`, `roughness` | number | 0–1 | Factors (multiply their textures). |
| `normalScale` | number | −10–10 | Absolute normal map strength, keeping the file's signs. |
| `bumpScale` | number | −10–10 | Bump map strength; with no bump map in the file, applied to the normal map (as before). |
| `aoIntensity` | number | 0–1 | Occlusion map strength. |
| `occludeSpecular` | boolean | | `false`: the occlusion map darkens diffuse light only (Sketchfab's default). |
| `emissive` | colour | | Emission colour (multiplies the emissive texture). |
| `emissiveIntensity` | number | 0–100 | Absolute emission strength. |
| `alphaMode` | `opaque`/`blend`/`mask`/`additive` | | How opacity draws. |
| `opacity` | number | 0–1 | For `blend` and `additive`. |
| `alphaCutoff` | number | 0–1 | For `mask`. |
| `transmission`, `ior`, `thickness`, `attenuationColor`, `attenuationDistance` | number/colour | 0–1, 1–2.333, 0–10⁴, colour, 0–10⁶ (0 = none) | Refraction (physical). |
| `clearcoat`, `clearcoatRoughness`, `clearcoatNormalScale` | number | 0–1, 0–1, −10–10 | Clear coat (physical). |
| `sheen`, `sheenColor`, `sheenRoughness` | number/colour | 0–1 | Sheen (physical). |
| `anisotropy`, `anisotropyRotation` | number | 0–1, ±360° | Anisotropy (physical). |
| `specularIntensity`, `specularColor` | number/colour | 0–1 | Specular (physical; 1 is glTF's 4 % F0). |
| `iridescence`, `iridescenceIOR` | number | 0–1, 1–2.333 | Iridescence (physical). |
| `doubleSided`, `flatShading`, `unlit` | boolean | | Both faces; facets; no lighting (an unlit stand-in with colour and texture). |
| `enabled` | `{ channel: boolean }` | | Switches a whole channel off (or a physical one on). Channels: `base`, `metalness`, `roughness`, `normal`, `bump`, `ao`, `emission`, `opacity`, `transmission`, `clearcoat`, `sheen`, `anisotropy`, `specular`, `iridescence`. |
| `matcap`, `textured` | boolean, channel ids | | Notes only, from Sketchfab: it draws the material with a matcap; it uses its own textures on these channels. Nothing is applied. |

### Viewer material edits (not in the scene file)

The Materials tab lists every material (mesh count; pointing at one highlights its meshes) and, per
material, a row for each channel: on/off, texture thumbnail (click for a large preview with an alpha
checkerboard and an R/G/B/A split), size, colour space, UV set, wrap/filter, and the factors above.
An image can be picked for any texture slot (PNG, JPEG, WebP, AVIF; over 4096 px it is scaled down;
sRGB for base colour, emission and sheen colour, linear otherwise). Code: `web/viewer-materials.js`.

Edits are viewer-only. They stack over the file in this order: imported scene materials, the model's
edits, the pane's Sketchfab materials (when that pane shows Sketchfab settings), then that pane's own
edits. Like the Look panel, they go to the targeted pane when comparing, with the same "From Sketchfab"
marker. They are kept in `localStorage` (`sf2lp.viewer.materials`, by model key or pane file key,
200 entries at most); picked images in IndexedDB (`sf2lp.viewer.images`, keyed
`layer|material|slot`), up to 50 MB in all, oldest dropped first with a message. "Reset this material"
and "Reset all materials" remove the edits and their images.

### `source`, `extras`

Free-form. `fromSketchfabOptions` writes `source: { kind: 'sketchfab', uid }` and keeps what it could
not map under `extras.sketchfab`.

## Example

```json
{
  "format": "modelmover/scene@1",
  "camera": { "fov": 45 },
  "background": { "type": "color", "color": "#ffffff" },
  "environment": { "preset": "hdri-studio", "rotation": 0, "intensity": 1, "blur": 0.1 },
  "lights": [
    { "color": "#c7ccff", "intensity": 3.0159, "azimuth": -39.81, "elevation": 38.44 },
    { "color": "#ffe0b5", "intensity": 3.1416, "azimuth": 63.43, "elevation": 12.6 },
    { "color": "#6bbdff", "intensity": 0.377, "azimuth": 173.66, "elevation": 23.83 }
  ],
  "effects": { "ao": { "enabled": true, "intensity": 0.5 }, "sharpen": 0.2, "antialias": true },
  "colour": { "toneMapping": "neutral", "exposure": 0, "saturation": 1.5 },
  "materials": [{ "name": "Body", "bumpScale": 0.35, "doubleSided": true }]
}
```

## From Sketchfab: `fromSketchfabOptions(options)`

`options` is the JSON from `sketchfab.com/i/models/<uid>/options`. Sketchfab keeps the
post-processing in `options.scene.postProcess`; a top-level `options.postProcess` is read too. The
mapping, and what it assumes:

| Sketchfab | scene@1 | Notes |
| --- | --- | --- |
| `postProcess.enable: false` | all effects off | |
| `postProcess.taa` (or `fxaa`) | `effects.antialias` | TAA becomes SMAA. See "Why SMAA" below. |
| `postProcess.ssao.intensity` | `effects.ao.intensity` | `radius` is in Sketchfab's scene units, which don't carry over to the downloaded file's size. It is kept in `extras.sketchfab.aoRadius`, and the viewer's relative radius is used. `bias` has no counterpart. |
| `postProcess.sharpen.factor` | `effects.sharpen` | 0 when disabled. |
| `postProcess.bloom` `factor`/`radius`/`threshold` | `effects.bloom` `strength`/`radius`/`threshold` | |
| `postProcess.vignette` `amount`/`hardness` | `effects.vignette` | |
| `postProcess.toneMapping.method` | `colour.toneMapping` | `default` → `neutral` (Sketchfab's default is near linear below the highlights), `linear` → `linear`, `filmic` and `hejl` → `cineon` (both are Hejl and Burgess-Dawson's curve), `aces` → `aces`, `reinhard` → `reinhard`. |
| `…toneMapping.exposure` | `colour.exposure` | A multiplier → EV, log₂. |
| `…toneMapping.saturation`/`contrast`/`brightness` | `colour.*` | Same convention: saturation a multiplier, the other two offsets around 0. |
| `postProcess.dof` `enable`/`blurNear`/`blurFar`/`focusPoint` | `effects.dof` `enabled`/`near`/`far`/`focus` | The focus point turned Y up. Sketchfab has no aperture of its own: the viewer's default stands. |
| `postProcess.ssr` `enable`/`factor` | `effects.ssr` `enabled`/`intensity` | |
| `postProcess.grain` `enable`/`factor`/`animated` | `effects.grain` `enabled`/`amount`/`animated` | |
| `postProcess.chromaticAberration` `enable`/`factor` | `effects.chromaticAberration` `enabled`/`amount` | |
| `postProcess.colorBalance` `enable`/`low`/`mid`/`high` | `effects.colorBalance` `enabled`/`shadows`/`midtones`/`highlights` | |
| `shading.type` | `shading.type` | `lit`, `shadeless`, `matcap`. Sketchfab's matcap image can't be fetched: `clay` stands in. |
| `shading.vertexColor.enable` | `shading.vertexColors` | |
| `shading.pointSize` | `shading.pointSize` | |
| `wireframe` `enable`/`color` | `wireframe` `enabled`/`color`/`opacity` | Its colour is `'RRGGBBAA'`: the last byte is the opacity. |
| `environment.exposure` | `environment.intensity` | `enable: false` → intensity 0. |
| `environment.rotation` | `environment.rotation` | Read as radians when within ±2π (Sketchfab's own unit), else degrees. |
| `environment.blur` | `environment.blur` | |
| `environment.uid` | `environment.preset: hdri-studio` | Sketchfab's HDRI can't be matched; the studio HDRI stands in. The uid is kept in extras. |
| `environment.lightIntensity` | not applied | The strength of the sun light Sketchfab derives from its HDRI, which has no counterpart. Kept in extras. |
| `ground.enable` (else `environment.shadowEnable`) | `ground.shadow` | Sketchfab's ground (baked shadow or shadow catcher) is the viewer's ground shadow. Its `opacity` isn't carried over. |
| `lighting.enable: false` | every light off | Sketchfab then lights the model with the environment alone. |
| `lighting.lights[]` (type `DIRECTION`) | `lights[]`, at most 3 | Point, spot and hemisphere lights are skipped (`extras.sketchfab.skippedLights`). |
| light `color` `[r, g, b]` | `color` | Taken as sRGB 0–1. |
| light `intensity` | `intensity × π` | three.js lights are physically based (diffuse ÷ π); Sketchfab's light a white surface fully at 1. |
| light `matrix` | `azimuth`, `elevation` | See below. |
| `background.enable: 'color'` + `color` | `background: { type: 'color', color }` | `'environment'` → `environment`; `'transparent'` → `transparent`; images are not carried over. |
| `camera.fov`/`position`/`target` | `camera` | fov taken as vertical. Points turned Y up. |
| `materials{}` by `name`, each enabled channel | `materials[]` (`fromSketchfabMaterial`) | Disabled channels map to nothing. Colours are `[r, g, b]` linear × `factor`; a textured channel's factor becomes a grey (texture × factor). Sketchfab's texture uids can't be fetched: the file's textures are kept, the channel is listed in `textured`, and the panel says so when the file lacks that texture. |
| `AlbedoPBR` (else `DiffuseColor`) | `color` | |
| `MetalnessPBR`, `RoughnessPBR` / `GlossinessPBR` | `metalness`, `roughness` | Glossiness turned round (1 − g); a glossiness texture isn't inverted. |
| `SpecularF0` | `specularIntensity` | Assumed F0 = 0.08 × factor, so `2 × factor` of glTF's 4 %, clamped. |
| `NormalMap`, `BumpMap` | `normalScale`, `bumpScale` | |
| `AOPBR` `factor`, `occludeSpecular` | `aoIntensity`, `occludeSpecular` | |
| `EmitColor` | `emissive`, `emissiveIntensity` | Factor absolute; colour (or white when textured). |
| `Opacity` `type` | `alphaMode`, `opacity` / `alphaCutoff` | `alphaBlending` → `blend` (only when factor < 1 or textured), `additive`, `alphaMask` → `mask`; `refraction` → `transmission: 1 − factor`, `ior` from `refractionIOR`. |
| `ClearCoat`, `ClearCoatRoughness`, `ClearCoatNormalMap` | `clearcoat`, `clearcoatRoughness`, `clearcoatNormalScale` | A coat roughness with the coat off draws nothing. |
| `Sheen`, `SheenRoughness` | `sheen`, `sheenColor`, `sheenRoughness` | |
| `Anisotropy` `factor`, `direction` | `anisotropy`, `anisotropyRotation` | |
| `Matcap` | `matcap: true` | Note only; the viewer keeps PBR lighting. |
| `shadeless` | `unlit` | |
| `cullFace: 'DISABLE'` / `'BACK'` | `doubleSided: true` / `false` | |
| `orientation.matrix` | `model.orientation` | Sketchfab's Z-up rotation M, turned Y up as C·M·C⁻¹ (C the change of axes below; the translation dropped), the same way as the lights and camera. A matrix that isn't a rotation is skipped (`extras.sketchfab.orientationUnreadable`). See `model` above for how it meets the download's own root node. |

### Directions: Sketchfab's Z up, three's Y up

Sketchfab's world is Z up. glTF and three.js are Y up, with +Z toward the front. Sketchfab's glTF
downloads carry a root node turned −90° about X, so a point `(x, y, z)` in Sketchfab's world is
`(x, z, −y)` in the downloaded model's space. Sketchfab's −Y (toward its default camera) becomes +Z
(the front).

A Sketchfab light's `matrix` is 16 numbers in OSG.js's order: the translation is in elements 12–14
(OSG's row-major layout with row vectors, the same numbers as a column-major matrix in GL terms). A directional light sits at
`(0, 0, 1, 0)` in its own frame: at infinity along its local Z axis, shining back along −Z. So the
matrix's Z axis, elements 8, 9 and 10, points **at the light**. Turned Y up, that is the vector from the
model to the light. In three.js a `DirectionalLight` shines from its `position` toward its `target`, so
the viewer puts the light at that vector with its target at the origin. The vector becomes
`elevation = asin(y)` and `azimuth = atan2(x, z)`, in degrees.

## Why SMAA

Sketchfab smooths edges with TAA. TAA builds a smooth image over many frames from a jittered camera.
It needs the camera to hold still, and the viewer to keep drawing after every change. This viewer only
draws when something changes, and while orbiting TAA smears or falls back to jagged. SMAA is one pass
on the finished image, gives the same result moving or still, and screenshots need no warm-up frames.
