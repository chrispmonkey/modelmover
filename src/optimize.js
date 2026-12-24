// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Makes a smaller GLB for the web: simplified meshes and textures no larger than 2048 px, in plain
// glTF (no Draco, Meshopt or WebP extensions), so anything that reads GLB still reads it.
//
// It needs the optional dependencies (@gltf-transform/*, meshoptimizer, sharp). They install with
// `npm install`, and the desktop app ships with them; without them everything else works and the app
// offers full quality only.

import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';

const require = createRequire(import.meta.url);

export const OPTIMIZE_DEFAULTS = {
  textureSize: 2048, // longest side, in pixels
  // The largest change in shape allowed, as a share of the model's size (0.05%). Checked by eye on
  // 1M-triangle scans: at 0.1% the texture smears where UV islands meet; at 0.05% with borders
  // locked it matches the original up close and is still about half the size.
  simplifyError: 0.0005,
  simplifyRatio: 0, // simplify as far as the error allows
};

let available;
/** Whether the optional dependencies are installed. */
export function optimizerAvailable() {
  if (available === undefined) {
    try {
      for (const name of ['@gltf-transform/core', '@gltf-transform/functions', '@gltf-transform/extensions', 'meshoptimizer', 'sharp']) require.resolve(name);
      available = true;
    } catch {
      available = false;
    }
  }
  return available;
}

/**
 * Writes an optimized copy of the GLB at `input` to `output`.
 * Resolves with { inputBytes, outputBytes, trianglesBefore, trianglesAfter }.
 */
export async function optimizeGlb(input, output, options = {}) {
  if (!optimizerAvailable()) {
    const error = new Error('This copy of Model Mover is missing its optimizer. Reinstall Model Mover, or send full quality.');
    error.code = 'OPTIMIZER_MISSING';
    throw error;
  }
  const { textureSize, simplifyError, simplifyRatio } = { ...OPTIMIZE_DEFAULTS, ...options };
  const [{ NodeIO, Logger }, { ALL_EXTENSIONS }, functions, { MeshoptSimplifier }, { default: sharp }] = await Promise.all([
    import('@gltf-transform/core'),
    import('@gltf-transform/extensions'),
    import('@gltf-transform/functions'),
    import('meshoptimizer'),
    import('sharp'),
  ]);
  const { dedup, prune, resample, simplify, textureCompress, weld } = functions;
  await MeshoptSimplifier.ready;

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const document = await io.read(input);
  document.setLogger(new Logger(Logger.Verbosity.SILENT));
  const trianglesBefore = countTriangles(document);
  await document.transform(
    dedup(),
    prune(),
    resample(),
    weld(),
    // lockBorder keeps the edges of UV islands in place, so textures don't slide across seams.
    simplify({ simplifier: MeshoptSimplifier, ratio: simplifyRatio, error: simplifyError, lockBorder: true }),
    textureCompress({ encoder: sharp, resize: [textureSize, textureSize] }),
    prune(),
  );
  const trianglesAfter = countTriangles(document);
  await io.write(output, document);
  const [{ size: inputBytes }, { size: outputBytes }] = await Promise.all([stat(input), stat(output)]);
  return { inputBytes, outputBytes, trianglesBefore, trianglesAfter };
}

function countTriangles(document) {
  let triangles = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMode() !== 4) continue; // TRIANGLES
      const count = primitive.getIndices()?.getCount() ?? primitive.getAttribute('POSITION')?.getCount() ?? 0;
      triangles += Math.floor(count / 3);
    }
  }
  return triangles;
}
