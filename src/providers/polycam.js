// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Polycam (poly.cam) as a provider: a source only. The Content Management API
// (https://poly.cam/docs/api) lists a workspace's captures and converts them to mesh formats, but has
// no way to upload a finished model (only photo sessions for reconstruction), so it can't be a
// destination. It needs an Enterprise plan with the API add-on.
//
//   - Authorization: Bearer poly_<64 hex>; a token belongs to one workspace (a user's or an org's).
//   - GET /captures?limit≤100&cursor → { captures, cursor } (no cursor on the last page).
//   - POST /captures/{id}/export { format } → 202 { jobId }; GET /exports/{jobId} until status
//     'complete' (outputUrl) or 'failed' (error). Mesh formats: glb, obj, fbx, stl, dae, usdz, ply…

import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiError, fetchWithRetry, sleep } from '../http.js';
import { safeName } from '../util.js';
import { downloadToFile, statusCode } from './transport.js';
import { canonicalModel, parseFooter } from './metadata.js';

const BASE = 'https://poly.cam/api/v1';

/** What a capture can be exported as, the first being the default. */
export const POLYCAM_FORMATS = ['glb', 'obj', 'fbx', 'usdz', 'stl', 'dae', 'ply'];

export const POLYCAM_CAPABILITIES = {
  source: true,
  destination: false,
  formats: { in: [], out: POLYCAM_FORMATS },
  metadata: { name: true, description: true, tags: true, license: false, categories: false, collections: false, versions: false, visibility: true, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: null,
  auth: 'token',
};

function parseError(response, body) {
  const said = typeof body?.error === 'string' ? body.error : typeof body?.message === 'string' ? body.message : '';
  let message = said || `Polycam answered ${response.status}.`;
  if (response.status === 401) message = `Polycam did not accept this token${said ? ` (${said})` : ''}.`;
  if (response.status === 403 && /not enabled/i.test(said)) message = 'API access is not enabled for this Polycam workspace. It needs an Enterprise plan with the API add-on.';
  if (response.status === 422) message = said || 'Polycam has no mesh for this capture.';
  return new ApiError('Polycam', response.status, statusCode(response.status), message, { details: body });
}

const isoDate = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : typeof value === 'string' ? value : null);

