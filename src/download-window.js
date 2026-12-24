// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// "Make them downloadable just for this copy, then switch back" (Beta, off unless asked for).
//
// The one time Model Mover changes anything on a source. A Sketchfab model whose owner can't
// download it (Basic plans; Pro and up can already: https://help.sketchfab.com/en/articles/16152219)
// is made downloadable just before its own download and switched back just after, one model at a
// time, so it is downloadable by anyone for seconds, not for the whole copy.
//
// - Just in time: tried as it is first; only a model Sketchfab refuses to hand over is switched.
// - One at a time: a lock means at most one model is ever switched (see `open`).
// - Write-ahead journal, <stateDir>/download-window.json: before each change, the model's
//   original setting (isDownloadable, license) is written down; an entry is marked restored only once
//   a GET shows the original again. No key is ever written there. <stateDir> is the per-user records
//   folder (src/state.js), so it is found whatever folder the app starts from; each entry names the
//   Sketchfab account it belongs to, and only that account switches it back. A journal an older
//   version left in an export folder is adopted (see `adopt`), so a crash before an update is never
//   missed. The readable record (sketchfab-changes.csv/json) is written next to it and in the export
//   folder in use.
// - Idempotent compensation: restoring reads first and changes only what differs, so it is safe to
//   run any number of times: after each model, on pause and stop, at start-up after a crash, on
//   Ctrl+C, and from the Switch back button or `modelmover restore-downloads`.
// - Only the owner's own, published, public, free models that are not downloadable are touched:
//   never a store model, a private or password-protected one, a draft, or one that already is.
// - Each switch back costs a Sketchfab "view-only credit" on plans that have them
//   (https://help.sketchfab.com/en/articles/16152582): a model is switched only while credits are left.
//
// Sketchfab's API (https://docs.sketchfab.com/data-api/v3/swagger.json): GET /v3/models/{uid} gives
// isDownloadable and license; PATCH /v3/models/{uid} changes them; GET /v3/models/{uid}/download
// answers 400 "Model is not downloadable"; GET /v3/me/account gives viewOnlyLimit.remaining.

import { EventEmitter } from 'node:events';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { ApiError, sleep } from './http.js';
import { writeJsonAtomic } from './util.js';

export const JOURNAL_FILE = 'download-window.json';
/** The record people read and export: every change made to Sketchfab, and whether it was undone. */
export const CHANGES_FILE = 'sketchfab-changes';
export const JOURNAL_SCHEMA = 'modelmover/download-window@1';
/** Used only when Sketchfab won't make a model with no license downloadable: the most restrictive one. */
export const FALLBACK_LICENSE = 'by-nc-nd';
const STORE_LICENSES = new Set(['st', 'ed']);
const KEEP_RESTORED = 200;

/** Whether an error means "Sketchfab won't let this be downloaded", the one case the window is for. */
export const notDownloadable = (error) => error?.code === 'NOT_DOWNLOADABLE' || error?.code === 'NO_ARCHIVE';

/**
 * Where the owner changes a model's download setting by hand: its page, where Edit Properties opens
 * the Download and License settings ("Making your models downloadable":
 * https://help.sketchfab.com/en/articles/16152220).
 */
/**
 * Why a Sketchfab model with downloads off can't be made downloadable for a moment: 'forSale' (a
 * Store model), 'private' (private or password-protected) or 'draft' (never published). Null when it
 * can be. Visibility is never changed, so these stay "No download".
 */
export const cannotSwitch = ({ forSale, isPrivate, published }) => (forSale ? 'forSale' : isPrivate ? 'private' : !published ? 'draft' : null);

export const editUrl = (uid) => `https://sketchfab.com/3d-models/${uid}`;
export const licenseSlug = (license) => (license && typeof license === 'object' ? license.slug ?? null : typeof license === 'string' && license ? license : null);

/** What each stage of a model's window says, for progress lines. */
export const WINDOW_NOTES = {
  waiting: 'Waiting its turn to be made downloadable…',
  checking: 'Checking it can be made downloadable…',
  opening: 'Opening download…',
  preparing: 'Waiting for Sketchfab to prepare the file…',
  downloading: 'Downloading while it is downloadable…',
  closing: 'Switching back…',
};

// ---- in plain words: what it changes, and what to do yourself ------------------------------------

export const SKETCHFAB_HELP = {
  downloadable: 'https://help.sketchfab.com/en/articles/16152220', // Making your models downloadable
  ownDownloads: 'https://help.sketchfab.com/en/articles/16152219', // Downloading your own 3D models
  credits: 'https://help.sketchfab.com/en/articles/16152582', // Upload limits & credit system
};
/** Model Mover's own article with the same steps (the app links it; the CLI and MCP name it). */
export const FIX_HELP = { path: '/help/troubleshooting#sketchfab-doing-it-yourself', doc: 'docs/help/troubleshooting.md, “Sketchfab: doing it yourself”' };
export const LENT_LICENSE_NAME = 'CC BY-NC-ND (Attribution-NonCommercial-NoDerivs)';

