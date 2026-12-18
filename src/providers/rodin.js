// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Hyper3D Rodin (hyper3d.ai) as a provider: a source only. The Rodin API v2 (https://docs.hyper3d.ai)
// has no "list my generations" route as such, but two documented routes make one:
//
//   - GET /api/v2/check_balance?usage_page=N (1-based) → { balance, usage: [{ time, item, amount,
//     task_uuid, api_key_id, api_key_description }] }: up to 20 usage records a page, newest first.
//   - POST /api/v2/download { task_uuid } → 201 { list: [{ name, url }] }, or 201 { error:
//     'NO_SUCH_TASK' | 'INVALID_REQUEST', message } (no such task of this user / nothing to download).
//     Errors ride in the body of a 201, so the body is checked, not only the status.
//   - Authorization: Bearer <API key>; 401 bad key, 429 throttled (Retry-After), 400 bad request.
//
// It can't be a destination: every Rodin route generates from prompts or images, or works on a task
// it made; none stores a finished model.
//
// Limits and gaps, said plainly:
//   - Rodin keeps API payloads and output 7 days (its Data Retention Policy), so by default only the
//     last 8 days of usage are read; `days` reaches further if an agreement keeps files longer.
//   - Status is read by jobs.subscription_key, which only the generate call returns: a task found in
//     the usage history can't have its status read. /download "does not promise to reject an
//     incomplete task", so a task is taken as finished when /download lists a model file *and* its
//     usage record is at least `minAgeMinutes` (15) old. That rule is this app's, not Rodin's.
//   - Undocumented: whether usage records cover generations made in the Hyper3D web app (the one
//     example's item is "api_generation_rodin"), and which `item` values exist; every record's task
//     is tried, and those with no model file are left out. A model's prompt isn't returned anywhere.

import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { safeName } from '../util.js';
import { downloadToFile, statusCode } from './transport.js';
import { canonicalModel } from './metadata.js';

const BASE = 'https://api.hyper3d.com/api/v2';
const DAY = 24 * 60 * 60 * 1000;

/** Model files Rodin can make (geometry_file_format), in the order one is chosen as the main file. */
const MODEL_EXTS = ['.glb', '.fbx', '.obj', '.usdz', '.stl'];
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

