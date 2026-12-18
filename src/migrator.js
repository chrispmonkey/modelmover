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
import { buildDescription, fileNameFromUrl, safeName, shortHash, writeJsonAtomic } from './util.js';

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

const blankItem = (model) => ({
  uid: model.uid,
  name: model.name,
  thumbnail: model.thumbnail,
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
});

/**
 * Moves models from Sketchfab to a Lepoly library, a few at a time.
 *
 * Emits 'items' (an array of changed items, throttled) and 'run' (the run summary).
 * Everything that landed is recorded in <outDir>/manifest.json, so a run can stop at any point
 * and the next one skips what is already in Lepoly.
 */
export class Migrator extends EventEmitter {
  constructor({ sketchfab, lepoly, outDir = './sketchfab-export', concurrency = 3 }) {
    super();
    this.sketchfab = sketchfab;
    this.lepoly = lepoly;
    this.outDir = resolve(outDir);
    this.manifestPath = join(this.outDir, 'manifest.json');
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
  }

  async loadManifest() {
    try {
      this.manifest = JSON.parse(await readFile(this.manifestPath, 'utf8'));
      this.manifest.items ??= {};
    } catch {
      this.manifest = { version: 1, items: {} };
    }
    return this.manifest;
  }

  /** The manifest entry of a model already moved into this library, if any. */
  migratedEntry(uid, libraryId) {
    const entry = this.manifest.items[uid];
    return entry && (!libraryId || entry.libraryId === libraryId) ? entry : null;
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
      options: this.options,
      outDir: this.outDir,
      total: this.items.size,
      counts,
      totalBytes,
      downloadedBytes,
      uploadedBytes,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      collections: this.collectionsResult,
    };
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
   * options: { libraryId, format, keepFiles, includeTags, mapCollections }
   */
  async start(models, options) {
    if (['running', 'pausing', 'organizing'].includes(this.status)) throw new Error('A move is already running.');
    await this.loadManifest();
    this.options = { format: 'glb', keepFiles: true, includeTags: true, mapCollections: true, ...options };
    if (!this.options.libraryId) throw new Error('Choose a Lepoly library first.');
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
      if (!model.available) {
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
    this.blocked = null;
    this.setStatus('running');
    const workers = Math.max(1, this.concurrency) - this.activeWorkers;
    for (let i = 0; i < workers; i++) this.worker();
  }

  pause() {
    if (this.status !== 'running') return;
    this.setStatus(this.activeWorkers ? 'pausing' : 'paused');
  }

  retry(uids) {
    const targets = uids?.length ? uids : [...this.items.values()].filter((item) => item.stage === 'failed').map((item) => item.uid);
    for (const uid of targets) {
      const item = this.items.get(uid);
      const model = this.models.get(uid);
      if (!item || item.stage !== 'failed' || !model?.available) continue;
      Object.assign(item, { stage: 'queued', progress: 0, error: null, downloadedBytes: 0, uploadedBytes: 0 });
      this.touch(item);
    }
    if (this.status !== 'running') this.resume();
  }

  nextQueued() {
    for (const item of this.items.values()) if (item.stage === 'queued') return item;
    return null;
  }

  async worker() {
    this.activeWorkers++;
    try {
      while (this.status === 'running') {
        const item = this.nextQueued();
        if (!item) break;
        item.stage = 'downloading'; // claim it before any await
        await this.moveOne(item);
      }
    } finally {
      this.activeWorkers--;
      if (this.activeWorkers === 0) this.afterWorkers();
    }
  }

  async afterWorkers() {
    if (this.status === 'pausing') return this.setStatus('paused');
    if (this.status !== 'running') return;
    if (this.nextQueued()) return; // a retry was queued while the last worker stopped
    await Promise.allSettled([...this.watchers]);
    if (this.status !== 'running' || this.activeWorkers > 0 || this.nextQueued()) return;
    if (this.options.mapCollections) {
      this.setStatus('organizing');
      await this.organizeCollections().catch((error) => {
        this.collectionsResult = { error: error.message };
      });
    }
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
      const links = await this.sketchfab.downloadLinks(item.uid);
      const archive = chooseArchive(links, this.options.format);
      if (!archive) throw new ApiError('Sketchfab', 404, 'NO_ARCHIVE', 'Sketchfab has no downloadable file Lepoly accepts for this model.');
      item.format = archive.format;
      item.fileName = archive.fileName;
      if (archive.fellBack) item.note = `No ${FORMATS[this.options.format]?.label ?? this.options.format} on Sketchfab, sent ${FORMATS[archive.format].label} instead.`;
      const dir = this.options.keepFiles ? this.modelDir(model) : join(tmpdir(), 'sketchfab-to-lepoly', item.uid);
      const filePath = join(dir, archive.fileName);
      const sizeBytes = await this.download(item, archive, filePath);
      item.sizeBytes = sizeBytes;
      if (this.options.keepFiles) await this.saveSidecars(model, dir);

      // 2. Upload to Lepoly.
      item.stage = 'uploading';
      item.progress = 0;
      this.touch(item);
      const keyBase = `sf2lp-${item.uid}-${libraryId}-${archive.format}-${sizeBytes}`;
      const upload = await this.lepoly.stage(libraryId, { fileName: archive.fileName, sizeBytes, idempotencyKey: `${keyBase}-stage` });
      await this.lepoly.sendFile(upload, filePath, (n) => {
        item.uploadedBytes = Math.max(0, item.uploadedBytes + n);
        item.progress = sizeBytes ? Math.min(1, item.uploadedBytes / sizeBytes) : 1;
        this.touch(item);
      });
      item.uploadedBytes = sizeBytes;
      const body = {
        uploadId: upload.id,
        name: model.name.slice(0, 200),
        description: buildDescription(model, { includeTags: this.options.includeTags }),
        note: `Imported from Sketchfab (${model.uid}).`,
      };
      const created = await this.lepoly.createAsset(libraryId, { ...body, idempotencyKey: `${keyBase}-asset-${shortHash(JSON.stringify(body))}` });
      item.assetId = created.asset.id;

      // 3. Lepoly processes the file; follow it without holding up the next download.
      item.stage = 'processing';
      item.progress = 0;
      this.touch(item);
      const watcher = this.watchProcessing(item, created, { filePath, dir, archive, sizeBytes }).finally(() => this.watchers.delete(watcher));
      this.watchers.add(watcher);
    } catch (error) {
      this.fail(item, error);
    }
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

  async watchProcessing(item, created, { filePath, dir, archive, sizeBytes }) {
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
      this.manifest.items[item.uid] = {
        name: item.name,
        sketchfabUrl: this.models.get(item.uid)?.viewerUrl,
        libraryId: this.options.libraryId,
        assetId: created.asset.id,
        versionId: version.id,
        viewerUrl,
        format: archive.format,
        fileName: archive.fileName,
        sizeBytes,
        localFile: this.options.keepFiles ? filePath : null,
        migratedAt: new Date().toISOString(),
      };
      await writeJsonAtomic(this.manifestPath, this.manifest);
      this.touch(item);
      if (!this.options.keepFiles) await rm(dir, { recursive: true, force: true });
    } catch (error) {
      this.fail(item, error);
    }
  }

  fail(item, error) {
    const stage = item.stage === 'uploading' ? 'upload' : item.stage === 'processing' ? 'process' : 'download';
    const apiError = error instanceof ApiError ? error : null;
    if (apiError && BLOCKING_CODES.has(apiError.code)) {
      // The plan or the key is the problem, not this model: put it back and stop the queue.
      Object.assign(item, { stage: 'queued', progress: 0, downloadedBytes: 0, uploadedBytes: 0 });
      this.touch(item);
      this.blocked = { code: apiError.code, message: apiError.message, details: apiError.details ?? null, service: apiError.service };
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
      },
    });
    this.touch(item);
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
