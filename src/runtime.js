// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// One Model Mover app per user: `modelmover` started while one already runs opens that one instead
// of starting a second copy on the next port (`--new` starts one anyway).
//
// The running app says where it is in a runtime file, running.json in the per-user state folder
// (./state.js: ~/Library/Application Support/Model Mover on a Mac…), next to the records:
//   { version: 1, pid, port, token, startedAt }
// The token is the session secret, so the file is the user's alone: written with mode 0600 (in a
// folder made 0700), and a file that others can read, that another user owns, or that is a symbolic
// link is ignored. On Windows the folder (%APPDATA%) is already the user's alone.
//
// A file is used only once its process is alive *and* answers /api/session with that token; a file
// whose process has gone (a crash, a forced quit) is stale and removed. The app removes its own file
// when it exits, and only its own (the pid must match).

import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const RUNTIME_FILE = 'running.json';
const TOKEN = /^[A-Za-z0-9._~+/=-]{6,512}$/;

/** The runtime file in a state folder (appStateDir() of ./state.js). */
export const runtimePath = (stateDir) => join(stateDir, RUNTIME_FILE);

/** Whether `info` (lstat) is a file only this user can read: not a link, not shared, ours. */
export function privateFile(info, { platform = process.platform, uid = process.getuid?.() } = {}) {
  if (!info?.isFile() || info.isSymbolicLink?.()) return false;
  if (platform === 'win32') return true;
  if ((info.mode & 0o077) !== 0) return false;
  return uid === undefined || info.uid === uid;
}

/** A parsed runtime record, or null when it isn't one. */
export function parseRuntime(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { pid, port, token } = data;
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  return { pid, port, token, startedAt: typeof data.startedAt === 'string' ? data.startedAt : null };
}

/** Writes the runtime file: user-only, all at once (a temporary file renamed over it). */
export async function writeRuntime(path, { pid = process.pid, port, token, startedAt = new Date().toISOString() }) {
  if (!parseRuntime(JSON.stringify({ pid, port, token }))) throw new Error('Not a runtime record.');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${pid}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, 'wx', 0o600); // a new file: never one someone put there
  try {
    await handle.chmod(0o600).catch(() => {}); // whatever the umask
    await handle.writeFile(`${JSON.stringify({ version: 1, pid, port, token, startedAt })}\n`);
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * The record in the runtime file: { record } when it is one this user may trust, { stale: true }
 * when the file is there but unreadable as a record, or {} when there is none (or it isn't private).
 */
export async function readRuntime(path, options = {}) {
  const info = await lstat(path).catch(() => null);
  if (!info) return {};
  if (!privateFile(info, options)) return { unsafe: true };
  const record = parseRuntime(await readFile(path, 'utf8').catch(() => ''));
  return record ? { record } : { stale: true };
}

/** Whether a process with this id runs (one we may not signal still runs). */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** Whether a Model Mover app answers on this port with this session secret. */
export async function answers(port, token, { timeoutMs = 2000, fetchImpl = globalThis.fetch } = {}) {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/session`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    await res.body?.cancel().catch(() => {});
    return res.status === 200;
  } catch {
    return false;
  }
}

/**
 * The Model Mover app already running for this user, or null: { pid, port, token, link }. A file
 * whose process has gone, or that holds no record, is removed. One whose process lives but doesn't
 * answer (still starting, or the pid now belongs to something else) is left alone and not used.
 */
export async function findRunning(path, { alive = isAlive, probe = answers, self = process.pid, ...options } = {}) {
  const { record, stale } = await readRuntime(path, options);
  if (stale) {
    await rm(path, { force: true }).catch(() => {});
    return null;
  }
  if (!record || record.pid === self) return null;
  if (!alive(record.pid)) {
    await rm(path, { force: true }).catch(() => {});
    return null;
  }
  if (!(await probe(record.port, record.token))) return null;
  return { ...record, link: `http://localhost:${record.port}/?token=${encodeURIComponent(record.token)}` };
}

/** Removes the runtime file if it is this process's own. Synchronous, for an 'exit' handler. */
export function removeRuntimeSync(path, pid = process.pid) {
  try {
    if (!lstatSync(path).isFile()) return false;
    const record = parseRuntime(readFileSync(path, 'utf8'));
    if (record?.pid !== pid) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
