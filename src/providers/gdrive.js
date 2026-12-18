// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Google Drive as a provider, in the same layout as S3 and a local folder: under a root folder, one
// folder per model holding its files, a thumbnail and model.json (written last). As a source it reads
// folders like these and loose model files too.
//
// From the Drive API v3 docs (https://developers.google.com/workspace/drive/api):
//   - Access tokens come from https://oauth2.googleapis.com/token (grant_type=refresh_token with the
//     OAuth client's id and secret and the user's refresh token). They last about an hour.
//   - files.list takes a query `q` ("'<id>' in parents and trashed = false"; strings escape ' and \
//     with a backslash), pageToken/nextPageToken and `fields`. There is no recursive operator, so the
//     tree is walked folder by folder (several parents OR-ed in one query).
//   - files.get?alt=media downloads a file's bytes. Google Docs, Sheets, shortcuts and other
//     application/vnd.google-apps.* items have no bytes to download and are skipped.
//   - Uploads are resumable: POST (create) or PATCH (replace content) to /upload/drive/v3/files with
//     uploadType=resumable answers with a session URI in Location; the bytes go in PUTs of multiples
//     of 256 KiB with Content-Range; 308 means "more, from the byte after Range"; 200/201 ends it. An
//     interrupted session is asked where it stands with "Content-Range: bytes */<size>".
// Not relied on: Shared drives (only My Drive is read, and only files the user owns: ownedByMe), the
// 403 reasons' exact spelling beyond rateLimitExceeded/userRateLimitExceeded/storageQuotaExceeded/
// insufficientPermissions (anything else is passed on as said). Drive allows two files of one name in
// a folder; the app keeps the first it lists and leaves the other alone.
//
// Removing is always "move to trash" (PATCH trashed=true), never a permanent delete.

import { open, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry, sleep } from '../http.js';
import { downloadToFile, statusCode } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, folderName, fromSidecar, row, summarize, toSidecar, isSidecar } from './metadata.js';

const MiB = 1024 ** 2;
const FOLDER = 'application/vnd.google-apps.folder';

export const GDRIVE_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['as stored'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: true, thumbnail: true, noAI: true },
  idempotent: true, // a model's folder is found by name and its files are replaced in place
  maxFileBytes: 5 * 1024 ** 4, // Drive's documented largest upload (5,120 GB)
  auth: 'token',
};

// ---- the folder layout, shared with the Dropbox adapter ------------------------------------------

const CONTENT_TYPES = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.zip': 'application/zip', '.obj': 'model/obj', '.stl': 'model/stl', '.usdz': 'model/vnd.usdz+zip', '.bin': 'application/octet-stream', '.mtl': 'model/mtl' };
export const contentTypeOf = (name) => CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';

