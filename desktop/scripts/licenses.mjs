// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Writes the licences of everything the desktop app ships: each npm package's own licence file,
// Electron's, and libvips with the libraries built into it (LGPL: how that is met is said there).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { productionPackages } from './production.mjs';

const RULE = '-'.repeat(78);

export async function writeLicenses(desktop, outDir) {
  const packages = (await productionPackages(desktop)).filter((p) => !p.name.startsWith('@img/sharp-')).sort((a, b) => a.path.localeCompare(b.path));
  const parts = ['Model Mover desktop app: third-party software\n\nModel Mover itself is Apache-2.0 (see LICENSE). It ships with the software below.\nElectron\'s bundled Chromium and Node.js notices are in LICENSES.chromium.html beside this file.'];
  parts.push(await libvips(desktop));
  for (const p of packages) {
    const dir = join(desktop, p.path);
    const files = (await readdir(dir)).filter((f) => /^(licen[sc]e|copying|notice)/i.test(f)).sort();
    const text = files.length ? (await Promise.all(files.map((f) => readFile(join(dir, f), 'utf8')))).join('\n\n') : `Published under the ${p.license} licence; the package carries no licence file.`;
    parts.push(`${p.name} ${p.version} (${p.license})\n\n${text.trim()}`);
  }
  parts.push(`Electron (MIT)\n\n${(await readFile(join(desktop, 'node_modules', 'electron', 'LICENSE'), 'utf8')).trim()}`);
  for (const name of ['LGPL-3.0', 'GPL-3.0']) parts.push((await readFile(join(desktop, 'licenses', `${name}.txt`), 'utf8')).trimEnd());
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'THIRD-PARTY-LICENSES.txt'), `${parts.join(`\n\n${RULE}\n\n`)}\n`);
  // Chromium's and Node's notices come with Electron's download, which `npm ci` leaves for later.
  // electron-builder drops the file from a Mac app, so it is shipped from here.
  const electron = join(desktop, 'node_modules', 'electron');
  const chromium = join(electron, 'dist', 'LICENSES.chromium.html');
  if (!existsSync(chromium)) execFileSync(process.execPath, [join(electron, 'install.js')], { stdio: 'inherit' });
  await copyFile(chromium, join(outDir, 'LICENSES.chromium.html'));
}

/** The notice for libvips, with the library table and versions its own package states. */
async function libvips(desktop) {
  const installed = (await productionPackages(desktop)).find((p) => p.name.startsWith('@img/sharp-libvips-'));
  if (!installed) throw new Error('No @img/sharp-libvips-* package is installed: run `npm ci` first.');
  const dir = join(desktop, installed.path);
  const table = (await readFile(join(dir, 'README.md'), 'utf8')).split('## Licensing')[1]?.split('Please report')[0]?.trim();
  if (!table) throw new Error(`${installed.name}/README.md no longer lists its libraries' licences.`);
  const versions = Object.entries(JSON.parse(await readFile(join(dir, 'versions.json'), 'utf8'))).map(([name, version]) => `${name} ${version}`).join(', ');
  return `libvips and the libraries built into it (LGPL-3.0-or-later and others)

This application uses libvips, which is covered by the GNU Lesser General Public License, through
sharp. The licence texts (LGPL-3.0 and the GPL-3.0 it refers to) are at the end of this file.

libvips is not linked into Model Mover's own code. It is a separate shared library, unmodified, as
published in the npm packages @img/sharp-libvips-* ${installed.version} (on Windows it is a set of DLLs inside
@img/sharp-win32-*), stored outside the application archive in
app.asar.unpacked/node_modules/@img/. You may replace it with your own build of a compatible
version. On macOS, sign the app again after replacing it (codesign --force --deep --sign - "Model Mover.app").
You may reverse engineer the application as far as needed to debug such a change.

Source code and build scripts for these exact binaries:
  https://github.com/lovell/sharp-libvips/tree/v${installed.version}
  https://github.com/libvips/libvips
Versions: ${versions}.

${table}`;
}