/**
 * "What this changes on your Sketchfab account", said before the option can be used: on the page
 * (web/app.js says the same), before the command line's y/N, and in MCP's plan_copy and start_copy.
 */
export const DISCLOSURE = [
  'What this changes on your Sketchfab account, for each selected model with downloads off:',
  '- Download: No → Free, then back to No. Only that setting, and only while that model’s own file downloads.',
  `- License: a model with no license is lent ${LENT_LICENSE_NAME} for that moment, then set back to none. Anyone who downloads it in that moment keeps that license.`,
  '- Credits: Sketchfab counts setting Download back to No as converting a model to view-only, which uses one monthly view-only credit (Basic 10, Pro 50, Premium 200). Only as many models as you have credits are switched.',
  '- Visibility: never changed. The model stays public, as it already is. Private, password-protected, draft and Store models are never touched and stay “No download”.',
  '- How long: one model at a time, usually a few seconds each (up to about two minutes while Sketchfab prepares a large file).',
  '- Who could download it meanwhile: anyone signed in to Sketchfab who can see the model.',
  '- Pro plans and up: Sketchfab already lets you download your own models. The app tries that first and switches nothing when it works.',
  `- Record: every change is written to ${CHANGES_FILE}.csv and .json in the export folder. Anything not switched back is switched back the next time Model Mover starts with this account.`,
];

/** Step by step, to switch a model back by hand. */
export function switchBackSteps(entry) {
  const url = entry.url && entry.url.startsWith('https://sketchfab.com/') ? entry.url : editUrl(entry.uid);
  const steps = [`open ${url}`, 'click Edit Properties', 'under Download, change Free to No'];
  if (entry.licenseSet) steps.push(`under License, set it back to none if Sketchfab lets you (it was lent ${LENT_LICENSE_NAME} only for the copy; once Download is No it grants nothing)`);
  steps.push('click Save Changes');
  return `To switch it back yourself: ${steps.join(' → ')}. This uses a view-only credit. Or press Switch them back now in the app (from the command line: modelmover restore-downloads). Help: ${SKETCHFAB_HELP.downloadable}`;
}

/** Step by step, to download a model yourself (it was left as it was). */
export function downloadYourselfSteps(uid, code) {
  const url = editUrl(uid);
  if (code === 'STORE_MODEL') return `To download it yourself: as its seller, open ${url} → Download 3D Model.`;
  if (code === 'PRIVATE_MODEL' || code === 'PROTECTED_MODEL') return `To download it yourself: on Sketchfab Pro and up, open ${url} → Download 3D Model. On Basic, Sketchfab only lets public models be downloaded, and Model Mover never changes visibility.`;
  if (code === 'DRAFT_MODEL') return `To download it yourself: publish it on Sketchfab first (open ${url}), then copy it again.`;
  return `To download it yourself: on Sketchfab Pro and up, open ${url} → Download 3D Model. On Basic: open ${url} → Edit Properties → Download: Free (choose a license) → Save Changes, download it, then Edit Properties → Download: No → Save Changes (that uses a view-only credit). Help: ${SKETCHFAB_HELP.downloadable}`;
}

/**
 * What the confirmation says before a copy that switches models: how many credits it may use
 * against how many are left, which models would be left as "No download" when there aren't
 * enough (the first `remaining`, in copy order, are switched), and which would be lent a license.
 * models: [{ name, license }] in copy order. credits: { remaining, renewsAt } | null; creditsError: string | null.
 */
export function switchPlan(models, { credits = null, creditsError = null } = {}) {
  const n = models.length;
  const remaining = Number.isFinite(credits?.remaining) ? Math.max(0, credits.remaining) : null;
  const switching = remaining === null ? models : models.slice(0, remaining);
  const leftOut = remaining === null ? [] : models.slice(remaining);
  const unlicensed = switching.filter((m) => !m.license).map((m) => m.name);
  const lines = [];
  const renews = credits?.renewsAt ? ` (renews ${String(credits.renewsAt).slice(0, 10)})` : '';
  const one = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
  if (remaining !== null) {
    lines.push(`Switching back uses up to ${one(n, 'view-only credit')}; this account has ${remaining} left${renews}.`);
    if (leftOut.length) lines.push(remaining ? `Only the first ${switching.length} will be switched and copied; the other ${leftOut.length} will be left as “No download”.` : `None can be switched now, so all ${n} will be left as “No download”.`);
  } else if (creditsError) {
    lines.push(`Couldn’t read this account’s view-only credits (${creditsError}). Switching back uses up to ${one(n, 'credit')}; each model is switched only if Sketchfab then says one is left.`);
  } else {
    lines.push(`Switching back uses up to ${one(n, 'view-only credit')}; Sketchfab didn’t say how many this account has, and each model is switched only while one is left.`);
  }
  if (unlicensed.length) {
    const names = unlicensed.slice(0, 6).join(', ') + (unlicensed.length > 6 ? ` and ${unlicensed.length - 6} more` : '');
    lines.push(`${unlicensed.length === 1 ? '1 of them has' : `${unlicensed.length} of them have`} no license, and will be lent ${LENT_LICENSE_NAME} for ${unlicensed.length === 1 ? 'its' : 'their'} moment; anyone who downloads ${unlicensed.length === 1 ? 'it' : 'one'} then keeps that license: ${names}.`);
  }
  return { count: n, credits: remaining === null ? null : { remaining, renewsAt: credits?.renewsAt ?? null }, creditsError, switching: switching.length, leftOut: leftOut.map((m) => m.name), unlicensed, lines };
}

