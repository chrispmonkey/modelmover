// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Autodesk Platform Services (APS, formerly Forge) Object Storage Service as a provider: one OSS
// bucket that the app's own APS application owns, in the same layout as S3 and a local folder:
// <prefix><model name>/ holding the files and model.json (written last).
//
// From the APS docs (aps.autodesk.com, read December 2026):
//   - Authentication v2, client credentials: POST /authentication/v2/token, form body
//     grant_type=client_credentials&scope=…, client id and secret as Basic auth. Answers
//     { access_token, token_type: 'Bearer', expires_in } (no refresh token); 401 for bad credentials.
//   - OSS v2. Only the application that owns a bucket may list it or sign URLs for it (403 otherwise).
//       GET  /oss/v2/buckets/:bucketKey/details                  bucket:read; owner, policyKey
//       POST /oss/v2/buckets { bucketKey, policyKey }            bucket:create; 409 when the key is taken
//       GET  /oss/v2/buckets/:bucketKey/objects?beginsWith=&limit=&startAt=   data:read; limit 1-100;
//            { items: [{ objectKey, objectId, size, sha1, contentType }], next? }
//       GET  …/objects/:objectKey/signeds3download?minutesExpiration=         data:read;
//            { status: complete|chunked|fallback|…, url, size, sha1 } (url only when complete/fallback)
//       GET  …/objects/:objectKey/signeds3upload?parts=&firstPart=&uploadKey=&minutesExpiration=
//            data:write data:create; { uploadKey, urls[], urlExpiration, uploadExpiration }. The URLs
//            are S3 URLs: PUT the bytes with no Authorization header. Asking again with the uploadKey
//            and firstPart gives fresh URLs for the same upload.
//       POST …/objects/:objectKey/signeds3upload { uploadKey } completes it (x-ads-meta-Content-Type
//            records the type); the object exists only after this. Parts under 5 MB, but the last,
//            come back TooSmall.
//       DELETE …/objects/:objectKey                              data:write; 404 when gone
//     Object keys go URL-encoded in the path ('/' as %2F); OSS keys are flat, '/' is just a character.
//   - Policies: transient (24 hours), temporary (30 days), persistent (until deleted).
// Not in the reference pages: how many URLs one signeds3upload call may hand out (community posts say
// 25, so the app asks for at most 25 at a time) or a part-count ceiling (the app keeps to S3's 10,000).
// Not used: Model Derivative (no translation or viewables), and 3-legged OAuth, so ACC / BIM 360 /
// Fusion hubs and their project folders are out of reach.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { downloadToFile, statusCode, withRetries } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, folderName, fromSidecar, row, summarize, toSidecar, isSidecar } from './metadata.js';

const BASE = 'https://developer.api.autodesk.com';
const MiB = 1024 ** 2;
export const APS_SCOPES = 'bucket:read bucket:create data:read data:write data:create';
export const APS_BUCKET_PATTERN = /^[-_.a-z0-9]{3,128}$/;
export const APS_REGIONS = ['US', 'EMEA', 'AUS', 'CAN', 'DEU', 'IND', 'JPN', 'GBR'];
const URLS_PER_REQUEST = 25;
const MIN_PART = 5 * MiB;
const MAX_PARTS = 10_000;

export const APS_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['as stored'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: true, thumbnail: true, noAI: true },
  idempotent: true, // the same object keys are written again
  maxFileBytes: null, // not published by APS
  auth: 'keys',
};

const CONTENT_TYPES = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.zip': 'application/zip', '.obj': 'model/obj', '.stl': 'model/stl', '.usdz': 'model/vnd.usdz+zip', '.bin': 'application/octet-stream', '.mtl': 'model/mtl' };
const contentType = (name) => CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';

function parseError(response, body) {
  const said = [body?.error_description, body?.developerMessage, body?.reason, body?.message, typeof body?.error === 'string' ? body.error : null, body?.raw].find((v) => typeof v === 'string' && v) ?? '';
  const status = response.status;
  let code = statusCode(status);
  let message = said || `APS answered ${status}.`;
  if (status === 404 && /bucket/i.test(said)) {
    code = 'NO_SUCH_BUCKET';
    message = 'There is no bucket with this key (bucket keys are global across APS).';
  } else if (status === 403) {
    code = 'NOT_OWNER';
    message = `APS refused: ${said || 'only the APS application that owns a bucket may read or write it.'}`;
  } else if (status === 409) {
    code = 'BUCKET_TAKEN';
  }
  return new ApiError('APS', status, code, message, { details: body });
}

