// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Cesium ion (ion.cesium.com) as a provider: a source (the account's own glTF assets, as GLB) and a
// destination (new assets tiled from a model file: 3D Tiles by default, or a glTF model).
//
// From the Cesium ion REST API (OpenAPI at https://ion.cesium.com/openapi.yaml, December 2026, and
// the upload tutorial https://cesium.com/learn/ion/ion-upload-rest/):
//   - Base https://api.cesium.com; an access token as `Authorization: Bearer`. Scopes used here:
//     assets:list (GET /v1/assets), assets:read (GET /v1/assets/{id}, …/endpoint) and assets:write
//     (POST/DELETE /v1/assets). GET /v1/me answers with { id, scopes, username? } for any token.
//   - GET /v1/assets?limit=&page= pages with an RFC 5988 Link header (rel="next"). Each item has id,
//     type (3DTILES · GLTF · IMAGERY · TERRAIN · KML · CZML · GEOJSON · CHANGE_DETECTION), name,
//     description, attribution, bytes, dateAdded, status, labels, creatorId. Asset Depot assets the
//     account has added (Cesium World Terrain…) are listed too; they have no creatorId.
//   - GET /v1/assets/{id}/endpoint → { type, url, accessToken }: for a GLTF asset, url is the
//     model itself (…/model.glb), fetched with that short-lived token. A 3DTILES asset only has its
//     tileset: there is no way to get a model file back out of it (archives are the tiles as
//     hosted, as a zip; clips need a geographic rectangle), so only GLTF assets are a source.
//   - POST /v1/assets { name, description, attribution, type, options: { sourceType: '3D_MODEL' } }
//     → { assetMetadata, uploadLocation: { endpoint, bucket, prefix, accessKey, secretAccessKey,
//     sessionToken }, onComplete: { method, url, fields } }. The files go to that S3 location with
//     the temporary credentials (region us-east-1, valid 12 hours), then onComplete is requested,
//     then GET /v1/assets/{id} shows status AWAITING_FILES → NOT_STARTED → IN_PROGRESS
//     (percentComplete) → COMPLETE, or DATA_ERROR / ERROR.
//   - 3D_MODEL takes OBJ, FBX, COLLADA, glTF/GLB (and their textures), or a zip of them.
// Not documented: limits on name or description length, the largest upload, rate limits.

import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry, sleep } from '../http.js';
import { safeName } from '../util.js';
import { S3Client } from './s3.js';
import { downloadToFile, statusCode } from './transport.js';
import { canonicalModel, descriptionWithFooter, parseFooter, row, summarize } from './metadata.js';

const BASE = 'https://api.cesium.com';
const APP = 'https://ion.cesium.com';

/** What the 3D_MODEL source type tiles. Several files (OBJ + MTL + textures, glTF + bin) go as they are. */
export const CESIUM_UPLOAD_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx', '.dae', '.zip'];

export const CESIUM_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: CESIUM_UPLOAD_EXTENSIONS, out: ['glb'] },
  metadata: { name: true, description: true, tags: false, license: false, categories: false, collections: false, versions: false, visibility: false, thumbnail: false, noAI: false },
  idempotent: false, // POST /v1/assets takes no idempotency key
  maxFileBytes: null, // not published
  auth: 'token',
};

/** The scopes the token must have: listing and reading for both sides; writing to be a destination. */
export const CESIUM_SCOPES = { source: ['assets:list', 'assets:read'], destination: ['assets:list', 'assets:read', 'assets:write'] };

const DESCRIPTION_LIMIT = 5000;
const TEXTURE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.bmp', '.tga', '.dds', '.ktx2', '.webp', '.tif', '.tiff', '.gif'];
const SIDE_EXTENSIONS = ['.bin', '.mtl', ...TEXTURE_EXTENSIONS];
const CONTENT_TYPES = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.obj': 'model/obj', '.mtl': 'model/mtl', '.zip': 'application/zip', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

