// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
import { EventEmitter } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError, sleep } from './http.js';
import { BLOCKING_CODES, LEPOLY_EXTENSIONS } from './lepoly.js';
import { SKETCHFAB_FORMATS } from './sketchfab.js';
import { buildDescription, defaultOutDir, fileNameFromUrl, formatBytes, safeName, shortHash, writeJsonAtomic } from './util.js';
import { optimizeGlb } from './optimize.js';
import { explainLimit } from './plans.js';
import { DownloadWindow, WINDOW_NOTES, notDownloadable, seconds } from './download-window.js';
import { importLegacy, keepOthers, mergeItems, readJson } from './state.js';
import { canonicalModel } from './providers/metadata.js';

export const FORMATS = {
  glb: { label: 'GLB', detail: 'One file with its textures inside.' },
  source: { label: 'Original upload', detail: 'The file you uploaded to Sketchfab.' },
  gltf: { label: 'glTF', detail: 'glTF with separate textures, zipped.' },
  usdz: { label: 'USDZ', detail: 'Apple’s AR format.' },
};

/** Which archive to send: the format asked for, else the next one Lepoly accepts. */
export function chooseArchive(links, preferred = 'glb') {
  const order = [preferred, ...SKETCHFAB_FORMATS.filter((format) => format !== preferred)];
  for (const format of order) {
    const link = links[format];
    if (!link?.url) continue;
    const fileName = fileNameFromUrl(link.url, `model.${format === 'source' || format === 'gltf' ? 'zip' : format}`);
    if (LEPOLY_EXTENSIONS.includes(extname(fileName).toLowerCase())) {
      return { format, url: link.url, size: link.size, fileName, fellBack: format !== preferred };
    }
  }
  return null;
}

/** A Sketchfab model as the move lists it, as a canonical record (practice runs, "already copied"). */
export function canonicalFromMove(model) {
  const sizes = Object.values(model.archives ?? {}).map((a) => a.size).filter(Number.isFinite);
  return canonicalModel({
    sourceProvider: 'sketchfab',
    sourceId: model.uid,
    name: model.name,
    description: model.description,
    tags: model.tags,
    categories: model.categories,
    license: model.license,
    url: model.viewerUrl,
    sizeBytes: model.archives?.glb?.size ?? (sizes.length ? Math.max(...sizes) : null),
    formats: Object.fromEntries(Object.entries(model.archives ?? {}).map(([f, a]) => [f, { sizeBytes: a.size }])),
    thumbnail: model.thumbnail,
    createdAt: model.createdAt,
    visibility: model.isPrivate ? 'private' : model.publishedAt ? 'public' : 'draft',
    extra: { available: model.available, faceCount: model.faceCount },
  });
}

const blankItem = (model) => ({
  uid: model.uid,
  name: model.name,
  thumbnail: model.thumbnail,
  task: 'move', // move · upgrade (send the full-quality file as a new version)
  stage: 'queued', // queued · downloading · uploading · processing · done · failed · skipped
  progress: 0, // 0..1 inside the current stage
  sizeBytes: null,
  downloadedBytes: 0,
  uploadedBytes: 0,
  format: null,
  fileName: null,
  note: null,
  error: null,
  assetId: null,
  viewerUrl: null,
  quality: null, // full · optimized
  optimized: null, // { fromBytes, toBytes, trianglesBefore, trianglesAfter }
});

/**
 * Moves models from Sketchfab to a Lepoly library, a few at a time.
 *
 * Emits 'items' (an array of changed items, throttled) and 'run' (the run summary).
 * Everything that landed is recorded in <recordsDir>/manifest.json, so a run can stop at any point
 * and the next one skips what is already in Lepoly. recordsDir is the per-user records folder
 * (./state.js; the app, the CLI and the MCP server pass it), else outDir. `legacyDirs`: folders an
 * older version may have kept a manifest.json in, brought in once (state.js importLegacy).
 */
export class Migrator extends EventEmitter {
  constructor({ sketchfab, lepoly, outDir = defaultOutDir(), recordsDir = null, legacyDirs = [], concurrency = 3 }) {
    super();
    this.sketchfab = sketchfab;
    this.lepoly = lepoly;
    this.outDir = resolve(outDir);
    this.recordsDir = resolve(recordsDir ?? outDir);
    this.manifestPath = join(this.recordsDir, 'manifest.json');
    this.legacyDirs = legacyDirs;
    this.removed = new Set(); // uids forgotten by this process: not brought back from another's write
    this.copied = new Map(); // uid → the same pair's copies recorded by the generic transfer (transfers.json)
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
    this.manifest = { version: 1, items: {} };
    this.collectionsPromise = null;
    this.collectionsResult = null;
    this.startedAt = null;
    this.finishedAt = null;
    this.manifestLoaded = false;
    this.manifestWrite = Promise.resolve();
    this.autoResumeTimer = null;
    this.window = null; // the download window, when the run makes models downloadable for a moment
    this.windowController = new AbortController();
  }