/** Encodes an object key for the path: every '/' too, as OSS wants. */
const enc = (key) => encodeURIComponent(key);

export class APSClient {
  /** { clientId, clientSecret, bucket, base?, region? } */
  constructor({ clientId, clientSecret, bucket, base = BASE, region } = {}) {
    if (!clientId || !clientSecret) throw new ApiError('APS', 401, 'UNAUTHORIZED', 'A client id and a client secret are required.');
    if (!bucket) throw new ApiError('APS', 400, 'NO_BUCKET', 'Name the bucket.');
    if (!APS_BUCKET_PATTERN.test(bucket)) throw new ApiError('APS', 400, 'BAD_BUCKET', 'A bucket key is 3 to 128 lower-case letters, digits, hyphens, underscores and dots.');
    this.clientId = clientId.trim();
    this.clientSecret = clientSecret.trim();
    this.bucket = bucket;
    this.base = base.replace(/\/+$/, '');
    this.region = region && APS_REGIONS.includes(region.toUpperCase()) ? region.toUpperCase() : null;
    this.token = null;
    this.tokenExpires = 0;
  }

  /** A two-legged token, reused until a minute before it expires. */
  async bearer({ fresh = false, signal } = {}) {
    if (!fresh && this.token && Date.now() < this.tokenExpires - 60_000) return this.token;
    const response = await fetchWithRetry(
      'APS',
      `${this.base}/authentication/v2/token`,
      {
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', scope: APS_SCOPES }).toString(),
      },
      {
        signal,
        parseError: (res, body) => {
          const error = parseError(res, body);
          if (res.status === 401 || body?.error === 'invalid_client') {
            error.code = 'INVALID_CLIENT';
            error.message = 'APS did not accept this client id and secret.';
          } else if (res.status === 400 && /scope/i.test(`${body?.error ?? ''} ${body?.error_description ?? ''}`)) {
            error.code = 'INVALID_SCOPE';
            error.message = `APS refused the scopes this app needs (${APS_SCOPES}).`;
          }
          return error;
        },
      },
    );
    const data = await response.json();
    if (!data.access_token) throw new ApiError('APS', 502, 'NO_TOKEN', 'APS gave no access token.');
    this.token = data.access_token;
    this.tokenExpires = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return this.token;
  }