/** The account's view-only credits, for the confirmation: { credits, creditsError }. Never throws. */
export async function readCredits(client, { signal } = {}) {
  if (!client) return { credits: null, creditsError: 'Sketchfab isn’t connected' };
  try {
    const limit = (await client.account({ signal }))?.viewOnlyLimit;
    if (!limit || !Number.isFinite(limit.remaining)) return { credits: null, creditsError: null };
    return { credits: { remaining: limit.remaining, renewsAt: limit.renews_at ?? null }, creditsError: null };
  } catch (error) {
    return { credits: null, creditsError: error.message };
  }
}

const LICENSE_NAMES = { by: 'CC BY', 'by-sa': 'CC BY-SA', 'by-nd': 'CC BY-ND', 'by-nc': 'CC BY-NC', 'by-nc-sa': 'CC BY-NC-SA', 'by-nc-nd': 'CC BY-NC-ND', cc0: 'CC0', 'free-st': 'Free Standard', st: 'Standard', ed: 'Editorial' };
const licenseName = (slug) => (slug ? LICENSE_NAMES[slug] ?? slug : 'none');

/** One journal entry as a row of the change record people read. */
export function changeRow(entry) {
  const back = entry.state === 'restored';
  const gone = entry.state === 'gone';
  if (back && entry.opened === false) {
    return { model: entry.name, uid: entry.uid, link: entry.url || editUrl(entry.uid), download: 'No (Sketchfab refused the switch; unchanged)', license: entry.licenseSet ? `${licenseName(entry.original?.license)} (checked, unchanged)` : `${licenseName(entry.original?.license)} (unchanged)`, switchedOn: null, switchedBack: null, downloadableSeconds: null, now: 'Not downloadable, as before', whatToDo: downloadYourselfSteps(entry.uid) };
  }
  return {
    model: entry.name,
    uid: entry.uid,
    link: entry.url || editUrl(entry.uid),
    download: back ? 'No → Free → No' : gone ? 'No → Free (model since deleted)' : 'No → Free (still Free)',
    license: entry.licenseSet ? `${licenseName(entry.original?.license)} → ${licenseName(entry.licenseSet)} (lent)${back ? ` → ${licenseName(entry.original?.license)}` : ''}` : `${licenseName(entry.original?.license)} (unchanged)`,
    switchedOn: entry.openedAt ?? null,
    switchedBack: back ? entry.restoredAt : null,
    downloadableSeconds: Number.isFinite(entry.exposedMs) ? Math.round(entry.exposedMs / 100) / 10 : null,
    now: back ? 'Not downloadable, as before' : gone ? 'Deleted on Sketchfab' : 'Still downloadable',
    whatToDo: back || gone ? '' : switchBackSteps(entry),
  };
}

