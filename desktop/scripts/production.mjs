// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The packages the desktop app ships: what package-lock.json lists outside devDependencies and what
// is installed in node_modules.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function productionPackages(root) {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  return Object.entries(lock.packages)
    .filter(([path, info]) => path && !info.dev && !info.devOptional && existsSync(join(root, path, 'package.json')))
    .map(([path, info]) => ({ path, name: path.split('node_modules/').at(-1), version: info.version, license: info.license }));
}
