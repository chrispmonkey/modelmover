// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// echo3D (echo3d.com) as a provider: a source (the 3D model entries of a collection) and a
// destination (POST /upload, one entry per model).
//
// From the echo3D API docs (https://docs.echo3d.com/api):
//   - Every call needs an OAuth bearer token (POST /oauth/token, grant_type=client_credentials, the
//     API client's id and secret as Basic auth; it lasts an hour) and the collection's API key as `key`.
//   - GET /query?key= returns the whole collection at once: { apiKey, db: { <entryId>: entry } }.
//     entry.hologram is the content (type MODEL_HOLOGRAM for 3D, storageID/filename of the upload,
//     plus material and texture files for an OBJ); entry.additionalData holds metadata as strings,
//     including glbHologramStorageID / usdzHologramStorageID when echo3D has made those.
//   - GET /query?key=&file=<storageID> downloads a stored file. POST /download { key, entryId,
//     fileFormat, convertMissing } redirects to a file in that format, converting it first if needed.
//   - POST /upload (multipart: key, file, target_type…) answers with the new entry, or with a line of
//     text when processing outlasts its five-minute wait (the entry exists, its id isn't said).
//   - POST /post?key=&entry=&data=&value= sets one metadata key; POST /delete?key=&entry= deletes.
// Not documented: a name or description field (the app writes `name` and `description` keys and
// reads them back), the stored form of `tags` (read and written comma-separated), rate limits.

import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError, fetchWithRetry } from '../http.js';
import { safeName } from '../util.js';
import { downloadToFile, postMultipart, statusCode } from './transport.js';
import { canonicalModel, descriptionWithFooter, parseFooter, row, singleFile, summarize } from './metadata.js';

const BASE = 'https://api.echo3d.com';

/** What echo3D's examples and converter name as 3D formats. One file per upload. */
export const ECHO3D_UPLOAD_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx', '.usdz', '.stl', '.dae'];

export const ECHO3D_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ECHO3D_UPLOAD_EXTENSIONS, out: ['glb', 'original', 'usdz'] },
  metadata: { name: true, description: true, tags: true, license: false, categories: false, collections: false, versions: false, visibility: false, thumbnail: false, noAI: false },
  idempotent: false,
  maxFileBytes: null, // not published
  auth: 'keys',
};

const DESCRIPTION_LIMIT = 2000; // it travels in a query string

function parseError(response, body) {
  const text = typeof body?.raw === 'string' ? body.raw : typeof body?.error_description === 'string' ? body.error_description : typeof body?.error === 'string' ? body.error : typeof body?.message === 'string' ? body.message : '';
  const invalidToken = response.status === 401 && /invalid_token/i.test(response.headers?.get?.('www-authenticate') ?? '');
  let message = text || `echo3D answered ${response.status}.`;
  if (response.status === 404 && /^Key .* not found/i.test(text)) message = 'echo3D knows no collection with this API key.';
  if (response.status === 403) message = `echo3D refused: ${text || 'the API client’s account may not do that in this collection.'}`;
  return new ApiError('echo3D', response.status, invalidToken ? 'INVALID_TOKEN' : /^Key .* not found/i.test(text) ? 'UNKNOWN_KEY' : statusCode(response.status), message, { details: body });
}

const epochIso = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
};
const splitTags = (value) => (Array.isArray(value) ? value : String(value ?? '').split(',')).map((t) => String(t).trim()).filter(Boolean);
const withoutExt = (name) => String(name ?? '').replace(/\.[^.]+$/, '');