export class PolycamProvider {
  /** config: { token, base?, pollMs? } */
  constructor(config = {}) {
    this.id = 'polycam';
    this.name = 'Polycam';
    this.capabilities = { ...POLYCAM_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.token = config.token ?? '';
    this.pollMs = config.pollMs ?? 3000;
    this.scope = '';
    this.account = null;
  }

  async call(method, path, { query = {}, body, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry(
      'Polycam',
      url,
      { method, headers: { authorization: `Bearer ${this.token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined },
      { parseError, signal },
    );
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }

  async connect() {
    await this.call('GET', '/captures', { query: { limit: 1 } });
    this.account = { id: null, name: 'Polycam workspace' };
    return this.account;
  }

  /** The workspace's captures that have a mesh to export, newest first. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const models = [];
    let cursor;
    do {
      const data = await this.call('GET', '/captures', { query: { limit: 100, cursor }, signal });
      for (const capture of data.captures ?? []) {
        if (capture.processing?.status && capture.processing.status !== 'completed') continue;
        if (!capture.mesh) continue; // floor plans, splats and unfinished captures have nothing to export as a model
        models.push(this.toCanonical(capture));
      }
      cursor = data.cursor || undefined;
    } while (cursor);
    return models;
  }

  toCanonical(capture) {
    const parsed = parseFooter(capture.description ?? '');
    return canonicalModel({
      sourceProvider: 'polycam',
      sourceId: capture.id,
      name: capture.name,
      description: parsed.description,
      tags: [...(capture.tags ?? []), ...(parsed.tags ?? [])],
      categories: parsed.categories ?? [],
      license: parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: `https://poly.cam/capture/${capture.id}`,
      sizeBytes: null, // Polycam doesn't say until the export is made
      formats: Object.fromEntries(POLYCAM_FORMATS.map((f) => [f, { sizeBytes: null }])),
      thumbnail: capture.thumbnail ?? null,
      createdAt: isoDate(capture.createdAt),
      visibility: capture.visibility ?? null,
      extra: { mode: capture.session?.mode ?? null, faceCount: capture.mesh?.faceCount ?? null, vertexCount: capture.mesh?.vertexCount ?? null, externalId: capture.externalId ?? null },
    });
  }

  async collections() {
    return []; // Polycam has tags, not collections
  }

  /** Asks Polycam to convert the capture and waits for the file. */
  async exportJob(captureId, format, { signal, onTick = () => {}, timeoutMs = 15 * 60 * 1000 } = {}) {
    const started = await this.call('POST', `/captures/${captureId}/export`, { body: { format }, signal });
    if (!started.jobId) throw new ApiError('Polycam', 502, 'NO_EXPORT', 'Polycam started no export for this capture.');
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = await this.call('GET', `/exports/${started.jobId}`, { signal });
      if (job.status === 'complete' && job.outputUrl) return job.outputUrl;
      if (job.status === 'failed') throw new ApiError('Polycam', 422, 'EXPORT_FAILED', job.error || `Polycam could not export this capture as ${format}.`);
      if (Date.now() > deadline) throw new ApiError('Polycam', 0, 'EXPORT_TIMEOUT', 'Polycam is still preparing the export. Try again later.');
      onTick(job);
      await sleep(this.pollMs, signal);
    }
  }

  /**
   * Exports `format` (GLB by default), or the next format the destination takes. A failed download
   * starts a fresh export once, since the link may have expired.
   */
  async download(model, { dir, format = 'glb', accept = ['*'], onProgress = () => {}, signal } = {}) {
    const order = [format, ...POLYCAM_FORMATS.filter((f) => f !== format)].filter((f) => accept.includes('*') || accept.includes(`.${f}`));
    if (!order.length) throw new ApiError('Polycam', 415, 'UNSUPPORTED_FORMAT', 'The destination takes none of the formats Polycam exports.');
    let lastError;
    for (const f of order) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const url = await this.exportJob(model.sourceId, f, { signal });
          // Formats with side files (OBJ + MTL + textures) may come zipped: keep whatever Polycam names it.
          const ext = /\.zip(\?|$)/i.test(new URL(url).pathname) ? 'zip' : f;
          if (ext === 'zip' && !(accept.includes('*') || accept.includes('.zip'))) throw new ApiError('Polycam', 415, 'UNSUPPORTED_FORMAT', `Polycam sent ${f} as a zip, which the destination doesn't take.`);
          const fileName = `${safeName(model.name, 'model')}.${ext}`;
          const path = join(dir, fileName);
          await downloadToFile(url, path, { service: 'Polycam', signal, onProgress });
          const { size } = await stat(path);
          let thumbnail = null;
          if (model.thumbnail) {
            thumbnail = join(dir, 'thumbnail.jpg');
            await downloadToFile(model.thumbnail, thumbnail, { service: 'Polycam', signal }).catch(() => (thumbnail = null));
          }
          return { files: [{ path, name: fileName, sizeBytes: size }], main: fileName, format: f, thumbnail, note: f !== format ? `Polycam’s ${format} isn’t taken there; sent ${f} instead.` : null };
        } catch (error) {
          lastError = error;
          if (signal?.aborted) throw error;
          const freshLink = error.status === 403 || error.code === 'NETWORK_ERROR' || error.code === 'DOWNLOAD_INCOMPLETE';
          if (freshLink && attempt === 0) continue;
          if (['EXPORT_FAILED', 'UNSUPPORTED_FORMAT'].includes(error.code)) break; // try the next format
          throw error;
        }
      }
    }
    throw lastError;
  }
}
