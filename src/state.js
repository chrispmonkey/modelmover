// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Where Model Mover remembers what it copied: one folder per user, the same whichever folder the app
// was started from and wherever its copies go.
//
//   macOS    ~/Library/Application Support/Model Mover/records/
//   Windows  %APPDATA%\Model Mover\records\
//   Linux    $XDG_STATE_HOME/modelmover/records/ (default ~/.local/state/modelmover/records/)
//   MODELMOVER_STATE_DIR overrides all three.
//
// In it:
//   manifest.json   Sketchfab → lepoly moves (uid → library, asset)
//   transfers.json  every other pair: (provider|scope|id) → (provider|scope) → destination id
//   matches.json    what the user said about a model found on the destination ("not the same model")
// Scopes carry the account (a Sketchfab username, a lepoly library, a bucket and prefix…), so one
// file holds every account pair without mixing them. No key or token is ever written here.
//
// Before this, the records sat in the copies folder (--out, default ./modelmover-export, relative to
// the folder the app was started from), so starting it from somewhere else began a fresh, empty record.
// Records found in those old places are brought in (importLegacy) and the old files are left alone.

import { homedir } from 'node:os';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeJsonAtomic } from './util.js';

/** The per-user folder for Model Mover's state. */
export function appStateDir(env = process.env, platform = process.platform, home = homedir()) {
  const override = env.MODELMOVER_STATE_DIR?.trim();
  if (override) return resolve(override.replace(/^~(?=$|[\\/])/, home));
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Model Mover');
  if (platform === 'win32') return join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'Model Mover');
  return join(env.XDG_STATE_HOME?.trim() || join(home, '.local', 'state'), 'modelmover');
}

/** The records folder inside the state folder. */
export const recordsDir = (env = process.env, platform = process.platform, home = homedir()) => join(appStateDir(env, platform, home), 'records');

/** The phone remote's folder inside the state folder (./remote.js): its certificate, paired phones, audit log. */
export const remoteDir = (env = process.env, platform = process.platform, home = homedir()) => join(appStateDir(env, platform, home), 'remote');

/**
 * The folders older versions may have left records in: the copies folder in use, the default
 * folders relative to where the app was started, and the same names in the home folder and its
 * Downloads, Desktop and Documents. Only those that exist are read.
 */
export function legacyRecordDirs({ outDir = null, cwd = process.cwd(), home = homedir() } = {}) {
  const names = ['modelmover-export', 'sketchfab-export'];
  const dirs = [outDir, ...names.map((n) => join(cwd, n)), ...names.map((n) => join(home, n)), ...['Downloads', 'Desktop', 'Documents'].flatMap((d) => names.map((n) => join(home, d, n)))];
  return [...new Set(dirs.filter(Boolean).map((d) => resolve(d)))];
}

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Brings the records of an old `file` (manifest.json or transfers.json) in `dirs` into `record`.
 * What `record` already has wins; `merge(record, old)` adds the rest and says how many it added. An
 * old file is read again only once it has changed (record.imported[path] = its mtime), so a model
 * forgotten here (removed, or deleted from the destination) isn't brought back from an old copy.
 * Resolves with the number of records added.
 */
export async function importLegacy(record, { file, dirs = [], skip = [], merge }) {
  let added = 0;
  record.imported ??= {};
  const own = new Set(skip.map((p) => resolve(p)));
  for (const dir of dirs) {
    const path = resolve(dir, file);
    if (own.has(path)) continue;
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) continue;
    if (record.imported[path] === info.mtimeMs) continue;
    const old = await readJson(path);
    if (old && typeof old === 'object') added += merge(record, old);
    record.imported[path] = info.mtimeMs;
  }
  return added;
}

/** merge() for manifest.json: items by Sketchfab uid. */
export function mergeItems(record, old) {
  let added = 0;
  record.items ??= {};
  for (const [uid, entry] of Object.entries(old.items ?? {})) {
    if (record.items[uid] || !entry || typeof entry !== 'object') continue;
    record.items[uid] = entry;
    added++;
  }
  return added;
}

/** merge() for transfers.json: transfers[sourceKey][destKey]. */
export function mergeTransfers(record, old) {
  let added = 0;
  record.transfers ??= {};
  for (const [sourceKey, targets] of Object.entries(old.transfers ?? {})) {
    for (const [destKey, entry] of Object.entries(targets ?? {})) {
      if (record.transfers[sourceKey]?.[destKey] || !entry || typeof entry !== 'object') continue;
      (record.transfers[sourceKey] ??= {})[destKey] = entry;
      added++;
    }
  }
  return added;
}

/**
 * Before writing a record another process (the app, the CLI, the MCP server) may also write: keeps
 * what that process added since this one read the file, except what this one removed (`removed`,
 * keys as "a" or "a\u0000b" for two levels). Mutates and returns `record`.
 */
export async function keepOthers(path, record, { field, removed = new Set(), depth = 1 }) {
  const disk = await readJson(path);
  const theirs = disk?.[field];
  if (!theirs || typeof theirs !== 'object') return record;
  record[field] ??= {};
  for (const [key, value] of Object.entries(theirs)) {
    if (depth === 1) {
      if (!(key in record[field]) && !removed.has(key)) record[field][key] = value;
      continue;
    }
    for (const [inner, entry] of Object.entries(value ?? {})) {
      if (record[field][key]?.[inner] || removed.has(`${key}\u0000${inner}`)) continue;
      (record[field][key] ??= {})[inner] = entry;
    }
  }
  for (const [path2, mtime] of Object.entries(disk.imported ?? {})) record.imported = { ...(record.imported ?? {}), [path2]: record.imported?.[path2] ?? mtime };
  return record;
}

// ---- what the user said about a match ----------------------------------------------------------

/**
 * matches.json: for a source scope and a destination scope, the models the user said are not the
 * same as what was found on the destination:
 *   { version: 1, rejected: { "<sourceKey>=><destKey>": { "<sourceId>": { destId, at } } } }
 */
export class MatchVerdicts {
  constructor(dir) {
    this.path = join(resolve(dir), 'matches.json');
    this.data = null;
    this.writing = Promise.resolve();
  }

  async load() {
    const data = await readJson(this.path);
    this.data = data && typeof data === 'object' ? { version: 1, rejected: data.rejected ?? {} } : { version: 1, rejected: {} };
    return this.data;
  }

  /** The destination ids rejected for each source id of the pair: Map(sourceId → Set(destId)). */
  async rejected(pairKey) {
    await this.load();
    const out = new Map();
    for (const [id, entry] of Object.entries(this.data.rejected[pairKey] ?? {})) out.set(id, new Set(entry.destIds ?? (entry.destId ? [entry.destId] : [])));
    return out;
  }

  async reject(pairKey, sourceId, destId) {
    await this.load();
    const slot = (this.data.rejected[pairKey] ??= {});
    const entry = (slot[sourceId] ??= { destIds: [], at: null });
    if (!entry.destIds.includes(destId)) entry.destIds.push(destId);
    entry.at = new Date().toISOString();
    return this.save();
  }

  async clear(pairKey, sourceId) {
    await this.load();
    if (this.data.rejected[pairKey]) delete this.data.rejected[pairKey][sourceId];
    return this.save();
  }

  save() {
    this.writing = this.writing.then(() => writeJsonAtomic(this.path, this.data)).catch(() => {});
    return this.writing;
  }
}
