// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Fails the build when something the app may load is missing from the package. electron-builder drops
// files quietly (folders named "examples", for one), so this compares what is on disk with what is in
// app.asar and app.asar.unpacked: every code and data file of every production package, the whole
// engine, and sharp's native files for the system being built.
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, posix, relative, sep } from 'node:path';
import { productionPackages } from './production.mjs';

const require = createRequire(import.meta.url);
const RUNTIME = /\.(js|mjs|cjs|json|wasm|node|dll|dylib|hdr|svg|css|html)$|\.so(\.\d+)*$/;
const SKIPPED_DIRS = new Set(['test', 'tests', '__tests__', 'node_modules']);

async function files(dir, keep, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) out.push(...(await files(path, keep, base)));
    } else if (keep(entry.name)) out.push(relative(base, path).split(sep).join('/'));
  }
  return out;
}

/**
 * Files the package lacks, and sharp packages for another system that it shouldn't carry, as paths
 * inside the app. `platform` and `arches` are what was built.
 */
export async function missingFiles({ desktop, resources, platform, arches }) {
  const asar = require('@electron/asar');
  const packed = new Set(asar.listPackage(join(resources, 'app.asar'), {}).map((p) => p.replaceAll('\\', '/').replace(/^\//, '')));
  const unpacked = join(resources, 'app.asar.unpacked');
  const missing = [];
  const native = new RegExp(`^@img/sharp-(libvips-)?(${platform})-(${arches.join('|')})$`);
  for (const path of packed) {
    const name = /^node_modules\/(@img\/sharp-[^/]+)\/package\.json$/.exec(path)?.[1];
    if (name && !native.test(name)) missing.push(`(should not be there) ${path}`);
  }
  const need = (path, native = false) => {
    // Native code can't be loaded from inside the archive.
    if (native ? !existsSync(join(unpacked, path)) : !packed.has(path)) missing.push(native ? `app.asar.unpacked/${path}` : path);
  };
  const packages = (await productionPackages(desktop)).filter((p) => !p.name.startsWith('@img/sharp-') || native.test(p.name));
  for (const arch of arches) {
    if (!packages.some((p) => p.name === `@img/sharp-${platform}-${arch}`)) missing.push(`node_modules/@img/sharp-${platform}-${arch}`);
    if (platform !== 'win32' && !packages.some((p) => p.name === `@img/sharp-libvips-${platform}-${arch}`)) missing.push(`node_modules/@img/sharp-libvips-${platform}-${arch}`);
  }
  // The package may sit higher in the app than on disk (electron-builder lifts nested copies up),
  // which Node resolves the same way as long as it is the same version there.
  const placeOf = (p) => {
    for (let path = p.path; path; path = path.replace(/node_modules\/(?:@[^/]+\/)?[^/]+\/(?=node_modules\/)/, '')) {
      if (packed.has(`${path}/package.json`) && JSON.parse(asar.extractFile(join(resources, 'app.asar'), join(...path.split('/'), 'package.json'))).version === p.version) return path;
      if (!/node_modules\/.+\/node_modules\//.test(path)) break;
    }
    return p.path;
  };
  for (const p of packages) {
    const place = placeOf(p);
    // sharp's sources are for building it on the spot, which the app never does.
    const keep = (name) => RUNTIME.test(name) && !/\.d\.[mc]?ts$|\.map$/.test(name);
    for (const file of await files(join(desktop, p.path), keep)) {
      if (p.name === 'sharp' && /^(src|install)\//.test(file)) continue;
      need(posix.join(place, file), /\.(node|dll|dylib)$|\.so(\.\d+)*$/.test(file));
    }
  }
  for (const file of await files(join(desktop, 'engine'), (name) => name !== '.DS_Store')) {
    if (file.endsWith('.md') && !file.startsWith('docs/')) continue; // READMEs beside assets
    need(`engine/${file}`);
  }
  return missing;
}