const csvCell = (v) => {
  const text = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(text) || /^[=+\-@]/.test(text) ? `"${(/^[=+\-@]/.test(text) ? "'" : '') + text.replace(/"/g, '""')}"` : text;
};
const CHANGE_COLUMNS = ['model', 'uid', 'link', 'download', 'license', 'switchedOn', 'switchedBack', 'downloadableSeconds', 'now', 'whatToDo'];
export const changesCsv = (rows) => [CHANGE_COLUMNS.join(','), ...rows.map((r) => CHANGE_COLUMNS.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';

/** "4.2 s", "1 min 5 s". */
export function seconds(ms) {
  if (!Number.isFinite(ms)) return 'a moment';
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** Of two journal entries for one model, whether `a` is the later word on it. */
function newerEntry(a, b) {
  const opened = (e) => String(e.openedAt ?? '');
  if (opened(a) !== opened(b)) return opened(a) > opened(b);
  const done = (e) => e.state === 'restored' || e.state === 'gone';
  if (done(a) !== done(b)) return done(a);
  return String(a.restoredAt ?? '') > String(b.restoredAt ?? '');
}

const windows = new Map(); // journal path → DownloadWindow, so every run in one folder shares one journal

export class DownloadWindow extends EventEmitter {
  /** The window of a folder: one per journal, whatever asks for it. `client` (a Sketchfab) updates it. */
  static for(stateDir, options = {}) {
    const path = join(resolve(stateDir), JOURNAL_FILE);
    let win = windows.get(path);
    if (!win) windows.set(path, (win = new DownloadWindow({ ...options, stateDir })));
    else {
      if (options.client && options.client !== win.client) {
        // Another Sketchfab client may be another account: who it is is asked again.
        win.client = options.client;
        win.ownerId = options.ownerId ?? null;
        win.ownerName = null;
      } else if (options.ownerId) win.ownerId = options.ownerId;
      if (options.outDir) win.outDir = resolve(options.outDir);
      for (const dir of options.legacyDirs ?? []) win.legacyDirs.add(resolve(dir));
      if (options.outDir) win.legacyDirs.add(resolve(options.outDir));
    }
    return win;
  }

  /** Every window this process has opened, for the Ctrl+C handler. */
  static all() {
    return [...windows.values()];
  }

  /**
   * client: a Sketchfab (src/sketchfab.js). ownerId: the token owner's uid (read from /me when not given).
   * readyTimeoutMs: how long to wait for Sketchfab to have the file once switched (2 minutes).
   */
  constructor({ client = null, ownerId = null, stateDir, outDir = null, legacyDirs = [], readyTimeoutMs = 120_000, pollMs = 1000, restoreAttempts = 5, restoreBackoffMs = 1000, now = () => Date.now() } = {}) {
    super();
    this.client = client;
    this.ownerId = ownerId;
    this.path = join(resolve(stateDir ?? '.'), JOURNAL_FILE);
    // The export folder in use (the readable record is written there too), and the folders where an
    // older version may have left a journal: adopted at load, and again whenever they change.
    this.outDir = outDir ? resolve(outDir) : null;
    this.legacyDirs = new Set([...legacyDirs, ...(outDir ? [outDir] : [])].map((d) => resolve(d)));
    this.readyTimeoutMs = readyTimeoutMs;
    this.pollMs = pollMs;
    this.restoreAttempts = restoreAttempts;
    this.restoreBackoffMs = restoreBackoffMs;
    this.now = now;
    this.journal = null;
    this.writes = Promise.resolve();
    this.tail = Promise.resolve(); // the lock: one model switched at a time
    this.restoring = null;
    this.beginRun();
  }

  // ---- the journal -----------------------------------------------------------------------------

  async load() {
    if (!this.journal) {
      try {
        const read = JSON.parse(await readFile(this.path, 'utf8'));
        this.journal = { ...read, entries: read.entries ?? {}, adopted: read.adopted ?? {} };
      } catch {
        this.journal = { schema: JOURNAL_SCHEMA, entries: {}, adopted: {} };
      }
    }
    await this.adopt();
    return this.journal;
  }

  /**
   * Brings in journals an older version kept in export folders (or that another process using an
   * old folder still writes). Keyed by model, so a model is never listed twice: of two entries for
   * one model, the later switch wins, and for the same switch, the one that says it was switched back.
   * A journal is read again only once it has changed (adopted[path] = its mtime), so an entry switched
   * back here isn't brought back as open from an old copy that still says so.
   */
  async adopt() {
    let changed = false;
    for (const dir of this.legacyDirs) {
      const file = join(dir, JOURNAL_FILE);
      if (file === this.path) continue;
      let mtime;
      try {
        mtime = (await stat(file)).mtimeMs;
      } catch {
        continue;
      }
      if (this.journal.adopted[file] === mtime) continue;
      let read;
      try {
        read = JSON.parse(await readFile(file, 'utf8'));
      } catch {
        continue; // half-written: tried again next time
      }
      for (const [uid, entry] of Object.entries(read?.entries ?? {})) {
        const theirs = { ...entry, uid: entry.uid ?? uid, owner: entry.owner ?? read.owner ?? null };
        const ours = this.journal.entries[uid];
        if (!ours || newerEntry(theirs, ours)) this.journal.entries[uid] = theirs;
      }
      if (!this.journal.owner && read?.owner) this.journal.owner = read.owner;
      this.journal.adopted[file] = mtime;
      changed = true;
    }
    if (changed) await this.save();
    return changed;
  }

  /** Who an entry belongs to: its own owner, else the journal's (journals before entries named one). */
  ownerOf(entry) {
    return entry.owner ?? this.journal?.owner ?? null;
  }

  /** Writes the journal (atomically, one write after the other). Rejects when it can't: callers stop. */
  save() {
    const run = async () => {
      const entries = Object.values(this.journal.entries);
      const restored = entries.filter((e) => e.state === 'restored' || e.state === 'gone').sort((a, b) => String(b.restoredAt).localeCompare(String(a.restoredAt)));
      for (const old of restored.slice(KEEP_RESTORED)) delete this.journal.entries[old.uid];
      await mkdir(dirname(this.path), { recursive: true });
      await writeJsonAtomic(this.path, {
        schema: JOURNAL_SCHEMA,
        note: 'Models Model Mover made downloadable for a moment, and whether each was switched back. Holds no key. Safe to delete once nothing is "open" or "unrestored".',
        owner: this.journal.owner ?? null,
        entries: this.journal.entries,
        adopted: this.journal.adopted ?? {},
      });
      const rows = this.changes();
      // The readable record: next to the journal, and in the export folder in use, where people look.
      const dirs = [...new Set([dirname(this.path), ...(this.outDir && rows.length ? [this.outDir] : [])])];
      for (const dir of dirs) {
        const base = join(dir, CHANGES_FILE);
        if (dir !== dirname(this.path)) await mkdir(dir, { recursive: true });
        await writeJsonAtomic(`${base}.json`, { note: 'Every change Model Mover made to Sketchfab models for “Make them downloadable just for this copy”, and whether each was switched back. No keys.', changes: rows });
        const tmp = `${base}.csv.${process.pid}.tmp`;
        await writeFile(tmp, changesCsv(rows));
        await rename(tmp, `${base}.csv`);
      }
    };
    const write = this.writes.then(run, run);
    this.writes = write.catch(() => {});
    return write;
  }

  /** Models switched and not yet seen back as they were: open now, or left after a crash or a failed restore. */
  async pending() {
    await this.load();
    return Object.values(this.journal.entries).filter((e) => e.state !== 'restored' && e.state !== 'gone');
  }

  /** The change record, oldest first: every model switched, as journal entries say. */
  changes() {
    return Object.values(this.journal?.entries ?? {})
      .filter((e) => e.state !== 'opening' || e.openedAt)
      .sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)))
      .map(changeRow);
  }

  get recordPath() {
    return join(this.outDir ?? dirname(this.path), `${CHANGES_FILE}.csv`);
  }

  /** What the page, the CLI and MCP show about models left downloadable. */
  async report() {
    const pending = await this.pending();
    return {
      pending: pending.map((e) => ({ uid: e.uid, name: e.name, state: e.state, openedAt: e.openedAt, lastError: e.lastError ?? null, editUrl: e.editUrl, url: e.url, steps: switchBackSteps(e) })),
      record: this.recordPath,
      owner: this.journal.owner ?? null,
      journal: this.path,
    };
  }

  // ---- this run's numbers ----------------------------------------------------------------------

  beginRun() {
    // budget: view-only credits left when the run's first model was switched (undefined until then):
    // the run switches at most that many, in copy order.
    this.run = { switched: 0, restored: 0, unrestored: [], windowsMs: [], open: null, refused: 0, uids: new Set(), budget: undefined };
  }

  stats() {
    const ms = this.run.windowsMs;
    return {
      switched: this.run.switched,
      restored: this.run.restored,
      leftDownloadable: this.run.unrestored.length,
      unrestored: this.run.unrestored,
      open: this.run.open,
      longestMs: ms.length ? Math.max(...ms) : null,
      averageMs: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
      // What this run changed on Sketchfab, model by model, and where the full record is.
      changes: this.changes().filter((row) => this.run.uids.has(row.uid)),
      record: this.recordPath,
    };
  }

  // ---- the lock --------------------------------------------------------------------------------

  /** Waits for the window to be free; resolves with release(). Aborting leaves the queue intact. */
  acquire(signal) {
    let release;
    const mine = new Promise((r) => (release = r));
    const prev = this.tail;
    this.tail = mine;
    return new Promise((resolveLock, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        prev.then(release); // our turn passes straight on
        reject(signal.reason ?? new ApiError('app', 0, 'STOPPED', 'Stopped.'));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      prev.then(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolveLock(release);
      });
    });
  }

  // ---- one model -------------------------------------------------------------------------------

  async owner(signal) {
    if (!this.ownerId) {
      const me = await this.client.get('/me', { signal });
      this.ownerId = me.uid;
      this.ownerName = me.username ?? null;
    }
    return this.ownerId;
  }

  /** Throws, in plain words, when this model must not be switched. `model` is the listing's record. */
  checkEligible(detail, model, ownerId) {
    const uid = detail.uid ?? model?.uid ?? model?.sourceId;
    const refuse = (code, message) => {
      const error = new ApiError('Sketchfab', 409, code, `${message} Now: unchanged, still not downloadable. ${downloadYourselfSteps(uid, code)}`);
      error.steps = downloadYourselfSteps(uid, code);
      return error;
    };
    if (detail.user?.uid && ownerId && detail.user.uid !== ownerId) throw refuse('NOT_OWNER', 'Only your own models are switched; this one belongs to someone else. Nothing was changed.');
    if (detail.isDownloadable === true) throw refuse('NO_ARCHIVE', 'Sketchfab says this model is already downloadable but gave no file. Nothing was changed.');
    const license = licenseSlug(detail.license);
    if ((detail.price ?? 0) > 0 || STORE_LICENSES.has(license)) throw refuse('STORE_MODEL', 'This model is for sale on the Sketchfab Store, so it is never made free to download. Store sellers can download their own models from Sketchfab. Nothing was changed.');
    if (detail.isPrivate === true || model?.isPrivate === true || model?.visibility === 'private') throw refuse('PRIVATE_MODEL', 'Private models are never made downloadable. On Sketchfab Pro and up you can download your own private models; on Basic, there is no way. Nothing was changed.');
    if (detail.isProtected === true) throw refuse('PROTECTED_MODEL', 'Password-protected models are never made downloadable. Nothing was changed.');
    const published = detail.isPublished === true || Boolean(detail.publishedAt) || model?.visibility === 'public' || Boolean(model?.publishedAt);
    if (!published || detail.isPublished === false || model?.visibility === 'draft') throw refuse('DRAFT_MODEL', 'Sketchfab only lets published models be downloaded, and this one is a draft. Nothing was changed.');
    const processing = detail.status?.processing;
    if (processing && processing !== 'SUCCEEDED') throw refuse('STILL_PROCESSING', 'Sketchfab is still processing this model. Try again once it is ready. Nothing was changed.');
    return license;
  }

  /** Switching back costs a view-only credit on plans that count them: only switch while one is left. */
  async checkCredits(signal, uid) {
    const help = ` Now: unchanged, still not downloadable. ${downloadYourselfSteps(uid)}`;
    let account;
    try {
      account = await this.client.account({ signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError('Sketchfab', error.status ?? 0, 'CREDITS_UNKNOWN', `Couldn’t read how many view-only credits this Sketchfab account has left (${error.message}), and switching a model back may need one. Nothing was changed.${help}`);
    }
    const limit = account?.viewOnlyLimit;
    if (limit && Number.isFinite(limit.remaining) && limit.remaining < 1) {
      const renews = limit.renews_at ? ` until ${String(limit.renews_at).slice(0, 10)}` : '';
      throw new ApiError('Sketchfab', 403, 'NO_VIEW_ONLY_CREDITS', `Switching a model back to not downloadable uses one of Sketchfab’s view-only credits, and this account has none left${renews}. It wasn’t made downloadable. Nothing was changed.${help}`);
    }
    // The run switches at most as many models as there were credits when it began (in copy order).
    if (limit && Number.isFinite(limit.remaining) && this.run.budget === undefined) this.run.budget = limit.remaining;
    if (Number.isFinite(this.run.budget) && this.run.switched >= this.run.budget) {
      throw new ApiError('Sketchfab', 403, 'NO_VIEW_ONLY_CREDITS', `This copy has already switched ${this.run.switched} models, one per view-only credit the account had when it began, so this one wasn’t made downloadable. Nothing was changed.${help}`);
    }
    return limit ?? null;
  }

  /** Polls the download links until Sketchfab has a file, with backoff, up to readyTimeoutMs. */
  async waitReady(uid, signal) {
    const deadline = this.now() + this.readyTimeoutMs;
    let delay = this.pollMs;
    for (;;) {
      try {
        const links = await this.client.downloadLinks(uid, { signal });
        if (Object.keys(links).length) return links;
      } catch (error) {
        if (!notDownloadable(error)) throw error;
      }
      if (this.now() + delay > deadline) {
        throw new ApiError('Sketchfab', 504, 'ARCHIVE_NOT_READY', `Sketchfab didn’t have the file ready within ${Math.round(this.readyTimeoutMs / 1000)} seconds of the model being made downloadable. It was switched back; try again later.`);
      }
      await sleep(delay, signal);
      delay = Math.min(delay * 2, 10_000);
    }
  }

  /**
   * Makes `model` downloadable, runs `fn` (its download), then switches it back, whatever happens.
   * Resolves with what fn resolves with. onStage(stage, info) follows: waiting · checking · opening ·
   * preparing · downloading · closing · closed (info.exposedMs) · left-open (info.lastError).
   */
  async open(model, fn, { signal, onStage = () => {} } = {}) {
    if (!this.client) throw new ApiError('app', 0, 'NO_SKETCHFAB', 'Connect Sketchfab first.');
    const uid = model.uid ?? model.sourceId;
    onStage('waiting');
    const release = await this.acquire(signal);
    let entry = null;
    let thrown = null;
    let downloaded = false;
    try {
      if (signal?.aborted) throw signal.reason;
      onStage('checking');
      await this.load();
      const ownerId = await this.owner(signal);
      const detail = await this.client.model(uid, { signal });
      let license;
      try {
        license = this.checkEligible(detail, model, ownerId);
        await this.checkCredits(signal, uid);
      } catch (error) {
        this.run.refused++;
        throw error;
      }
      if (signal?.aborted) throw signal.reason;

      // Write-ahead: the original setting is on disk before anything changes.
      this.journal.owner ??= { id: ownerId, username: this.ownerName ?? null };
      entry = {
        uid,
        owner: { id: ownerId, username: this.ownerName ?? null },
        name: model.name ?? detail.name ?? uid,
        url: detail.viewerUrl ?? `https://sketchfab.com/3d-models/${uid}`,
        editUrl: editUrl(uid),
        original: { isDownloadable: false, license },
        licenseSet: null,
        opened: false, // true once Sketchfab took the change
        state: 'opening',
        openedAt: new Date(this.now()).toISOString(),
        restoredAt: null,
        exposedMs: null,
        attempts: 0,
        lastError: null,
      };
      this.journal.entries[uid] = entry;
      this.run.uids.add(uid);
      await this.save();

      onStage('opening');
      const t0 = this.now();
      entry.t0 = t0;
      this.run.open = { uid, name: entry.name, since: entry.openedAt };
      this.emit('change');
      try {
        await this.client.patchModel(uid, { isDownloadable: true });
      } catch (error) {
        // A model with no license can't be downloadable: lend it the most restrictive one for the window.
        if (error.status !== 400 || license) throw error;
        entry.licenseSet = FALLBACK_LICENSE;
        await this.save();
        await this.client.patchModel(uid, { isDownloadable: true, license: FALLBACK_LICENSE });
      }
      entry.state = 'open';
      entry.opened = true;
      await this.save();
      this.run.switched++;

      onStage('preparing');
      await this.waitReady(uid, signal);
      onStage('downloading');
      const result = await fn();
      downloaded = true;
      return result;
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      if (entry) {
        onStage('closing');
        const result = await this.restoreEntry(entry);
        this.run.open = null;
        if (result.ok) {
          if (result.changed) this.run.restored++;
          if (entry.exposedMs !== null && result.changed) this.run.windowsMs.push(entry.exposedMs);
          onStage('closed', { exposedMs: entry.exposedMs, licenseNote: entry.licenseNote ?? null });
        } else {
          this.run.unrestored.push({ uid, name: entry.name, editUrl: entry.editUrl, error: entry.lastError, steps: switchBackSteps(entry) });
          onStage('left-open', { lastError: entry.lastError, editUrl: entry.editUrl, steps: switchBackSteps(entry) });
        }
        // A failure while it was switched says what state the model is in now, and what to do.
        if (thrown && !downloaded && thrown.code !== 'STOPPED' && !signal?.aborted && typeof thrown.message === 'string') {
          const now = result.ok ? ` Now: switched back, not downloadable, as before. ${downloadYourselfSteps(uid)}` : ` Now: STILL DOWNLOADABLE. ${switchBackSteps(entry)}`;
          thrown.message = `${thrown.message.replace(/ It was switched back; try again later\.$/, '')}${now}`;
          thrown.steps = result.ok ? downloadYourselfSteps(uid) : switchBackSteps(entry);
        }
        this.emit('change');
      }
      release();
    }
  }

  // ---- switching back --------------------------------------------------------------------------

  /** Whether Sketchfab shows the model as it was. */
  static matches(detail, entry) {
    return detail.isDownloadable === false && licenseSlug(detail.license) === entry.original.license;
  }

  /**
   * Puts one model back as the journal says it was, and checks with a GET. Reads first and changes
   * only what differs, so it is safe to repeat. Never cancelled: a stop still switches back.
   * Resolves with { ok, changed }.
   */
  async restoreEntry(entry) {
    let changed = false;
    for (let attempt = 0; attempt < this.restoreAttempts; attempt++) {
      entry.attempts = (entry.attempts ?? 0) + 1;
      try {
        let detail = await this.client.model(entry.uid);
        if (!DownloadWindow.matches(detail, entry)) {
          changed = true;
          const body = { isDownloadable: false };
          if (entry.licenseSet || licenseSlug(detail.license) !== entry.original.license) body.license = entry.original.license;
          try {
            await this.client.patchModel(entry.uid, body);
          } catch (error) {
            // Sketchfab may not take "no license" back: downloadability is what matters.
            if (!(error.status === 400 && 'license' in body && body.license === null)) throw error;
            await this.client.patchModel(entry.uid, { isDownloadable: false });
          }
          detail = await this.client.model(entry.uid);
        } else if (entry.state === 'open' || entry.state === 'unrestored') {
          changed = true; // switched, and already back (an earlier attempt's answer was lost)
        }
        if (detail.isDownloadable === false) {
          const license = licenseSlug(detail.license);
          entry.licenseNote = license === entry.original.license ? null : `Its license now reads ${license ?? 'none'} instead of ${entry.original.license ?? 'none'}; it isn’t downloadable, so the license grants nothing.`;
          return this.markRestored(entry, changed);
        }
        entry.lastError = 'Sketchfab still shows it as downloadable after switching it back.';
      } catch (error) {
        if (error.status === 404) {
          // Deleted on Sketchfab since: nothing is left to switch back.
          entry.state = 'gone';
          entry.restoredAt = new Date(this.now()).toISOString();
          await this.save().catch(() => {});
          return { ok: true, changed: false };
        }
        entry.lastError = error.message;
      }
      if (attempt < this.restoreAttempts - 1) await sleep(this.restoreBackoffMs * 2 ** attempt);
    }
    entry.state = 'unrestored';
    await this.save().catch(() => {});
    this.emit('unrestored', entry);
    return { ok: false, changed };
  }

  async markRestored(entry, changed) {
    const closed = this.now();
    if (entry.t0) entry.exposedMs = closed - entry.t0;
    else if (entry.openedAt && changed) entry.exposedMs = closed - Date.parse(entry.openedAt);
    delete entry.t0;
    entry.state = 'restored';
    entry.restoredAt = new Date(closed).toISOString();
    entry.lastError = null;
    // Left downloadable by this run and switched back since (Switch back now, restore-downloads):
    // the run's summary says so too.
    const left = this.run.unrestored.findIndex((u) => u.uid === entry.uid);
    if (left !== -1) {
      this.run.unrestored.splice(left, 1);
      this.run.restored++;
    }
    await this.save().catch(() => {});
    return { ok: true, changed };
  }

  /**
   * Switches back every model the journal says may still be downloadable (a crash, a restart, a
   * failed restore). One at a time, through the lock. Resolves with { restored, failed, checked }.
   */
  restoreAll({ now = false } = {}) {
    if (this.restoring && !now) return this.restoring;
    const job = (async () => {
      // `now`: don't wait for a model's download to finish first (Ctrl+C). Restoring is idempotent,
      // so racing that model's own switch back is harmless.
      const release = now ? () => {} : await this.acquire();
      try {
        const restored = [];
        const failed = [];
        const pending = await this.pending();
        if (pending.length && !this.client) {
          return { restored, failed: pending.map((e) => ({ uid: e.uid, name: e.name, editUrl: e.editUrl, error: 'Connect the Sketchfab account to switch it back.', steps: switchBackSteps(e) })), checked: 0, needsSketchfab: true };
        }
        // Only the account a model belongs to can switch it back; the others wait for theirs.
        let me = null;
        if (pending.some((e) => this.ownerOf(e)?.id)) me = await this.owner().catch(() => null);
        let mine = 0;
        for (const entry of pending) {
          const owner = this.ownerOf(entry);
          if (me && owner?.id && owner.id !== me) {
            failed.push({ uid: entry.uid, name: entry.name, editUrl: entry.editUrl, error: `It belongs to the Sketchfab account ${owner.username ?? owner.id}; connect that account to switch it back.`, steps: switchBackSteps(entry), otherAccount: owner });
            continue;
          }
          mine++;
          const result = await this.restoreEntry(entry);
          if (result.ok) restored.push({ uid: entry.uid, name: entry.name, changed: result.changed });
          else failed.push({ uid: entry.uid, name: entry.name, editUrl: entry.editUrl, error: entry.lastError, steps: switchBackSteps(entry) });
        }
        if (pending.length) this.emit('change');
        return { restored, failed, checked: mine };
      } finally {
        release();
        if (this.restoring === job) this.restoring = null;
      }
    })();
    if (!now) this.restoring = job;
    return job;
  }
}

/**
 * The Ctrl+C / kill guard: on SIGINT or SIGTERM, switch back what is open (at most `budgetMs`),
 * then exit. Installed once per process; `log` gets one line per model left downloadable.
 */
let guarded = false;
/**
 * Before the process ends: switches back every Sketchfab model still made downloadable, within
 * `budgetMs`. Resolves with what is still downloadable ([] when all were switched back, or none was
 * open). Used by guardSignals() here and by the desktop app when it quits.
 */
export async function switchBackOpen({ budgetMs = 20_000, log = (text) => process.stderr.write(`${text}\n`) } = {}) {
  const open = [];
  for (const win of DownloadWindow.all()) if ((await win.pending().catch(() => [])).length) open.push(win);
  if (!open.length) return [];
  log('Switching back the Sketchfab models made downloadable for this copy…');
  const timer = new Promise((r) => setTimeout(r, budgetMs).unref());
  const results = await Promise.race([Promise.all(open.map((win) => win.restoreAll({ now: true }))), timer.then(() => null)]);
  const failed = results ? results.flatMap((r) => r.failed) : (await Promise.all(open.map((w) => w.pending()))).flat();
  for (const f of failed) log(`! ${f.name} is still downloadable on Sketchfab. ${f.steps ?? switchBackSteps(f)}`);
  if (!failed.length) log('All switched back.');
  return failed;
}

export function guardSignals({ budgetMs = 20_000, log = (text) => process.stderr.write(`${text}\n`) } = {}) {
  if (guarded) return;
  guarded = true;
  let exiting = false;
  const handler = async (signal) => {
    if (exiting) process.exit(130); // a second Ctrl+C: leave now
    exiting = true;
    await switchBackOpen({ budgetMs, log });
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
}
