// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
import { createReadStream } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { ApiError, fetchWithRetry, sleep } from './http.js';
import { planFromDetails } from './plans.js';

const BASE = 'https://api.lepoly.com/v1';

/** File extensions Lepoly accepts (https://api.lepoly.com/v1/quickstart, "Accepted formats"). */
export const LEPOLY_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.ply', '.usdz', '.usda', '.usdc', '.zip', '.step', '.stp', '.iges', '.igs', '.blend'];

/** Error codes that stop the whole queue: the plan or the daily budget, not one file, is at fault. */
export const BLOCKING_CODES = new Set([
  'PLAN_DAILY_MODEL_UPLOADS_REACHED',
  'PLAN_STORAGE_QUOTA_EXCEEDED',
  'PLAN_SPACE_OVER_PLAN',
  'API_QUOTA_EXCEEDED',
  'PENDING_UPLOADS_LIMIT',
  'UNAUTHORIZED',
]);

function parseError(response, body) {
  const error = body?.error ?? {};
  return new ApiError('Lepoly', response.status, error.code ?? `HTTP_${response.status}`, error.message ?? `Lepoly answered ${response.status}.`, {
    details: error.details,
    requestId: error.requestId ?? response.headers.get('request-id'),
  });
}

/** PUTs bytes [start, end) of a file to a signed URL, reporting progress. Returns the ETag. */
export function putFileRange(url, filePath, start, end, onBytes = () => {}, { signal } = {}) {
  const length = end - start;
  const target = new URL(url);
  const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
  return new Promise((resolve, reject) => {
    const req = send(target, { method: 'PUT', headers: { 'content-length': length }, signal }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(res.headers.etag ?? null);
        const text = Buffer.concat(chunks).toString('utf8');
        const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? `HTTP_${res.statusCode}`;
        reject(new ApiError('Lepoly storage', res.statusCode, code, `The file transfer was refused (${code}).`));
      });
      res.on('error', reject);
    });
    req.on('error', (error) =>
      reject(signal?.aborted ? error : new ApiError('Lepoly storage', 0, 'NETWORK_ERROR', `The file transfer was interrupted: ${error.code ?? error.message}`)),
    );
    if (length === 0) return req.end();
    const stream = createReadStream(filePath, { start, end: end - 1, highWaterMark: 1 << 20 });
    stream.on('data', (chunk) => onBytes(chunk.length));
    stream.on('error', reject);
    stream.pipe(req);
  });
}

export class Lepoly {
  constructor(key, { base = BASE, source = 'modelmover/1.1.0' } = {}) {
    if (!key) throw new ApiError('Lepoly', 401, 'UNAUTHORIZED', 'A Lepoly API key is required.');
    this.key = key.trim();
    this.base = base;
    this.source = source;
  }

