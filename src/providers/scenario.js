// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Scenario (scenario.com) as a provider: a source (the project's 3D assets, never its images, video
// or audio, with their collections) and a destination (the multipart /uploads flow, kind "3d").
//
// From the Scenario API reference (https://docs.scenario.com, OpenAPI at
// https://cdn.cloud.scenario.com/static/api/openapi.json):
//   - HTTP Basic auth: the API key is the user name, the API secret the password.
//   - GET /assets pages with pageSize (≤ 100) / paginationToken → { assets, nextPaginationToken }.
//   - An asset's `url` is signed and short-lived: GET /assets/{id} gives a fresh one.
//   - Uploads: POST /uploads { fileName, contentType, kind: '3d', parts, fileSize } → presigned part
//     URLs (parts ≥ 5 MB but the last, ≤ 10,000 of them) → POST /uploads/{id}/action { action:
//     'complete' } → GET /uploads/{id} until status 'imported', when entityId is the new asset.
//   - projectId (a query parameter everywhere) says which project owns what is listed or made.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry, sleep } from '../http.js';
import { fileNameFromUrl, safeName } from '../util.js';
import { downloadToFile, statusCode, withRetries } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, descriptionWithFooter, parseFooter, row, singleFile, summarize } from './metadata.js';

const BASE = 'https://api.cloud.scenario.com/v1';
const MiB = 1024 ** 2;

/** The 3D formats Scenario's upload guide lists, with the MIME type it wants for each. */
export const SCENARIO_MIME = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'model/obj',
  '.fbx': 'application/vnd.autodesk.fbx',
  '.stl': 'model/stl',
  '.ply': 'model/ply',
  '.vox': 'model/x-3d-vox',
};
const EXT_OF_MIME = Object.fromEntries(Object.entries(SCENARIO_MIME).map(([ext, mime]) => [mime, ext]));

export const SCENARIO_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: Object.keys(SCENARIO_MIME), out: ['original'] },
  metadata: { name: true, description: true, tags: true, license: false, categories: false, collections: true, versions: false, visibility: false, thumbnail: false, noAI: false },
  idempotent: false, // /uploads takes no idempotency key
  maxFileBytes: null, // not published
  auth: 'keys',
};

const DESCRIPTION_LIMIT = 5000;
const PART_BYTES = 16 * MiB;
const MAX_PARTS = 10_000;

function parseError(response, body) {
  const said = (typeof body?.error === 'string' && body.error) || (typeof body?.message === 'string' && body.message) || body?.reason;
  const message =
    response.status === 401
      ? 'Scenario did not accept this API key and secret.'
      : response.status === 403
        ? `Scenario refused: ${said || 'this key may not do that in this project.'}`
        : said || `Scenario answered ${response.status}.`;
  return new ApiError('Scenario', response.status, statusCode(response.status), message, { details: body });
}

/** "chair.glb" → "chair": Scenario names an uploaded asset after its file. */
const withoutModelExt = (name) => String(name ?? '').replace(new RegExp(`(${MODEL_EXTENSIONS.map((e) => e.replace('.', '\\.')).join('|')}|\\.vox)$`, 'i'), '');

