// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Starts Model Mover's engine (the same one `modelmover` runs) inside the desktop app's main process.
//
// In development the engine is the repository's own src/ (one folder up). A packaged app carries a
// copy in engine/ (scripts/sync-engine.mjs puts it there before electron-builder runs), inside the
// app's ASAR archive, so it is covered by the archive's integrity check.

import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The folder that holds the engine's src/, web/ and docs/. */
export const engineRoot = ({ packaged }) => (packaged ? join(HERE, '..', 'engine') : join(HERE, '..', '..'));

/** The folder of the `three` package the 3D viewer serves, or null when it isn't there. */
export function threeDir() {
  try {
    return dirname(dirname(fileURLToPath(import.meta.resolve('three')))); // …/three/build/three.module.js
  } catch {
    return null;
  }
}

/** Where copies go when nothing else says: ~/modelmover-export, as for the MCP server. */
export const defaultOutDir = (env = process.env, home = homedir()) => env.MODELMOVER_OUT?.trim() || join(home, 'modelmover-export');

/** The folders macOS asks the person about before an app may look inside. */
export const PROTECTED_FOLDERS = ['Downloads', 'Desktop', 'Documents'];

/** Whether `dir` is inside one of them. */
export const isProtected = (dir, home = homedir()) => PROTECTED_FOLDERS.some((name) => dir.startsWith(join(home, name) + sep));

/**
 * Loads the engine and starts its server on 127.0.0.1, on a port the system picks, with a new
 * session secret that only this process knows. Resolves with what main.js needs:
 * { app, server, port, origin, secret, stateDir, recordsDir, outDir, switchBackOpen }.
 * `keychain: false` turns saved keys off (the smoke test, MODELMOVER_NO_KEYCHAIN=1); `legacy: false`
 * doesn't look for records older versions left in the home folder (the smoke test).
 * `askFirst: true` (macOS) leaves the protected folders out of that search until includeProtected()
 * is called, so nothing prompts before the person has asked for it. `desktop` answers /api/desktop
 * (see ./setup.js).
 */
export async function startEngine({ packaged, env = process.env, keychain: useKeychain = true, legacy = true, askFirst = false, desktop = null, log = () => {} }) {
  const root = engineRoot({ packaged });
  const load = (path) => import(pathToFileURL(join(root, 'src', path)).href);
  const [{ createApp }, { appStateDir, recordsDir: recordsDirFor, remoteDir, legacyRecordDirs }, { createKeychain, keychainDisabled }, { switchBackOpen }] = await Promise.all([
    load('server.js'),
    load('state.js'),
    load('keychain.js'),
    load('download-window.js'),
  ]);
  const stateDir = appStateDir(env);
  const recordsDir = recordsDirFor(env);
  const outDir = defaultOutDir(env);
  // The same keychain items as the command line (service "Model Mover"), so keys saved in either work in both.
  const keychain = useKeychain && !keychainDisabled(env) ? createKeychain({ env }) : null;
  const secret = randomBytes(32).toString('base64url');
  // One array the engine keeps a reference to: includeProtected() adds to it while the app runs.
  const found = legacy ? legacyRecordDirs({ outDir, cwd: homedir() }) : [];
  const held = askFirst ? found.filter((dir) => dir !== outDir && isProtected(dir)) : [];
  const legacyDirs = found.filter((dir) => !held.includes(dir));
  const includeProtected = () => void legacyDirs.push(...held.splice(0));
  const app = createApp({ outDir, recordsDir, legacyDirs, desktop, concurrency: 3, env, keychain, sessionToken: secret, threeDir: threeDir(), remote: { dir: remoteDir(env) } });
  await app.connectFromEnv().catch(() => null);
  const saved = await app.loadSaved({ check: true }).catch(() => null);
  if (saved?.loaded?.length) log(`Using saved keys for ${saved.loaded.length} account(s).`);
  // A port the system picks; MODELMOVER_DESKTOP_PORT asks for one (the first free from it), for tests.
  const asked = Number.parseInt(env.MODELMOVER_DESKTOP_PORT ?? '', 10);
  const { server, port } = await app.listen(asked > 0 && asked < 65536 ? asked : 0, '127.0.0.1');
  // What an earlier run left downloadable on Sketchfab is switched back once a Sketchfab account is at hand.
  app.recoverDownloads().catch(() => null);
  return { app, server, port, origin: `http://127.0.0.1:${port}`, secret, stateDir, recordsDir, outDir, keychain, switchBackOpen, includeProtected };
}