  get busy() {
    return ['running', 'pausing', 'organizing'].includes(this.status);
  }

  async loadManifest() {
    // While models are in flight, memory is ahead of the disk: never trade it for an older copy.
    if (this.manifestLoaded && (this.activeWorkers || this.watchers.size)) return this.manifest;
    try {
      this.manifest = JSON.parse(await readFile(this.manifestPath, 'utf8'));
      this.manifest.items ??= {};
    } catch {
      this.manifest = { version: 1, items: {} };
    }
    // Moves recorded where older versions kept them (the copies folder of the day): brought in once.
    const before = JSON.stringify(this.manifest.imported ?? {});
    await importLegacy(this.manifest, { file: 'manifest.json', dirs: [this.outDir, ...this.legacyDirs], skip: [this.manifestPath], merge: mergeItems }).catch(() => 0);
    if (JSON.stringify(this.manifest.imported ?? {}) !== before) await this.saveManifest();
    // The same pair copied by the CLI or the MCP server (the generic transfer): those count too.
    this.copied = new Map();
    const transfers = await readJson(join(this.recordsDir, 'transfers.json'));
    for (const [sourceKey, targets] of Object.entries(transfers?.transfers ?? {})) {
      if (!sourceKey.startsWith('sketchfab|')) continue;
      const uid = sourceKey.split('|').slice(2).join('|');
      for (const [destKey, entry] of Object.entries(targets ?? {})) {
        if (!destKey.startsWith('lepoly|') || entry?.state !== 'done' || !entry.destId) continue;
        this.copied.set(uid, [...(this.copied.get(uid) ?? []), { name: entry.name, libraryId: destKey.slice('lepoly|'.length), assetId: entry.destId, viewerUrl: entry.url ?? null, format: entry.format ?? null, sizeBytes: entry.sizeBytes ?? null, migratedAt: entry.transferredAt ?? null, by: 'transfer' }]);
      }
    }
    this.manifestLoaded = true;
    return this.manifest;
  }

  /** Writes the manifest; writes queue one behind the other. Never rejects. */
  saveManifest() {
    this.manifestWrite = this.manifestWrite
      .then(() => keepOthers(this.manifestPath, this.manifest, { field: 'items', removed: this.removed }))
      .then(() => writeJsonAtomic(this.manifestPath, this.manifest))
      .then(() => (this.manifestError = null))
      .catch((error) => (this.manifestError = error.message));
    return this.manifestWrite;
  }

  /** The manifest entry of a model already moved into this library, if any (or a copy the CLI or MCP server made). */
  migratedEntry(uid, libraryId) {
    const entry = this.manifest.items[uid];
    if (entry && (!libraryId || entry.libraryId === libraryId)) return entry;
    return this.copied.get(uid)?.find((copy) => !libraryId || copy.libraryId === libraryId) ?? null;
  }

  /**
   * The record of a model in any of `libraryIds` (the connected account's libraries), else null: what
   * the catalog shows as "In Lepoly". Without libraryIds, any record.
   */
  recordIn(uid, libraryIds = null) {
    const fits = (entry) => entry && (!libraryIds || !entry.libraryId || libraryIds.has(entry.libraryId));
    const entry = this.manifest.items[uid];
    if (fits(entry)) return entry;
    return this.copied.get(uid)?.find(fits) ?? null;
  }

  /** "Mark as copied": records a model as already in the library, as the asset the user pointed at. */
  async markCopied(uid, { libraryId, assetId, name, viewerUrl = null, sketchfabUrl = null }) {
    await this.loadManifest();
    this.removed.delete(uid);
    this.manifest.items[uid] = { name, sketchfabUrl, libraryId, assetId, viewerUrl, markedByHand: true, migratedAt: new Date().toISOString() };
    await this.saveManifest();
    return this.manifest.items[uid];
  }

  /** Undoes markCopied (only a record the user made by hand). */
  async unmarkCopied(uid) {
    await this.loadManifest();
    if (!this.manifest.items[uid]?.markedByHand) return false;
    delete this.manifest.items[uid];
    this.removed.add(uid);
    await this.saveManifest();
    return true;
  }

  // ---- events ---------------------------------------------------------------------------------

