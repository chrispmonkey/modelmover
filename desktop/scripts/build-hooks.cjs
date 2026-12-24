// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// electron-builder's hooks:
//   beforePack            fetch sharp's native packages for the system being built
//   afterPack             fail when a file the app may load is missing from the package
//   afterSign / artifactBuildStarted
//                         run the packaged app's smoke test before an installer is made of it
//                         (MODELMOVER_SKIP_SMOKE=1 skips it, e.g. on a machine with no display)
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const DESKTOP = join(__dirname, '..');
const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };
const arches = (arch) => (ARCH[arch] === 'universal' ? ['x64', 'arm64'] : [ARCH[arch]]);

const appBundle = (context) => join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
function executable(context) {
  const name = context.packager.appInfo.productFilename;
  if (context.electronPlatformName === 'darwin') return join(appBundle(context), 'Contents', 'MacOS', name);
  if (context.electronPlatformName === 'win32') return join(context.appOutDir, `${name}.exe`);
  return join(context.appOutDir, context.packager.executableName);
}

/** The architectures of a `built` app that this machine can run: its own, and x64 under Rosetta. */
function runnable(platform, built) {
  if (platform !== process.platform) return [];
  const rosetta = () => {
    try {
      execFileSync('arch', ['-x86_64', '/usr/bin/true'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  return built.filter((arch) => arch === process.arch || (platform === 'darwin' && arch === 'x64' && rosetta()));
}

function smoke(command, args) {
  const state = mkdtempSync(join(tmpdir(), 'modelmover-smoke-'));
  try {
    execFileSync(command, args, { stdio: 'inherit', timeout: 240000, killSignal: 'SIGKILL', env: { ...process.env, MODELMOVER_STATE_DIR: state, MODELMOVER_NO_KEYCHAIN: '1' } });
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}

const pending = []; // apps packed whose smoke test has not run yet (Windows and Linux pack two)

function smokePackaged(context) {
  const name = `${context.electronPlatformName} ${ARCH[context.arch]}`;
  if (process.env.MODELMOVER_SKIP_SMOKE) return console.warn(`  • SMOKE TEST SKIPPED for ${name} (MODELMOVER_SKIP_SMOKE)`);
  const here = runnable(context.electronPlatformName, arches(context.arch));
  for (const arch of arches(context.arch)) {
    if (!here.includes(arch)) console.warn(`  • SMOKE TEST NOT RUN for ${context.electronPlatformName} ${arch}: this machine can't run it`);
  }
  for (const arch of here) {
    console.log(`  • smoke test of the packaged app, ${context.electronPlatformName} ${arch}`);
    if (arch === process.arch) smoke(executable(context), ['--smoke']);
    else smoke('arch', ['-x86_64', executable(context), '--smoke']);
  }
}

function smokePending() {
  for (const context of pending.splice(0)) smokePackaged(context);
}

module.exports = {
  async beforePack(context) {
    const { ensureNative } = await import('./native-deps.mjs');
    // A universal Mac app is built from both halves, and each must carry both packages.
    const platform = context.electronPlatformName;
    await ensureNative(platform, platform === 'darwin' ? ['x64', 'arm64'] : arches(context.arch));
  },
  async afterPack(context) {
    const { missingFiles } = await import('./verify-package.mjs');
    const platform = context.electronPlatformName;
    const resources = platform === 'darwin' ? join(appBundle(context), 'Contents', 'Resources') : join(context.appOutDir, 'resources');
    const missing = await missingFiles({ desktop: DESKTOP, resources, platform, arches: platform === 'darwin' ? ['x64', 'arm64'] : arches(context.arch) });
    if (missing.length) throw new Error(`The package is wrong in ${missing.length} place(s):\n  ${missing.slice(0, 40).join('\n  ')}`);
    console.log(`  • every file the app may load is in the package (${platform} ${ARCH[context.arch]})`);
    // The halves of a universal app are temporary; only what is kept gets the smoke test.
    if (!context.appOutDir.endsWith('-temp')) pending.push(context);
  },
  async afterSign() {
    smokePending();
  },
  async artifactBuildStarted() {
    smokePending();
  },
};
