// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Moves models from any source provider to any destination provider (./providers/), a few at a time:
// download → upload → process, then collections. The Sketchfab → Lepoly move of migrator.js, made
// generic.
//
// Resumable: every model that lands is recorded in <recordsDir>/transfers.json (the per-user records
// folder, ./state.js; else <stateDir>), keyed by
// (source provider, scope, id) → (destination provider, scope) → destination id. A later run skips
// what is still there, picks up models that were still processing, and for destinations without
// idempotency keys (Sketchfab) looks for the model a lost answer may have made before sending again.
//
// Emits 'items' (changed items, throttled) and 'run' (the summary), like the Migrator.

import { EventEmitter } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ApiError, sleep } from './http.js';
import { BLOCKING_CODES } from './lepoly.js';
import { explainLimit } from './plans.js';
import { formatBytes, shortHash, writeJsonAtomic } from './util.js';
import { S3_BLOCKING } from './providers/s3.js';
import { modelKey, packageBytes } from './providers/metadata.js';
import { DownloadWindow, WINDOW_NOTES, notDownloadable, seconds } from './download-window.js';
import { importLegacy, keepOthers, mergeTransfers, readJson } from './state.js';
import { findCopies, lookAtDestination, matchLine } from './detect.js';

const STOPPING = new Set([...BLOCKING_CODES, ...S3_BLOCKING, 'UNAUTHORIZED', 'DISK_FULL', 'ENOSPC']);

const blankItem = (key, model) => ({
  key,
  sourceId: model.sourceId,
  name: model.name,
  thumbnail: model.thumbnail && /^https?:/.test(model.thumbnail) ? model.thumbnail : null,
  stage: 'queued', // queued · downloading · uploading · processing · done · failed · skipped
  progress: 0,
  sizeBytes: model.sizeBytes ?? null,
  downloadedBytes: 0,
  uploadedBytes: 0,
  format: null,
  fileName: null,
  note: null,
  warnings: [],
  error: null,
  destId: null,
  destUrl: null,
});

export class Transfer extends EventEmitter {
  /**
   * source, destination: connected providers (./providers/index.js).
   * stateDir: where the work folder (and the download window's journal) live.
   * recordsDir: where transfers.json lives (default stateDir); the app, CLI and MCP server pass the
   *   per-user records folder. legacyDirs: folders an older version may have kept a transfers.json in.
   */
  constructor({ source, destination, stateDir = './modelmover-export', recordsDir = null, legacyDirs = [], concurrency = 2 }) {
    super();
    if (!source?.capabilities?.source) throw new Error(`${source?.name ?? 'That'} can't be a source.`);
    if (!destination?.capabilities?.destination) throw new Error(`${destination?.name ?? 'That'} can't be a destination.`);
    this.source = source;
    this.destination = destination;
    this.stateDir = resolve(stateDir);
    this.recordsDir = resolve(recordsDir ?? stateDir);
    this.manifestPath = join(this.recordsDir, 'transfers.json');
    this.legacyDirs = legacyDirs;
    this.removed = new Set(); // "sourceKey\u0000destKey" forgotten here: not brought back from another process's write
    this.moved = {}; // Sketchfab → Lepoly: the app's move records (manifest.json), which count too
    this.found = null; // what checkDestination() found: { matches: Map(sourceId → match), looked, capped, at }
    this.workRoot = join(this.stateDir, 'work');
    this.concurrency = concurrency;
    this.items = new Map();
    this.models = new Map();
    this.status = 'idle'; // idle · running · pausing · paused · blocked · organizing · done
    this.blocked = null;
    this.options = null;
    this.watchers = new Set();
    this.activeWorkers = 0;
    this.changed = new Set();
    this.flushTimer = null;
    this.manifest = { version: 1, transfers: {}, attempts: {} };
    this.manifestLoaded = false;
    this.manifestWrite = Promise.resolve();
    this.collectionsResult = null;
    this.cooldownUntil = 0;
    this.controller = new AbortController();
    this.windowController = new AbortController();
    this.ending = false;
    this.window = null;
  }

  /** Whether this run may make the source's models downloadable for a moment (Sketchfab only, opt-in). */
  get windowed() {
    return Boolean(this.options?.temporarilyDownloadable && this.source.id === 'sketchfab' && this.source.client);
  }

  get busy() {
    return ['running', 'pausing', 'organizing'].includes(this.status);
  }

