// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// lepoly as a provider: a source (libraries → assets, their collections, the current version's
// original or a GLB export) and a destination (the upload → asset → processing path the
// Sketchfab migration uses). Wraps the client in ../lepoly.js.

import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { Lepoly, LEPOLY_EXTENSIONS } from '../lepoly.js';
import { ApiError, sleep } from '../http.js';
import { fileNameFromUrl, formatBytes, safeName, shortHash } from '../util.js';
import { extractZip } from '../zip.js';
import { explainLimit } from '../plans.js';
import { downloadToFile } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, descriptionWithFooter, parseFooter, row, singleFile, summarize } from './metadata.js';

export const LEPOLY_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: LEPOLY_EXTENSIONS, out: ['original', 'glb'] },
  metadata: { name: true, description: true, tags: false, license: false, categories: false, collections: true, versions: true, visibility: false, thumbnail: false, noAI: false },
  idempotent: true, // uploads and assets take idempotency keys
  maxFileBytes: null, // from the space's plan, after connect()
  auth: 'token',
};

const NAME_LIMIT = 200;
const DESCRIPTION_LIMIT = 5000;
// lepoly zips an original that wasn't an archive and appends .zip: "cube.glb" → "cube.glb.zip".
const PACKED = new RegExp(`(${MODEL_EXTENSIONS.filter((e) => e !== '.zip').map((e) => e.replace('.', '\\.')).join('|')})\\.zip$`, 'i');

export class LepolyProvider {
  /**
   * config: { key, libraryId?, libraryIds?, base?, includeTags?, client? }
   *   libraryId:  the destination library (required to upload)
   *   libraryIds: as a source, only these libraries (default: every library the key reaches)
   */
  constructor(config = {}) {
    this.id = 'lepoly';
    this.name = 'lepoly';
    this.capabilities = { ...LEPOLY_CAPABILITIES };
    this.client = config.client ?? new Lepoly(config.key, config.base ? { base: config.base } : undefined);
    this.libraryId = config.libraryId ?? null;
    this.libraryIds = config.libraryIds ?? null;
    this.includeTags = config.includeTags ?? true;
    this.checkPlan = config.checkPlan ?? true;
    this.scope = this.libraryId ?? '';
    this.account = null;
    this.plan = null;
    this.collectionsCache = null;
  }

