// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO…) as a provider, in the same
// layout as a local folder: <prefix><model name>/ holding the files and model.json.
//
// The client speaks the S3 REST API directly, signed with SigV4 (./sigv4.js): ListObjectsV2,
// GetObject (streamed to disk), HeadObject, PutObject, DeleteObject and multipart uploads
// (CreateMultipartUpload, UploadPart, CompleteMultipartUpload, AbortMultipartUpload).

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, extname, join, posix, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { ApiError, sleep } from '../http.js';
import { EMPTY_SHA256, UNSIGNED_PAYLOAD, sha256Hex, sign, uriEncode } from './sigv4.js';
import { MODEL_EXTENSIONS, canonicalModel, folderName, fromSidecar, row, summarize, toSidecar, isSidecar } from './metadata.js';

const MiB = 1024 ** 2;

export const S3_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['as stored'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: true, thumbnail: true, noAI: true },
  idempotent: true, // the same keys are written again
  maxFileBytes: 5 * 1024 ** 4, // S3's largest object (5 TiB)
  auth: 'keys',
};

/** Error codes that mean the keys, the bucket or the endpoint is wrong: stop, don't fail each model. */
export const S3_BLOCKING = new Set(['AccessDenied', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'NoSuchBucket', 'PermanentRedirect', 'AuthorizationHeaderMalformed', 'InvalidToken', 'ExpiredToken']);

const xmlDecode = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
const xmlEncode = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? xmlDecode(m[1]) : null;
};
const tags = (xml, name) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);

function s3Error(status, text, fallback) {
  const code = tag(text ?? '', 'Code') ?? (status === 404 ? 'NotFound' : status === 403 ? 'AccessDenied' : `HTTP_${status}`);
  const message = tag(text ?? '', 'Message') ?? fallback ?? `The storage answered ${status}.`;
  const hints = {
    InvalidAccessKeyId: 'The access key id is not known to this storage.',
    SignatureDoesNotMatch: 'The secret key does not match the access key (or the region is wrong).',
    AccessDenied: 'These keys may not do that in this bucket.',
    NoSuchBucket: 'There is no bucket of that name at this endpoint.',
    PermanentRedirect: 'The bucket is in another region: set the region (or the endpoint) to the bucket’s.',
    AuthorizationHeaderMalformed: 'The region is wrong for this bucket.',
  };
  const rateLimited = code === 'SlowDown' || status === 429 || code === 'TooManyRequests';
  return new ApiError('S3', status, rateLimited ? 'RATE_LIMITED' : code, hints[code] ? `${hints[code]} (${code})` : message, { requestId: tag(text ?? '', 'RequestId') ?? undefined });
}

export class S3Client {
  /**
   * { accessKeyId, secretAccessKey, sessionToken?, region?, endpoint?, bucket, forcePathStyle?, unsignedPayload? }
   * endpoint: e.g. https://<account>.r2.cloudflarestorage.com or https://s3.<region>.backblazeb2.com.
   * Without one, AWS S3 in `region`. Path-style addressing is used with a custom endpoint.
   */
  constructor({ accessKeyId, secretAccessKey, sessionToken, region, endpoint, bucket, forcePathStyle, unsignedPayload = false }) {
    if (!accessKeyId || !secretAccessKey) throw new ApiError('S3', 401, 'UNAUTHORIZED', 'An access key id and a secret access key are required.');
    if (!bucket) throw new ApiError('S3', 400, 'NO_BUCKET', 'Name the bucket.');
    // The region and the bucket are written into the request's address: nothing in them may end the
    // host name early ("/", "#", "@"…), or the keys would sign requests to another server.
    if (region && !/^[A-Za-z0-9-]{1,64}$/.test(region)) throw new ApiError('S3', 400, 'BAD_REGION', 'The region is letters, digits and hyphens, such as eu-west-1 or auto.');
    if (!/^[A-Za-z0-9._-]{1,255}$/.test(bucket)) throw new ApiError('S3', 400, 'BAD_BUCKET', 'A bucket name is letters, digits, dots, hyphens and underscores.');
    this.credentials = { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim(), sessionToken };
    this.region = region || regionFromEndpoint(endpoint) || (endpoint ? 'auto' : 'us-east-1');
    this.bucket = bucket;
    this.endpoint = new URL(endpoint || `https://s3.${this.region}.amazonaws.com`);
    // A dotted bucket name breaks the TLS certificate of virtual-hosted AWS addresses (*.s3.<region>.amazonaws.com).
    this.pathStyle = forcePathStyle ?? (Boolean(endpoint) || bucket.includes('.'));
    this.unsignedPayload = unsignedPayload;
  }