  get destKey() {
    return `${this.destination.id}|${this.destination.scope ?? ''}`;
  }

  sourceKey(model) {
    return modelKey(this.source.id, this.source.scope, model.sourceId);
  }

  // ---- manifest ------------------------------------------------------------------------------

  async loadManifest() {
    if (this.manifestLoaded && (this.activeWorkers || this.watchers.size)) return this.manifest;
    try {
      this.manifest = JSON.parse(await readFile(this.manifestPath, 'utf8'));
    } catch {
      this.manifest = { version: 1, transfers: {}, attempts: {} };
    }
    this.manifest.transfers ??= {};
    this.manifest.attempts ??= {};
    const before = JSON.stringify(this.manifest.imported ?? {});
    await importLegacy(this.manifest, { file: 'transfers.json', dirs: [this.stateDir, ...this.legacyDirs], skip: [this.manifestPath], merge: mergeTransfers }).catch(() => 0);
    if (JSON.stringify(this.manifest.imported ?? {}) !== before) await this.saveManifest();
    if (this.source.id === 'sketchfab' && this.destination.id === 'lepoly') {
      // The app moves this pair with the migrator, whose records are manifest.json: those count too.
      this.moved = (await readJson(join(this.recordsDir, 'manifest.json')))?.items ?? {};
    }
    this.manifestLoaded = true;
    return this.manifest;
  }

  saveManifest() {
    this.manifestWrite = this.manifestWrite
      .then(() => keepOthers(this.manifestPath, this.manifest, { field: 'transfers', removed: this.removed, depth: 2 }))
      .then(() => writeJsonAtomic(this.manifestPath, this.manifest))
      .then(() => (this.manifestError = null))
      .catch((error) => (this.manifestError = error.message));
    return this.manifestWrite;
  }

  /** The manifest entry of a model for this destination, if any. */
  entry(model) {
    const own = this.manifest.transfers[this.sourceKey(model)]?.[this.destKey];
    if (own) return own;
    const moved = this.moved[model.sourceId];
    if (moved?.assetId && (!this.destination.scope || moved.libraryId === this.destination.scope)) return { state: 'done', destId: moved.assetId, url: moved.viewerUrl ?? null, name: moved.name, transferredAt: moved.migratedAt ?? null, by: 'move' };
    return null;
  }

  setEntry(model, entry) {
    const key = this.sourceKey(model);
    this.removed.delete(`${key}\u0000${this.destKey}`);
    this.manifest.transfers[key] ??= {};
    this.manifest.transfers[key][this.destKey] = entry;
  }

  /** Every recorded transfer: [{ source: { provider, scope, id }, destination: { provider, scope, id, url }, … }]. */
  async records() {
    await this.loadManifest();
    const rows = [];
    for (const [sourceKey, targets] of Object.entries(this.manifest.transfers)) {
      const [provider, scope, ...id] = sourceKey.split('|');
      for (const [destKey, entry] of Object.entries(targets)) {
        const [destProvider, ...destScope] = destKey.split('|');
        rows.push({ source: { provider, scope, id: id.join('|') }, destination: { provider: destProvider, scope: destScope.join('|'), id: entry.destId, url: entry.url }, ...entry });
      }
    }
    return rows;
  }

  // ---- events --------------------------------------------------------------------------------

