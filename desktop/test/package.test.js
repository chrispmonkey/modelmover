// The packaging: fuses, hardened runtime, minimal entitlements, no secrets, the app id, update feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const load = (env = {}) => {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) if (/^(APPLE_|CSC_|WIN_CSC_|MODELMOVER_WIN_)/.test(name)) delete process.env[name];
  Object.assign(process.env, env);
  delete require.cache[require.resolve('../electron-builder.config.cjs')];
  try {
    return require('../electron-builder.config.cjs');
  } finally {
    process.env = saved;
  }
};

test('fuses: no RunAsNode, NODE_OPTIONS or --inspect; ASAR only, integrity checked', () => {
  const { electronFuses: f } = load();
  assert.equal(f.runAsNode, false);
  assert.equal(f.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(f.enableNodeCliInspectArguments, false);
  assert.equal(f.enableEmbeddedAsarIntegrityValidation, true);
  assert.equal(f.onlyLoadAppFromAsar, true);
  assert.equal(f.enableCookieEncryption, false, 'on, macOS keeps a Safe Storage key in the keychain and can ask for the password');
  assert.equal(f.grantFileProtocolExtraPrivileges, false);
});

test('targets: universal dmg + zip, NSIS, AppImage + deb; app id; ASAR', () => {
  const c = load();
  assert.equal(c.appId, 'com.upleveltech.modelmover');
  assert.equal(c.asar, true);
  assert.deepEqual(c.mac.target.map((t) => [t.target, t.arch]), [['dmg', ['universal']], ['zip', ['universal']]]);
  assert.equal(c.mac.hardenedRuntime, true);
  assert.deepEqual(c.win.target.map((t) => t.target), ['nsis']);
  assert.deepEqual(c.linux.target.map((t) => t.target), ['AppImage', 'deb']);
  assert.deepEqual(c.publish, [{ provider: 'github', owner: 'chrispmonkey', repo: 'modelmover', releaseType: 'release' }]);
  assert.ok(c.files.includes('engine/**'));
});

test('notarization only with credentials in the environment; the Windows publisher from it too', () => {
  assert.equal(load().mac.notarize, false);
  assert.equal(load({ APPLE_API_KEY: '/k.p8', APPLE_API_KEY_ID: 'ID', APPLE_API_ISSUER: 'iss' }).mac.notarize, true);
  assert.equal(load({ APPLE_ID: 'a@b.c', APPLE_APP_SPECIFIC_PASSWORD: 'x' }).mac.notarize, false, 'all three are needed');
  assert.equal(load({ APPLE_KEYCHAIN_PROFILE: 'p' }).mac.notarize, true, 'a saved notarytool profile is enough');
  assert.equal(load().win.signtoolOptions, undefined);
  assert.deepEqual(load({ MODELMOVER_WIN_PUBLISHER: 'Example Publisher' }).win.signtoolOptions.publisherName, ['Example Publisher']);
});

test('entitlements: JIT only', async () => {
  const plist = await readFile(here('build/entitlements.mac.plist'), 'utf8');
  const keys = [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['com.apple.security.cs.allow-jit']);
});

test('no secret in the packaging files', async () => {
  for (const file of ['electron-builder.config.cjs', 'package.json', 'build/entitlements.mac.plist']) {
    const text = await readFile(here(file), 'utf8');
    assert.doesNotMatch(text, /-----BEGIN|\b[A-Z0-9]{10}\.p8\b|password\s*[:=]\s*['"][^'"]+['"]/i, file);
  }
});

test('the icons are there', async () => {
  for (const file of ['build/icon.svg', 'build/icon.icns', 'build/icon.ico', 'build/icon.png', 'build/icons/512x512.png', 'assets/icon.png', 'assets/trayTemplate.png', 'assets/trayTemplate@2x.png', 'assets/tray.png']) {
    assert.ok((await stat(here(file))).size > 100, file);
  }
  const ico = await readFile(here('build/icon.ico'));
  assert.equal(ico.readUInt16LE(2), 1, 'an icon file');
  assert.ok(ico.readUInt16LE(4) >= 5);
  assert.equal((await readFile(here('build/icon.icns'))).subarray(0, 4).toString(), 'icns');
});

test('what the app ships is locked at the root lockfile’s versions', async () => {
  const lock = async (path) => JSON.parse(await readFile(here(path), 'utf8')).packages;
  const [root, desktop] = [await lock('../package-lock.json'), await lock('package-lock.json')];
  const shared = Object.entries(desktop).filter(([path, info]) => path && !info.dev && root[path]);
  assert.ok(shared.length > 20);
  assert.deepEqual(
    shared.filter(([path, info]) => root[path].version !== info.version).map(([path, info]) => `${path} ${info.version}, root ${root[path].version}`),
    [],
  );
  const { optionalDependencies } = JSON.parse(await readFile(here('../package.json'), 'utf8'));
  const { dependencies } = JSON.parse(await readFile(here('package.json'), 'utf8'));
  for (const name of Object.keys(optionalDependencies)) assert.equal(dependencies[name], root[`node_modules/${name}`].version, `${name} is shipped`);
});

test('every system built for has sharp’s native packages, and its own only', async () => {
  const { nativePackages } = await import('../scripts/native-deps.mjs');
  const lock = JSON.parse(await readFile(here('package-lock.json'), 'utf8'));
  for (const [platform, arch] of [['darwin', 'x64'], ['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) {
    assert.deepEqual(nativePackages(platform, arch, lock), [`@img/sharp-${platform}-${arch}`, `@img/sharp-libvips-${platform}-${arch}`]);
  }
  for (const arch of ['x64', 'arm64']) assert.deepEqual(nativePackages('win32', arch, lock), [`@img/sharp-win32-${arch}`]);
  assert.throws(() => nativePackages('sunos', 'x64', lock), /no sharp build/);
  const c = load();
  assert.ok(c.asarUnpack.includes('**/node_modules/@img/**'));
  assert.equal(c.mac.x64ArchFiles, '**/node_modules/@img/**');
  for (const hook of ['beforePack', 'afterPack', 'afterSign', 'artifactBuildStarted']) assert.equal(typeof c[hook], 'function', hook);
});
