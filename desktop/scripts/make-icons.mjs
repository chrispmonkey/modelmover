// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Makes the app's icons from build/icon.svg and the tray's from build/tray*.svg:
//   build/icon.png (1024), build/icon.icns (macOS, with iconutil), build/icon.ico (Windows),
//   build/icons/<n>x<n>.png (Linux), assets/icon.png, assets/trayTemplate(@2x).png, assets/tray.png.
//   and the macOS disk image window from build/dmg-background.svg: build/background(@2x).png.
// Run on a Mac (iconutil) after changing an SVG: npm run icons. Needs the dev dependency sharp.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = join(ROOT, 'build');
const ASSETS = join(ROOT, 'assets');
const svg = await readFile(join(BUILD, 'icon.svg'));
const png = (source, size) => sharp(source, { density: Math.max(72, Math.ceil((72 * size) / 1024) * 4) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

await mkdir(join(BUILD, 'icons'), { recursive: true });
await mkdir(ASSETS, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const pngs = Object.fromEntries(await Promise.all(sizes.map(async (n) => [n, await png(svg, n)])));

await writeFile(join(BUILD, 'icon.png'), pngs[1024]);
await writeFile(join(ASSETS, 'icon.png'), pngs[512]);
for (const n of [16, 32, 48, 64, 128, 256, 512]) await writeFile(join(BUILD, 'icons', `${n}x${n}.png`), pngs[n]);

// Windows: an .ico of PNG images (Vista and later read them), 16 to 256.
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6 + 16 * icoSizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoSizes.length, 4);
let offset = header.length;
icoSizes.forEach((n, i) => {
  const at = 6 + 16 * i;
  header.writeUInt8(n >= 256 ? 0 : n, at);
  header.writeUInt8(n >= 256 ? 0 : n, at + 1);
  header.writeUInt16LE(1, at + 4); // planes
  header.writeUInt16LE(32, at + 6); // bits per pixel
  header.writeUInt32LE(pngs[n].length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += pngs[n].length;
});
await writeFile(join(BUILD, 'icon.ico'), Buffer.concat([header, ...icoSizes.map((n) => pngs[n])]));

// macOS: an .icns from an iconset, with the system's iconutil.
const work = await mkdtemp(join(tmpdir(), 'modelmover-icons-'));
try {
  const set = join(work, 'icon.iconset');
  await mkdir(set);
  for (const n of [16, 32, 128, 256, 512]) {
    await writeFile(join(set, `icon_${n}x${n}.png`), pngs[n]);
    await writeFile(join(set, `icon_${n}x${n}@2x.png`), pngs[n * 2]);
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', join(BUILD, 'icon.icns')]);
} finally {
  await rm(work, { recursive: true, force: true });
}

// The tray: a template image for the macOS menu bar (black, the system tints it), a colour one elsewhere.
const tray = await readFile(join(BUILD, 'tray.svg'));
await writeFile(join(ASSETS, 'trayTemplate.png'), await sharp(tray, { density: 72 * 2 }).resize(16, 16).png().toBuffer());
await writeFile(join(ASSETS, 'trayTemplate@2x.png'), await sharp(tray, { density: 72 * 4 }).resize(32, 32).png().toBuffer());
const trayColor = await readFile(join(BUILD, 'tray-color.svg'));
await writeFile(join(ASSETS, 'tray.png'), await sharp(trayColor, { density: 72 * 4 }).resize(32, 32).png().toBuffer());
console.log('Icons written to build/ and assets/.');

// The disk image window's background, at 1x and 2x (electron-builder pairs them by name).
const dmg = await readFile(join(BUILD, 'dmg-background.svg'));
for (const [name, scale] of [['background.png', 1], ['background@2x.png', 2]]) {
  await writeFile(join(BUILD, name), await sharp(dmg, { density: 72 * scale }).png({ compressionLevel: 9 }).toBuffer());
}