  /** One request. Returns { status, headers, data }. */
  async call(method, path, { query, body, headers = {}, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value));
    const response = await fetchWithRetry(
      'Lepoly',
      url,
      {
        method,
        headers: {
          authorization: `Bearer ${this.key}`,
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { parseError, signal },
    );
    const text = await response.text();
    return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
  }

  async *pages(path, query = {}) {
    let cursor;
    do {
      const { data } = await this.call('GET', path, { query: { ...query, limit: 100, cursor } });
      yield* data.data ?? [];
      cursor = data.nextCursor;
    } while (cursor);
  }

  async keyInfo() {
    return (await this.call('GET', '/key')).data;
  }

  async libraries() {
    const libraries = [];
    for await (const library of this.pages('/libraries', { include: 'assetCount' })) libraries.push(library);
    return libraries;
  }

  async createLibrary(name, description) {
    try {
      const { data } = await this.call('POST', '/libraries', {
        body: { name, ...(description ? { description } : {}) },
        headers: { 'idempotency-key': `sf2lp-library-${Buffer.from(name).toString('base64url').slice(0, 200)}` },
      });
      return data;
    } catch (error) {
      if (error.code === 'LIBRARY_ALREADY_EXISTS' && error.details?.slug) return (await this.call('GET', `/libraries/${error.details.slug}`)).data;
      throw error;
    }
  }

  async asset(assetId) {
    return (await this.call('GET', `/assets/${assetId}`)).data;
  }

  async assetExists(assetId) {
    try {
      await this.asset(assetId);
      return true;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  /** Announces a file for a new asset in a library. */
  async stage(libraryId, { fileName, sizeBytes, idempotencyKey }) {
    const { data } = await this.call('POST', `/libraries/${libraryId}/uploads`, {
      body: { fileName, sizeBytes },
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
    return data;
  }

  /** Sends the bytes of a staged upload: one PUT, or every part then /complete. */
  async sendFile(upload, filePath, onBytes = () => {}, { signal } = {}) {
    if (upload.status === 'consumed' || upload.status === 'uploaded') return; // a replayed upload that needs no bytes
    if (upload.mode === 'single') {
      await putFileRange(upload.url, filePath, 0, upload.sizeBytes, onBytes, { signal });
      return;
    }
    const parts = [];
    let offset = 0;
    for (const part of upload.parts) {
      let sent = 0;
      let etag;
      for (let attempt = 0; ; attempt++) {
        try {
          etag = await putFileRange(part.url, filePath, offset, offset + part.sizeBytes, (n) => {
            sent += n;
            onBytes(n);
          }, { signal });
          break;
        } catch (error) {
          onBytes(-sent); // take back the progress of the failed attempt
          sent = 0;
          if (attempt >= 2 || signal?.aborted) throw error;
          await sleep(1500 * (attempt + 1), signal);
        }
      }
      parts.push({ number: part.number, etag });
      offset += part.sizeBytes;
    }
    await this.call('POST', `/uploads/${upload.id}/complete`, { body: { parts } });
  }

  /** Creates an asset from an upload. Returns { asset, version, location, retryAfter }. */
  async createAsset(libraryId, { uploadId, name, description, note, idempotencyKey }) {
    try {
      const { headers, data } = await this.call('POST', `/libraries/${libraryId}/assets`, {
        body: { uploadId, name, ...(description ? { description } : {}), ...(note ? { note } : {}), source: this.source },
        headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
      });
      return {
        asset: data.asset,
        version: data.version,
        location: headers.get('location'),
        retryAfter: Number(headers.get('retry-after')) || 5,
      };
    } catch (error) {
      // The upload already made an asset (a lost answer, then a retry): carry on with that asset.
      if (error.code === 'UPLOAD_ALREADY_USED' && error.details?.assetId) {
        const asset = await this.asset(error.details.assetId);
        const versionId = error.details.versionId ?? asset.currentVersion?.id;
        return { asset, version: { id: versionId }, location: `/v1/assets/${asset.id}/versions/${versionId}`, retryAfter: 5 };
      }
      throw error;
    }
  }

  /** Polls a version until it is processed. Resolves with the version; rejects on failure. */
  async waitForVersion(location, { retryAfter = 5, onTick = () => {}, signal, timeoutMs = 45 * 60 * 1000 } = {}) {
    const basePath = new URL(this.base).pathname;
    const path = location.startsWith(basePath) ? location.slice(basePath.length) : location;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { data: version, headers } = await this.call('GET', path, { signal });
      onTick(version);
      if (version.processing === 'ready') return version;
      if (version.processing === 'failed') {
        const failure = version.failure ?? {};
        throw new ApiError('Lepoly', 422, failure.code ?? 'ingest.failed', failure.message ?? 'Lepoly could not process this file.');
      }
      if (Date.now() > deadline) throw new ApiError('Lepoly', 0, 'PROCESSING_TIMEOUT', 'Lepoly is still processing this file. It may finish on its own; check the asset in Lepoly.');
      await sleep(Math.max(2, Number(headers.get('retry-after')) || retryAfter) * 1000, signal);
    }
  }

  /**
   * The space's plan. The API has no route for it, but announcing a file is checked against the plan
   * before any byte moves and does not count as a model: announce one larger than any plan takes and
   * read the refusal. Resolves with planFromDetails(), or { tier: null } when nothing refused it.
   */
  async plan(libraryId) {
    try {
      const { data } = await this.call('POST', `/libraries/${libraryId}/uploads`, { body: { fileName: 'modelmover-plan-check.glb', sizeBytes: 3 * 1024 ** 3 } });
      if (data?.id) await this.call('DELETE', `/uploads/${data.id}`).catch(() => {}); // a plan that takes 3 GiB: give the upload back
      return { ...planFromDetails({}), tier: null, name: 'Custom', unlimited: true };
    } catch (error) {
      if (error.details?.tier || String(error.code).startsWith('PLAN_')) return planFromDetails({ ...error.details, code: error.code });
      throw error;
    }
  }

  /** Announces a file for a new version of an asset. */
  async stageVersion(assetId, { fileName, sizeBytes, idempotencyKey }) {
    const { data } = await this.call('POST', `/assets/${assetId}/uploads`, {
      body: { fileName, sizeBytes },
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
    return data;
  }

  /** Creates a version (a draft) from an upload. Returns { version, location, retryAfter }. */
  async createVersion(assetId, { uploadId, note, idempotencyKey }) {
    const { headers, data } = await this.call('POST', `/assets/${assetId}/versions`, {
      body: { uploadId, ...(note ? { note } : {}), source: this.source },
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
    const version = data.version ?? data;
    return { version, location: headers.get('location') ?? `/v1/assets/${assetId}/versions/${version.id}`, retryAfter: Number(headers.get('retry-after')) || 5 };
  }

  async publishVersion(assetId, versionId) {
    return (await this.call('POST', `/assets/${assetId}/versions/${versionId}/publish`)).data;
  }

  async makeCurrent(assetId, versionId) {
    return (await this.call('POST', `/assets/${assetId}/versions/${versionId}/make-current`)).data;
  }

  /** Deletes an asset and all its versions. Already gone counts as done. */
  async deleteAsset(assetId) {
    try {
      await this.call('DELETE', `/assets/${assetId}`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  async collections(libraryId) {
    const collections = [];
    for await (const collection of this.pages(`/libraries/${libraryId}/collections`)) collections.push(collection);
    return collections;
  }

  /** The collection with this name in the library, created when it does not exist. */
  async ensureCollection(libraryId, name, description) {
    try {
      const { data } = await this.call('POST', `/libraries/${libraryId}/collections`, {
        body: { name, ...(description ? { description } : {}) },
        headers: { 'idempotency-key': `sf2lp-collection-${libraryId}-${Buffer.from(name).toString('base64url').slice(0, 180)}` },
      });
      return data;
    } catch (error) {
      if (error.code === 'COLLECTION_ALREADY_EXISTS' && error.details?.slug) {
        return (await this.call('GET', `/libraries/${libraryId}/collections/${error.details.slug}`)).data;
      }
      throw error;
    }
  }

  async addToCollection(collectionId, assetIds) {
    for (let i = 0; i < assetIds.length; i += 500) {
      await this.call('POST', `/collections/${collectionId}/assets`, { body: { assetIds: assetIds.slice(i, i + 500) } });
    }
  }
}