export const RODIN_CAPABILITIES = {
  source: true,
  destination: false,
  formats: { in: [], out: ['original'] },
  metadata: { name: false, description: false, tags: false, license: false, categories: false, collections: false, versions: false, visibility: false, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: null,
  auth: 'token',
};

function parseError(response, body) {
  const said = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : '';
  let message = said || `Rodin answered ${response.status}.`;
  if (response.status === 401) message = `Rodin did not accept this API key${said ? ` (${said})` : ''}.`;
  return new ApiError('Rodin', response.status, statusCode(response.status), message, { details: body });
}

const extOfName = (name) => extname(String(name ?? '').split('?')[0]).toLowerCase();

/** The file to treat as the model: the first by MODEL_EXTS order. */
const mainOf = (list) => {
  for (const ext of MODEL_EXTS) {
    const hit = list.find((f) => extOfName(f.name) === ext);
    if (hit) return hit;
  }
  return null;
};
/** Rodin's preview render, if it sends one (named preview/render/thumbnail by observation, not by doc). */
const previewOf = (list) => list.find((f) => IMAGE_EXTS.includes(extOfName(f.name)) && /preview|render|thumb/i.test(f.name)) ?? null;

export class RodinProvider {
  /** config: { apiKey, days?, minAgeMinutes?, base?, now? } */
  constructor(config = {}) {
    this.id = 'rodin';
    this.name = 'Hyper3D Rodin';
    this.capabilities = { ...RODIN_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.apiKey = config.apiKey ?? '';
    this.days = Number.isFinite(Number(config.days)) && Number(config.days) > 0 ? Number(config.days) : 8;
    this.minAgeMs = (Number.isFinite(Number(config.minAgeMinutes)) ? Number(config.minAgeMinutes) : 15) * 60 * 1000;
    this.now = config.now ?? (() => Date.now());
    this.scope = '';
    this.account = null;
  }

  async call(method, path, { query = {}, body, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry(
      'Rodin',
      url,
      { method, headers: { authorization: `Bearer ${this.apiKey}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined },
      { parseError, signal },
    );
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }

  async connect() {
    const data = await this.call('GET', '/check_balance');
    this.account = { id: null, name: 'Rodin account', balance: Number.isFinite(data.balance) ? data.balance : null };
    return this.account;
  }

  /** Usage records of the last `days`, newest first, one per task. */
  async usage({ signal } = {}) {
    const stop = this.now() - this.days * DAY;
    const seen = new Map();
    for (let page = 1; ; page++) {
      const data = await this.call('GET', '/check_balance', { query: { usage_page: page }, signal });
      const records = data.usage ?? [];
      let older = false;
      for (const r of records) {
        const at = Date.parse(r.time);
        if (Number.isFinite(at) && at < stop) {
          older = true;
          continue;
        }
        if (r.task_uuid && !seen.has(r.task_uuid)) seen.set(r.task_uuid, r);
      }
      if (!records.length || older) break;
    }
    return [...seen.values()];
  }

  /** The files Rodin lists for a task, or null when it has none (or no such task) for this user. */
  async files(taskUuid, { signal } = {}) {
    const data = await this.call('POST', '/download', { body: { task_uuid: taskUuid }, signal });
    if (data.error === 'NO_SUCH_TASK' || data.error === 'INVALID_REQUEST') return null;
    if (data.error) throw new ApiError('Rodin', 400, data.error, data.message || `Rodin answered ${data.error}.`, { details: data });
    return (data.list ?? []).filter((f) => f && typeof f.url === 'string' && typeof f.name === 'string');
  }

  /** Recent tasks that have a model file to download, newest first. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const youngest = this.now() - this.minAgeMs;
    const models = [];
    for (const record of await this.usage({ signal })) {
      const at = Date.parse(record.time);
      if (Number.isFinite(at) && at > youngest) continue; // may still be generating; see the header
      const list = await this.files(record.task_uuid, { signal });
      const main = list && mainOf(list);
      if (!main) continue;
      models.push(this.toCanonical(record, list, main));
    }
    return models;
  }

  toCanonical(record, list, main) {
    const day = String(record.time ?? '').slice(0, 10);
    const preview = previewOf(list);
    return canonicalModel({
      sourceProvider: 'rodin',
      sourceId: record.task_uuid,
      // Rodin returns no prompt or name for a past task: the day and id stand in for one.
      name: `Rodin ${day ? `${day} ` : ''}${String(record.task_uuid).slice(0, 8)}`,
      description: `Made with Hyper3D Rodin${record.item ? ` (${record.item})` : ''}.`,
      tags: [],
      license: null,
      url: null,
      sizeBytes: null,
      formats: { original: { sizeBytes: null, extension: extOfName(main.name) } },
      thumbnail: preview?.url ?? null,
      createdAt: Number.isFinite(Date.parse(record.time)) ? new Date(record.time).toISOString() : null,
      extra: { item: record.item ?? null, apiKey: record.api_key_description ?? null, files: list.map((f) => f.name) },
    });
  }

  async collections() {
    return []; // Rodin has no collections
  }

  /**
   * The main model file through fresh links (they expire), and for OBJ or FBX the other files beside
   * it (textures, .mtl) except other model files and the preview render.
   */
  async download(model, { dir, accept = ['*'], onProgress = () => {}, signal } = {}) {
    const list = await this.files(model.sourceId, { signal });
    const main = list && mainOf(list);
    if (!main) throw new ApiError('Rodin', 410, 'EXPIRED', 'Rodin no longer has files for this task: it keeps them 7 days.');
    const ext = extOfName(main.name);
    if (!(accept.includes('*') || accept.includes(ext))) throw new ApiError('Rodin', 415, 'UNSUPPORTED_FORMAT', `Rodin made this model as ${ext}, which the destination doesn't take.`);
    const preview = previewOf(list);
    const mainName = `${safeName(model.name, 'model')}${ext}`;
    const files = [];
    const save = async (url, name, progress) => {
      const path = join(dir, name);
      await downloadToFile(url, path, { service: 'Rodin', signal, onProgress: progress });
      files.push({ path, name, sizeBytes: (await stat(path)).size });
    };
    await save(main.url, mainName, onProgress);
    if (ext === '.obj' || ext === '.fbx') {
      for (const f of list) {
        if (f === main || f === preview || MODEL_EXTS.includes(extOfName(f.name))) continue;
        await save(f.url, safeName(f.name, 'file'), () => {}); // kept under Rodin's name: the .mtl refers to it
      }
    }
    let thumbnail = null;
    if (preview) {
      thumbnail = join(dir, `thumbnail${extOfName(preview.name)}`);
      await downloadToFile(preview.url, thumbnail, { service: 'Rodin', signal }).catch(() => (thumbnail = null));
    }
    return { files, main: mainName, format: 'original', thumbnail, note: null };
  }
}