export class ScenarioProvider {
  /**
   * config: { apiKey, apiSecret, projectId?, base?, pollMs? }
   *   projectId: the project to read from or upload into. Needed when the key reaches several;
   *              found by itself when it reaches one.
   */
  constructor(config = {}) {
    this.id = 'scenario';
    this.name = 'Scenario';
    this.capabilities = { ...SCENARIO_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.auth = `Basic ${Buffer.from(`${config.apiKey ?? ''}:${config.apiSecret ?? ''}`).toString('base64')}`;
    this.projectId = config.projectId || null;
    this.pollMs = config.pollMs ?? 2000;
    this.scope = this.projectId ?? '';
    this.account = null;
    this.collectionsCache = null;
  }

  async call(method, path, { query = {}, body, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries({ ...query, ...(this.projectId ? { projectId: this.projectId } : {}) })) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry(
      'Scenario',
      url,
      { method, headers: { authorization: this.auth, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined },
      { parseError, signal },
    );
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }

  async *pages(path, key, query = {}, { signal } = {}) {
    let paginationToken;
    do {
      const data = await this.call('GET', path, { query: { ...query, paginationToken }, signal });
      for (const item of data[key] ?? []) yield item;
      paginationToken = data.nextPaginationToken || undefined;
    } while (paginationToken);
  }

  /** Checks the keys, and settles which project: the one named, or the only one the key reaches. */
  async connect() {
    let projects = null;
    try {
      projects = [];
      for await (const p of this.pages('/projects', 'projects', { pageSize: 100 })) projects.push(p);
    } catch (error) {
      if (error.status === 401) throw error;
      projects = null; // a project key may not list projects; the asset list below still checks it
    }
    if (projects && !this.projectId) {
      if (projects.length === 1) this.projectId = projects[0].id;
      else if (projects.length > 1) {
        throw new ApiError('Scenario', 400, 'CHOOSE_PROJECT', `This key reaches ${projects.length} projects. Name one with its project id: ${projects.map((p) => `${p.name ?? 'untitled'} (${p.id})`).join(', ')}.`, { details: { projects: projects.map((p) => ({ id: p.id, name: p.name ?? null })) } });
      }
    }
    const project = projects?.find((p) => p.id === this.projectId) ?? null;
    if (projects?.length && this.projectId && !project) throw new ApiError('Scenario', 404, 'NO_PROJECT', `This key reaches no project with the id ${this.projectId}.`);
    await this.call('GET', '/assets', { query: { pageSize: 1 } }); // the keys work in this project
    this.account = { id: this.projectId, name: project?.name ?? this.projectId ?? 'Scenario', projects: projects?.map((p) => ({ id: p.id, name: p.name ?? null })) ?? null };
    this.scope = this.projectId ?? '';
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async collectionNames({ signal } = {}) {
    const names = new Map();
    for await (const c of this.pages('/collections', 'collections', { pageSize: 100 }, { signal })) names.set(c.id, c.name);
    return names;
  }

  /** The project's 3D assets that finished processing. Images, video and audio are left out. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const names = await this.collectionNames({ signal }).catch(() => new Map());
    const models = [];
    const members = new Map();
    for await (const asset of this.pages('/assets', 'assets', { pageSize: 100, sortBy: 'createdAt', sortDirection: 'desc' }, { signal })) {
      if (asset.kind !== '3d' || (asset.status && asset.status !== 'success') || asset.deletedAt) continue;
      if (this.projectId && asset.ownerId && asset.ownerId !== this.projectId) continue; // ownership guard
      const model = this.toCanonical(asset, names);
      models.push(model);
      for (const id of asset.collectionIds ?? []) members.set(id, [...(members.get(id) ?? []), asset.id]);
    }
    this.collectionsCache = [...members].filter(([id]) => names.has(id)).map(([id, modelIds]) => ({ id, name: names.get(id), description: '', modelIds }));
    return models;
  }

  toCanonical(asset, names = new Map()) {
    const meta = asset.metadata ?? {};
    const parsed = parseFooter(asset.description ?? '');
    const ext = this.extensionOf(asset);
    return canonicalModel({
      sourceProvider: 'scenario',
      sourceId: asset.id,
      name: withoutModelExt(meta.name || meta.fileName) || 'Untitled model',
      description: asset.description && asset.description !== asset.automaticCaptioning ? parsed.description : '',
      tags: [...(asset.tags ?? []), ...(parsed.tags ?? [])],
      categories: parsed.categories ?? [],
      license: parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: `https://app.scenario.com/assets/${asset.id}`,
      sizeBytes: asset.properties?.size ?? meta.size ?? null,
      formats: { original: { sizeBytes: asset.properties?.size ?? meta.size ?? null, extension: ext } },
      thumbnail: asset.thumbnail?.url ?? null,
      createdAt: asset.createdAt ?? null,
      visibility: asset.privacy ?? 'private',
      collections: (asset.collectionIds ?? []).map((id) => names.get(id)).filter(Boolean),
      ownerId: asset.ownerId ?? null,
      extra: { source: asset.source ?? null, mimeType: asset.mimeType ?? null, importedFrom: parsed.sourceUrl ?? null },
    });
  }

  extensionOf(asset) {
    const fromMime = EXT_OF_MIME[asset.originalMimeType] ?? EXT_OF_MIME[asset.mimeType];
    if (fromMime) return fromMime;
    const named = extname(String(asset.metadata?.fileName ?? asset.metadata?.name ?? '')).toLowerCase();
    if (named) return named;
    return extname(fileNameFromUrl(asset.originalFileUrl ?? asset.url ?? '', '')).toLowerCase() || '.glb';
  }

  async collections() {
    if (!this.collectionsCache) await this.listModels();
    return this.collectionsCache;
  }

  /** The original file, through a fresh signed link (asked for again once if it fails). */
  async download(model, { dir, onProgress = () => {}, signal } = {}) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { asset } = await this.call('GET', `/assets/${model.sourceId}`, { query: { originalAssets: true }, signal });
      const url = asset?.originalFileUrl || asset?.url;
      if (!url) throw new ApiError('Scenario', 404, 'NO_DOWNLOAD', 'Scenario gave no file for this asset.');
      const fileName = `${safeName(model.name, 'model')}${this.extensionOf(asset)}`;
      const path = join(dir, fileName);
      try {
        await downloadToFile(url, path, { service: 'Scenario', signal, onProgress: (done, total) => onProgress(done, total || model.sizeBytes || 0) });
      } catch (error) {
        lastError = error;
        if (signal?.aborted || !(error.status === 403 || error.code === 'NETWORK_ERROR' || error.code === 'DOWNLOAD_INCOMPLETE')) throw error;
        continue;
      }
      const { size } = await stat(path);
      let thumbnail = null;
      const thumbUrl = asset.thumbnail?.url ?? model.thumbnail;
      if (thumbUrl) {
        thumbnail = join(dir, 'thumbnail.png');
        await downloadToFile(thumbUrl, thumbnail, { service: 'Scenario', signal }).catch(() => (thumbnail = null));
      }
      return { files: [{ path, name: fileName, sizeBytes: size }], main: fileName, format: 'original', thumbnail, note: null };
    }
    throw lastError;
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model, { includeTags = true } = {}) {
    const description = descriptionWithFooter(model, { limit: DESCRIPTION_LIMIT, include: { tags: false } });
    const tags = includeTags ? model.tags.slice(0, 100) : [];
    const fields = [
      row('name', model.name, 'name', 'kept'),
      row('description', summarize(model.description), 'description', 'kept', 'Followed by a line with what Scenario has no field for.'),
      row('tags', summarize(model.tags), includeTags ? 'tags' : null, model.tags.length && !includeTags ? 'dropped' : 'kept'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept'),
      row('license', summarize(model.license), 'description', model.license ? 'moved' : 'kept', 'Scenario has no license field.'),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), 'collections', 'kept', 'Collections of the same name in the project.'),
      row('thumbnail', model.thumbnail ? 'image' : null, null, model.thumbnail ? 'dropped' : 'kept', 'Scenario makes its own.'),
      row('visibility', model.visibility, 'private', model.visibility && model.visibility !== 'private' ? 'changed' : 'kept', 'New Scenario assets are private.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    return { payload: { name: model.name, description, tags }, fields, warnings: [] };
  }

  async upload(pkg, model, { onProgress = () => {}, signal, workDir, includeTags } = {}) {
    const file = await singleFile(pkg, this.capabilities.formats.in, workDir);
    const ext = extname(file.fileName).toLowerCase();
    const { payload } = this.mapFields(model, { includeTags });
    const partBytes = Math.max(PART_BYTES, Math.ceil(file.sizeBytes / MAX_PARTS));
    const parts = Math.max(1, Math.ceil(file.sizeBytes / partBytes));
    const fileName = `${safeName(model.name, 'model')}${ext}`;
    const { upload } = await this.call('POST', '/uploads', { body: { fileName, contentType: SCENARIO_MIME[ext], kind: '3d', parts, fileSize: file.sizeBytes }, signal });
    if (!upload?.id || !upload.parts?.length) throw new ApiError('Scenario', 502, 'NO_UPLOAD', 'Scenario gave no place to send the file.');

    let sent = 0;
    for (const part of [...upload.parts].sort((a, b) => a.number - b.number)) {
      const start = (part.number - 1) * partBytes;
      const end = Math.min(file.sizeBytes, start + partBytes);
      await withRetries(() => putPart(part.url, file.path, start, end, signal), { signal });
      onProgress((sent += end - start), file.sizeBytes);
    }
    await this.call('POST', `/uploads/${upload.id}/action`, { body: { action: 'complete' }, signal });
    const assetId = await this.waitImported(upload.id, { signal });

    await this.setMetadata(assetId, payload, { signal });
    return { id: assetId, url: `https://app.scenario.com/assets/${assetId}`, pending: false, sizeBytes: file.sizeBytes, fileName };
  }

  /** Scenario names the asset after the file; the rest is set on the asset once it exists. */
  async setMetadata(assetId, payload, { signal } = {}) {
    await this.call('PUT', `/assets/${assetId}`, { body: { name: payload.name, description: payload.description }, signal }).catch((error) => {
      if (error.status >= 500 || error.code === 'NETWORK_ERROR') throw error;
    });
    if (payload.tags.length) await this.call('PUT', `/assets/${assetId}/tags`, { body: { add: payload.tags, strict: false }, signal });
  }

  async waitImported(uploadId, { signal, timeoutMs = 30 * 60 * 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { upload } = await this.call('GET', `/uploads/${uploadId}`, { signal });
      if (upload?.status === 'imported' && upload.entityId) return upload.entityId;
      if (upload?.status === 'failed') throw new ApiError('Scenario', 422, 'IMPORT_FAILED', upload.errorMessage || 'Scenario could not import this file.', { details: upload.errorDetails });
      if (Date.now() > deadline) throw new ApiError('Scenario', 0, 'IMPORT_TIMEOUT', 'Scenario is still importing this file. It may finish on its own; check the project.');
      await sleep(this.pollMs, signal);
    }
  }

  async exists(assetId) {
    try {
      await this.call('GET', `/assets/${assetId}`);
      return true;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async removeModel(assetId) {
    try {
      await this.call('DELETE', '/assets', { body: { assetIds: [assetId] } });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  /**
   * After an upload whose answer was lost (or whose import outlasted the wait): the newest uploaded
   * 3D asset of the same name since `since`, with the name, description and tags it never got set now.
   */
  async findUploaded(model, { since, includeTags } = {}) {
    const after = since ? Date.parse(since) - 60_000 : 0;
    const data = await this.call('GET', '/assets', { query: { type: 'uploaded-3d', pageSize: 50, sortBy: 'createdAt', sortDirection: 'desc' } });
    const want = safeName(model.name, 'model');
    const match = (data.assets ?? []).find((a) => {
      const name = a.metadata?.name ?? a.metadata?.fileName ?? '';
      return (name === model.name || withoutModelExt(name) === want) && (!after || Date.parse(a.createdAt) >= after);
    });
    if (!match) return null;
    await this.setMetadata(match.id, this.mapFields(model, { includeTags }).payload);
    return { id: match.id, url: `https://app.scenario.com/assets/${match.id}`, pending: false };
  }

  /** Collections of the same names in the project, holding the moved assets. */
  async ensureCollections(collections) {
    const existing = new Map();
    for await (const c of this.pages('/collections', 'collections', { pageSize: 100 })) existing.set(c.name, c.id);
    const made = [];
    for (const collection of collections) {
      if (!collection.destIds.length) continue;
      const name = collection.name.slice(0, 100); // as Scenario keeps it, so a later run finds it again
      let id = existing.get(name);
      if (!id) {
        const data = await this.call('POST', '/collections', { body: { name } });
        id = data.collection?.id ?? data.id;
        existing.set(name, id);
      }
      for (let i = 0; i < collection.destIds.length; i += 49) {
        await this.call('PUT', `/collections/${id}/assets`, { body: { assetIds: collection.destIds.slice(i, i + 49) } });
      }
      made.push({ name: collection.name, id, models: collection.destIds.length });
    }
    return { made };
  }
}

/** PUTs bytes [start, end) of a file to a presigned part URL (no auth header: the URL is signed). */
async function putPart(url, path, start, end, signal) {
  let response;
  try {
    response = await fetch(url, {
      method: 'PUT',
      headers: { 'content-length': String(end - start) },
      body: end > start ? createReadStream(path, { start, end: end - 1 }) : Buffer.alloc(0),
      duplex: 'half',
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('Scenario storage', 0, 'NETWORK_ERROR', `The upload to Scenario was interrupted: ${error.cause?.code ?? error.message}`);
  }
  if (!response.ok) {
    await response.text().catch(() => '');
    throw new ApiError('Scenario storage', response.status, statusCode(response.status), `Scenario’s storage refused a part of the file (${response.status}).`);
  }
  await response.arrayBuffer().catch(() => {});
}