  touch(item) {
    this.changed.add(item.uid);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.changed.size) return;
    const items = [...this.changed].map((uid) => this.items.get(uid)).filter(Boolean);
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
      const size = item.sizeBytes ?? this.estimateSize(item.uid);
      totalBytes += size;
      downloadedBytes += item.stage === 'done' ? size : Math.min(item.downloadedBytes, size);
      uploadedBytes += item.stage === 'done' ? size : Math.min(item.uploadedBytes, size);
    }
    return {
      status: this.status,
      blocked: this.blocked,
      cooldown: this.cooldownUntil > Date.now() ? { until: new Date(this.cooldownUntil).toISOString(), service: this.cooldownService } : null,
      options: this.options,
      outDir: this.outDir,
      total: this.items.size,
      counts,
      totalBytes,
      downloadedBytes,
      uploadedBytes,
      task: this.options?.task ?? 'move',
      heldBack: this.heldBack(),
      manifestError: this.manifestError ?? null,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      collections: this.collectionsResult,
      downloadWindow: this.window && this.options?.temporarilyDownloadable ? this.window.stats() : null,
    };
  }

  /** Models in Lepoly as an optimized copy whose full-quality file waits on this computer. */
  heldBack() {
    let count = 0;
    let bytes = 0;
    for (const entry of Object.values(this.manifest.items)) {
      if (entry.heldBack && !entry.upgradedAt) {
        count++;
        bytes += entry.heldBack.sizeBytes ?? 0;
      }
    }
    return { count, bytes };
  }

  snapshot() {
    return { run: this.summary(), items: [...this.items.values()] };
  }

  estimateSize(uid) {
    const archives = this.models.get(uid)?.archives ?? {};
    return archives[this.options?.format ?? 'glb']?.size ?? archives.glb?.size ?? 0;
  }

  // ---- control --------------------------------------------------------------------------------

  /**
   * Starts moving `models` (normalized Sketchfab models) into `libraryId`.
   * options: { libraryId, format, keepFiles, includeTags, mapCollections, quality: 'full' | 'optimized', plan,
   *   temporarilyDownloadable (Beta: make models Sketchfab won't let you download downloadable for a
   *   moment each, then switch them back; see download-window.js) }
   */
  async start(models, options) {
    if (this.busy) throw new Error('A move is already running.');
    await this.loadManifest();
    this.clearAutoResume();
    this.options = { task: 'move', format: 'glb', keepFiles: true, includeTags: true, mapCollections: true, quality: 'full', plan: null, ...options, temporarilyDownloadable: options?.temporarilyDownloadable === true };
    if (!this.options.libraryId) throw new Error('Choose a Lepoly library first.');
    if (this.options.temporarilyDownloadable) {
      this.window = DownloadWindow.for(this.recordsDir, { client: this.sketchfab, outDir: this.outDir, legacyDirs: this.legacyDirs });
      this.window.beginRun();
    }
    this.items.clear();
    this.models.clear();
    this.blocked = null;
    this.collectionsResult = null;
    this.startedAt = new Date().toISOString();
    this.finishedAt = null;
    for (const model of models) {
      this.models.set(model.uid, model);
      const item = blankItem(model);
      item.sizeBytes = model.archives?.[this.options.format]?.size ?? model.archives?.glb?.size ?? null;
      if (!model.available && !this.options.temporarilyDownloadable) {
        Object.assign(item, { stage: 'failed', error: { stage: 'download', code: 'NO_ARCHIVE', message: 'Sketchfab has no downloadable file for this model.' } });
      }
      this.items.set(model.uid, item);
    }
    if (this.options.mapCollections) {
      this.collectionsPromise = this.sketchfab.collectionsWithModels().catch((error) => ({ error }));
    }
    this.resume();
    return this.snapshot();
  }

  resume() {
    if (!this.options) return;
    if (this.status === 'running') return;
    this.clearAutoResume();
    this.blocked = null;
    if (this.windowController.signal.aborted) this.windowController = new AbortController();
    this.setStatus('running');
    this.startWorkers();
  }

  /** Brings the workers up to `concurrency`. */
  startWorkers() {
    const workers = Math.max(1, this.concurrency) - this.activeWorkers;
    for (let i = 0; i < workers; i++) this.worker();
  }

  clearAutoResume() {
    clearTimeout(this.autoResumeTimer);
    this.autoResumeTimer = null;
  }

  pause() {
    this.clearAutoResume();
    // No model is made downloadable after a pause; one being downloaded now is switched back once it lands.
    this.windowController.abort(new ApiError('app', 0, 'STOPPED', 'Paused.'));
    if (this.status === 'blocked') return this.setStatus('paused');
    if (this.status !== 'running') return;
    this.setStatus(this.activeWorkers ? 'pausing' : 'paused');
  }

  retry(uids) {
    const targets = uids?.length ? uids : [...this.items.values()].filter((item) => item.stage === 'failed').map((item) => item.uid);
    for (const uid of targets) {
      const item = this.items.get(uid);
      const model = this.models.get(uid);
      if (!item || item.stage !== 'failed' || !(model?.available || this.options?.temporarilyDownloadable)) continue;
      Object.assign(item, { stage: 'queued', progress: 0, error: null, downloadedBytes: 0, uploadedBytes: 0 });
      this.touch(item);
    }
    // Still running but the workers may have stopped (the last models are processing): start them again.
    if (this.status !== 'running') this.resume();
    else this.startWorkers();
  }

  nextQueued() {
    for (const item of this.items.values()) if (item.stage === 'queued') return item;
    return null;
  }

  async worker() {
    this.activeWorkers++;
    try {
      while (this.status === 'running') {
        // Resting after a rate limit: wait it out here, still able to pause.
        while (this.status === 'running' && this.cooldownUntil > Date.now()) await sleep(Math.min(5000, this.cooldownUntil - Date.now()));
        if (this.status !== 'running') break;
        const item = this.nextQueued();
        if (!item) break;
        const task = item.task;
        item.stage = 'downloading'; // claim it before any await
        await (task === 'upgrade' ? this.upgradeOne(item) : this.moveOne(item));
      }
    } finally {
      this.activeWorkers--;
      if (this.activeWorkers === 0) this.afterWorkers();
    }
  }

  async afterWorkers() {
    if (this.status === 'pausing') return this.setStatus('paused');
    if (this.status !== 'running') return;
    // A model was queued again while the last worker stopped (a retry, or a rate limit while it was
    // processing): nobody would take it, so start the workers again.
    if (this.nextQueued()) return this.startWorkers();
    await Promise.allSettled([...this.watchers]);
    if (this.status !== 'running' || this.activeWorkers > 0) return;
    if (this.nextQueued()) return this.startWorkers();
    if (this.options.mapCollections) {
      this.setStatus('organizing');
      await this.organizeCollections().catch((error) => {
        this.collectionsResult = { error: error.message };
      });
    }
    await this.manifestWrite; // the record is on disk before the run says it is over
    if (this.status !== 'running' && this.status !== 'organizing') return;
    this.finishedAt = new Date().toISOString();
    this.setStatus('done');
  }

  // ---- one model ------------------------------------------------------------------------------

  modelDir(model) {
    return join(this.outDir, 'models', `${safeName(model.name)}-${model.uid.slice(0, 8)}`);
  }

  async moveOne(item) {
    const model = this.models.get(item.uid);
    const { libraryId } = this.options;
    try {
      // Already in this library (a previous run)? Check it still exists, then skip.
      const previous = this.migratedEntry(item.uid, libraryId);
      if (previous && (await this.lepoly.assetExists(previous.assetId))) {
        Object.assign(item, { stage: 'skipped', progress: 1, assetId: previous.assetId, viewerUrl: previous.viewerUrl, format: previous.format, note: 'Already in Lepoly from an earlier run.' });
        this.touch(item);
        return;
      }

      // 1. Download from Sketchfab.
      item.stage = 'downloading';
      item.progress = 0;
      this.touch(item);
      const optimize = this.options.quality === 'optimized';
      const maxUpload = this.options.plan?.maxUploadBytes;
      // An optimized model keeps its full-quality file here to send later, whatever keepFiles says.
      const keep = this.options.keepFiles || optimize;
      const dir = keep ? this.modelDir(model) : join(tmpdir(), 'modelmover', item.uid);
      const fetchArchive = async (signal) => {
        const links = await this.sketchfab.downloadLinks(item.uid, { signal });
        const archive = chooseArchive(links, optimize ? 'glb' : this.options.format);
        if (!archive) throw new ApiError('Sketchfab', 404, 'NO_ARCHIVE', 'Sketchfab has no downloadable file Lepoly accepts for this model.');
        item.format = archive.format;
        item.fileName = archive.fileName;
        if (archive.fellBack) item.note = `No ${FORMATS[this.options.format]?.label ?? this.options.format} on Sketchfab, sent ${FORMATS[archive.format].label} instead.`;
        if (maxUpload && archive.size > maxUpload && !(optimize && archive.format === 'glb')) {
          throw this.tooLarge(archive.size); // no point downloading what Lepoly will refuse
        }
        const filePath = join(dir, archive.fileName);
        const downloadedBytes = await this.download(item, archive, filePath);
        return { archive, filePath, downloadedBytes };
      };
      const { archive, filePath, downloadedBytes } = await this.withWindow(item, model, fetchArchive);
      item.sizeBytes = downloadedBytes;
      if (keep) await this.saveSidecars(model, dir);

      // 1b. Optimize: a smaller copy to send now; the original waits on disk.
      let send = { path: filePath, fileName: archive.fileName, sizeBytes: downloadedBytes };
      item.quality = 'full';
      if (optimize && archive.format === 'glb') {
        item.note = 'Optimizing…';
        this.touch(item);
        const fileName = archive.fileName.replace(/\.glb$/i, '') + '.optimized.glb';
        const result = await optimizeGlb(filePath, join(dir, fileName));
        send = { path: join(dir, fileName), fileName, sizeBytes: result.outputBytes };
        item.quality = 'optimized';
        item.optimized = { fromBytes: result.inputBytes, toBytes: result.outputBytes, trianglesBefore: result.trianglesBefore, trianglesAfter: result.trianglesAfter };
        item.note = `Optimized: ${formatBytes(result.inputBytes)} → ${formatBytes(result.outputBytes)}. Full quality waits on this computer.`;
        item.sizeBytes = send.sizeBytes;
      } else if (optimize) {
        item.note = `No GLB on Sketchfab to optimize; sent the ${FORMATS[archive.format].label} at full quality.`;
      }
      if (maxUpload && send.sizeBytes > maxUpload) throw this.tooLarge(send.sizeBytes);
      const sizeBytes = send.sizeBytes;

      // 2. Upload to Lepoly.
      item.stage = 'uploading';
      item.progress = 0;
      this.touch(item);
      const keyBase = `sf2lp-${item.uid}-${libraryId}-${archive.format}${item.quality === 'optimized' ? '-opt' : ''}-${sizeBytes}`;
      const upload = await this.lepoly.stage(libraryId, { fileName: send.fileName, sizeBytes, idempotencyKey: `${keyBase}-stage` });
      await this.lepoly.sendFile(upload, send.path, (n) => {
        item.uploadedBytes = Math.max(0, item.uploadedBytes + n);
        item.progress = sizeBytes ? Math.min(1, item.uploadedBytes / sizeBytes) : 1;
        this.touch(item);
      });
      item.uploadedBytes = sizeBytes;
      const body = {
        uploadId: upload.id,
        name: model.name.slice(0, 200),
        description: buildDescription(model, { includeTags: this.options.includeTags }),
        note:
          item.quality === 'optimized'
            ? `Imported from Sketchfab (${model.uid}), optimized: textures up to 2048 px, ${item.optimized.trianglesAfter.toLocaleString('en')} of ${item.optimized.trianglesBefore.toLocaleString('en')} triangles. The full-quality file can follow as a new version.`
            : `Imported from Sketchfab (${model.uid}).`,
      };
      const created = await this.lepoly.createAsset(libraryId, { ...body, idempotencyKey: `${keyBase}-asset-${shortHash(JSON.stringify(body))}` });
      item.assetId = created.asset.id;

      // 3. Lepoly processes the file; follow it without holding up the next download.
      item.stage = 'processing';
      item.progress = 0;
      this.touch(item);
      const heldBack = item.quality === 'optimized' ? { file: filePath, fileName: archive.fileName, sizeBytes: downloadedBytes, format: archive.format } : null;
      const watcher = this.watchProcessing(item, created, { filePath: send.path, dir, archive, sizeBytes, keep, heldBack }).finally(() => this.watchers.delete(watcher));
      this.watchers.add(watcher);
    } catch (error) {
      this.fail(item, error);
    }
  }

  /**
   * Runs `fetchArchive` as the model is. When Sketchfab won't hand it over and the run allows it, runs
   * it again inside the download window: made downloadable just before, switched back just after.
   */
  async withWindow(item, model, fetchArchive) {
    try {
      return await fetchArchive();
    } catch (error) {
      if (!this.options.temporarilyDownloadable || !this.window || !notDownloadable(error)) throw error;
    }
    const keepNote = item.note;
    return this.window.open(model, () => fetchArchive(), {
      signal: this.windowController.signal,
      onStage: (stage, info = {}) => {
        item.window = stage;
        if (WINDOW_NOTES[stage]) item.note = WINDOW_NOTES[stage];
        if (stage === 'closed') {
          item.exposedMs = info.exposedMs ?? null;
          item.note = [keepNote, `Made downloadable for ${seconds(info.exposedMs)}, then switched back.`, info.licenseNote].filter(Boolean).join(' ');
        }
        if (stage === 'left-open') {
          item.leftDownloadable = { editUrl: info.editUrl, error: info.lastError, steps: info.steps };
          item.note = `Still downloadable on Sketchfab: switching it back failed (${info.lastError}). ${info.steps}`;
        }
        this.touch(item);
      },
    });
  }

  async download(item, archive, filePath) {
    try {
      const existing = await stat(filePath);
      if (archive.size && existing.size === archive.size) {
        item.downloadedBytes = existing.size;
        item.progress = 1;
        this.touch(item);
        return existing.size; // a copy from an earlier run
      }
    } catch {}
    await mkdir(join(filePath, '..'), { recursive: true });
    const response = await fetch(archive.url);
    if (!response.ok || !response.body) throw new ApiError('Sketchfab', response.status, `HTTP_${response.status}`, `The download from Sketchfab failed (${response.status}).`);
    const total = Number(response.headers.get('content-length')) || archive.size || 0;
    item.sizeBytes = total || item.sizeBytes;
    item.downloadedBytes = 0;
    const counter = new Transform({
      transform: (chunk, _encoding, callback) => {
        item.downloadedBytes += chunk.length;
        item.progress = total ? Math.min(1, item.downloadedBytes / total) : 0;
        this.touch(item);
        callback(null, chunk);
      },
    });
    const partial = `${filePath}.part`;
    await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(partial));
    const { size } = await stat(partial);
    if (total && size !== total) throw new ApiError('Sketchfab', 0, 'DOWNLOAD_INCOMPLETE', 'The download from Sketchfab ended early.');
    await rename(partial, filePath);
    item.downloadedBytes = size;
    return size;
  }

  async saveSidecars(model, dir) {
    await writeFile(join(dir, 'sketchfab.json'), JSON.stringify(model, null, 2));
    if (model.thumbnailLarge) {
      try {
        const response = await fetch(model.thumbnailLarge);
        if (response.ok) await writeFile(join(dir, 'thumbnail.jpg'), Buffer.from(await response.arrayBuffer()));
      } catch {}
    }
  }

  tooLarge(sizeBytes) {
    const plan = this.options.plan ?? {};
    return new ApiError('Lepoly', 403, 'PLAN_UPLOAD_TOO_LARGE', `This file is ${formatBytes(sizeBytes)}; the ${plan.name ?? 'current'} plan takes files up to ${formatBytes(plan.maxUploadBytes)}.`, {
      details: { tier: plan.tier, upgradeTo: plan.upgradeTo, limit: { name: 'maxUploadBytes', value: plan.maxUploadBytes } },
    });
  }

  async watchProcessing(item, created, { filePath, dir, archive, sizeBytes, keep, heldBack }) {
    try {
      let ticks = 0;
      const version = await this.lepoly.waitForVersion(created.location, {
        retryAfter: created.retryAfter,
        onTick: (v) => {
          ticks++;
          // Processing reports no percentage: ease toward the end so the track keeps moving.
          item.progress = v.processing === 'ready' ? 1 : Math.min(0.92, 1 - 0.85 ** ticks);
          this.touch(item);
        },
      });
      let viewerUrl = version.viewerUrl ?? null;
      try {
        viewerUrl = (await this.lepoly.asset(created.asset.id)).viewerUrl ?? viewerUrl;
      } catch {}
      Object.assign(item, { stage: 'done', progress: 1, viewerUrl });
      this.removed.delete(item.uid);
      this.manifest.items[item.uid] = {
        name: item.name,
        sketchfabUrl: this.models.get(item.uid)?.viewerUrl,
        libraryId: this.options.libraryId,
        assetId: created.asset.id,
        versionId: version.id,
        viewerUrl,
        thumbnail: item.thumbnail ?? null,
        format: archive.format,
        fileName: archive.fileName,
        sizeBytes,
        quality: item.quality ?? 'full',
        optimized: item.optimized ?? null,
        heldBack: heldBack ?? null,
        localFile: keep ? filePath : null,
        migratedAt: new Date().toISOString(),
      };
      await this.saveManifest();
      this.touch(item);
      if (!keep) await rm(dir, { recursive: true, force: true }).catch(() => {});
    } catch (error) {
      this.fail(item, error);
    }
  }

  fail(item, error) {
    const stage = item.stage === 'uploading' ? 'upload' : item.stage === 'processing' ? 'process' : 'download';
    const apiError = error instanceof ApiError ? error : null;
    if (apiError?.code === 'STOPPED') {
      // Paused before its download window opened: back in the queue, as if it never started.
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0, note: null, window: null });
      return this.touch(item);
    }
    if (apiError?.code === 'RATE_LIMITED' && (item.rateLimited ?? 0) < 6) {
      // Asked to slow down, and the retries weren't enough: not this model's fault. Put it back
      // and let every worker rest, a little longer each time (2, 4, 8 … up to 15 minutes).
      item.rateLimited = (item.rateLimited ?? 0) + 1;
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0, note: `${apiError.service} asked to slow down; trying again shortly.` });
      this.touch(item);
      const rest = Math.min(15 * 60_000, 60_000 * 2 ** item.rateLimited);
      this.cooldownUntil = Math.max(this.cooldownUntil ?? 0, Date.now() + rest);
      this.cooldownService = apiError.service;
      this.emit('run', this.summary());
      return;
    }
    if (apiError && BLOCKING_CODES.has(apiError.code)) {
      // The plan or the key is the problem, not this model: put it back and stop the queue.
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0 });
      this.touch(item);
      const explained = explainLimit(apiError);
      this.blocked = { code: apiError.code, message: apiError.message, details: apiError.details ?? null, service: apiError.service, explained, autoResumeAt: null };
      if (explained?.waits && !this.autoResumeTimer) {
        // The limit lifts by itself: try again later. A queued model's upload is already in Lepoly
        // (same idempotency key), so a retry costs one request, not a second upload.
        const delay = apiError.code === 'API_QUOTA_EXCEEDED' ? msUntilUtcMidnight() + 60_000 : 60 * 60 * 1000;
        this.blocked.autoResumeAt = new Date(Date.now() + delay).toISOString();
        this.autoResumeTimer = setTimeout(() => {
          this.autoResumeTimer = null;
          if (this.status === 'blocked') this.resume();
        }, delay);
        this.autoResumeTimer.unref?.();
      }
      this.setStatus('blocked'); // workers stop taking models; the ones in flight finish
      return;
    }
    Object.assign(item, {
      stage: 'failed',
      error: {
        stage,
        code: apiError?.code ?? 'ERROR',
        message: apiError?.message ?? error?.message ?? String(error),
        requestId: apiError?.requestId ?? null,
        explained: apiError ? explainLimit(apiError) : null,
      },
    });
    this.touch(item);
  }

  // ---- full quality, later -----------------------------------------------------------------------

  /** Sends the held-back full-quality files as a new version of their assets (all, or `uids`). */
  async startUpgrade(uids, { plan = null } = {}) {
    if (this.busy) throw new ApiError('app', 409, 'BUSY', 'Wait for the current move to finish, or pause it.');
    this.manifestLoaded = false;
    await this.loadManifest();
    const wanted = uids?.length ? new Set(uids) : null;
    const entries = Object.entries(this.manifest.items).filter(([uid, entry]) => entry.heldBack && !entry.upgradedAt && (!wanted || wanted.has(uid)));
    if (!entries.length) throw new ApiError('app', 400, 'NOTHING_HELD_BACK', 'No full-quality files are waiting to be sent.');
    this.clearAutoResume();
    this.options = { task: 'upgrade', libraryId: entries[0][1].libraryId, keepFiles: true, mapCollections: false, plan };
    this.items.clear();
    this.models.clear();
    this.blocked = null;
    this.collectionsResult = null;
    this.startedAt = new Date().toISOString();
    this.finishedAt = null;
    for (const [uid, entry] of entries) {
      this.models.set(uid, { uid, name: entry.name, available: true, archives: { [entry.heldBack.format]: { size: entry.heldBack.sizeBytes } } });
      const item = blankItem({ uid, name: entry.name, thumbnail: entry.thumbnail });
      Object.assign(item, { task: 'upgrade', sizeBytes: entry.heldBack.sizeBytes, assetId: entry.assetId, viewerUrl: entry.viewerUrl, quality: 'optimized', format: entry.heldBack.format });
      this.items.set(uid, item);
    }
    this.resume();
    return this.snapshot();
  }

  async upgradeOne(item) {
    const entry = this.manifest.items[item.uid];
    const held = entry?.heldBack;
    try {
      if (!held) throw new ApiError('app', 404, 'NOTHING_HELD_BACK', 'This model has no full-quality file waiting.');
      const size = await stat(held.file).then((s) => s.size, () => null);
      if (size === null) throw new ApiError('app', 404, 'FILE_MISSING', `The full-quality file is no longer at ${held.file}.`);
      const maxUpload = this.options.plan?.maxUploadBytes;
      if (maxUpload && size > maxUpload) throw this.tooLarge(size);
      // It is already on this computer: the download segment is complete.
      Object.assign(item, { downloadedBytes: size, sizeBytes: size, stage: 'uploading', progress: 0, uploadedBytes: 0, note: null });
      this.touch(item);
      const keyBase = `sf2lp-${item.uid}-${entry.assetId}-full-${size}`;
      const upload = await this.lepoly.stageVersion(entry.assetId, { fileName: held.fileName, sizeBytes: size, idempotencyKey: `${keyBase}-stage` });
      await this.lepoly.sendFile(upload, held.file, (n) => {
        item.uploadedBytes = Math.max(0, item.uploadedBytes + n);
        item.progress = Math.min(1, item.uploadedBytes / size);
        this.touch(item);
      });
      item.uploadedBytes = size;
      let created;
      try {
        created = await this.lepoly.createVersion(entry.assetId, { uploadId: upload.id, note: 'Full quality, from Sketchfab.', idempotencyKey: `${keyBase}-version` });
      } catch (error) {
        if (error.code !== 'UPLOAD_ALREADY_USED' || !error.details?.versionId) throw error;
        created = { version: { id: error.details.versionId }, location: `/v1/assets/${entry.assetId}/versions/${error.details.versionId}`, retryAfter: 5 };
      }
      Object.assign(item, { stage: 'processing', progress: 0 });
      this.touch(item);
      const watcher = this.watchUpgrade(item, entry, created).finally(() => this.watchers.delete(watcher));
      this.watchers.add(watcher);
    } catch (error) {
      this.fail(item, error);
    }
  }

  async watchUpgrade(item, entry, created) {
    try {
      let ticks = 0;
      const version = await this.lepoly.waitForVersion(created.location, {
        retryAfter: created.retryAfter,
        onTick: (v) => {
          item.progress = v.processing === 'ready' ? 0.95 : Math.min(0.9, 1 - 0.85 ** ++ticks);
          this.touch(item);
        },
      });
      // A new version arrives as a draft: publish it and show it.
      await this.lepoly.publishVersion(entry.assetId, version.id);
      await this.lepoly.makeCurrent(entry.assetId, version.id).catch((error) => {
        if (error.code !== 'VERSION_IS_CURRENT') throw error;
      });
      Object.assign(entry, { quality: 'full', optimizedVersionId: entry.versionId, versionId: version.id, upgradedAt: new Date().toISOString(), sizeBytes: entry.heldBack.sizeBytes });
      Object.assign(item, { stage: 'done', progress: 1, quality: 'full', note: 'Full quality is now the current version. The optimized one stays in its history.' });
      await this.saveManifest();
      this.touch(item);
    } catch (error) {
      this.fail(item, error);
    }
  }

  // ---- removing ------------------------------------------------------------------------------

  /**
   * Deletes the Lepoly assets of moved models and forgets them, so they can be moved again.
   * Local copies stay. Resolves with { removed: [uid], failed: [{ uid, code, message }] }.
   */
  /** Drops the manifest entries of an asset deleted elsewhere (the Lepoly tab), so the model can move again. */
  async forgetAsset(assetId) {
    await this.loadManifest();
    const uids = Object.keys(this.manifest.items).filter((uid) => this.manifest.items[uid].assetId === assetId);
    if (!uids.length) return [];
    for (const uid of uids) {
      delete this.manifest.items[uid];
      this.removed.add(uid);
    }
    await this.saveManifest();
    return uids;
  }

  async removeFromLepoly(uids) {
    if (this.busy) throw new ApiError('app', 409, 'BUSY', 'Pause the move before removing models.');
    this.manifestLoaded = false;
    await this.loadManifest();
    const removed = [];
    const failed = [];
    for (const uid of uids) {
      const entry = this.manifest.items[uid];
      if (!entry) continue;
      try {
        await this.lepoly.deleteAsset(entry.assetId);
        delete this.manifest.items[uid];
        this.removed.add(uid);
        removed.push(uid);
        if (this.items.delete(uid)) this.models.delete(uid);
      } catch (error) {
        failed.push({ uid, code: error.code ?? 'ERROR', message: error.message, explained: explainLimit(error) });
      }
    }
    await this.saveManifest();
    this.emit('run', this.summary());
    return { removed, failed };
  }

  // ---- collections ----------------------------------------------------------------------------

  /** Recreates the owner's Sketchfab collections in the library, with the models that moved. */
  async organizeCollections() {
    const collections = await this.collectionsPromise;
    if (!collections || collections.error) {
      this.collectionsResult = { error: collections?.error?.message ?? 'Could not read your Sketchfab collections.' };
      return;
    }
    const { libraryId } = this.options;
    const made = [];
    for (const collection of collections) {
      const assetIds = collection.modelUids
        .map((uid) => this.items.get(uid))
        .filter((item) => item && (item.stage === 'done' || item.stage === 'skipped') && item.assetId)
        .map((item) => item.assetId);
      if (!assetIds.length) continue;
      const target = await this.lepoly.ensureCollection(libraryId, collection.name.slice(0, 120), collection.description?.slice(0, 1000));
      await this.lepoly.addToCollection(target.id, assetIds);
      made.push({ name: collection.name, id: target.id, assets: assetIds.length });
      await sleep(50);
    }
    this.collectionsResult = { made };
  }
}

function msUntilUtcMidnight() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
}