  /** One OSS call with the token; a 401 renews the token once. Resolves with the Response. */
  async api(method, path, { query = {}, json, headers = {}, signal } = {}) {
    for (let attempt = 0; ; attempt++) {
      const token = await this.bearer({ fresh: attempt > 0, signal });
      const url = new URL(this.base + path);
      for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      try {
        return await fetchWithRetry(
          'APS',
          url,
          { method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(json ? { 'content-type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : undefined },
          { signal, parseError },
        );
      } catch (error) {
        if (error.status === 401 && attempt === 0) continue;
        throw error;
      }
    }
  }

  async apiJson(method, path, opts) {
    const response = await this.api(method, path, opts);
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new ApiError('APS', 502, 'BAD_RESPONSE', `APS answered with something other than JSON: ${text.slice(0, 120)}`);
    }
  }

  details({ signal } = {}) {
    return this.apiJson('GET', `/oss/v2/buckets/${enc(this.bucket)}/details`, { signal });
  }

  createBucket({ policyKey = 'persistent', signal } = {}) {
    return this.apiJson('POST', '/oss/v2/buckets', { json: { bucketKey: this.bucket, policyKey }, headers: this.region ? { 'x-ads-region': this.region } : {}, signal });
  }

  /** Every object whose key begins with `prefix`: [{ key, size, sha1, contentType }]. */
  async list(prefix = '', { limit, signal } = {}) {
    const objects = [];
    let startAt;
    do {
      const data = await this.apiJson('GET', `/oss/v2/buckets/${enc(this.bucket)}/objects`, { query: { beginsWith: prefix || undefined, limit: limit ?? 100, startAt }, signal });
      for (const item of data.items ?? []) objects.push({ key: item.objectKey, size: Number(item.size ?? 0), sha1: item.sha1 ?? null, contentType: item.contentType ?? null });
      // `next` is a whole URL; only its startAt is taken, so the token never goes anywhere else.
      const next = data.next ? new URL(data.next, this.base).searchParams.get('startAt') : null;
      startAt = !limit && next && next !== startAt ? next : null;
    } while (startAt);
    return objects;
  }

  /** A signed S3 link for one object, once OSS has assembled it: { url, size, sha1 }. */
  async signedDownload(key, { signal } = {}) {
    const data = await this.apiJson('GET', `/oss/v2/buckets/${enc(this.bucket)}/objects/${enc(key)}/signeds3download`, { query: { minutesExpiration: 10 }, signal });
    if ((data.status === 'complete' || data.status === 'fallback') && data.url) return { url: data.url, size: Number.isFinite(Number(data.size)) ? Number(data.size) : null, sha1: data.sha1 ?? null };
    if (data.status === 'chunked') throw new ApiError('APS', 503, 'ASSEMBLING', `${key} is still being assembled by APS.`);
    throw new ApiError('APS', 502, 'NO_DOWNLOAD', `APS gave no download link for ${key} (status ${data.status ?? 'unknown'}).`);
  }

  /** Streams an object to `path`, with a fresh link for each attempt. */
  download(key, path, { onProgress, signal, expectedBytes } = {}) {
    return withRetries(
      async () => {
        const link = await this.signedDownload(key, { signal });
        // The signed link is to S3: no credentials go with it.
        return downloadToFile(link.url, path, { service: 'APS storage', signal, onProgress, expectedBytes: expectedBytes ?? link.size });
      },
      { signal },
    );
  }

  async getJson(key, { signal } = {}) {
    try {
      const link = await this.signedDownload(key, { signal });
      const response = await fetch(link.url, { signal });
      if (!response.ok) return null;
      return JSON.parse(await response.text());
    } catch (error) {
      if (error.status === 404 || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  signedUpload(key, { parts, firstPart, uploadKey, signal }) {
    return this.apiJson('GET', `/oss/v2/buckets/${enc(this.bucket)}/objects/${enc(key)}/signeds3upload`, { query: { parts, firstPart, uploadKey, minutesExpiration: 60 }, signal });
  }

  /**
   * Uploads a file (or a Buffer): signed S3 URLs from OSS, the parts PUT to them, then completion.
   * Parts are `partSize` bytes (at least 5 MiB, more when the file would need over 10,000 parts).
   */
  async put(key, source, { contentType: type = 'application/octet-stream', onBytes = () => {}, signal, partSize = 16 * MiB } = {}) {
    const size = Buffer.isBuffer(source) ? source.length : (await stat(source)).size;
    const partBytes = Math.max(MIN_PART, partSize, Math.ceil(size / MAX_PARTS));
    const count = Math.max(1, Math.ceil(size / partBytes));
    let uploadKey;
    let urls = [];
    let urlsFrom = 1;
    const urlFor = async (number, { fresh = false } = {}) => {
      if (fresh || !uploadKey || number < urlsFrom || number >= urlsFrom + urls.length) {
        const batch = await this.signedUpload(key, { parts: Math.min(URLS_PER_REQUEST, count - number + 1), firstPart: number, uploadKey, signal });
        uploadKey = batch.uploadKey ?? uploadKey;
        urls = batch.urls ?? [];
        urlsFrom = number;
        if (!uploadKey || !urls.length) throw new ApiError('APS', 502, 'NO_UPLOAD_URL', 'APS gave no upload link.');
      }
      return urls[number - urlsFrom];
    };
    for (let number = 1; number <= count; number++) {
      const start = (number - 1) * partBytes;
      const end = Math.min(size, start + partBytes);
      const body = Buffer.isBuffer(source) ? source.subarray(start, end) : { path: source, start, end };
      let sent = 0;
      await withRetries(
        async (attempt) => {
          // A link can expire during a long upload: S3 answers 403, and a fresh link is asked for.
          const url = await urlFor(number, { fresh: attempt > 0 });
          onBytes(-sent, 0);
          sent = 0;
          const result = await putPart(url, body, { signal, onBytes: (n) => onBytes(n, (sent += n)) });
          if (result.status === 403 && attempt === 0) throw new ApiError('APS storage', 503, 'LINK_EXPIRED', 'The upload link expired.');
          if (result.status < 200 || result.status >= 300) throw new ApiError('APS storage', result.status, statusCode(result.status), `The upload to APS storage failed (${result.status}).`);
        },
        { signal, attempts: 3 },
      ).catch((error) => {
        onBytes(-sent, 0);
        throw error;
      });
    }
    const done = await this.apiJson('POST', `/oss/v2/buckets/${enc(this.bucket)}/objects/${enc(key)}/signeds3upload`, { json: { uploadKey }, headers: { 'x-ads-meta-Content-Type': type }, signal });
    if (done.size !== undefined && Number(done.size) !== size) throw new ApiError('APS', 502, 'UPLOAD_INCOMPLETE', `APS stored ${done.size} bytes of ${key}; ${size} were sent.`);
    return { key, size, parts: count, objectId: done.objectId ?? null };
  }

  async delete(key, { signal } = {}) {
    try {
      await (await this.api('DELETE', `/oss/v2/buckets/${enc(this.bucket)}/objects/${enc(key)}`, { signal })).text();
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
}

/** PUTs a Buffer or a file range to a signed S3 URL, without credentials. Resolves with { status, etag }. */
function putPart(url, body, { signal, onBytes }) {
  const target = new URL(url);
  const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
  const length = Buffer.isBuffer(body) ? body.length : body.end - body.start;
  return new Promise((resolve, reject) => {
    const req = send(target, { method: 'PUT', headers: { 'content-length': String(length) }, signal }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, etag: res.headers.etag ?? null }));
      res.on('error', reject);
    });
    req.on('error', (error) => reject(signal?.aborted ? error : new ApiError('APS storage', 0, 'NETWORK_ERROR', `The upload was interrupted: ${error.code ?? error.message}`)));
    if (Buffer.isBuffer(body)) {
      onBytes(body.length);
      return req.end(body);
    }
    if (!length) return req.end();
    const stream = createReadStream(body.path, { start: body.start, end: body.end - 1, highWaterMark: 1 << 20 });
    stream.on('data', (chunk) => onBytes(chunk.length));
    stream.on('error', (error) => req.destroy(error));
    stream.pipe(req);
  });
}

export class APSProvider {
  /** config: { clientId, clientSecret, bucket, prefix?, region?, createBucket?, base?, partSizeBytes?, client? } */
  constructor(config = {}) {
    this.id = 'aps';
    this.name = 'Autodesk Platform Services';
    this.capabilities = { ...APS_CAPABILITIES };
    this.client = config.client ?? new APSClient(config);
    const prefix = String(config.prefix ?? '').replace(/^\/+|\/+$/g, '');
    this.prefix = prefix ? `${prefix}/` : '';
    this.partSize = config.partSizeBytes ?? 16 * MiB;
    this.createBucket = config.createBucket === true;
    this.scope = `${this.client.bucket}/${this.prefix}`;
    this.index = new Map();
    this.account = null;
    this.policyKey = null;
  }

  async connect() {
    try {
      await this.client.list(this.prefix, { limit: 1 });
    } catch (error) {
      if (error.code !== 'NO_SUCH_BUCKET' && error.status !== 404) throw error;
      if (!this.createBucket) throw Object.assign(error, { code: 'NO_SUCH_BUCKET', message: 'There is no bucket with this key. Check the spelling, or let the app create it.' });
      await this.client.createBucket();
    }
    const details = await this.client.details().catch(() => null); // the policy, for the warning below
    this.policyKey = details?.policyKey ?? null;
    this.account = { id: `${this.client.bucket}/${this.prefix}`, name: this.client.bucket, policyKey: this.policyKey, owner: details?.bucketOwner ?? null };
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async listModels({ signal } = {}) {
    const objects = await this.client.list(this.prefix, { signal });
    const byKey = new Map(objects.map((o) => [o.key, o]));
    const folders = objects.filter((o) => o.key.endsWith('/model.json')).map((o) => o.key.slice(0, -'model.json'.length));
    const inFolder = (key) => folders.some((f) => key.startsWith(f));
    const ossUrl = (key) => `oss://${this.client.bucket}/${key}`;
    this.index.clear();
    const models = [];
    for (const folder of folders) {
      const json = (await this.client.getJson(`${folder}model.json`, { signal })) ?? {};
      const members = objects.filter((o) => o.key.startsWith(folder) && o.key !== `${folder}model.json` && !o.key.endsWith('.part') && !(json.thumbnail && o.key === folder + json.thumbnail));
      const files = members.map((o) => ({ key: o.key, name: o.key.slice(folder.length), sizeBytes: o.size }));
      const main = files.find((f) => f.name === json.main) ?? files.find((f) => MODEL_EXTENSIONS.includes(extname(f.name).toLowerCase())) ?? files[0];
      if (!main) continue;
      const sourceId = folder.slice(this.prefix.length).replace(/\/$/, '');
      const thumbnailKey = json.thumbnail && byKey.has(folder + json.thumbnail) ? folder + json.thumbnail : null;
      this.index.set(sourceId, { files, main: main.name, thumbnailKey });
      const meta = fromSidecar(json);
      const size = files.reduce((sum, f) => sum + f.sizeBytes, 0);
      models.push(
        canonicalModel({
          sourceProvider: 'aps',
          sourceId,
          ...meta,
          url: meta.url ?? meta.origin?.url ?? ossUrl(folder),
          sizeBytes: size,
          formats: { [extname(main.name).slice(1).toLowerCase() || 'file']: { sizeBytes: size } },
          thumbnail: thumbnailKey ? ossUrl(thumbnailKey) : null,
          createdAt: meta.createdAt ?? null,
          extra: { ...(meta.extra ?? {}), ...(meta.origin ? { origin: meta.origin } : {}) },
        }),
      );
    }
    for (const object of objects) {
      if (inFolder(object.key) || !MODEL_EXTENSIONS.includes(extname(object.key).toLowerCase())) continue;
      const sidecar = byKey.has(`${object.key}.json`) ? await this.client.getJson(`${object.key}.json`, { signal }) : null;
      const meta = fromSidecar(sidecar ?? {});
      const name = object.key.split('/').pop();
      const sourceId = object.key.slice(this.prefix.length);
      this.index.set(sourceId, { files: [{ key: object.key, name, sizeBytes: object.size }], main: name, thumbnailKey: null });
      models.push(
        canonicalModel({
          sourceProvider: 'aps',
          sourceId,
          name: name.replace(/\.[^.]+$/, '').replace(/_+/g, ' '),
          ...meta,
          url: meta.url ?? ossUrl(object.key),
          sizeBytes: object.size,
          formats: { [extname(name).slice(1).toLowerCase()]: { sizeBytes: object.size } },
        }),
      );
    }
    this.models = models;
    return models;
  }

  async collections() {
    if (!this.models) await this.listModels();
    const byName = new Map();
    for (const model of this.models) {
      for (const name of model.collections) {
        if (!byName.has(name)) byName.set(name, { id: name, name, description: '', modelIds: [] });
        byName.get(name).modelIds.push(model.sourceId);
      }
    }
    const listed = await this.client.getJson(`${this.prefix}collections.json`);
    for (const c of Array.isArray(listed) ? listed : []) {
      if (!byName.has(c.name)) byName.set(c.name, { id: c.name, name: c.name, description: c.description ?? '', modelIds: [] });
      const entry = byName.get(c.name);
      entry.description ||= c.description ?? '';
      for (const id of c.models ?? []) if (this.index.has(id) && !entry.modelIds.includes(id)) entry.modelIds.push(id);
    }
    return [...byName.values()];
  }

  async download(model, { dir, onProgress = () => {}, signal } = {}) {
    if (!this.index.has(model.sourceId)) await this.listModels({ signal });
    const entry = this.index.get(model.sourceId);
    if (!entry) throw new ApiError('APS', 404, 'NOT_FOUND', `${model.sourceId} is no longer in the bucket.`);
    const total = entry.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let done = 0;
    const files = [];
    for (const file of entry.files) {
      const path = join(dir, ...file.name.split('/'));
      if (!path.startsWith(dir)) continue;
      const existing = await stat(path).catch(() => null);
      if (existing?.size === file.sizeBytes) done += file.sizeBytes; // from an interrupted run
      else {
        const before = done;
        await this.client.download(file.key, path, { signal, expectedBytes: file.sizeBytes, onProgress: (n) => onProgress((done = before + n), total) });
        done = before + file.sizeBytes;
      }
      files.push({ path, name: file.name, sizeBytes: file.sizeBytes });
    }
    let thumbnail = null;
    if (entry.thumbnailKey) {
      thumbnail = join(dir, `.thumbnail${extname(entry.thumbnailKey)}`);
      await this.client.download(entry.thumbnailKey, thumbnail, { signal }).catch(() => (thumbnail = null));
    }
    return { files, main: entry.main, format: extname(entry.main).slice(1).toLowerCase(), thumbnail, note: null };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model) {
    const fields = ['name', 'description', 'tags', 'categories', 'license', 'noAI', 'attribution', 'source', 'collections', 'visibility', 'createdAt'].map((field) =>
      row(field, summarize(field === 'source' ? model.url : model[field]), 'model.json', 'sidecar'),
    );
    fields.push(row('thumbnail', model.thumbnail ? 'image' : null, model.thumbnail ? 'thumbnail object' : null, 'kept'));
    const warnings = [];
    if (this.policyKey === 'transient' || this.policyKey === 'temporary') {
      warnings.push({ code: 'BUCKET_EXPIRES', text: `This bucket's policy is ${this.policyKey}: APS deletes its objects after ${this.policyKey === 'transient' ? '24 hours' : '30 days'}.` });
    }
    return { payload: null, fields, warnings };
  }

  async folderFor(model) {
    const plain = folderName(model);
    const json = await this.client.getJson(`${this.prefix}${plain}/model.json`);
    if (!json) {
      const occupied = (await this.client.list(`${this.prefix}${plain}/`, { limit: 1 })).length > 0;
      return occupied ? folderName(model, { withHash: true }) : plain;
    }
    const same = json.source?.provider === model.sourceProvider && String(json.source?.id) === model.sourceId;
    return same ? plain : folderName(model, { withHash: true });
  }

  async upload(pkg, model, { onProgress = () => {}, signal } = {}) {
    const folder = await this.folderFor(model);
    const base = `${this.prefix}${folder}/`;
    const total = pkg.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);
    let done = 0;
    const written = [];
    for (const file of pkg.files) {
      const name = file.name.replace(/\\/g, '/').replace(/^(\.\.\/)+/, '');
      if (!name || name === 'model.json') continue;
      const result = await this.client.put(base + name, file.path, {
        contentType: contentType(name),
        signal,
        partSize: this.partSize,
        onBytes: (n) => onProgress((done = Math.max(0, done + n)), total),
      });
      written.push({ name, sizeBytes: result.size, role: name === pkg.main ? 'main' : 'resource' });
    }
    let thumbnail = null;
    if (pkg.thumbnail) {
      thumbnail = `thumbnail${extname(pkg.thumbnail).toLowerCase() || '.jpg'}`;
      if (written.some((f) => f.name === thumbnail)) thumbnail = `model-thumbnail${extname(thumbnail)}`;
      await this.client.put(base + thumbnail, pkg.thumbnail, { contentType: contentType(thumbnail), signal }).catch(() => (thumbnail = null));
    }
    // model.json goes last: its presence says the folder is complete.
    await this.client.put(`${base}model.json`, Buffer.from(JSON.stringify(toSidecar(model, { files: written, main: pkg.main, thumbnail }), null, 2)), { contentType: 'application/json', signal });
    // Objects left from an earlier, different copy of this model.
    const keep = new Set([...written.map((f) => base + f.name), `${base}model.json`, ...(thumbnail ? [base + thumbnail] : [])]);
    for (const object of await this.client.list(base)) if (!keep.has(object.key)) await this.client.delete(object.key).catch(() => {});
    return { id: folder, url: `oss://${this.client.bucket}/${base}`, pending: false, sizeBytes: total, fileName: pkg.main };
  }

  async exists(id) {
    const json = await this.client.getJson(`${this.prefix}${id}/model.json`);
    return isSidecar(json);
  }

  async removeModel(id) {
    if (!id || String(id).includes('..')) throw new ApiError('app', 400, 'BAD_ID', `Not a model folder: ${id}`);
    for (const object of await this.client.list(`${this.prefix}${id}/`)) await this.client.delete(object.key);
  }

  async ensureCollections(collections) {
    const key = `${this.prefix}collections.json`;
    const current = await this.client.getJson(key);
    const list = Array.isArray(current) ? current : [];
    for (const c of collections) {
      if (!c.destIds.length) continue;
      let entry = list.find((e) => e.name === c.name);
      if (!entry) list.push((entry = { name: c.name, description: c.description ?? '', models: [] }));
      entry.models = [...new Set([...(entry.models ?? []), ...c.destIds])];
    }
    await this.client.put(key, Buffer.from(JSON.stringify(list, null, 2)), { contentType: 'application/json' });
    return { made: collections.filter((c) => c.destIds.length).map((c) => ({ name: c.name, id: c.name, models: c.destIds.length })) };
  }
}
