# The 3D viewer

Open any model in 3D without leaving the app. Nothing is uploaded or changed by looking.

## Where to find it

- **On a model card**, the cube on the picture opens the source model. Once the model has arrived, the button beside it puts the original and the copy side by side, with their cameras linked.
- **After a move**, **Verify** offers to open a sample of what arrived.
- **In the lepoly library tab**, the cube on a card shows the current version; each version in a model's panel has **View in 3D**, and **Compare versions** puts two of them side by side.

The viewer reads the copy on this computer when there is one. A Sketchfab model not downloaded yet is fetched once and kept, and the move later reuses it. It opens GLB and glTF; other formats (OBJ, FBX, STL and so on) are copied but not shown.

## What it can do

- **Look around.** Front, back, side, top and three-quarter views, orthographic, field of view, turn by itself.
- **Light and background.** Six built-in environments, light direction, exposure, tone mapping (Neutral, AgX, ACES), a soft ground shadow, and a neutral, gradient, environment, solid or transparent background.
- **Inspect.** Lit, clay, matcap, normals, UV checker and wireframe; a wireframe over the model; each texture channel on its own. **Info** lists file size, triangles, vertices, meshes, materials, textures, animations, real-world size and glTF extensions. **Scene** hides parts and highlights a material's meshes.
- **Measure and capture.** Grid, axes, bounding box and dimensions; click two points to measure between them; play animations; save a PNG at up to 4K, with a transparent background if you like.

## Keyboard shortcuts

| Keys | What they do |
| --- | --- |
| Drag | Turn around the model |
| Right-drag, Shift-drag, two fingers | Move |
| Scroll, pinch | Zoom (toward the pointer) |
| Double-click | Focus on that point; on empty space, frame the model |
| `←` `→` `↑` `↓` | Turn; with Shift, move |
| `+` `−` | Zoom |
| `1` `2` `3` `4` `5` `6` | Front, back, left, right, top, bottom |
| `0` | Three-quarter view |
| `F` | Frame the model |
| `R` | Reset the view |
| `O` | Orthographic on or off |
| `A` | Turn by itself |
| `M`, `Shift M` | Next or previous render mode |
| `W` | Wireframe over the model |
| `G` `X` `B` `D` | Grid, axes, bounding box, dimensions |
| `T` | Measure |
| `C` | Compare |
| `Space` | Play or pause the animation |
| `P` | Screenshot |
| `Shift F` | Full screen |
| `?` | The shortcuts |
| `Esc` | Close what's on top |

## Turning it on

The viewer runs on [three.js](https://threejs.org), which the desktop app includes (with the command line, `npm install` adds it) and the app serves itself, so the page loads nothing from other sites. Without it the 3D buttons are hidden and the terminal says how to turn them on.