  touch(item) {
    this.changed.add(item.key);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.changed.size) return;
    const items = [...this.changed].map((key) => this.items.get(key)).filter(Boolean);
    this.changed.clear();
    this.emit('items', items);
    this.emit('run', this.summary());
  }

  setStatus(status) {
    this.status = status;
    this.flush();
    this.emit('run', this.summary());
  }

  summary() {
    const counts = { queued: 0, downloading: 0, uploading: 0, processing: 0, done: 0, failed: 0, skipped: 0 };
    let totalBytes = 0;
    let downloadedBytes = 0;
    let uploadedBytes = 0;
    for (const item of this.items.values()) {
      counts[item.stage] = (counts[item.stage] ?? 0) + 1;
      const size = item.sizeBytes ?? 0;
      totalBytes += size;
      downloadedBytes += item.stage === 'done' ? size : Math.min(item.downloadedBytes, size || Infinity);
      uploadedBytes += item.stage === 'done' ? size : Math.min(item.uploadedBytes, size || Infinity);
    }
    return {
      status: this.status,
      blocked: this.blocked,
      cooldown: this.cooldownUntil > Date.now() ? { until: new Date(this.cooldownUntil).toISOString(), service: this.cooldownService } : null,
      source: { id: this.source.id, name: this.source.name, scope: this.source.scope },
      destination: { id: this.destination.id, name: this.destination.name, scope: this.destination.scope },
      options: this.options,
      total: this.items.size,
      counts,
      totalBytes,
      downloadedBytes,
      uploadedBytes,
      manifestError: this.manifestError ?? null,
      startedAt: this.startedAt ?? null,
      finishedAt: this.finishedAt ?? null,
      collections: this.collectionsResult,
      downloadWindow: this.windowed && this.window ? this.window.stats() : null,
    };
  }

  snapshot() {
    return { run: this.summary(), items: [...this.items.values()] };
  }

  /** Resolves with the summary once the run is done, blocked or paused. */
  settled() {
    if (['done', 'blocked', 'paused'].includes(this.status)) return Promise.resolve(this.summary());
    return new Promise((resolve) => {
      const listener = (summary) => {
        if (!['done', 'blocked', 'paused'].includes(summary.status)) return;
        this.off('run', listener);
        resolve(summary);
      };
      this.on('run', listener);
    });
  }

  // ---- what is already on the destination -----------------------------------------------------

  /**
   * Looks at the destination once and finds the copies of `models` there (../detect.js): exact (the
   * copy names this model as its origin) or probable (same name and size, no origin). Bounded and
   * stoppable (`signal`); `onProgress(count)` while listing. `rejected`: Map(sourceId → Set(destId))
   * the user said are other models. Resolves with { matches, looked, capped, at, error } and keeps it
   * in this.found for dryRun(). A destination that can't be listed resolves with matches empty and
   * `unavailable: true`; a failure resolves with `error` (the run doesn't depend on it).
   */
  async checkDestination(models, { signal, onProgress, rejected = new Map(), timeoutMs, libraryId } = {}) {
    try {
      const looked = await lookAtDestination(this.destination, { signal, onProgress, timeoutMs, libraryId });
      if (!looked) return (this.found = { matches: new Map(), looked: 0, capped: false, at: new Date().toISOString(), unavailable: true });
      const matches = findCopies(looked.index, models, { sourceProvider: this.source.id, rejected });
      return (this.found = { matches, looked: looked.looked, capped: looked.capped, at: looked.at });
    } catch (error) {
      if (error.code === 'CHECK_CANCELLED') throw error;
      return (this.found = { matches: new Map(), looked: 0, capped: false, at: new Date().toISOString(), error: error.message });
    }
  }

  /** "Mark as copied": records a model as already on the destination, as the copy the user pointed at. */
  async markCopied(model, { destId, url = null, name = model.name }) {
    await this.loadManifest();
    this.setEntry(model, { state: 'done', destId: String(destId), url, name, sourceUrl: model.url ?? null, transferredAt: new Date().toISOString(), markedByHand: true });
    await this.saveManifest();
    return this.entry(model);
  }

  /** Undoes markCopied (only a record the user made by hand). */
  async unmarkCopied(model) {
    await this.loadManifest();
    const key = this.sourceKey(model);
    if (!this.manifest.transfers[key]?.[this.destKey]?.markedByHand) return false;
    delete this.manifest.transfers[key][this.destKey];
    this.removed.add(`${key}\u0000${this.destKey}`);
    await this.saveManifest();
    return true;
  }

  // ---- dry run -------------------------------------------------------------------------------

  /**
   * What would happen, without moving anything: for each model, whether it would move, be skipped
   * (already there per the manifest) or fail (not the owner's, too large), and what each of its
   * fields becomes on the destination. `fields` sums it up per field across the selection.
   */
  async dryRun(models, options = {}) {
    await this.loadManifest();
    const limit = this.destination.capabilities.maxFileBytes;
    const rows = [];
    const fields = {};
    const canSwitch = options.temporarilyDownloadable === true && this.source.id === 'sketchfab';
    for (const model of models) {
      const { fields: mapping, warnings, payload } = this.destination.mapFields(model, options);
      const entry = this.entry(model);
      let action = 'transfer';
      let reason = null;
      if (!this.owns(model)) [action, reason] = ['fail', 'Not your model (only your own models move).'];
      else if (entry && ['done', 'processing'].includes(entry.state)) [action, reason] = ['skip', entry.markedByHand ? `Marked as already in ${this.destination.name}.` : `Already in ${this.destination.name} from an earlier run.`];
      else if (limit && model.sizeBytes > limit) [action, reason] = ['fail', `${formatBytes(model.sizeBytes)} is over the ${formatBytes(limit)} the destination takes per file.`];
      // Found on the destination by looking (checkDestination): skipped unless copyAgain says copy it anyway.
      const match = !entry || !['done', 'processing'].includes(entry.state) ? this.found?.matches.get(String(model.sourceId)) ?? null : null;
      if (action === 'transfer' && match) {
        if (options.copyAgain) reason = `Copies it again: ${matchLine(match, this.destination.name)}`;
        else [action, reason] = ['skip', matchLine(match, this.destination.name)];
      }
      // Practice runs never change anything: a model that would be switched is only counted.
      let temporary = false;
      if (action === 'transfer' && model.extra?.available === false) {
        if (!canSwitch) [action, reason] = ['fail', `${this.source.name} has no file to download for this model.`];
        else if (model.visibility === 'private') [action, reason] = ['fail', 'Private: Sketchfab won’t let you download it, and Model Mover never makes a private model downloadable.'];
        else if (model.visibility === 'draft') [action, reason] = ['fail', 'A draft: Sketchfab only lets published models be downloaded.'];
        else [temporary, reason] = [true, 'Not downloadable: it would be made downloadable for a moment, then switched back (unless Sketchfab already lets you, as the owner, download it).'];
      }
      for (const r of mapping) {
        fields[r.field] ??= { kept: 0, changed: 0, moved: 0, sidecar: 0, dropped: 0, to: new Set() };
        fields[r.field][r.how] = (fields[r.field][r.how] ?? 0) + (r.value === null || r.value === undefined ? 0 : 1);
        if (r.to) fields[r.field].to.add(r.to);
      }
      rows.push({
        sourceId: model.sourceId,
        name: model.name,
        sizeBytes: model.sizeBytes,
        action,
        reason,
        temporary,
        destId: entry?.destId ?? match?.destId ?? null,
        copied: entry && ['done', 'processing'].includes(entry.state) ? { how: entry.markedByHand ? 'marked' : 'record', destId: entry.destId ?? null, destName: entry.name ?? null, destUrl: entry.url ?? null } : match ? { how: match.kind, destId: match.destId, destName: match.destName, destUrl: match.destUrl, reason: match.reason, ...(match.strength ? { strength: match.strength } : {}) } : null,
        fields: mapping,
        warnings,
        preview: payload ? { name: payload.name, description: payload.description, tags: payload.tags, license: payload.license ?? null } : null,
      });
    }
    return {
      source: { id: this.source.id, name: this.source.name, scope: this.source.scope },
      destination: { id: this.destination.id, name: this.destination.name, scope: this.destination.scope },
      totals: {
        models: rows.length,
        transfer: rows.filter((r) => r.action === 'transfer').length,
        skip: rows.filter((r) => r.action === 'skip').length,
        fail: rows.filter((r) => r.action === 'fail').length,
        bytes: rows.filter((r) => r.action === 'transfer').reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0),
        ...(canSwitch ? { temporary: rows.filter((r) => r.temporary).length } : {}),
      },
      fields: Object.fromEntries(Object.entries(fields).map(([field, f]) => [field, { ...f, to: [...f.to] }])),
      dropped: Object.entries(fields).filter(([, f]) => f.dropped > 0).map(([field]) => field),
      models: rows,
    };
  }

  owns(model) {
    const me = this.source.account?.id;
    return !model.ownerId || !me || model.ownerId === me;
  }

  // ---- control -------------------------------------------------------------------------------

  /**
   * Starts moving `models` (canonical records from source.listModels()).
   * options: { format, keepFiles = false, mapCollections = true, includeTags, … (passed to mapFields) }
   */
  async start(models, options = {}) {
    if (this.busy) throw new ApiError('app', 409, 'BUSY', 'A transfer is already running.');
    this.manifestLoaded = false;
    await this.loadManifest();
    this.clearAutoResume();
    this.options = { keepFiles: false, mapCollections: true, ...options, temporarilyDownloadable: options.temporarilyDownloadable === true };
    if (this.windowed) {
      this.window = DownloadWindow.for(this.recordsDir, { client: this.source.client, ownerId: this.source.account?.id ?? null, outDir: this.stateDir, legacyDirs: this.legacyDirs });
      this.window.beginRun();
    }
    this.items.clear();
    this.models.clear();
    this.blocked = null;
    this.collectionsResult = null;
    this.startedAt = new Date().toISOString();
    this.finishedAt = null;
    this.controller = new AbortController();
    this.sourceCollections = null;
    if (this.options.mapCollections && this.source.collections) {
      // Known before anything moves, so each model carries its collections (model.json keeps them).
      try {
        this.sourceCollections = await this.source.collections();
        const names = new Map();
        for (const c of this.sourceCollections) for (const id of c.modelIds) names.set(id, [...(names.get(id) ?? []), c.name]);
        models = models.map((m) => (names.has(m.sourceId) ? { ...m, collections: [...new Set([...m.collections, ...names.get(m.sourceId)])] } : m));
      } catch (error) {
        this.collectionsResult = { error: error.message };
      }
    }
    for (const model of models) {
      const key = this.sourceKey(model);
      this.models.set(key, model);
      this.items.set(key, blankItem(key, model));
    }
    this.resume();
    return this.snapshot();
  }

  resume() {
    if (!this.options || this.status === 'running') return;
    this.clearAutoResume();
    this.blocked = null;
    if (this.controller.signal.aborted) this.controller = new AbortController();
    if (this.windowController.signal.aborted) this.windowController = new AbortController();
    this.setStatus('running');
    this.spawnWorkers();
  }

  /** Brings the workers up to `concurrency` (those still busy count). */
  spawnWorkers() {
    const workers = Math.max(1, this.concurrency) - this.activeWorkers;
    for (let i = 0; i < workers; i++) this.worker();
  }

  pause() {
    this.clearAutoResume();
    // No model is made downloadable after a pause; one being downloaded now is switched back once it lands.
    this.windowController.abort(new ApiError('app', 0, 'STOPPED', 'Paused.'));
    if (this.status === 'blocked') return this.setStatus('paused');
    if (this.status !== 'running') return;
    this.setStatus(this.activeWorkers ? 'pausing' : 'paused');
  }

  /** Stops now: aborts what is in flight (those models go back to the queue) and pauses. */
  stop() {
    this.pause();
    this.controller.abort(new ApiError('app', 0, 'STOPPED', 'Stopped.'));
  }

  /** Queues the failed models again (all, or those of `keys`); nothing else is touched. */
  retry(keys) {
    const targets = keys?.length ? keys : [...this.items.values()].filter((item) => item.stage === 'failed').map((item) => item.key);
    for (const key of targets) {
      const item = this.items.get(key);
      if (!item || item.stage !== 'failed') continue;
      Object.assign(item, { stage: 'queued', progress: 0, error: null, downloadedBytes: 0, uploadedBytes: 0 });
      this.touch(item);
    }
    // Running but with every worker gone (the last models are processing): start them again.
    if (this.status !== 'running') this.resume();
    else this.spawnWorkers();
  }

  clearAutoResume() {
    clearTimeout(this.autoResumeTimer);
    this.autoResumeTimer = null;
  }

  nextQueued() {
    for (const item of this.items.values()) if (item.stage === 'queued') return item;
    return null;
  }

  async worker() {
    this.activeWorkers++;
    try {
      while (this.status === 'running') {
        while (this.status === 'running' && this.cooldownUntil > Date.now()) await sleep(Math.min(5000, this.cooldownUntil - Date.now()));
        if (this.status !== 'running') break;
        const item = this.nextQueued();
        if (!item) break;
        item.stage = 'downloading'; // claimed before any await
        await this.moveOne(item);
      }
    } finally {
      this.activeWorkers--;
      if (this.activeWorkers === 0) this.afterWorkers();
    }
  }

  async afterWorkers() {
    if (this.status === 'pausing') return this.setStatus('paused'); // models processing keep being followed
    if (this.status !== 'running') return;
    if (this.nextQueued()) return this.spawnWorkers();
    if (this.ending) return; // another call already waits for the models processing
    this.ending = true;
    try {
      // Wait for every model processing, including those that start while waiting (a retry).
      while (this.watchers.size) {
        await Promise.allSettled([...this.watchers]);
        if (this.status !== 'running' || this.activeWorkers > 0) return;
      }
      // A model processing may have gone back to the queue (a rate limit): move it.
      if (this.nextQueued()) return this.spawnWorkers();
    } finally {
      this.ending = false;
    }
    if (this.options.mapCollections && this.sourceCollections && this.destination.ensureCollections) {
      this.setStatus('organizing');
      await this.organizeCollections().catch((error) => (this.collectionsResult = { error: error.message }));
    }
    this.finishedAt = new Date().toISOString();
    this.setStatus('done');
  }

  // ---- one model -----------------------------------------------------------------------------

  async moveOne(item) {
    const model = this.models.get(item.key);
    const signal = this.controller.signal;
    const workDir = join(this.workRoot, shortHash(item.key));
    try {
      if (!this.owns(model)) throw new ApiError('app', 403, 'NOT_OWNER', 'Only your own models move; this one belongs to someone else.');

      // Already there from an earlier run? Check it still is.
      const previous = this.entry(model);
      if (previous?.state === 'processing' && previous.destId && this.destination.waitReady) {
        Object.assign(item, { stage: 'processing', progress: 0, destId: previous.destId, destUrl: previous.url, note: 'Still processing from an earlier run.' });
        this.touch(item);
        return this.watch(item, model, previous.result ?? { id: previous.destId, url: previous.url }, { workDir });
      }
      if (previous?.state === 'done' && previous.destId && (!this.destination.exists || (await this.destination.exists(previous.destId)))) {
        Object.assign(item, { stage: 'skipped', progress: 1, destId: previous.destId, destUrl: previous.url, note: `Already in ${this.destination.name} from an earlier run.` });
        this.touch(item);
        return;
      }

      const { warnings } = this.destination.mapFields(model, this.options);
      item.warnings = warnings;
      const limit = this.destination.capabilities.maxFileBytes;
      const expected = model.formats?.[this.options.format]?.sizeBytes ?? model.sizeBytes;
      if (limit && expected > limit) throw this.tooLarge(expected, limit); // no point downloading what will be refused

      // 1. Download.
      Object.assign(item, { stage: 'downloading', progress: 0, downloadedBytes: 0 });
      this.touch(item);
      const fetchPackage = () =>
        this.source.download(model, {
          dir: join(workDir, 'files'),
          format: this.options.format,
          accept: this.destination.capabilities.formats.in,
          signal,
          onProgress: (done, total) => {
            item.downloadedBytes = done;
            if (total) item.sizeBytes = total;
            item.progress = total ? Math.min(1, done / total) : 0;
            this.touch(item);
          },
        });
      const pkg = await this.withWindow(item, model, fetchPackage, signal);
      const size = packageBytes(pkg);
      Object.assign(item, { format: pkg.format, fileName: pkg.main, sizeBytes: size, downloadedBytes: size, progress: 1, note: [pkg.note, item.windowNote].filter(Boolean).join(' ') || null });
      this.touch(item);
      if (limit && size > limit) throw this.tooLarge(size, limit);

      // 2. Upload. A destination without idempotency keys may have taken an earlier attempt whose answer was lost.
      let result = null;
      if (!this.destination.capabilities.idempotent) {
        const attempt = this.manifest.attempts[item.key]?.[this.destKey];
        if (attempt && this.destination.findUploaded) result = await this.destination.findUploaded(model, { ...this.options, since: attempt.startedAt }).catch(() => null);
        if (result) item.note = 'Found the upload of an earlier, interrupted attempt.';
        this.manifest.attempts[item.key] = { ...(this.manifest.attempts[item.key] ?? {}), [this.destKey]: { startedAt: new Date().toISOString() } };
        await this.saveManifest();
      }
      if (!result) {
        Object.assign(item, { stage: 'uploading', progress: 0, uploadedBytes: 0 });
        this.touch(item);
        try {
          result = await this.destination.upload(pkg, model, {
            ...this.options,
            workDir,
            signal,
            idempotencyKey: shortHash(item.key),
            onProgress: (done, total) => {
              item.uploadedBytes = done;
              item.progress = total ? Math.min(1, done / total) : 0;
              this.touch(item);
            },
          });
        } catch (error) {
          // A clear refusal made nothing: forget the attempt, so a retry doesn't go looking for it.
          if (error?.status >= 400 && error.status < 500 && this.manifest.attempts[item.key]) {
            delete this.manifest.attempts[item.key][this.destKey];
            await this.saveManifest();
          }
          throw error;
        }
      }
      Object.assign(item, { destId: result.id, destUrl: result.url ?? null, uploadedBytes: item.sizeBytes ?? 0 });
      if (this.manifest.attempts[item.key]) delete this.manifest.attempts[item.key][this.destKey];

      // 3. Processing, followed without holding up the next download.
      if (result.pending && this.destination.waitReady) {
        this.setEntry(model, this.entryFor(item, model, result, 'processing'));
        await this.saveManifest();
        Object.assign(item, { stage: 'processing', progress: 0 });
        this.touch(item);
        this.watch(item, model, result, { workDir });
      } else {
        await this.finish(item, model, result, { workDir });
      }
    } catch (error) {
      this.fail(item, error, signal);
      if (!this.options.keepFiles && !signal.aborted) await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Downloads as the model is; when the source won't hand it over and the run allows it, again inside
   * the download window (made downloadable just before, switched back just after; download-window.js).
   */
  async withWindow(item, model, fetchPackage, signal) {
    item.windowNote = null;
    try {
      return await fetchPackage();
    } catch (error) {
      if (!this.windowed || !notDownloadable(error) || signal.aborted) throw error;
    }
    // Either signal ends the wait for the window: Stop (everything) or Pause (no new window).
    const both = AbortSignal.any([signal, this.windowController.signal]);
    return this.window.open(model, () => fetchPackage(), {
      signal: both,
      onStage: (stage, info = {}) => {
        item.window = stage;
        if (WINDOW_NOTES[stage]) item.note = WINDOW_NOTES[stage];
        if (stage === 'closed') {
          item.exposedMs = info.exposedMs ?? null;
          item.windowNote = [`Made downloadable for ${seconds(info.exposedMs)}, then switched back.`, info.licenseNote].filter(Boolean).join(' ');
          item.note = item.windowNote;
        }
        if (stage === 'left-open') {
          item.leftDownloadable = { editUrl: info.editUrl, error: info.lastError, steps: info.steps };
          item.windowNote = `Still downloadable on Sketchfab: switching it back failed (${info.lastError}). ${info.steps}`;
          item.note = item.windowNote;
        }
        this.touch(item);
      },
    });
  }

  entryFor(item, model, result, state) {
    const { location, retryAfter, versionId } = result;
    return {
      state,
      name: model.name,
      sourceUrl: model.url ?? null,
      destId: result.id,
      url: result.url ?? null,
      result: { id: result.id, url: result.url ?? null, location, retryAfter, versionId, pending: Boolean(result.pending) },
      format: item.format,
      fileName: item.fileName,
      sizeBytes: item.sizeBytes,
      transferredAt: state === 'done' ? new Date().toISOString() : null,
    };
  }

  watch(item, model, result, { workDir }) {
    // This run's signal: a stop followed at once by a resume makes a new one, which says nothing about this watch.
    const signal = this.controller.signal;
    const watcher = (async () => {
      try {
        let ticks = 0;
        const ready = await this.destination.waitReady(result, {
          signal,
          onTick: (v) => {
            ticks++;
            item.progress = v?.processing === 'ready' || v?.processing === 'succeeded' ? 1 : Math.min(0.92, 1 - 0.85 ** ticks);
            this.touch(item);
          },
        });
        await this.finish(item, model, { ...result, ...ready, pending: false }, { workDir });
      } catch (error) {
        this.fail(item, error, signal);
        if (item.stage === 'failed') {
          // A failed processing: forget the copy so a retry sends the file again. Not when the model
          // went back to the queue (stopped, a rate limit, a blocked account): the copy is still
          // there, and the next try follows it instead of sending it again.
          const entry = this.entry(model);
          if (entry) entry.state = 'failed';
          await this.saveManifest();
        }
      }
    })().finally(() => this.watchers.delete(watcher));
    this.watchers.add(watcher);
    return watcher;
  }

  async finish(item, model, result, { workDir }) {
    this.setEntry(model, this.entryFor(item, model, result, 'done'));
    await this.saveManifest();
    Object.assign(item, { stage: 'done', progress: 1, destId: result.id, destUrl: result.url ?? item.destUrl });
    this.touch(item);
    if (!this.options.keepFiles) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }

  tooLarge(sizeBytes, limit) {
    const lepoly = this.destination.id === 'lepoly';
    const plan = this.destination.plan ?? {};
    return new ApiError(this.destination.name, 403, lepoly ? 'PLAN_UPLOAD_TOO_LARGE' : 'UPLOAD_TOO_LARGE', `This file is ${formatBytes(sizeBytes)}; ${this.destination.name}${plan.name ? ` ${plan.name}` : ''} takes files up to ${formatBytes(limit)}.`, {
      details: lepoly ? { tier: plan.tier, upgradeTo: plan.upgradeTo, limit: { name: 'maxUploadBytes', value: limit } } : { limit },
    });
  }

  /** `signal`: the one the failed step ran with (a resume after a stop has made a new one since). */
  fail(item, error, signal = this.controller.signal) {
    const stage = item.stage === 'uploading' ? 'upload' : item.stage === 'processing' ? 'process' : 'download';
    const apiError = error instanceof ApiError ? error : null;
    const code = apiError?.code ?? error?.code ?? 'ERROR';
    if (signal.aborted || (code === 'STOPPED' && this.windowController.signal.aborted)) {
      // Stopped by hand (or paused before its download window opened): back in the queue, as if it never started.
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0 });
      return this.touch(item);
    }
    if (code === 'RATE_LIMITED' && (item.rateLimited ?? 0) < 6) {
      item.rateLimited = (item.rateLimited ?? 0) + 1;
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0, note: `${apiError?.service ?? 'The service'} asked to slow down; trying again shortly.` });
      this.touch(item);
      const rest = apiError?.retryAfter > 0 ? Math.min(15 * 60_000, apiError.retryAfter * 1000) : Math.min(15 * 60_000, 60_000 * 2 ** item.rateLimited);
      this.cooldownUntil = Math.max(this.cooldownUntil ?? 0, Date.now() + rest);
      this.cooldownService = apiError?.service ?? null;
      this.emit('run', this.summary());
      // From a model processing, with every worker gone: someone has to pick it up again.
      if (this.status === 'running' && !this.activeWorkers) this.spawnWorkers();
      return;
    }
    if (STOPPING.has(code)) {
      // The account, plan or keys are the problem, not this model: put it back and stop the queue.
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0 });
      this.touch(item);
      const explained = apiError ? explainLimit(apiError) : null;
      this.blocked = { code, message: error.message, details: apiError?.details ?? null, service: apiError?.service ?? null, explained, autoResumeAt: null };
      if (explained?.waits && !this.autoResumeTimer) {
        const delay = code === 'API_QUOTA_EXCEEDED' ? msUntilUtcMidnight() + 60_000 : 60 * 60 * 1000;
        this.blocked.autoResumeAt = new Date(Date.now() + delay).toISOString();
        this.autoResumeTimer = setTimeout(() => {
          this.autoResumeTimer = null;
          if (this.status === 'blocked') this.resume();
        }, delay);
        this.autoResumeTimer.unref?.();
      }
      this.setStatus('blocked');
      return;
    }
    Object.assign(item, {
      stage: 'failed',
      error: { stage, code, message: error?.message ?? String(error), requestId: apiError?.requestId ?? null, explained: apiError ? explainLimit(apiError) : null },
    });
    this.touch(item);
  }

  // ---- collections ---------------------------------------------------------------------------

  /** The source's collections on the destination, holding the models of this run that are there. */
  async organizeCollections() {
    const destIdOf = new Map();
    for (const item of this.items.values()) if ((item.stage === 'done' || item.stage === 'skipped') && item.destId) destIdOf.set(item.sourceId, item.destId);
    const wanted = this.sourceCollections
      .map((c) => ({ name: c.name, description: c.description ?? '', destIds: [...new Set(c.modelIds.map((id) => destIdOf.get(id)).filter(Boolean))] }))
      .filter((c) => c.destIds.length);
    this.collectionsResult = wanted.length ? await this.destination.ensureCollections(wanted) : { made: [] };
  }

  /** Removes models from the destination and forgets them (keys: sourceKey of each; default: none). */
  async removeFromDestination(keys) {
    if (this.busy) throw new ApiError('app', 409, 'BUSY', 'Pause the transfer before removing models.');
    if (!this.destination.removeModel) throw new ApiError('app', 405, 'CANNOT_REMOVE', `${this.destination.name} models can't be removed from here.`);
    this.manifestLoaded = false;
    await this.loadManifest();
    const removed = [];
    const failed = [];
    for (const key of keys) {
      const entry = this.manifest.transfers[key]?.[this.destKey];
      if (!entry) continue;
      try {
        await this.destination.removeModel(entry.destId);
        delete this.manifest.transfers[key][this.destKey];
        this.removed.add(`${key}\u0000${this.destKey}`);
        removed.push(key);
      } catch (error) {
        failed.push({ key, code: error.code ?? 'ERROR', message: error.message });
      }
    }
    await this.saveManifest();
    return { removed, failed };
  }
}

function msUntilUtcMidnight() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
}
