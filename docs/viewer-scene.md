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
normal look, so a comparison stays fair. Two panes share one camera, so a pane's own `camera.fov` is used
only when it is shown alone.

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

Ambient occlusion isn't drawn when two files are compared side by side. It is drawn in the split
comparison, and on heavy models (over 3 million triangles) it runs at half resolution.

### `colour` (also read as `color`)

| Field | Type | Unit, range | Default | Meaning |
| --- | --- | --- | --- | --- |
| `toneMapping` | string | `neutral`, `agx`, `aces`, `none` | `neutral` | Khronos PBR Neutral, AgX, ACES Filmic, or none. |
| `exposure` | number | EV, −3–3 | 0 | Before tone mapping. |
| `saturation` | number | 0–2 (1 unchanged) | 1 | After tone mapping. |
| `contrast` | number | −1–1 (0 unchanged) | 0 | After tone mapping, around mid-grey. |
| `brightness` | number | −0.5–0.5 (0 unchanged) | 0 | After tone mapping, added. |

Order: exposure, then tone mapping and sRGB (once, in three's OutputPass), then sharpen, then
brightness, contrast and saturation, then the background goes in under the model, then the vignette.
The stage colour is therefore never shifted by tone mapping or grading.

### `materials`

Changes to materials by name, applied when the model is shown. The file's materials are never changed.
Each changed material is a copy for that pane.

| Field | Type | Range | Meaning |
| --- | --- | --- | --- |
| `name` | string | required | The glTF material's name. Every material with that name is changed. |
| `bumpScale` | number | −10–10 | Absolute strength of the normal map (`normalScale`, keeping its signs). For a material with a bump map and no normal map, `bumpScale`. 1 is the map as authored. |
| `emissiveIntensity` | number | 0–100 | Absolute `emissiveIntensity`. |
| `doubleSided` | boolean | | Draw both faces (`DoubleSide`) or front faces only. |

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

`options` is the JSON from `sketchfab.com/i/models/<uid>/options`. The mapping, and what it assumes:

| Sketchfab | scene@1 | Notes |
| --- | --- | --- |
| `postProcess.enable: false` | all effects off | |
| `postProcess.taa` (or `fxaa`) | `effects.antialias` | TAA becomes SMAA. See "Why SMAA" below. |
| `postProcess.ssao.intensity` | `effects.ao.intensity` | `radius` is in Sketchfab's scene units, which don't carry over to the downloaded file's size. It is kept in `extras.sketchfab.aoRadius`, and the viewer's relative radius is used. `bias` has no counterpart. |
| `postProcess.sharpen.factor` | `effects.sharpen` | 0 when disabled. |
| `postProcess.bloom` `factor`/`radius`/`threshold` | `effects.bloom` `strength`/`radius`/`threshold` | |
| `postProcess.vignette` `amount`/`hardness` | `effects.vignette` | |
| `postProcess.toneMapping.method` | `colour.toneMapping` | `default`/`linear` → `neutral` (both near linear before highlights), `filmic`/`hejl`/`aces` → `aces`, `reinhard` → `agx`. |
| `…toneMapping.exposure` | `colour.exposure` | A multiplier → EV, log₂. |
| `…toneMapping.saturation`/`contrast`/`brightness` | `colour.*` | Same convention: saturation a multiplier, the other two offsets around 0. |
| grain, chromatic aberration, depth of field, SSR, colour balance | not applied | Listed in `extras.sketchfab.unsupportedEffects` when on. |
| `environment.exposure` | `environment.intensity` | `enable: false` → intensity 0. |
| `environment.rotation` | `environment.rotation` | Read as radians when within ±2π (Sketchfab's own unit), else degrees. |
| `environment.blur` | `environment.blur` | |
| `environment.uid` | `environment.preset: hdri-studio` | Sketchfab's HDRI can't be matched; the studio HDRI stands in. The uid is kept in extras. |
| `environment.lightIntensity` | not applied | The strength of the sun light Sketchfab derives from its HDRI, which has no counterpart. Kept in extras. |
| `environment.shadowEnable` | `ground.shadow` | |
| `lighting.lights[]` (type `DIRECTION`) | `lights[]`, at most 3 | Point, spot and hemisphere lights are skipped (`extras.sketchfab.skippedLights`). |
| light `color` `[r, g, b]` | `color` | Taken as sRGB 0–1. |
| light `intensity` | `intensity × π` | three.js lights are physically based (diffuse ÷ π); Sketchfab's light a white surface fully at 1. |
| light `matrix` | `azimuth`, `elevation` | See below. |
| `background.enable: 'color'` + `color` | `background: { type: 'color', color }` | `'environment'` → `environment`; `'transparent'` → `transparent`; images are not carried over. |
| `camera.fov`/`position`/`target` | `camera` | fov taken as vertical. Points turned Y up. |
| `materials{}` `name` + `channels.BumpMap.factor` (else `NormalMap.factor`) | `materials[].bumpScale` | Only when the channel is enabled. |
| `channels.EmitColor.factor` | `materials[].emissiveIntensity` | Only when enabled. Taken as absolute, assuming the downloaded glTF's emissive factor holds the colour alone. |
| `cullFace: 'DISABLE'` / `'BACK'` | `doubleSided: true` / `false` | |
| `orientation.matrix` | not applied | A model turned in Sketchfab's 3D settings is flagged with `extras.sketchfab.orientationNotApplied`; its lights and camera may then be off. |

### Directions: Sketchfab's Z up, three's Y up

Sketchfab's world is Z up. glTF and three.js are Y up, with +Z toward the front. Sketchfab's glTF
downloads carry a root node turned −90° about X, so a point `(x, y, z)` in Sketchfab's world is
`(x, z, −y)` in the downloaded model's space. Sketchfab's −Y (toward its default camera) becomes +Z
(the front).

A Sketchfab light's `matrix` is 16 numbers, column-major as in OSG.js. A directional light sits at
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
