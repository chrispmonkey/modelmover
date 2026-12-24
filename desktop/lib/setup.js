// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// What the desktop app's setup page (/welcome) needs from the app itself, served by the engine as
// /api/desktop behind the same session cookie as the rest, so the window needs no preload and no IPC.
// A short, fixed list of actions; each one that can make the system ask something runs only when the
// person presses its button. No Electron import: main.js hands in what needs it.

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { PROTECTED_FOLDERS } from './engine.js';

/** The system's own settings pages, by platform. Fixed addresses: nothing from the page goes in. */
export const SETTINGS = {
  darwin: {
    'notification-settings': 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
    'folder-settings': 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
  },
  win32: { 'notification-settings': 'ms-settings:notifications' },
};

/**
 * file             where the choices are kept: { welcomed, oldRecords }
 * includeProtected the engine starts looking for old records in the protected folders too
 * notify           sends a test notification; resolves 'sent' | 'refused' | 'unsupported' | 'unknown'
 * openSettings     opens one of SETTINGS
 */
export function createSetup({ file, platform = process.platform, home = homedir(), includeProtected, notify, openSettings, list = readdir }) {
  const kept = { welcomed: false, oldRecords: false };
  let folders = null; // what looking in them found, this run

  async function load() {
    const read = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    kept.welcomed = read?.welcomed === true;
    kept.oldRecords = read?.oldRecords === true;
  }
  async function save() {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(kept));
    await rename(`${file}.tmp`, file);
  }

  const state = () => ({ platform, welcomed: kept.welcomed, oldRecords: kept.oldRecords, folders });

  // Listing a protected folder is what makes macOS ask, and its answer is how we know what was said.
  async function lookInOldFolders() {
    folders = [];
    for (const name of PROTECTED_FOLDERS) {
      const access = await list(join(home, name)).then(
        () => 'allowed',
        (error) => (error.code === 'ENOENT' ? 'missing' : 'refused'),
      );
      folders.push({ name, access });
    }
    kept.oldRecords = true;
    includeProtected();
    await save();
    return state();
  }

  const actions = {
    done: async () => {
      kept.welcomed = true;
      await save();
      return state();
    },
    notify: async () => ({ ...state(), notification: await notify() }),
    ...(platform === 'darwin' ? { 'old-records': lookInOldFolders } : {}),
    ...Object.fromEntries(Object.entries(SETTINGS[platform] ?? {}).map(([name, url]) => [name, async () => (await openSettings(url), state())])),
  };

  return {
    load,
    seen: () => kept.welcomed,
    state,
    /** Resolves with the state after the action, or null for one there isn't. */
    act: async (name) => (Object.hasOwn(actions, name) ? actions[name]() : null),
  };
}
