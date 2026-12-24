// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// sharp ships its native code as one package per system (@img/sharp-<os>-<cpu>, and on macOS and
// Linux @img/sharp-libvips-<os>-<cpu> beside it), and `npm ci` installs only the build machine's.
// A build for another system needs that system's packages: this fetches the ones missing, at the
// exact version and checksum in package-lock.json. A universal macOS app needs both Mac ones.
//
//   node scripts/native-deps.mjs darwin x64 arm64
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The package names sharp needs on `platform` (darwin, win32, linux) and `arch` (x64, arm64). */
export function nativePackages(platform, arch, lock) {
  const names = [`@img/sharp-${platform}-${arch}`, `@img/sharp-libvips-${platform}-${arch}`].filter((name) => lock.packages[`node_modules/${name}`]);
  // Windows' package carries libvips itself; the others must have both.
  if (!names.length || (platform !== 'win32' && names.length !== 2)) throw new Error(`package-lock.json has no sharp build for ${platform}-${arch}.`);
  return names;
}

export async function ensureNative(platform, arches, { root = DESKTOP, log = console.log } = {}) {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  for (const name of arches.flatMap((arch) => nativePackages(platform, arch, lock))) {
    const { version, resolved, integrity } = lock.packages[`node_modules/${name}`];
    const dir = join(root, 'node_modules', name);
    if (existsSync(join(dir, 'package.json')) && JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).version === version) continue;
    log(`Fetching ${name}@${version}`);
    const response = await fetch(resolved);
    if (!response.ok) throw new Error(`${resolved}: ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const [algorithm, expected] = integrity.split('-');
    if (createHash(algorithm).update(bytes).digest('base64') !== expected) throw new Error(`${name}@${version} does not match the checksum in package-lock.json.`);
    await mkdir(dirname(dir), { recursive: true });
    const temp = await mkdtemp(join(dirname(dir), '.fetch-'));
    try {
      await writeFile(join(temp, 'package.tgz'), bytes);
      execFileSync('tar', ['-xzf', 'package.tgz'], { cwd: temp });
      await rm(dir, { recursive: true, force: true });
      await rename(join(temp, 'package'), dir);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [platform, ...arches] = process.argv.slice(2);
  await ensureNative(platform ?? process.platform, arches.length ? arches : [process.arch]);
}