  url(key = '', query = {}) {
    // A URL drops "." and ".." segments, so such a key would be sent (and signed) as another key.
    if (key && key.split('/').some((segment) => segment === '.' || segment === '..')) throw new ApiError('S3', 400, 'BAD_KEY', `This storage path can't be addressed: ${key}`);
    const keyPath = key ? `/${key.split('/').map((segment) => uriEncode(segment)).join('/')}` : '/';
    const base = this.pathStyle
      ? `${this.endpoint.protocol}//${this.endpoint.host}${this.endpoint.pathname.replace(/\/+$/, '')}/${uriEncode(this.bucket)}${key ? keyPath : ''}`
      : `${this.endpoint.protocol}//${this.bucket}.${this.endpoint.host}${keyPath}`;
    const url = new URL(base);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(name, value === true ? '' : String(value));
    // SigV4 wants "?uploads" signed as "uploads=": URLSearchParams already writes it so.
    return url;
  }

  /**
   * One signed request, retried on network errors, 5xx and SlowDown.
   *   body: Buffer | { path, start, end } (a file range, read twice: hashed, then sent)
   *   to:   a file path to stream a 2xx body into (resolves without reading it into memory)
   * Resolves with { status, headers, text }.
   */
  async send(method, key, { query, headers = {}, body, to, onBytes = () => {}, signal, ok = (s) => s >= 200 && s < 300, attempts = 4 } = {}) {
    let payloadHash = EMPTY_SHA256;
    let length = 0;
    if (Buffer.isBuffer(body)) {
      payloadHash = sha256Hex(body);
      length = body.length;
    } else if (body) {
      length = body.end - body.start;
      payloadHash = this.unsignedPayload ? UNSIGNED_PAYLOAD : await hashRange(body.path, body.start, body.end);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const url = this.url(key, query);
        const signed = sign({ method, url, headers: { ...headers, ...(body ? { 'content-length': String(length) } : {}) }, payloadHash, region: this.region, credentials: this.credentials });
        const result = await this.raw(method, url, signed.headers, body, { to, onBytes, signal, ok });
        if (!ok(result.status)) throw s3Error(result.status, result.text);
        return result;
      } catch (error) {
        const transient = error.code === 'NETWORK_ERROR' || error.code === 'RATE_LIMITED' || (error.status >= 500 && error.status < 600) || error.code === 'InternalError';
        if (!transient || attempt >= attempts - 1 || signal?.aborted) throw error;
        await sleep((error.code === 'RATE_LIMITED' ? 2000 : 500) * 2 ** attempt, signal);
      }
    }
  }

  raw(method, url, headers, body, { to, onBytes, signal, ok }) {
    const send = url.protocol === 'http:' ? httpRequest : httpsRequest;
    return new Promise((resolve, reject) => {
      const req = send(url, { method, headers, signal }, (res) => {
        if (to && ok(res.statusCode)) {
          const counter = new Transform({
            transform(chunk, _e, cb) {
              onBytes(chunk.length);
              cb(null, chunk);
            },
          });
          mkdir(dirname(to), { recursive: true })
            .then(() => pipeline(res, counter, createWriteStream(to)))
            .then(() => resolve({ status: res.statusCode, headers: res.headers, text: '' }))
            .catch((error) => reject(signal?.aborted ? error : new ApiError('S3', 0, 'NETWORK_ERROR', `The download was interrupted: ${error.code ?? error.message}`)));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
      req.on('error', (error) => reject(signal?.aborted ? error : new ApiError('S3', 0, 'NETWORK_ERROR', `Could not reach the storage: ${error.code ?? error.message}`)));
      if (Buffer.isBuffer(body)) return req.end(body);
      if (!body) return req.end();
      if (body.end === body.start) return req.end();
      const stream = createReadStream(body.path, { start: body.start, end: body.end - 1, highWaterMark: 1 << 20 });
      stream.on('data', (chunk) => onBytes(chunk.length));
      stream.on('error', (error) => req.destroy(error));
      stream.pipe(req);
    });
  }

  /** Every object under a prefix: [{ key, size, lastModified, etag }]. */
  async list(prefix = '', { maxKeys, signal } = {}) {
    const objects = [];
    let token;
    do {
      const { text } = await this.send('GET', '', { query: { 'list-type': 2, prefix: prefix || undefined, 'continuation-token': token, 'max-keys': maxKeys }, signal });
      for (const item of tags(text, 'Contents')) {
        objects.push({ key: tag(item, 'Key'), size: Number(tag(item, 'Size') ?? 0), lastModified: tag(item, 'LastModified'), etag: tag(item, 'ETag') });
      }
      token = tag(text, 'IsTruncated') === 'true' && !maxKeys ? tag(text, 'NextContinuationToken') : null;
    } while (token);
    return objects;
  }

  async head(key, { signal } = {}) {
    const result = await this.send('HEAD', key, { signal, ok: (s) => (s >= 200 && s < 300) || s === 404 });
    return result.status === 404 ? null : { size: Number(result.headers['content-length'] ?? 0), etag: result.headers.etag ?? null };
  }

  async getText(key, { signal } = {}) {
    return (await this.send('GET', key, { signal })).text;
  }

  async getJson(key, opts) {
    try {
      return JSON.parse(await this.getText(key, opts));
    } catch (error) {
      if (error.status === 404 || error.code === 'BAD_KEY' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** Streams an object to `path` (through .part). */
  async download(key, path, { onBytes = () => {}, signal, expectedBytes } = {}) {
    const partial = `${path}.part`;
    let received = 0;
    await this.send('GET', key, {
      to: partial,
      signal,
      onBytes: (n) => {
        received += n;
        onBytes(n);
      },
    }).catch(async (error) => {
      await rm(partial, { force: true }).catch(() => {});
      onBytes(-received);
      throw error;
    });
    const { size } = await stat(partial);
    if (expectedBytes && size !== expectedBytes) throw new ApiError('S3', 0, 'DOWNLOAD_INCOMPLETE', `${key} has ${size} bytes; ${expectedBytes} were expected.`);
    await rename(partial, path);
    return size;
  }

  putBuffer(key, buffer, { contentType = 'application/octet-stream', signal } = {}) {
    return this.send('PUT', key, { body: buffer, headers: { 'content-type': contentType }, signal });
  }

  /** Uploads a file: one PutObject up to `threshold`, a multipart upload above it. */
  async putFile(key, path, { contentType = 'application/octet-stream', onBytes = () => {}, signal, threshold = 64 * MiB, partSize = 16 * MiB } = {}) {
    const { size } = await stat(path);
    if (size <= threshold) {
      let sent = 0;
      try {
        await this.send('PUT', key, { body: { path, start: 0, end: size }, headers: { 'content-type': contentType }, signal, onBytes: (n) => onBytes(n, (sent += n)) });
      } catch (error) {
        onBytes(-sent);
        throw error;
      }
      return { key, size, multipart: false };
    }
    const partBytes = Math.max(partSize, Math.ceil(size / 10000)); // S3 takes at most 10,000 parts
    const created = await this.send('POST', key, { query: { uploads: true }, headers: { 'content-type': contentType }, signal });
    const uploadId = tag(created.text, 'UploadId');
    if (!uploadId) throw new ApiError('S3', 502, 'NO_UPLOAD_ID', 'The storage started no multipart upload.');
    const parts = [];
    try {
      for (let number = 1, start = 0; start < size; number++, start += partBytes) {
        const end = Math.min(size, start + partBytes);
        let sent = 0;
        try {
          const { headers } = await this.send('PUT', key, { query: { partNumber: number, uploadId }, body: { path, start, end }, signal, onBytes: (n) => onBytes(n, (sent += n)) });
          parts.push({ number, etag: headers.etag });
        } catch (error) {
          onBytes(-sent);
          throw error;
        }
      }
      const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${xmlEncode(p.etag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
      const done = await this.send('POST', key, { query: { uploadId }, body: Buffer.from(xml), headers: { 'content-type': 'application/xml' }, signal });
      if (/<Error>/.test(done.text)) throw s3Error(500, done.text); // S3 can fail a completion inside a 200
      return { key, size, multipart: true, parts: parts.length };
    } catch (error) {
      await this.send('DELETE', key, { query: { uploadId }, attempts: 2 }).catch(() => {});
      throw error;
    }
  }

  async delete(key, { signal } = {}) {
    await this.send('DELETE', key, { signal, ok: (s) => (s >= 200 && s < 300) || s === 404 });
  }
}

/** The region in an endpoint's host name: s3.us-west-004.backblazeb2.com, s3.eu-west-1.amazonaws.com. R2 uses "auto". */
export function regionFromEndpoint(endpoint) {
  if (!endpoint) return null;
  const host = new URL(endpoint).hostname;
  return /^s3[.-]([a-z0-9-]+)\.(?:backblazeb2|amazonaws|wasabisys)\.com$/.exec(host)?.[1] ?? null;
}

async function hashRange(path, start, end) {
  const hash = createHash('sha256');
  if (end > start) for await (const chunk of createReadStream(path, { start, end: end - 1, highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}

const CONTENT_TYPES = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.zip': 'application/zip', '.obj': 'model/obj', '.stl': 'model/stl', '.usdz': 'model/vnd.usdz+zip', '.bin': 'application/octet-stream', '.mtl': 'model/mtl' };
const contentType = (name) => CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';

export class S3Provider {
  /**
   * config: { accessKeyId, secretAccessKey, sessionToken?, bucket, region?, endpoint?, prefix?,
   *           forcePathStyle?, multipartThresholdBytes?, partSizeBytes?, client? }
   */
  constructor(config = {}) {
    this.id = 's3';
    this.name = 'S3 storage';
    this.capabilities = { ...S3_CAPABILITIES };
    this.client = config.client ?? new S3Client(config);
    const prefix = String(config.prefix ?? '').replace(/^\/+|\/+$/g, '');
    this.prefix = prefix ? `${prefix}/` : '';
    this.threshold = config.multipartThresholdBytes ?? 64 * MiB;
    this.partSize = config.partSizeBytes ?? 16 * MiB;
    this.scope = `${this.client.endpoint.host}/${this.client.bucket}/${this.prefix}`;
    this.index = new Map();
    this.account = null;
  }

  async connect() {
    await this.client.list(this.prefix, { maxKeys: 1 });
    this.account = { id: `${this.client.bucket}/${this.prefix}`, name: this.client.bucket, endpoint: this.client.endpoint.host };
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async listModels({ signal } = {}) {
    const objects = await this.client.list(this.prefix, { signal });
    const byKey = new Map(objects.map((o) => [o.key, o]));
    const folders = objects.filter((o) => o.key.endsWith('/model.json')).map((o) => o.key.slice(0, -'model.json'.length));
    const inFolder = (key) => folders.some((f) => key.startsWith(f));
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
          sourceProvider: 's3',
          sourceId,
          ...meta,
          url: meta.url ?? meta.origin?.url ?? `s3://${this.client.bucket}/${folder}`,
          sizeBytes: size,
          formats: { [extname(main.name).slice(1).toLowerCase() || 'file']: { sizeBytes: size } },
          thumbnail: thumbnailKey ? `s3://${this.client.bucket}/${thumbnailKey}` : null,
          createdAt: meta.createdAt ?? byKey.get(`${folder}model.json`)?.lastModified ?? null,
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
          sourceProvider: 's3',
          sourceId,
          name: name.replace(/\.[^.]+$/, '').replace(/_+/g, ' '),
          createdAt: object.lastModified,
          ...meta,
          url: meta.url ?? `s3://${this.client.bucket}/${object.key}`,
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
    if (!entry) throw new ApiError('S3', 404, 'NOT_FOUND', `${model.sourceId} is no longer in the bucket.`);
    const total = entry.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let done = 0;
    const files = [];
    for (const file of entry.files) {
      const path = join(dir, ...file.name.split('/'));
      if (!resolve(path).startsWith(resolve(dir) + sep)) continue;
      const existing = await stat(path).catch(() => null);
      if (existing?.size === file.sizeBytes) done += file.sizeBytes; // from an interrupted run
      else await this.client.download(file.key, path, { signal, expectedBytes: file.sizeBytes, onBytes: (n) => onProgress((done += n), total) });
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
    return { payload: null, fields, warnings: [] };
  }

  async folderFor(model) {
    const plain = folderName(model);
    const json = await this.client.getJson(`${this.prefix}${plain}/model.json`);
    if (!json) {
      const occupied = (await this.client.list(`${this.prefix}${plain}/`, { maxKeys: 1 })).length > 0;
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
      const name = posix.normalize(file.name.replace(/\\/g, '/').replace(/^(\.\.\/)+/, ''));
      if (!name || name === '.' || name === '..' || name.startsWith('../') || name.startsWith('/') || name === 'model.json') continue;
      const result = await this.client.putFile(base + name, file.path, {
        contentType: contentType(name),
        signal,
        threshold: this.threshold,
        partSize: this.partSize,
        onBytes: (n) => onProgress((done = Math.max(0, done + n)), total),
      });
      written.push({ name, sizeBytes: result.size, role: name === pkg.main ? 'main' : 'resource' });
    }
    let thumbnail = null;
    if (pkg.thumbnail) {
      thumbnail = `thumbnail${extname(pkg.thumbnail).toLowerCase() || '.jpg'}`;
      if (written.some((f) => f.name === thumbnail)) thumbnail = `model-thumbnail${extname(thumbnail)}`;
      await this.client.putFile(base + thumbnail, pkg.thumbnail, { contentType: contentType(thumbnail), signal }).catch(() => (thumbnail = null));
    }
    // model.json goes last: its presence says the folder is complete.
    await this.client.putBuffer(`${base}model.json`, Buffer.from(JSON.stringify(toSidecar(model, { files: written, main: pkg.main, thumbnail }), null, 2)), { contentType: 'application/json', signal });
    // Objects left from an earlier, different copy of this model.
    const keep = new Set([...written.map((f) => base + f.name), `${base}model.json`, ...(thumbnail ? [base + thumbnail] : [])]);
    for (const object of await this.client.list(base)) if (!keep.has(object.key)) await this.client.delete(object.key).catch(() => {});
    return { id: folder, url: `s3://${this.client.bucket}/${base}`, pending: false, sizeBytes: total, fileName: pkg.main };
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
    await this.client.putBuffer(key, Buffer.from(JSON.stringify(list, null, 2)), { contentType: 'application/json' });
    return { made: collections.filter((c) => c.destIds.length).map((c) => ({ name: c.name, id: c.name, models: c.destIds.length })) };
  }
}