  async connect() {
    const key = await this.client.keyInfo();
    const scopes = key.scopes ?? [];
    this.account = {
      id: key.space?.slug ?? key.space?.id ?? null,
      name: key.space?.name ?? null,
      preset: key.preset ?? null,
      canUpload: key.preset !== 'read' && (!scopes.length || scopes.includes('asset.create')),
    };
    this.scope = this.libraryId ?? this.account.id ?? '';
    if (this.libraryId && this.checkPlan) {
      this.plan = await this.client.plan(this.libraryId).catch(() => null);
      this.capabilities.maxFileBytes = this.plan?.maxUploadBytes ?? null;
    }
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async libraries() {
    const all = await this.client.libraries();
    if (!this.libraryIds?.length) return all;
    return all.filter((library) => this.libraryIds.includes(library.id) || this.libraryIds.includes(library.slug));
  }

  /** Every asset of the libraries, with the collections holding it. Everything a key reaches is its space's own. */
  async listModels() {
    const models = [];
    const collections = [];
    for (const library of await this.libraries()) {
      const memberOf = new Map();
      for await (const collection of this.client.pages(`/libraries/${library.id}/collections`)) {
        const modelIds = [];
        for await (const asset of this.client.pages(`/libraries/${library.id}/collections/${collection.id}/assets`)) {
          modelIds.push(asset.id);
          memberOf.set(asset.id, [...(memberOf.get(asset.id) ?? []), collection.name]);
        }
        collections.push({ id: collection.id, name: collection.name, description: collection.description ?? '', modelIds, libraryId: library.id });
      }
      for await (const asset of this.client.pages(`/libraries/${library.id}/assets`, { thumbnails: '1:1' })) {
        models.push(this.toCanonical(asset, library, memberOf.get(asset.id) ?? []));
      }
    }
    this.collectionsCache = collections;
    return models;
  }

  /**
   * What the destination library already holds, for "already copied" (../detect.js): its assets
   * only, no collections. `libraryId` defaults to the destination library, else every library.
   */
  async existingModels({ signal, onProgress = () => {}, libraryId = this.libraryId, limit = Infinity } = {}) {
    const libraries = libraryId ? [{ id: libraryId }] : await this.libraries();
    const models = [];
    for (const library of libraries) {
      for await (const asset of this.client.pages(`/libraries/${library.id}/assets`)) {
        if (signal?.aborted) throw signal.reason ?? new Error('Stopped.');
        models.push(this.toCanonical(asset, library, []));
        if (models.length % 100 === 0) onProgress(models.length);
        if (models.length >= limit) return models;
      }
    }
    onProgress(models.length);
    return models;
  }

  toCanonical(asset, library, collections) {
    const parsed = parseFooter(asset.description ?? '');
    const version = asset.currentVersion ?? null;
    return canonicalModel({
      sourceProvider: 'lepoly',
      sourceId: asset.id,
      name: asset.name,
      description: parsed.description,
      tags: parsed.tags ?? [],
      categories: parsed.categories ?? [],
      license: parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: asset.viewerUrl ?? null,
      sizeBytes: version?.original?.sizeBytes ?? null,
      formats: { original: { sizeBytes: version?.original?.sizeBytes ?? null }, glb: { sizeBytes: null } },
      thumbnail: asset.thumbnails?.['1:1']?.url ?? null,
      createdAt: asset.createdAt ?? null,
      visibility: asset.visibility ?? 'private',
      collections,
      extra: {
        libraryId: library?.id ?? asset.libraryId ?? null,
        libraryName: library?.name ?? null,
        versionId: version?.id ?? null,
        versionNumber: version?.number ?? null,
        importedFrom: parsed.sourceUrl ?? null,
        ...(noteOrigin(version?.note) ? { origin: { ...noteOrigin(version.note), url: parsed.sourceUrl ?? null } } : {}),
      },
    });
  }

  async collections() {
    if (!this.collectionsCache) await this.listModels();
    return this.collectionsCache;
  }

  /** A fresh signed link for one file of a version (they last 15 minutes: never reuse one). */
  async link(assetId, versionId, file, { signal } = {}) {
    const { data } = await this.client.call('GET', `/assets/${assetId}/versions/${versionId}/download`, { query: { file }, signal });
    if (!data?.url) throw new ApiError('lepoly', 502, 'NO_DOWNLOAD', 'lepoly gave no download link for this version.');
    return data;
  }

  /** Asks lepoly to bake a GLB of a published version and waits for it. */
  async exportGlb(assetId, versionId, { signal, onTick = () => {}, timeoutMs = 15 * 60 * 1000 } = {}) {
    const base = `/assets/${assetId}/versions/${versionId}/exports`;
    let { data, headers } = await this.client.call('POST', base, { body: { format: 'glb' }, signal });
    const deadline = Date.now() + timeoutMs;
    while (data?.status !== 'ready') {
      if (data?.status === 'failed') throw new ApiError('lepoly', 422, data.failure?.code ?? 'EXPORT_FAILED', data.failure?.message ?? 'lepoly could not prepare a GLB of this version.');
      if (Date.now() > deadline) throw new ApiError('lepoly', 0, 'EXPORT_TIMEOUT', 'lepoly is still preparing the GLB. Try again later.');
      onTick(data);
      await sleep(Math.max(1, Number(headers?.get?.('retry-after')) || 3) * 1000, signal);
      ({ data, headers } = await this.client.call('GET', `${base}/glb`, { signal }));
    }
  }

  /**
   * Downloads the current version: the original (unpacked when lepoly zipped it) or, when asked
   * for or when the original wasn't kept, a GLB export. Each attempt asks for a fresh link.
   */
  async download(model, { dir, format = 'original', onProgress = () => {}, signal } = {}) {
    let versionId = model.extra?.versionId;
    if (!versionId) versionId = (await this.client.asset(model.sourceId)).currentVersion?.id;
    if (!versionId) throw new ApiError('lepoly', 404, 'NO_VERSION', 'This model has no current version in lepoly.');
    const order = format === 'glb' ? ['glb', 'original'] : ['original', 'glb'];
    let note = null;
    let lastError;
    for (const file of order) {
      try {
        if (file === 'glb') await this.exportGlb(model.sourceId, versionId, { signal });
        const pkg = await this.fetchFile(model, versionId, file, { dir, onProgress, signal });
        if (file !== order[0]) note = file === 'glb' ? 'lepoly kept no original of this version; sent its GLB instead.' : 'No GLB could be made; sent the original instead.';
        pkg.note = note;
        pkg.thumbnail = await this.thumbnail(model, dir, signal);
        return pkg;
      } catch (error) {
        lastError = error;
        const tryNext = ['FILE_UNAVAILABLE', 'EXPORT_UNAVAILABLE', 'EXPORT_FAILED', 'export.failed', 'export.timeout', 'NOT_FOUND'].includes(error.code);
        if (!tryNext || signal?.aborted) throw error;
      }
    }
    throw lastError;
  }

  async fetchFile(model, versionId, file, { dir, onProgress, signal }) {
    let link;
    let target;
    for (let attempt = 0; ; attempt++) {
      link = await this.link(model.sourceId, versionId, file, { signal });
      const fileName = safeFile(link.fileName ?? fileNameFromUrl(link.url, file === 'glb' ? 'model.glb' : 'model'));
      target = join(dir, fileName);
      try {
        await downloadToFile(link.url, target, {
          service: 'lepoly storage',
          signal,
          expectedBytes: link.sizeBytes ?? null,
          contentEncoding: link.contentEncoding ?? null,
          onProgress: (done, total) => onProgress(done, total || link.sizeBytes || 0),
        });
        break;
      } catch (error) {
        // An expired or refused link: ask for a new one, once.
        if (attempt >= 1 || signal?.aborted || !(error.status === 403 || error.code === 'NETWORK_ERROR' || error.code === 'DOWNLOAD_INCOMPLETE')) throw error;
      }
    }
    const name = target.split(/[\\/]/).pop();
    if (file === 'original' && PACKED.test(name)) {
      const out = join(dir, 'unpacked');
      const files = await extractZip(target, out);
      if (files.length) {
        const inner = name.replace(/\.zip$/i, '').toLowerCase();
        const main = files.find((f) => f.name.toLowerCase() === inner) ?? files.find((f) => MODEL_EXTENSIONS.some((e) => f.name.toLowerCase().endsWith(e))) ?? files[0];
        return { files: files.map((f) => ({ path: f.path, name: f.name, sizeBytes: f.size })), main: main.name, format: 'original' };
      }
    }
    const { size } = await stat(target);
    return { files: [{ path: target, name, sizeBytes: size }], main: name, format: file };
  }

  async thumbnail(model, dir, signal) {
    let url = model.thumbnail;
    for (let attempt = 0; attempt < 2 && url; attempt++) {
      try {
        const path = join(dir, 'thumbnail.png');
        await downloadToFile(url, path, { service: 'lepoly storage', signal });
        return path;
      } catch {
        // Thumbnail links expire too: one fresh one.
        url = attempt === 0 ? (await this.client.call('GET', `/assets/${model.sourceId}`, { query: { thumbnails: '1:1' } }).catch(() => null))?.data?.thumbnails?.['1:1']?.url : null;
      }
    }
    return null;
  }

  // ---- destination ---------------------------------------------------------------------------

  /** What each field of `model` becomes in lepoly, and the request body that says so. */
  mapFields(model, { includeTags = this.includeTags } = {}) {
    const name = model.name.slice(0, NAME_LIMIT);
    const description = descriptionWithFooter(model, { limit: DESCRIPTION_LIMIT, include: { tags: includeTags } });
    const fields = [
      row('name', model.name, 'name', name === model.name ? 'kept' : 'changed', name === model.name ? null : `Cut to ${NAME_LIMIT} characters.`),
      row('description', summarize(model.description), 'description', 'kept', 'Followed by a line with what lepoly has no field for.'),
      row('tags', summarize(model.tags), includeTags ? 'description' : null, model.tags.length ? (includeTags ? 'moved' : 'dropped') : 'kept', 'lepoly has no tags; its search reads descriptions.'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept'),
      row('license', summarize(model.license), 'description', model.license ? 'moved' : 'kept', 'lepoly has no license field.'),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), 'collections', 'kept', `Collections of the same name in the library.`),
      row('thumbnail', model.thumbnail ? 'image' : null, null, model.thumbnail ? 'dropped' : 'kept', 'lepoly renders its own.'),
      row('visibility', model.visibility, 'private', model.visibility && model.visibility !== 'private' ? 'changed' : 'kept', 'Every new lepoly asset is private.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    const warnings = [];
    const limit = this.capabilities.maxFileBytes;
    if (limit && model.sizeBytes > limit) warnings.push({ code: 'PLAN_UPLOAD_TOO_LARGE', text: `${formatBytes(model.sizeBytes)} is over the ${this.plan?.name ?? 'plan'}’s ${formatBytes(limit)} per file.` });
    return { payload: { name, description }, fields, warnings };
  }

  async upload(pkg, model, { onProgress = () => {}, signal, idempotencyKey, workDir, includeTags } = {}) {
    if (!this.libraryId) throw new ApiError('app', 400, 'NO_LIBRARY', 'Choose a lepoly library first.');
    const file = await singleFile(pkg, this.capabilities.formats.in, workDir);
    const limit = this.capabilities.maxFileBytes;
    if (limit && file.sizeBytes > limit) {
      const plan = this.plan ?? {};
      throw new ApiError('lepoly', 403, 'PLAN_UPLOAD_TOO_LARGE', `This file is ${formatBytes(file.sizeBytes)}; the ${plan.name ?? 'current'} plan takes files up to ${formatBytes(limit)}.`, {
        details: { tier: plan.tier, upgradeTo: plan.upgradeTo, limit: { name: 'maxUploadBytes', value: limit } },
      });
    }
    const { payload } = this.mapFields(model, { includeTags });
    const key = `x2lp-${idempotencyKey ?? shortHash(`${model.sourceProvider}|${model.sourceId}`)}-${this.libraryId}-${file.sizeBytes}`;
    const upload = await this.client.stage(this.libraryId, { fileName: file.fileName, sizeBytes: file.sizeBytes, idempotencyKey: `${key}-stage` });
    let sent = 0;
    await this.client.sendFile(upload, file.path, (n) => onProgress((sent = Math.max(0, sent + n)), file.sizeBytes), { signal });
    const body = { uploadId: upload.id, ...payload, note: `Imported from ${model.sourceProvider} (${model.sourceId}).` };
    const created = await this.client.createAsset(this.libraryId, { ...body, idempotencyKey: `${key}-asset-${shortHash(JSON.stringify(body))}` });
    return { id: created.asset.id, url: created.asset.viewerUrl ?? null, pending: true, location: created.location, retryAfter: created.retryAfter, versionId: created.version?.id ?? null, sizeBytes: file.sizeBytes, fileName: file.fileName };
  }

  async waitReady(result, { onTick = () => {}, signal } = {}) {
    const version = await this.client.waitForVersion(result.location, { retryAfter: result.retryAfter, onTick, signal });
    let url = version.viewerUrl ?? result.url ?? null;
    try {
      url = (await this.client.asset(result.id)).viewerUrl ?? url;
    } catch {}
    return { id: result.id, url, versionId: version.id };
  }

  exists(assetId) {
    return this.client.assetExists(assetId);
  }

  removeModel(assetId) {
    return this.client.deleteAsset(assetId);
  }

  /** Collections of the same names in the library, holding the moved assets. */
  async ensureCollections(collections) {
    const made = [];
    for (const collection of collections) {
      if (!collection.destIds.length) continue;
      const target = await this.client.ensureCollection(this.libraryId, collection.name.slice(0, 120), collection.description?.slice(0, 1000));
      await this.client.addToCollection(target.id, collection.destIds);
      made.push({ name: collection.name, id: target.id, models: collection.destIds.length });
    }
    return { made };
  }

  explain(error) {
    return explainLimit(error);
  }
}

/**
 * The version note every upload carries, "Imported from sketchfab (<id>)." (any provider id; the
 * Sketchfab → lepoly move writes "Sketchfab"): where the copy came from, when lepoly lists it.
 */
export function noteOrigin(note) {
  const match = /^Imported from ([A-Za-z0-9]+) \((.+?)\)[.,]/.exec(String(note ?? ''));
  return match ? { provider: match[1].toLowerCase(), id: match[2] } : null;
}

const safeFile = (name) => {
  const clean = String(name).split(/[\\/]/).pop();
  const dot = clean.indexOf('.');
  return dot > 0 ? safeName(clean.slice(0, dot), 'model') + clean.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '') : safeName(clean, 'model');
};