export class Echo3DProvider {
  /** config: { apiKey, clientId, clientSecret, base? } */
  constructor(config = {}) {
    this.id = 'echo3d';
    this.name = 'echo3D';
    this.capabilities = { ...ECHO3D_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.apiKey = config.apiKey ?? '';
    this.clientId = config.clientId ?? '';
    this.clientSecret = config.clientSecret ?? '';
    this.scope = this.apiKey;
    this.account = null;
    this.token = null;
    this.tokenExpires = 0;
  }

  /** A bearer token, reused until a minute before it expires. */
  async bearer({ fresh = false, signal } = {}) {
    if (!fresh && this.token && Date.now() < this.tokenExpires - 60_000) return this.token;
    const response = await fetchWithRetry(
      'echo3D',
      `${this.base}/oauth/token`,
      {
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: 'grant_type=client_credentials',
      },
      {
        signal,
        parseError: (res, body) => {
          const error = parseError(res, body);
          if (res.status === 401 || body?.error === 'invalid_client') {
            error.code = 'INVALID_CLIENT';
            error.message = 'echo3D did not accept this API client id and secret.';
          }
          return error;
        },
      },
    );
    const data = await response.json();
    if (!data.access_token) throw new ApiError('echo3D', 502, 'NO_TOKEN', 'echo3D gave no access token.');
    this.token = data.access_token;
    this.tokenExpires = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return this.token;
  }

  /** One API call with the token and the key; a token echo3D calls invalid is renewed once. */
  async request(method, path, { query = {}, form, signal, redirect } = {}) {
    for (let attempt = 0; ; attempt++) {
      const token = await this.bearer({ fresh: attempt > 0, signal });
      const url = new URL(this.base + path);
      for (const [k, v] of Object.entries({ key: this.apiKey, ...query })) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      try {
        return await fetchWithRetry(
          'echo3D',
          url,
          { method, redirect, headers: { authorization: `Bearer ${token}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams({ key: this.apiKey, ...form }).toString() : undefined },
          { parseError, signal },
        );
      } catch (error) {
        if (error.code === 'INVALID_TOKEN' && attempt === 0) continue;
        throw error;
      }
    }
  }

  async query(query = {}, { signal } = {}) {
    const response = await this.request('GET', '/query', { query, signal });
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError('echo3D', 502, 'BAD_RESPONSE', `echo3D answered with something other than JSON: ${text.slice(0, 120)}`);
    }
  }

  async connect() {
    await this.bearer();
    const data = await this.query({ type: 'MODEL_HOLOGRAM' });
    this.cache = data;
    this.account = { id: data.apiKey ?? this.apiKey, name: `collection ${data.apiKey ?? this.apiKey}` };
    this.scope = data.apiKey ?? this.apiKey;
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  /** Every 3D model entry of the collection. Video, image and empty entries are left out. */
  async listModels({ signal } = {}) {
    const data = this.cache ?? (await this.query({ type: 'MODEL_HOLOGRAM' }, { signal }));
    this.cache = null; // the next listing asks again
    return Object.values(data.db ?? {})
      .filter((entry) => entry?.hologram?.type === 'MODEL_HOLOGRAM' && entry.hologram.storageID)
      .map((entry) => this.toCanonical(entry));
  }

  toCanonical(entry) {
    const h = entry.hologram;
    const d = entry.additionalData ?? {};
    const parsed = parseFooter(d.description ?? '');
    const size = Number(d.fileSize);
    return canonicalModel({
      sourceProvider: 'echo3d',
      sourceId: entry.id,
      name: d.name || withoutExt(h.filename) || 'Untitled model',
      description: parsed.description,
      tags: [...splitTags(d.tags), ...(parsed.tags ?? [])],
      categories: parsed.categories ?? [],
      license: parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: d.shortURL || null,
      sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
      formats: {
        glb: { sizeBytes: null },
        original: { sizeBytes: Number.isFinite(size) && size > 0 ? size : null, extension: extname(h.filename ?? '').toLowerCase() || null },
        usdz: { sizeBytes: null },
      },
      thumbnail: d.screenshotStorageID ? `echo3d-file:${d.screenshotStorageID}` : null,
      createdAt: epochIso(d.createdAt),
      extra: {
        filename: h.filename ?? null,
        storageID: h.storageID,
        materialFilename: h.materialFilename ?? null,
        materialStorageID: h.materialStorageID ?? null,
        textures: (h.textureStorageIDs ?? []).map((id, i) => ({ storageID: id, filename: h.textureFilenames?.[i] ?? `texture-${i + 1}` })),
        glbStorageID: d.glbHologramStorageID ?? null,
        usdzStorageID: d.usdzHologramStorageID ?? null,
        folder: d.filePath && d.filePath !== 'null' ? d.filePath : null,
        source: d.source ?? null,
        importedFrom: d.sourceUrl || parsed.sourceUrl || null,
        ...(d.sourceProvider && d.sourceId ? { origin: { provider: d.sourceProvider, id: d.sourceId, url: d.sourceUrl || null } } : {}),
      },
    });
  }

  async collections() {
    return [];
  }

  /** Streams one stored file (GET /query?file=) to `path`. */
  async fetchStored(storageID, path, { signal, onProgress } = {}) {
    const token = await this.bearer({ signal });
    const url = new URL(`${this.base}/query`);
    url.searchParams.set('key', this.apiKey);
    url.searchParams.set('file', storageID);
    await downloadToFile(url.toString(), path, { service: 'echo3D', headers: { authorization: `Bearer ${token}` }, signal, onProgress });
  }

  /** POST /download: the entry in `fileFormat`, converted first when echo3D has none yet. */
  async fetchConverted(model, fileFormat, path, { signal, onProgress } = {}) {
    // Fetched here, not through request(): the answer is a redirect, which must not be followed with the token.
    const body = new URLSearchParams({ key: this.apiKey, entryId: model.sourceId, fileFormat, convertMissing: 'true' }).toString();
    let response;
    for (let attempt = 0; ; attempt++) {
      const token = await this.bearer({ fresh: attempt > 0, signal });
      try {
        response = await fetch(`${this.base}/download`, { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' }, body, signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ApiError('echo3D', 0, 'NETWORK_ERROR', `Could not reach echo3D: ${error.cause?.code ?? error.message}`);
      }
      if (response.ok || (response.status >= 300 && response.status < 400)) break;
      const text = await response.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text.slice(0, 300) };
      }
      const error = parseError(response, parsed);
      if (error.code === 'INVALID_TOKEN' && attempt === 0) continue;
      throw error;
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => {});
      // The redirect is to storage: no credentials go with it.
      return downloadToFile(new URL(location, this.base).toString(), path, { service: 'echo3D storage', signal, onProgress });
    }
    if (!response.body) throw new ApiError('echo3D', 502, 'NO_DOWNLOAD', `echo3D gave no ${fileFormat} file for this model.`);
    await mkdir(join(path, '..'), { recursive: true });
    await pipeline(Readable.fromWeb(response.body), createWriteStream(`${path}.part`)).catch(async (error) => {
      await rm(`${path}.part`, { force: true });
      throw error;
    });
    await rename(`${path}.part`, path);
  }

  /**
   * GLB by default (echo3D keeps or makes one), else the original upload (with an OBJ's material and
   * textures), else USDZ: the first the destination takes.
   */
  async download(model, { dir, format = 'glb', accept = ['*'], onProgress = () => {}, signal } = {}) {
    const x = model.extra ?? {};
    const takes = (ext) => accept.includes('*') || accept.includes(ext);
    const originalExt = extname(x.filename ?? '').toLowerCase();
    const sideFiles = Boolean(x.textures?.length || x.materialStorageID); // an OBJ with its MTL and textures goes as a zip
    const usable = (f) => (f === 'original' ? (sideFiles ? takes('.zip') : takes(originalExt)) : takes(`.${f}`));
    const order = [format, ...this.capabilities.formats.out.filter((f) => f !== format)].filter(usable);
    if (!order.length) throw new ApiError('echo3D', 415, 'UNSUPPORTED_FORMAT', 'The destination takes none of the formats echo3D can hand over.');
    const base = safeName(model.name, 'model');
    let lastError;
    for (const f of order) {
      try {
        let pkg;
        if (f === 'original') {
          const main = `${base}${originalExt}`;
          const files = [{ name: main, storageID: x.storageID }];
          if (x.materialStorageID) files.push({ name: safeFile(x.materialFilename, 'material.mtl'), storageID: x.materialStorageID });
          for (const t of x.textures ?? []) files.push({ name: safeFile(t.filename, 'texture'), storageID: t.storageID });
          const out = [];
          for (const file of files) {
            const path = join(dir, file.name);
            await this.fetchStored(file.storageID, path, { signal, onProgress: file.name === main ? onProgress : undefined });
            out.push({ path, name: file.name, sizeBytes: (await stat(path)).size });
          }
          pkg = { files: out, main, format: 'original' };
        } else {
          const name = `${base}.${f}`;
          const path = join(dir, name);
          const stored = f === 'glb' ? x.glbStorageID : x.usdzStorageID;
          if (stored) await this.fetchStored(stored, path, { signal, onProgress });
          else await this.fetchConverted(model, f, path, { signal, onProgress });
          pkg = { files: [{ path, name, sizeBytes: (await stat(path)).size }], main: name, format: f };
        }
        pkg.note = f !== format ? `No ${format} from echo3D the destination takes; sent ${f === 'original' ? 'the original' : f} instead.` : null;
        pkg.thumbnail = null;
        if (model.thumbnail?.startsWith('echo3d-file:')) {
          const thumb = join(dir, 'thumbnail.png');
          pkg.thumbnail = await this.fetchStored(model.thumbnail.slice('echo3d-file:'.length), thumb, { signal }).then(() => thumb, () => null);
        }
        return pkg;
      } catch (error) {
        lastError = error;
        if (signal?.aborted || !(error.status === 404 || error.status === 422 || error.code === 'NO_DOWNLOAD')) throw error;
      }
    }
    throw lastError;
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model, { includeTags = true } = {}) {
    const description = descriptionWithFooter(model, { limit: DESCRIPTION_LIMIT, include: { tags: false } });
    const tags = includeTags ? model.tags.map((t) => t.replace(/,/g, ' ').trim()).filter(Boolean) : [];
    const fields = [
      row('name', model.name, 'file name + name', 'kept', 'echo3D shows the file name; the full name is kept as metadata too.'),
      row('description', summarize(model.description), 'description', 'kept', `Metadata key "description", at most ${DESCRIPTION_LIMIT} characters, with a line on where it came from.`),
      row('tags', summarize(model.tags), includeTags ? 'tags' : null, model.tags.length && !includeTags ? 'dropped' : 'kept', 'Metadata key "tags", comma-separated.'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept'),
      row('license', summarize(model.license), 'description', model.license ? 'moved' : 'kept', 'echo3D has no license field.'),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), null, model.collections.length ? 'dropped' : 'kept', 'echo3D has folders, not collections.'),
      row('thumbnail', model.thumbnail ? 'image' : null, null, model.thumbnail ? 'dropped' : 'kept', 'echo3D makes its own.'),
      row('visibility', model.visibility, null, model.visibility ? 'dropped' : 'kept', 'Access is set per collection in echo3D.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    // Where it came from, as metadata keys too, so a later run can tell it is already here (../detect.js).
    const source = { provider: model.sourceProvider ?? null, id: model.sourceId != null ? String(model.sourceId) : null, url: /^https?:/.test(model.url ?? '') ? model.url : null };
    return { payload: { name: model.name, description, tags, source }, fields, warnings: [] };
  }

  async upload(pkg, model, { onProgress = () => {}, signal, workDir, includeTags } = {}) {
    const file = await singleFile(pkg, this.capabilities.formats.in, workDir);
    const ext = extname(file.fileName).toLowerCase();
    const fileName = `${safeName(model.name, 'model')}${ext}`;
    const { payload } = this.mapFields(model, { includeTags });
    const started = Date.now();
    let sent = 0;
    const send = async (token) =>
      postMultipart(
        `${this.base}/upload`,
        { fields: [['key', this.apiKey], ['target_type', '2'], ['allowDuplicate', 'true']], file: { field: 'file', path: file.path, name: fileName, contentType: 'application/octet-stream' }, headers: { authorization: `Bearer ${token}`, accept: 'application/json' } },
        { onBytes: (n) => onProgress((sent += n), file.sizeBytes), signal },
      );
    // No retry once bytes are sent (it would make a second entry), except for a token echo3D calls invalid.
    let response = await send(await this.bearer({ signal }));
    if (response.status === 401 && /invalid_token/i.test(String(response.headers['www-authenticate'] ?? ''))) {
      sent = 0;
      response = await send(await this.bearer({ fresh: true, signal }));
    }
    let body;
    try {
      body = JSON.parse(response.text);
    } catch {
      body = { raw: response.text.slice(0, 300) };
    }
    if (response.status < 200 || response.status >= 300) {
      throw parseError({ status: response.status, headers: new Headers(Object.entries(response.headers).map(([k, v]) => [k, String(v)])) }, body);
    }
    let id = body?.id;
    if (!id && /queued|processing/i.test(body?.raw ?? '')) {
      // Processing outlasted echo3D's wait: the entry exists; find it by its file name.
      id = (await this.findEntry(model, { since: new Date(started).toISOString(), fileName }))?.id;
      if (!id) throw new ApiError('echo3D', 202, 'STILL_PROCESSING', 'echo3D took the file and is still processing it. It will appear in the collection; copy this model again later to set its name and tags.');
    }
    if (!id) throw new ApiError('echo3D', 502, 'NO_ENTRY', `echo3D accepted the upload but named no entry: ${String(body?.raw ?? '').slice(0, 120)}`);
    await this.setMetadata(id, payload, { signal });
    return { id, url: body?.additionalData?.shortURL ?? null, pending: false, sizeBytes: file.sizeBytes, fileName };
  }

  /** The name, description and tags, as metadata keys of the entry. */
  async setMetadata(id, payload, { signal } = {}) {
    await this.setData(id, 'name', payload.name, { signal });
    if (payload.description) await this.setData(id, 'description', payload.description, { signal });
    if (payload.tags.length) await this.setData(id, 'tags', payload.tags.join(','), { signal });
    if (payload.source?.provider && payload.source?.id) {
      await this.setData(id, 'sourceProvider', payload.source.provider, { signal });
      await this.setData(id, 'sourceId', payload.source.id, { signal });
      if (payload.source.url) await this.setData(id, 'sourceUrl', payload.source.url, { signal });
    }
  }

  async setData(entry, data, value, { signal } = {}) {
    const response = await this.request('POST', '/post', { query: { entry, data, value }, signal });
    await response.text();
  }

  async exists(id) {
    try {
      const data = await this.query({ entry: id });
      return Boolean(data.db?.[id]);
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async removeModel(id) {
    try {
      const response = await this.request('POST', '/delete', { query: { entry: id } });
      await response.text();
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  /**
   * After an upload whose answer was lost (or that was still processing): the entry, with the name,
   * description and tags it never got set now.
   */
  async findUploaded(model, { since, fileName, includeTags } = {}) {
    const found = await this.findEntry(model, { since, fileName });
    if (found) await this.setMetadata(found.id, this.mapFields(model, { includeTags }).payload);
    return found;
  }

  /** The newest model entry with our file name made since `since`. */
  async findEntry(model, { since, fileName } = {}) {
    const wanted = fileName ?? null;
    const after = since ? Date.parse(since) - 60_000 : 0;
    const data = await this.query({ type: 'MODEL_HOLOGRAM', ...(after ? { fromTimestamp: after } : {}) });
    const base = safeName(model.name, 'model');
    const match = Object.values(data.db ?? {})
      .filter((e) => e?.hologram?.type === 'MODEL_HOLOGRAM')
      .filter((e) => (wanted ? e.hologram.filename === wanted : withoutExt(e.hologram.filename) === base || e.additionalData?.name === model.name))
      .filter((e) => !after || Number(e.additionalData?.createdAt) >= after)
      .sort((a, b) => Number(b.additionalData?.createdAt ?? 0) - Number(a.additionalData?.createdAt ?? 0))[0];
    return match ? { id: match.id, url: match.additionalData?.shortURL ?? null, pending: false } : null;
  }
}

const safeFile = (name, fallback) => {
  const clean = String(name ?? '').split(/[\\/]/).pop();
  const ext = extname(clean).toLowerCase().replace(/[^a-z0-9.]/g, '');
  return clean ? `${safeName(withoutExt(clean), 'file')}${ext}` : fallback;
};

