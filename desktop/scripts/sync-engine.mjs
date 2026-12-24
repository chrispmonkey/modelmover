// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Copies Model Mover's engine from the repository root into desktop/engine/, which electron-builder
// packs into the app's ASAR archive: src/, web/, docs/help/, docs/platforms.md, NOTICE and LICENSE,
// with a package.json that only says the files are ES modules and which version they are.
// development (`electron .`) uses the root's src/ directly and doesn't need this.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNative } from './native-deps.mjs';
import { writeLicenses } from './licenses.mjs';

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(DESKTOP, '..');
const ENGINE = join(DESKTOP, 'engine');

const root = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const desktop = JSON.parse(await readFile(join(DESKTOP, 'package.json'), 'utf8'));
if (root.version !== desktop.version) console.warn(`Note: the engine is ${root.version}, the desktop app ${desktop.version}.`);

await rm(ENGINE, { recursive: true, force: true });
await mkdir(join(ENGINE, 'docs'), { recursive: true });
for (const path of ['src', 'web', 'docs/help', 'docs/platforms.md', 'NOTICE', 'LICENSE']) {
  await cp(join(ROOT, path), join(ENGINE, path), { recursive: true, filter: (source) => !/(^|[\\/])\.DS_Store$/.test(source) });
}
await writeFile(join(ENGINE, 'package.json'), `${JSON.stringify({ name: root.name, version: root.version, private: true, type: 'module', license: root.license }, null, 2)}\n`);
console.log(`Engine ${root.version} copied to desktop/engine/.`);
// The licences shipped with the app. libvips' notice is read from the build machine's own build of it.
await ensureNative(process.platform, [process.arch]);
await writeLicenses(DESKTOP, join(DESKTOP, 'generated'));
