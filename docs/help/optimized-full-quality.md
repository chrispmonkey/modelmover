# Optimized now, full quality later

For **Sketchfab → Lepoly**, you can send a lighter GLB that fits a small plan now, keep the full-quality file on this computer, and send it later as a new version of the same asset.

## What optimizing does

- Textures are resized to at most 2048 px, in their original format.
- Meshes are simplified as far as they go without moving the surface more than 0.05% of the model's size, with the edges of texture islands locked so textures don't smear.
- The result is plain glTF, with no Draco, Meshopt or WebP extension, so anything that reads GLB reads it.

On dense scans (a million triangles) it typically halves the file in a second or two, and side by side the result is hard to tell from the original. A model that is mostly texture shrinks only if its textures are over 2048 px.

Optimizing uses optional packages ([glTF Transform](https://gltf-transform.dev), [meshoptimizer](https://github.com/zeux/meshoptimizer) and [sharp](https://sharp.pixelplumbing.com)) that install with the app. Without them the option is greyed out and everything else works.

## Sending full quality later

The full-quality file stays in the export folder, whatever "Keep a copy" says, and the manifest remembers it. When your plan has room:

1. On the Move tab, choose **Send full quality**, or run `sketchfab-to-lepoly upgrade`.
2. Each file is uploaded as a new version of the same asset, published and made current.
3. The optimized version stays in the asset's history, so nothing is lost.

## Other pairs

Every other pair copies the file as it is. To lighten models going to S3 or a folder, optimize them before or after with the tool of your choice.