/** A package file's name as a safe relative path ('textures/a.png'), or '' to skip it. */
export const relativeName = (name) =>
  String(name ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');

/**
 * Models from a flat listing of everything under the root, the way the S3 adapter reads a bucket:
 * a folder holding model.json is one model (its files, minus model.json and the thumbnail it names);
 * any other model file is a model of its own, with `<file>.json` as its sidecar when there is one.
 *
 *   objects: [{ key: 'Chair/chair.glb' (relative to the root), size, lastModified, ref }]
 *   getJson(ref) → the parsed JSON, or null
 * Resolves with { models, index }; index: sourceId → { files: [{ ref, name, sizeBytes }], main, thumbnail: { ref, name } | null }.
 */
export async function folderLayoutModels(objects, { provider, urlOf, thumbnailOf, getJson, signal }) {
  const byKey = new Map();
  for (const o of objects) if (!byKey.has(o.key)) byKey.set(o.key, o);
  const unique = [...byKey.values()];
  const folders = unique.filter((o) => o.key === 'model.json' || o.key.endsWith('/model.json')).map((o) => o.key.slice(0, -'model.json'.length));
  // The deepest folder wins, so a model folder inside another is its own model.
  const folderOf = (key) => folders.filter((f) => key.startsWith(f)).sort((a, b) => b.length - a.length)[0];
  const index = new Map();
  const models = [];
  for (const folder of folders) {
    const jsonObject = byKey.get(`${folder}model.json`);
    const json = (await getJson(jsonObject.ref, { signal })) ?? {};
    const thumbKey = typeof json.thumbnail === 'string' && json.thumbnail ? folder + json.thumbnail : null;
    const members = unique.filter((o) => folderOf(o.key) === folder && o.key !== jsonObject.key && o.key !== thumbKey && !o.key.endsWith('.part'));
    const files = members.map((o) => ({ ref: o.ref, name: o.key.slice(folder.length), sizeBytes: o.size }));
    const main = files.find((f) => f.name === json.main) ?? files.find((f) => MODEL_EXTENSIONS.includes(extname(f.name).toLowerCase())) ?? files[0];
    if (!main) continue;
    const sourceId = folder.replace(/\/$/, '') || '.';
    const thumb = thumbKey && byKey.has(thumbKey) ? { ref: byKey.get(thumbKey).ref, name: json.thumbnail } : null;
    index.set(sourceId, { files, main: main.name, thumbnail: thumb });
    const meta = fromSidecar(json);
    const size = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    models.push(
      canonicalModel({
        sourceProvider: provider,
        sourceId,
        name: folder.replace(/\/$/, '').split('/').pop() || 'Untitled model',
        ...meta,
        url: meta.url ?? meta.origin?.url ?? urlOf(jsonObject, folder),
        sizeBytes: size,
        formats: { [extname(main.name).slice(1).toLowerCase() || 'file']: { sizeBytes: size } },
        thumbnail: thumb ? thumbnailOf(thumb.ref) : null,
        createdAt: meta.createdAt ?? jsonObject.lastModified ?? null,
        extra: { ...(meta.extra ?? {}), ...(meta.origin ? { origin: meta.origin } : {}) },
      }),
    );
  }
  for (const object of unique) {
    if (folderOf(object.key) !== undefined || !MODEL_EXTENSIONS.includes(extname(object.key).toLowerCase())) continue;
    const sidecarObject = byKey.get(`${object.key}.json`);
    const meta = fromSidecar(sidecarObject ? ((await getJson(sidecarObject.ref, { signal })) ?? {}) : {});
    const name = object.key.split('/').pop();
    index.set(object.key, { files: [{ ref: object.ref, name, sizeBytes: object.size }], main: name, thumbnail: null });
    models.push(
      canonicalModel({
        sourceProvider: provider,
        sourceId: object.key,
        name: name.replace(/\.[^.]+$/, '').replace(/_+/g, ' '),
        createdAt: object.lastModified,
        ...meta,
        url: meta.url ?? urlOf(object, null),
        sizeBytes: object.size,
        formats: { [extname(name).slice(1).toLowerCase()]: { sizeBytes: object.size } },
      }),
    );
  }
  return { models, index };
}

/** Collections from the models' own lists and a collections.json at the root. */
export function layoutCollections(models, listed, index) {
  const byName = new Map();
  for (const model of models) {
    for (const name of model.collections) {
      if (!byName.has(name)) byName.set(name, { id: name, name, description: '', modelIds: [] });
      byName.get(name).modelIds.push(model.sourceId);
    }
  }
  for (const c of Array.isArray(listed) ? listed : []) {
    if (!c?.name) continue;
    if (!byName.has(c.name)) byName.set(c.name, { id: c.name, name: c.name, description: c.description ?? '', modelIds: [] });
    const entry = byName.get(c.name);
    entry.description ||= c.description ?? '';
    for (const id of c.models ?? []) if (index.has(id) && !entry.modelIds.includes(id)) entry.modelIds.push(id);
  }
  return [...byName.values()];
}

/** collections.json with these collections merged in. */
export function mergeCollections(current, collections) {
  const list = Array.isArray(current) ? current : [];
  for (const c of collections) {
    if (!c.destIds.length) continue;
    let entry = list.find((e) => e.name === c.name);
    if (!entry) list.push((entry = { name: c.name, description: c.description ?? '', models: [] }));
    entry.models = [...new Set([...(entry.models ?? []), ...c.destIds])];
  }
  return list;
}

/** The mapping report of a folder layout: everything goes in model.json. */
export function layoutMapFields(model) {
  const fields = ['name', 'description', 'tags', 'categories', 'license', 'noAI', 'attribution', 'source', 'collections', 'visibility', 'createdAt'].map((field) =>
    row(field, summarize(field === 'source' ? model.url : model[field]), 'model.json', 'sidecar'),
  );
  fields.push(row('thumbnail', model.thumbnail ? 'image' : null, model.thumbnail ? 'thumbnail file' : null, 'kept'));
  return { payload: null, fields, warnings: [] };
}

/** Reads bytes [start, end) of a file, or of a buffer. */
export async function readRange(source, start, end) {
  if (Buffer.isBuffer(source)) return source.subarray(start, end);
  const handle = await open(source, 'r');
  try {
    const buffer = Buffer.alloc(end - start);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, start + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    return buffer.subarray(0, read);
  } finally {
    await handle.close();
  }
}

// ---- the Drive client ------------------------------------------------------------------------------

const quote = (text) => `'${String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function driveError(response, body) {
  const status = response.status;
  // OAuth errors: { error: 'invalid_grant', error_description }
  if (typeof body?.error === 'string') {
    const code = body.error === 'invalid_grant' ? 'INVALID_GRANT' : body.error === 'invalid_client' || body.error === 'unauthorized_client' ? 'INVALID_CLIENT' : statusCode(status);
    const messages = {
      INVALID_GRANT: 'Google did not accept this refresh token: it was revoked, has expired, or was made for another OAuth client.',
      INVALID_CLIENT: 'Google did not accept this OAuth client id and secret (or the refresh token was made with another client).',
    };
    return new ApiError('Google Drive', status, code, messages[code] ?? body.error_description ?? body.error, { details: body });
  }
  const e = body?.error ?? {};
  const reason = e.errors?.[0]?.reason ?? e.details?.find?.((d) => d.reason)?.reason ?? e.status ?? '';
  let code = statusCode(status);
  let message = e.message || (typeof body?.raw === 'string' && body.raw) || `Google Drive answered ${status}.`;
  if (status === 401) {
    code = 'UNAUTHORIZED';
    message = 'Google Drive did not accept the access token.';
  } else if (status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(reason)) code = 'RATE_LIMITED';
  else if (status === 403 && /storageQuotaExceeded/.test(reason)) {
    code = 'QUOTA_EXCEEDED';
    message = 'The Google Drive is full.';
  } else if (status === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|PERMISSION_DENIED/.test(reason)) {
    code = 'INSUFFICIENT_SCOPE';
    message = 'The refresh token was made without access to Drive files. Make it again with the https://www.googleapis.com/auth/drive scope.';
  } else if (status === 403 && /accessNotConfigured|SERVICE_DISABLED/.test(reason)) {
    code = 'API_DISABLED';
    message = 'The Google Drive API is not turned on for this OAuth client’s Cloud project. Enable it in the Cloud console, then try again.';
  }
  return new ApiError('Google Drive', status, code, message, { details: body });
}

export class DriveClient {
  /** { clientId, clientSecret, refreshToken, accessToken?, base?, tokenUrl? } */
  constructor({ clientId, clientSecret, refreshToken, accessToken, base = 'https://www.googleapis.com', tokenUrl = 'https://oauth2.googleapis.com/token' } = {}) {
    this.clientId = String(clientId ?? '').trim();
    this.clientSecret = String(clientSecret ?? '').trim();
    this.refreshToken = String(refreshToken ?? '').trim();
    this.token = String(accessToken ?? '').trim() || null;
    this.tokenExpires = this.token ? Infinity : 0;
    this.api = `${base}/drive/v3`;
    this.uploadApi = `${base}/upload/drive/v3`;
    this.tokenUrl = tokenUrl;
    if (!this.refreshToken && !this.token) throw new ApiError('Google Drive', 401, 'NO_CREDENTIALS', 'A refresh token (with the OAuth client id and secret) is needed.');
    if (this.refreshToken && (!this.clientId || !this.clientSecret)) throw new ApiError('Google Drive', 401, 'NO_CLIENT', 'The OAuth client id and secret the refresh token was made with are needed too.');
  }

  get refreshable() {
    return Boolean(this.refreshToken);
  }

  async bearer({ fresh = false, signal } = {}) {
    if (!fresh && this.token && Date.now() < this.tokenExpires - 60_000) return this.token;
    if (!this.refreshable) {
      if (this.token && !fresh) return this.token;
      throw new ApiError('Google Drive', 401, 'UNAUTHORIZED', 'The access token has expired. Give a refresh token instead, which the app can renew.');
    }
    const response = await fetchWithRetry(
      'Google Drive',
      this.tokenUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, refresh_token: this.refreshToken, grant_type: 'refresh_token' }).toString(),
      },
      { parseError: driveError, signal },
    );
    const data = await response.json();
    if (!data.access_token) throw new ApiError('Google Drive', 502, 'NO_TOKEN', 'Google gave no access token.');
    this.token = data.access_token;
    this.tokenExpires = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    this.grantedScope = data.scope ?? null;
    return this.token;
  }

  /** One API call; a rejected token is renewed once, and a 403 rate limit is waited out. */
  async request(method, url, { query = {}, json, headers = {}, signal, raw = false } = {}) {
    const target = new URL(url);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) target.searchParams.set(k, String(v));
    for (let attempt = 0, renewed = false; ; attempt++) {
      const token = await this.bearer({ signal });
      try {
        const response = await fetchWithRetry(
          'Google Drive',
          target,
          { method, headers: { authorization: `Bearer ${token}`, ...(json !== undefined ? { 'content-type': 'application/json; charset=UTF-8' } : {}), ...headers }, body: json !== undefined ? JSON.stringify(json) : undefined },
          { parseError: driveError, signal },
        );
        if (raw) return response;
        const text = await response.text();
        return text ? JSON.parse(text) : {};
      } catch (error) {
        if (error.code === 'UNAUTHORIZED' && !renewed && this.refreshable) {
          renewed = true;
          this.tokenExpires = 0;
          continue;
        }
        if (error.code === 'RATE_LIMITED' && error.status === 403 && attempt < 4) {
          await sleep(1000 * 2 ** attempt, signal);
          continue;
        }
        throw error;
      }
    }
  }

  about({ signal } = {}) {
    return this.request('GET', `${this.api}/about`, { query: { fields: 'user(displayName,emailAddress,permissionId)' }, signal });
  }

  get(id, { signal, fields = 'id,name,mimeType,trashed,ownedByMe,parents' } = {}) {
    return this.request('GET', `${this.api}/files/${encodeURIComponent(id)}`, { query: { fields }, signal });
  }

  /** Every non-trashed child of any of these folders (one query per 40 of them). */
  async children(parentIds, { signal, extra = '' } = {}) {
    const out = [];
    for (let i = 0; i < parentIds.length; i += 40) {
      const batch = parentIds.slice(i, i + 40);
      const q = `(${batch.map((id) => `${quote(id)} in parents`).join(' or ')}) and trashed = false${extra ? ` and ${extra}` : ''}`;
      let pageToken;
      do {
        const page = await this.request('GET', `${this.api}/files`, {
          query: { q, spaces: 'drive', pageSize: 1000, pageToken, fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,parents,ownedByMe)' },
          signal,
        });
        out.push(...(page.files ?? []));
        pageToken = page.nextPageToken;
      } while (pageToken);
    }
    return out;
  }

  /** The child of `parentId` with this exact name (a folder when folder is true), or null. */
  async child(parentId, name, { folder = false, signal } = {}) {
    const found = await this.children([parentId], { signal, extra: `name = ${quote(name)}${folder ? ` and mimeType = ${quote(FOLDER)}` : ` and mimeType != ${quote(FOLDER)}`}` });
    return found[0] ?? null;
  }

  /**
   * Everything under a folder: files as { key, size, lastModified, ref, ownedByMe } and folders as a
   * Map of relative path ('' for the folder itself, 'textures' …) → id. Google-apps items are skipped.
   */
  async walk(rootId, { signal } = {}) {
    const folders = new Map([['', rootId]]);
    const pathOf = new Map([[rootId, '']]);
    const files = [];
    let level = [rootId];
    while (level.length) {
      const next = [];
      for (const item of await this.children(level, { signal })) {
        const parent = (item.parents ?? []).find((p) => pathOf.has(p) && level.includes(p));
        if (parent === undefined) continue;
        const key = `${pathOf.get(parent) ? `${pathOf.get(parent)}/` : ''}${item.name}`;
        if (item.mimeType === FOLDER) {
          if (folders.has(key)) continue; // a second folder of the same name: left alone
          folders.set(key, item.id);
          pathOf.set(item.id, key);
          next.push(item.id);
        } else if (!String(item.mimeType ?? '').startsWith('application/vnd.google-apps.')) {
          files.push({ key, size: Number(item.size ?? 0), lastModified: item.modifiedTime ?? null, createdAt: item.createdTime ?? null, ref: item.id, ownedByMe: item.ownedByMe !== false });
        }
      }
      level = next;
    }
    return { files, folders };
  }

  async createFolder(name, parentId, { signal } = {}) {
    return this.request('POST', `${this.api}/files`, { query: { fields: 'id,name' }, json: { name, mimeType: FOLDER, parents: [parentId] }, signal });
  }

  async trash(id, { signal } = {}) {
    try {
      await this.request('PATCH', `${this.api}/files/${encodeURIComponent(id)}`, { query: { fields: 'id' }, json: { trashed: true }, signal });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  async getJson(id, { signal } = {}) {
    try {
      const response = await this.request('GET', `${this.api}/files/${encodeURIComponent(id)}`, { query: { alt: 'media' }, signal, raw: true });
      return JSON.parse(await response.text());
    } catch (error) {
      if (error.status === 404 || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** Streams a file's bytes to `path`; a rejected token is renewed once. */
  async download(id, path, { signal, onProgress, expectedBytes } = {}) {
    for (let renewed = false; ; renewed = true) {
      const token = await this.bearer({ signal });
      try {
        return await downloadToFile(`${this.api}/files/${encodeURIComponent(id)}?alt=media`, path, { service: 'Google Drive', headers: { authorization: `Bearer ${token}` }, signal, onProgress, expectedBytes });
      } catch (error) {
        if (error.status === 401 && !renewed && this.refreshable) {
          this.tokenExpires = 0;
          continue;
        }
        throw error;
      }
    }
  }

  /**
   * A resumable upload of a file path or a Buffer: a new file in `parentId`, or new content for
   * `fileId`. Chunks are multiples of 256 KiB; a dropped chunk is resumed from where Drive says it is.
   * Resolves with the file's { id, name, size }.
   */
  async upload(source, { name, parentId, fileId, contentType = 'application/octet-stream', chunkBytes = 8 * MiB, onBytes = () => {}, signal } = {}) {
    const size = Buffer.isBuffer(source) ? source.length : (await stat(source)).size;
    const chunk = Math.max(256 * 1024, Math.floor(chunkBytes / (256 * 1024)) * 256 * 1024);
    const started = await this.request(fileId ? 'PATCH' : 'POST', fileId ? `${this.uploadApi}/files/${encodeURIComponent(fileId)}` : `${this.uploadApi}/files`, {
      query: { uploadType: 'resumable', fields: 'id,name,size' },
      json: fileId ? {} : { name, parents: [parentId] },
      headers: { 'x-upload-content-type': contentType, 'x-upload-content-length': String(size) },
      signal,
      raw: true,
    });
    await started.body?.cancel().catch(() => {});
    const session = started.headers.get('location');
    if (!session) throw new ApiError('Google Drive', 502, 'NO_SESSION', 'Google Drive started no upload session.');
    let offset = 0;
    let acknowledged = 0;
    const advance = (to) => {
      if (to !== acknowledged) onBytes(to - acknowledged);
      acknowledged = to;
    };
    for (let failures = 0; ; ) {
      let response;
      try {
        const end = Math.min(size, offset + chunk);
        const body = size === 0 ? Buffer.alloc(0) : await readRange(source, offset, end);
        const range = size === 0 ? 'bytes */0' : `bytes ${offset}-${end - 1}/${size}`;
        response = await fetch(session, { method: 'PUT', headers: { authorization: `Bearer ${await this.bearer({ signal })}`, 'content-range': range }, body, signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        response = null;
      }
      if (response && (response.status === 200 || response.status === 201)) {
        advance(size);
        return response.json();
      }
      if (response?.status === 308) {
        await response.body?.cancel().catch(() => {});
        offset = rangeEnd(response.headers.get('range'));
        advance(offset);
        failures = 0;
        continue;
      }
      if (response && response.status !== 503 && !(response.status >= 500) && response.status !== 429) {
        const text = await response.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text.slice(0, 300) };
        }
        advance(0);
        throw driveError(response, parsed); // 404/410: the session expired; the model's next attempt starts a new one
      }
      await response?.body?.cancel().catch(() => {});
      if (++failures > 5) {
        advance(0);
        throw new ApiError('Google Drive', response?.status ?? 0, response ? statusCode(response.status) : 'NETWORK_ERROR', 'The upload to Google Drive kept failing.');
      }
      await sleep(500 * 2 ** failures, signal);
      // Ask where the session stands, then carry on from there.
      try {
        const status = await fetch(session, { method: 'PUT', headers: { authorization: `Bearer ${await this.bearer({ signal })}`, 'content-range': `bytes */${size}` }, signal });
        if (status.status === 200 || status.status === 201) {
          advance(size);
          return status.json();
        }
        await status.body?.cancel().catch(() => {});
        if (status.status === 308) offset = rangeEnd(status.headers.get('range'));
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      advance(offset);
    }
  }
}

/** The next byte to send after a Range header such as "bytes=0-42" (none: 0). */
const rangeEnd = (range) => {
  const m = /-(\d+)\s*$/.exec(range ?? '');
  return m ? Number(m[1]) + 1 : 0;
};

/** A folder id from a Drive link (…/folders/<id>, ?id=<id>), or null. */
export function driveFolderId(text) {
  const value = String(text ?? '').trim();
  const m = /\/folders\/([A-Za-z0-9_-]+)/.exec(value) ?? /[?&]id=([A-Za-z0-9_-]+)/.exec(value);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{25,}$/.test(value) ? value : null;
}

// ---- the provider ----------------------------------------------------------------------------------

export class GoogleDriveProvider {
  /**
   * config: { clientId, clientSecret, refreshToken, accessToken?, folder? (a path such as
   *           "3D/Models", a folder id or link; empty: the top of My Drive), base?, tokenUrl?,
   *           chunkBytes?, client? }
   */
  constructor(config = {}) {
    this.id = 'gdrive';
    this.name = 'Google Drive';
    this.capabilities = { ...GDRIVE_CAPABILITIES };
    this.client = config.client ?? new DriveClient(config);
    this.folder = String(config.folder ?? '').trim();
    this.folderId = driveFolderId(this.folder);
    this.path = this.folderId ? null : this.folder.split('/').map((s) => s.trim()).filter(Boolean);
    this.chunkBytes = config.chunkBytes ?? 8 * MiB;
    this.scope = `gdrive/${this.folderId ?? this.path.join('/')}`;
    this.rootId = null;
    this.index = new Map();
    this.account = null;
  }

  get folderLabel() {
    return this.folderId ? `folder ${this.folderId}` : this.path.length ? this.path.join('/') : 'My Drive';
  }

  /** The root folder's id; with create, the missing part of a path is made. Null when missing. */
  async root({ create = false, signal } = {}) {
    if (this.rootId) return this.rootId;
    if (this.folderId) {
      try {
        const folder = await this.client.get(this.folderId, { signal });
        if (folder.mimeType !== FOLDER) throw new ApiError('Google Drive', 400, 'NOT_A_FOLDER', `${folder.name} is a file, not a folder.`);
        if (folder.trashed) throw new ApiError('Google Drive', 404, 'NOT_FOUND', `The folder ${folder.name} is in the trash.`);
        return (this.rootId = folder.id);
      } catch (error) {
        // A long single word that isn't an id is a folder name after all.
        if (error.status !== 404 || /folders\/|id=/.test(this.folder)) throw error;
        this.folderId = null;
        this.path = [this.folder];
      }
    }
    let current = (await this.client.get('root', { signal, fields: 'id' })).id;
    for (const name of this.path) {
      const found = await this.client.child(current, name, { folder: true, signal });
      if (found) current = found.id;
      else if (create) current = (await this.client.createFolder(name, current, { signal })).id;
      else return null;
    }
    return (this.rootId = current);
  }

  async connect() {
    const about = await this.client.about();
    const user = about.user ?? {};
    const rootId = await this.root();
    this.scope = `gdrive/${user.permissionId ?? user.emailAddress ?? 'me'}/${this.folderId ?? this.path.join('/')}`;
    this.account = { id: user.permissionId ?? user.emailAddress ?? null, name: user.emailAddress ?? user.displayName ?? 'Google Drive', displayName: user.displayName ?? null, folder: this.folderLabel, folderMissing: !rootId };
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async listModels({ signal } = {}) {
    const rootId = await this.root({ signal });
    if (!rootId) throw new ApiError('Google Drive', 404, 'NOT_FOUND', `There’s no folder “${this.folderLabel}” in your Drive.`);
    const { files } = await this.client.walk(rootId, { signal });
    const own = files.filter((f) => f.ownedByMe); // only the user's own files, never ones shared with them
    const { models, index } = await folderLayoutModels(own, {
      provider: 'gdrive',
      urlOf: (object, folder) => (folder !== null ? null : `https://drive.google.com/file/d/${object.ref}/view`),
      thumbnailOf: (ref) => `gdrive://${ref}`,
      getJson: (ref, opts) => this.client.getJson(ref, opts),
      signal,
    });
    this.index = index;
    this.models = models;
    return models;
  }

  async collections() {
    if (!this.models) await this.listModels();
    const listed = await this.readRootJson('collections.json');
    return layoutCollections(this.models, listed, this.index);
  }

  async readRootJson(name) {
    const rootId = await this.root();
    const file = rootId ? await this.client.child(rootId, name) : null;
    return file ? this.client.getJson(file.id) : null;
  }

  async download(model, { dir, onProgress = () => {}, signal } = {}) {
    if (!this.index.has(model.sourceId)) await this.listModels({ signal });
    const entry = this.index.get(model.sourceId);
    if (!entry) throw new ApiError('Google Drive', 404, 'NOT_FOUND', `${model.sourceId} is no longer in the Drive folder.`);
    const total = entry.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let done = 0;
    const files = [];
    for (const file of entry.files) {
      const path = join(dir, ...file.name.split('/'));
      if (!path.startsWith(dir)) continue;
      const existing = await stat(path).catch(() => null);
      if (existing?.size !== file.sizeBytes) {
        const before = done;
        await this.client.download(file.ref, path, { signal, expectedBytes: file.sizeBytes, onProgress: (n) => onProgress(before + n, total) });
      }
      done += file.sizeBytes;
      onProgress(done, total);
      files.push({ path, name: file.name, sizeBytes: file.sizeBytes });
    }
    let thumbnail = null;
    if (entry.thumbnail) {
      thumbnail = join(dir, `.thumbnail${extname(entry.thumbnail.name)}`);
      await this.client.download(entry.thumbnail.ref, thumbnail, { signal }).catch(() => (thumbnail = null));
    }
    return { files, main: entry.main, format: extname(entry.main).slice(1).toLowerCase(), thumbnail, note: null };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model) {
    return layoutMapFields(model);
  }

  /** The model's folder name: its own name, or with a hash when another model already has it. */
  async folderFor(model, rootId) {
    const plain = folderName(model);
    const folder = await this.client.child(rootId, plain, { folder: true });
    if (!folder) return { name: plain, id: null };
    const jsonFile = await this.client.child(folder.id, 'model.json');
    const json = jsonFile ? await this.client.getJson(jsonFile.id) : null;
    const same = json && json.source?.provider === model.sourceProvider && String(json.source?.id) === model.sourceId;
    if (same) return { name: plain, id: folder.id };
    const hashed = folderName(model, { withHash: true });
    return { name: hashed, id: (await this.client.child(rootId, hashed, { folder: true }))?.id ?? null };
  }

  async upload(pkg, model, { onProgress = () => {}, signal } = {}) {
    const rootId = await this.root({ create: true, signal });
    const target = await this.folderFor(model, rootId);
    const folderId = target.id ?? (await this.client.createFolder(target.name, rootId, { signal })).id;
    const existing = target.id ? await this.client.walk(folderId, { signal }) : { files: [], folders: new Map([['', folderId]]) };
    const fileByKey = new Map();
    for (const f of existing.files) if (!fileByKey.has(f.key)) fileByKey.set(f.key, f);
    const folders = existing.folders;
    const ensureFolder = async (path) => {
      if (folders.has(path)) return folders.get(path);
      const parts = path.split('/');
      const parent = await ensureFolder(parts.slice(0, -1).join('/'));
      const made = await this.client.createFolder(parts.at(-1), parent, { signal });
      folders.set(path, made.id);
      return made.id;
    };
    const put = async (name, source, { contentType, onBytes } = {}) => {
      const old = fileByKey.get(name);
      const parent = old ? null : await ensureFolder(name.split('/').slice(0, -1).join('/'));
      const result = await this.client.upload(source, { name: name.split('/').pop(), parentId: parent, fileId: old?.ref, contentType, chunkBytes: this.chunkBytes, onBytes, signal });
      return result.id ?? old?.ref;
    };

    const total = pkg.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);
    let done = 0;
    const written = [];
    const keepIds = new Set();
    for (const file of pkg.files) {
      const name = relativeName(file.name);
      if (!name || name === 'model.json') continue;
      keepIds.add(await put(name, file.path, { contentType: contentTypeOf(name), onBytes: (n) => onProgress((done = Math.max(0, done + n)), total) }));
      written.push({ name, sizeBytes: file.sizeBytes ?? (await stat(file.path)).size, role: name === pkg.main ? 'main' : 'resource' });
    }
    let thumbnail = null;
    if (pkg.thumbnail) {
      thumbnail = `thumbnail${extname(pkg.thumbnail).toLowerCase() || '.jpg'}`;
      if (written.some((f) => f.name === thumbnail)) thumbnail = `model-thumbnail${extname(thumbnail)}`;
      try {
        keepIds.add(await put(thumbnail, pkg.thumbnail, { contentType: contentTypeOf(thumbnail) }));
      } catch {
        thumbnail = null;
      }
    }
    // model.json goes last: its presence says the folder is complete.
    const sidecar = Buffer.from(JSON.stringify(toSidecar(model, { files: written, main: pkg.main, thumbnail }), null, 2));
    keepIds.add(await put('model.json', sidecar, { contentType: 'application/json' }));
    // Files left from an earlier, different copy of this model go to the trash.
    for (const old of existing.files) if (old.ownedByMe && !keepIds.has(old.ref)) await this.client.trash(old.ref, { signal }).catch(() => {});
    return { id: target.name, url: `https://drive.google.com/drive/folders/${folderId}`, pending: false, sizeBytes: total, fileName: pkg.main };
  }

  async exists(id) {
    const rootId = await this.root();
    if (!rootId) return false;
    const folder = await this.client.child(rootId, String(id), { folder: true });
    const jsonFile = folder ? await this.client.child(folder.id, 'model.json') : null;
    const json = jsonFile ? await this.client.getJson(jsonFile.id) : null;
    return isSidecar(json);
  }

  /** Moves the model's folder to the Drive trash (it can be restored from there). */
  async removeModel(id) {
    if (!id || String(id).includes('/') || String(id).includes('..')) throw new ApiError('app', 400, 'BAD_ID', `Not a model folder: ${id}`);
    const rootId = await this.root();
    const folder = rootId ? await this.client.child(rootId, String(id), { folder: true }) : null;
    if (folder) await this.client.trash(folder.id);
  }

  async ensureCollections(collections) {
    const rootId = await this.root({ create: true });
    const file = await this.client.child(rootId, 'collections.json');
    const list = mergeCollections(file ? await this.client.getJson(file.id) : null, collections);
    await this.client.upload(Buffer.from(JSON.stringify(list, null, 2)), { name: 'collections.json', parentId: rootId, fileId: file?.id, contentType: 'application/json' });
    return { made: collections.filter((c) => c.destIds.length).map((c) => ({ name: c.name, id: c.name, models: c.destIds.length })) };
  }
}