function parseError(response, body) {
  const said = (typeof body?.message === 'string' && body.message) || (typeof body?.raw === 'string' && body.raw) || '';
  const message =
    response.status === 401
      ? 'Cesium ion did not accept this access token. Copy it again, or make a new one.'
      : response.status === 402
        ? `Cesium ion needs a plan upgrade for this${said ? `: ${said}` : ' (the account may be over its storage quota).'}`
        : response.status === 403
          ? `Cesium ion refused: ${said || 'this token may not do that.'}`
          : said || `Cesium ion answered ${response.status}.`;
  const code = response.status === 402 ? 'PLAN_LIMIT' : typeof body?.code === 'string' && body.code ? body.code : statusCode(response.status);
  return new ApiError('Cesium ion', response.status, code, message, { details: body });
}

/** A file's path inside the model as an object key: its own names, without empty, "." or ".." segments. */
const keyPath = (name) =>
  String(name)
    .split(/[\\/]/)
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/') || 'model';

/** The URL with rel="next" in an RFC 5988 Link header, or null. */
export function nextLink(header) {
  for (const part of String(header ?? '').split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?([^";]+)"?/.exec(part.trim());
    if (m && m[2].split(/\s+/).includes('next')) return m[1];
  }
  return null;
}

export class CesiumProvider {
  /**
   * config: { token, assetType?, keepGltf?, base?, pollMs? }   (keepGltf: true is assetType 'GLTF')
   *   assetType: what a copied model becomes: '3DTILES' (default; tiled, streamable on a globe) or
   *              'GLTF' (one optimised model, which can be copied out of ion again).
   */
  constructor(config = {}) {
    this.id = 'cesium';
    this.name = 'Cesium ion';
    this.capabilities = { ...CESIUM_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.token = String(config.token ?? '').trim();
    this.assetType = config.keepGltf === true || String(config.assetType ?? '3DTILES').toUpperCase() === 'GLTF' ? 'GLTF' : '3DTILES';
    this.pollMs = config.pollMs ?? 10_000;
    this.scope = '';
    this.account = null;
    this.scopes = null;
    this.skipped = { tiled: 0, other: 0, notReady: 0, notOwn: 0 };
  }

  async call(method, pathOrUrl, { query = {}, body, signal, attempts } = {}) {
    const url = new URL(pathOrUrl, this.base);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry(
      'Cesium ion',
      url,
      { method, headers: { authorization: `Bearer ${this.token}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined },
      { parseError, signal, ...(attempts ? { attempts } : {}) },
    );
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new ApiError('Cesium ion', 502, 'BAD_RESPONSE', `Cesium ion answered with something other than JSON: ${text.slice(0, 120)}`);
    }
    return { data, link: response.headers.get('link') };
  }

  /** Checks the token and that it may list and read assets; notes whether it may write. */
  async connect() {
    if (!this.token) throw new ApiError('Cesium ion', 401, 'UNAUTHORIZED', 'Paste a Cesium ion access token.');
    const { data: me } = await this.call('GET', '/v1/me');
    this.scopes = Array.isArray(me.scopes) ? me.scopes : null;
    const missing = this.scopes ? CESIUM_SCOPES.source.filter((s) => !this.scopes.includes(s)) : [];
    if (missing.length) {
      throw new ApiError('Cesium ion', 403, 'MISSING_SCOPE', `This token lacks ${missing.join(' and ')}. Make a token with assets:list, assets:read and (to copy models into ion) assets:write; the Default Token can't list assets.`, { details: { scopes: this.scopes, missing } });
    }
    const id = me.id !== undefined && me.id !== null ? String(me.id) : null;
    this.account = { id, name: me.username || (id ? `ion account ${id}` : 'Cesium ion'), canWrite: this.scopes ? this.scopes.includes('assets:write') : null, scopes: this.scopes };
    this.scope = id ?? '';
    return this.account;
  }

  /** Every asset of the account, page by page (the Link header names the next page). */
  async *assets({ signal, query = {} } = {}) {
    let next = '/v1/assets';
    let params = { limit: 1000, ...query };
    while (next) {
      const { data, link } = await this.call('GET', next, { query: params, signal });
      for (const item of data.items ?? []) yield item;
      next = nextLink(link);
      params = {}; // the next link is opaque and complete
    }
  }

  /** Is this asset the signed-in account's own upload (not an Asset Depot one, not someone else's)? */
  isOwn(asset) {
    if (asset.creatorId === undefined || asset.creatorId === null) return false; // Asset Depot / premium
    return !this.account?.id || String(asset.creatorId) === this.account.id;
  }

  // ---- source --------------------------------------------------------------------------------

  /**
   * The account's own glTF assets that finished processing. Tiled assets (3D Tiles, terrain,
   * imagery…) have no model file to hand over and are counted in `skipped` instead.
   */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    this.skipped = { tiled: 0, other: 0, notReady: 0, notOwn: 0 };
    const models = [];
    for await (const asset of this.assets({ signal })) {
      if (!this.isOwn(asset)) {
        if (asset.creatorId !== undefined && asset.creatorId !== null) this.skipped.notOwn++;
        continue;
      }
      if (asset.type !== 'GLTF') {
        this.skipped[asset.type === '3DTILES' ? 'tiled' : 'other']++;
        continue;
      }
      if (asset.status && asset.status !== 'COMPLETE') {
        this.skipped.notReady++;
        continue;
      }
      models.push(this.toCanonical(asset));
    }
    return models;
  }

  toCanonical(asset) {
    const parsed = parseFooter(asset.description ?? '');
    const bytes = Number(asset.bytes);
    return canonicalModel({
      sourceProvider: 'cesium',
      sourceId: asset.id,
      name: asset.name || 'Untitled model',
      description: parsed.description,
      tags: [...(asset.labels ?? []).map((l) => l?.name).filter(Boolean), ...(parsed.tags ?? [])],
      categories: parsed.categories ?? [],
      license: parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? (asset.attribution || null),
      url: `${APP}/assets/${asset.id}`,
      sizeBytes: Number.isFinite(bytes) && bytes > 0 ? bytes : null,
      formats: { glb: { sizeBytes: Number.isFinite(bytes) && bytes > 0 ? bytes : null } },
      thumbnail: null,
      createdAt: asset.dateAdded ?? null,
      visibility: 'private',
      ownerId: asset.creatorId !== undefined && asset.creatorId !== null ? String(asset.creatorId) : null,
      extra: { type: asset.type, labels: (asset.labels ?? []).map((l) => l?.name).filter(Boolean), archivable: asset.archivable ?? null, exportable: asset.exportable ?? null, creatorUsername: asset.creatorUsername ?? null, importedFrom: parsed.sourceUrl ?? null },
    });
  }

  async collections() {
    return [];
  }

  /** The asset's model.glb, through its endpoint and the short-lived token that comes with it. */
  async download(model, { dir, accept = ['*'], onProgress = () => {}, signal } = {}) {
    if (!(accept.includes('*') || accept.includes('.glb'))) throw new ApiError('Cesium ion', 415, 'UNSUPPORTED_FORMAT', 'Cesium ion hands over GLB, which the destination doesn’t take.');
    const fileName = `${safeName(model.name, 'model')}.glb`;
    const path = join(dir, fileName);
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: endpoint } = await this.call('GET', `/v1/assets/${encodeURIComponent(model.sourceId)}/endpoint`, { signal });
      if (endpoint.type !== 'GLTF' || !endpoint.url) throw new ApiError('Cesium ion', 422, 'NO_MODEL', 'This Cesium ion asset is not a glTF model, so there is no model file to copy.');
      try {
        await downloadToFile(endpoint.url, path, {
          service: 'Cesium ion',
          headers: endpoint.accessToken ? { authorization: `Bearer ${endpoint.accessToken}` } : undefined,
          signal,
          onProgress: (done, total) => onProgress(done, total || model.sizeBytes || 0),
        });
      } catch (error) {
        lastError = error;
        // The endpoint token lasts about an hour: ask for a fresh one once.
        if (signal?.aborted || !(error.status === 401 || error.status === 403 || error.code === 'NETWORK_ERROR' || error.code === 'DOWNLOAD_INCOMPLETE')) throw error;
        continue;
      }
      const { size } = await stat(path);
      return { files: [{ path, name: fileName, sizeBytes: size }], main: fileName, format: 'glb', thumbnail: null, note: null };
    }
    throw lastError;
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model, { includeTags = true } = {}) {
    const description = descriptionWithFooter(model, { limit: DESCRIPTION_LIMIT, include: { tags: includeTags, attribution: false } });
    const attribution = model.attribution ?? '';
    const payload = { name: model.name, description, attribution, type: this.assetType, options: { sourceType: '3D_MODEL' } };
    const fields = [
      row('name', model.name, 'name', 'kept'),
      row('description', summarize(model.description), 'description', 'kept', 'Markdown, followed by a line with what Cesium ion has no field for.'),
      row('attribution', model.attribution, 'attribution', 'kept', 'Shown wherever the asset is displayed.'),
      row('tags', summarize(model.tags), includeTags ? 'description' : null, !model.tags.length ? 'kept' : includeTags ? 'moved' : 'dropped', 'Labels need another scope; the tags go in the description line.'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept'),
      row('license', summarize(model.license), 'description', model.license ? 'moved' : 'kept', 'Cesium ion has no license field.'),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), null, model.collections.length ? 'dropped' : 'kept', 'Cesium ion has no collections.'),
      row('thumbnail', model.thumbnail ? 'image' : null, null, model.thumbnail ? 'dropped' : 'kept', 'Cesium ion makes no thumbnails for assets.'),
      row('visibility', model.visibility, 'private', model.visibility && model.visibility !== 'private' ? 'changed' : 'kept', 'Cesium ion assets are private to the account; share them with access tokens.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    const warnings = [];
    if (this.account?.canWrite === false) warnings.push({ code: 'NO_WRITE_SCOPE', text: 'This token lacks assets:write, so Cesium ion will refuse the upload. Make a token with assets:write.' });
    return { payload, fields, warnings };
  }

  /** The files to send: one model file, or a model with its side files (OBJ + MTL + textures, glTF + bin). */
  uploadFiles(pkg) {
    const ext = (name) => extname(String(name)).toLowerCase();
    const mainExt = ext(pkg.main);
    if (!CESIUM_UPLOAD_EXTENSIONS.includes(mainExt)) {
      throw new ApiError('app', 415, 'UNSUPPORTED_FORMAT', `Cesium ion doesn’t take ${mainExt || 'this kind of'} files. It takes ${CESIUM_UPLOAD_EXTENSIONS.join(', ')}.`);
    }
    const files = pkg.files.filter((f) => f.name === pkg.main || CESIUM_UPLOAD_EXTENSIONS.includes(ext(f.name)) || SIDE_EXTENSIONS.includes(ext(f.name)));
    const models = files.filter((f) => CESIUM_UPLOAD_EXTENSIONS.includes(ext(f.name)));
    // One asset is one model: a second model file would be tiled into the same asset, so only the main one goes.
    return files.filter((f) => f.name === pkg.main || !models.includes(f));
  }

  async upload(pkg, model, { onProgress = () => {}, signal, includeTags } = {}) {
    if (this.account?.canWrite === false) throw new ApiError('Cesium ion', 403, 'MISSING_SCOPE', 'This token lacks assets:write. Make a token with assets:list, assets:read and assets:write.');
    const files = [];
    for (const f of this.uploadFiles(pkg)) files.push({ ...f, sizeBytes: f.sizeBytes ?? (await stat(f.path)).size });
    const total = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    const { payload } = this.mapFields(model, { includeTags });

    // 1. The asset. Not retried: a resent POST could make a second asset.
    const { data: created } = await this.call('POST', '/v1/assets', { body: payload, signal, attempts: 1 });
    const id = created.assetMetadata?.id;
    const location = created.uploadLocation;
    if (!id || !location?.bucket || !location.accessKey) throw new ApiError('Cesium ion', 502, 'NO_UPLOAD', 'Cesium ion made no place to send the file.');
    const url = `${APP}/assets/${id}`;

    try {
      // 2. The files, to ion's S3 bucket with the temporary credentials it gave.
      const s3 = new S3Client({ accessKeyId: location.accessKey, secretAccessKey: location.secretAccessKey, sessionToken: location.sessionToken, endpoint: location.endpoint || 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1', bucket: location.bucket, forcePathStyle: true });
      const prefix = String(location.prefix ?? `sources/${id}/`).replace(/^\/+/, '');
      let sent = 0;
      for (const f of files) {
        // Names are kept as they are: an MTL or a .gltf refers to its textures and buffers by name.
        const key = `${prefix}${prefix && !prefix.endsWith('/') ? '/' : ''}${keyPath(f.name)}`;
        await s3.putFile(key, f.path, { contentType: CONTENT_TYPES[extname(f.name).toLowerCase()] ?? 'application/octet-stream', signal, onBytes: (n) => onProgress((sent += n), total) });
      }
      // 3. Tell ion the files are there, so it starts tiling.
      const done = created.onComplete;
      if (!done?.url) throw new ApiError('Cesium ion', 502, 'NO_COMPLETE', 'Cesium ion gave no way to say the upload is finished.');
      await this.call(done.method || 'POST', done.url, { body: done.fields ?? {}, signal });
    } catch (error) {
      // Nothing usable was made: don't leave an asset waiting for files forever.
      if (!signal?.aborted) await this.removeModel(String(id)).catch(() => {});
      throw error;
    }
    return { id: String(id), url, pending: true, sizeBytes: total, fileName: pkg.main.split('/').pop() };
  }

  /** Follows GET /v1/assets/{id} until COMPLETE, or DATA_ERROR / ERROR. */
  async waitReady(result, { onTick = () => {}, signal, timeoutMs = 2 * 60 * 60 * 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { data: asset } = await this.call('GET', `/v1/assets/${encodeURIComponent(result.id)}`, { signal });
      const status = String(asset.status ?? '').toUpperCase();
      onTick({ processing: status === 'COMPLETE' ? 'succeeded' : status.toLowerCase(), percentComplete: asset.percentComplete ?? null });
      if (status === 'COMPLETE') return { id: String(result.id), url: result.url ?? `${APP}/assets/${result.id}` };
      if (status === 'DATA_ERROR') throw new ApiError('Cesium ion', 422, 'DATA_ERROR', 'Cesium ion could not tile this file: the data is invalid or not supported. Open the asset in Cesium ion for details.');
      if (status === 'ERROR') throw new ApiError('Cesium ion', 500, 'TILING_FAILED', 'Cesium ion failed to tile this file (an internal error). Try again, or contact Cesium support.');
      if (Date.now() > deadline) throw new ApiError('Cesium ion', 0, 'PROCESSING_TIMEOUT', 'Cesium ion is still tiling this model. It may finish on its own; check it in Cesium ion.');
      await sleep(this.pollMs, signal);
    }
  }

  async exists(id) {
    try {
      const { data } = await this.call('GET', `/v1/assets/${encodeURIComponent(id)}`);
      return !['DATA_ERROR', 'ERROR'].includes(data.status);
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async removeModel(id) {
    try {
      await this.call('DELETE', `/v1/assets/${encodeURIComponent(id)}`, { attempts: 2 });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  /**
   * After an upload whose answer was lost: the newest of the account's assets with the same name,
   * added since `since`, whose files arrived (one still AWAITING_FILES is an upload that didn't finish).
   */
  async findUploaded(model, { since } = {}) {
    if (!this.account) await this.connect();
    const after = since ? Date.parse(since) - 60_000 : 0;
    const { data } = await this.call('GET', '/v1/assets', { query: { limit: 50, sortBy: 'DATE_ADDED', sortOrder: 'DESC' } });
    const match = (data.items ?? []).find((a) => a.name === model.name && this.isOwn(a) && (!after || Date.parse(a.dateAdded) >= after) && a.status !== 'AWAITING_FILES');
    if (!match) return null;
    return { id: String(match.id), url: `${APP}/assets/${match.id}`, pending: match.status !== 'COMPLETE' };
  }
}
