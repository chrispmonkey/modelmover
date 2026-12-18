// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Tripo (tripo3d.ai) as a provider: a source only. Tripo's API v3 (https://developers.tripo3d.ai)
// has no "list my tasks" route as such, but two documented routes make one:
//
//   - GET /v3/account/usage/history?start_time&end_time(≤31 days later)&page_size(≤100)&cursor
//     → { code: 0, data: { items: [{ task_id, type, model_version, status: 'success', created_at,
//     completed_at }], has_more, next_cursor } }. Only the *successful* tasks of the calling API key,
//     newest first; no prompts, inputs or links. 60 requests a minute.
//   - POST /v3/tasks/list { task_ids: [≤100] } → { code: 0, data: { tasks: { [id]: Task }, missed } }.
//     Task: { task_id, type, status, output: { model_url, rendered_image_url, … }, files_expired,
//     files_expire_at, created_at, completed_at }. `output` is left out once files_expired is true.
//   - GET /v3/tasks/{id} → one Task, with a fresh short-lived signed model_url.
//   - Authorization: Bearer <API key>. Errors: { code, status: 'error', message, suggestion,
//     request_id }; 401 is code 2 or 1002, 403 is permissions or code 2010 (balance).
//
// It can't be a destination: Tripo's import routes take a model only as the input of a new paid
// task (rig, texture, convert…); nothing stores a finished model as an item of the account.
//
// Limits worth knowing, all from Tripo's docs: the history is per API key, so tasks made with another
// key or in the Tripo web app don't appear; generated files are kept 7 days (files_expire_at is the
// creation date + 8 days, 00:00 UTC) unless an Enterprise agreement says otherwise. So by default only
// the last 9 days are read; `days` reaches further for accounts that keep files longer.
// Undocumented: how far back the usage history itself goes; what file type model_url is for every
// task type (GLB for generation; convert_model may give FBX, OBJ… or a zip). The extension of the
// link decides, GLB when it has none.

import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { safeName } from '../util.js';
import { downloadToFile, statusCode } from './transport.js';
import { canonicalModel } from './metadata.js';

const BASE = 'https://openapi.tripo3d.ai/v3';
const DAY = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 31;

export const TRIPO_CAPABILITIES = {
  source: true,
  destination: false,
  formats: { in: [], out: ['original'] },
  metadata: { name: false, description: false, tags: false, license: false, categories: false, collections: false, versions: false, visibility: false, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: null,
  auth: 'token',
};

/** How each task type reads in a name ("text_to_model" → "Text to model"). */
const typeLabel = (type) => {
  const text = String(type ?? 'task').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

function parseError(response, body) {
  const said = typeof body?.message === 'string' ? body.message : '';
  const tripoCode = Number.isFinite(body?.code) ? body.code : null;
  let message = said ? `${said}${body?.suggestion ? `. ${body.suggestion}` : ''}` : `Tripo answered ${response.status}.`;
  if (response.status === 401 || tripoCode === 2 || tripoCode === 1002) message = `Tripo did not accept this API key${said ? ` (${said})` : ''}.`;
  return new ApiError('Tripo', response.status, statusCode(response.status), message, { details: body, requestId: body?.request_id });
}

/** A 200 that says code ≠ 0 is an error too. */
function unwrap(body) {
  if (body && Number.isFinite(body.code) && body.code !== 0) {
    throw new ApiError('Tripo', 400, `TRIPO_${body.code}`, body.message || `Tripo answered code ${body.code}.`, { details: body, requestId: body.request_id });
  }
  return body?.data ?? {};
}

const extOf = (url) => {
  try {
    return extname(new URL(url).pathname).toLowerCase().replace(/^\./, '') || 'glb';
  } catch {
    return 'glb';
  }
};

export class TripoProvider {
  /** config: { apiKey, days?, base?, now? } */
  constructor(config = {}) {
    this.id = 'tripo';
    this.name = 'Tripo';
    this.capabilities = { ...TRIPO_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.apiKey = config.apiKey ?? '';
    this.days = Number.isFinite(Number(config.days)) && Number(config.days) > 0 ? Number(config.days) : 9;
    this.now = config.now ?? (() => Date.now());
    this.scope = '';
    this.account = null;
  }

  async call(method, path, { query = {}, body, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry(
      'Tripo',
      url,
      { method, headers: { authorization: `Bearer ${this.apiKey}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined },
      { parseError, signal },
    );
    const text = await response.text();
    return unwrap(text ? JSON.parse(text) : {});
  }

  async connect() {
    const end = new Date(this.now());
    await this.call('GET', '/account/usage/history', { query: { start_time: new Date(end - DAY).toISOString(), end_time: end.toISOString(), page_size: 1 } });
    this.account = { id: null, name: 'Tripo API key' };
    return this.account;
  }

  /** The key's successful tasks of the last `days`, walked back in 31-day windows. */
  async history({ signal } = {}) {
    const items = [];
    const stop = this.now() - this.days * DAY;
    for (let end = this.now(); end > stop; end -= WINDOW_DAYS * DAY) {
      const start = Math.max(stop, end - WINDOW_DAYS * DAY);
      let cursor;
      do {
        const data = await this.call('GET', '/account/usage/history', { query: { start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(), page_size: 100, cursor }, signal });
        items.push(...(data.items ?? []));
        cursor = data.has_more ? data.next_cursor || undefined : undefined;
      } while (cursor);
    }
    return items;
  }

  /** Finished tasks with a model file Tripo still holds, newest first. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const ids = [...new Set((await this.history({ signal })).filter((i) => !i.status || i.status === 'success').map((i) => i.task_id))];
    const models = [];
    for (let i = 0; i < ids.length; i += 100) {
      const data = await this.call('POST', '/tasks/list', { body: { task_ids: ids.slice(i, i + 100) }, signal });
      const tasks = data.tasks ?? {};
      for (const id of ids.slice(i, i + 100)) {
        const task = tasks[id];
        if (!task || task.status !== 'success') continue;
        if (task.files_expired === true || !task.output?.model_url) continue; // rig checks, expired files…
        models.push(this.toCanonical(task));
      }
    }
    return models;
  }

  toCanonical(task) {
    const ext = extOf(task.output.model_url);
    const day = String(task.created_at ?? '').slice(0, 10);
    return canonicalModel({
      sourceProvider: 'tripo',
      sourceId: task.task_id,
      // Tripo's task query returns no prompt or name, so the type and day stand in for one.
      name: `Tripo ${typeLabel(task.type).toLowerCase()}${day ? ` ${day}` : ''} ${String(task.task_id).slice(0, 8)}`,
      description: `Made with Tripo (${typeLabel(task.type)}).`,
      tags: [],
      license: null,
      url: null,
      sizeBytes: null,
      formats: { original: { sizeBytes: null, extension: `.${ext}` } },
      thumbnail: task.output.rendered_image_url ?? null,
      createdAt: task.created_at ?? null,
      extra: { type: task.type, filesExpireAt: task.files_expire_at ?? null },
    });
  }

  async collections() {
    return []; // Tripo's API has no collections
  }

  /** The task's model file, through a link read fresh (they are short-lived), and its render. */
  async download(model, { dir, accept = ['*'], onProgress = () => {}, signal } = {}) {
    const task = await this.call('GET', `/tasks/${encodeURIComponent(model.sourceId)}`, { signal });
    if (task.files_expired === true || !task.output?.model_url) {
      throw new ApiError('Tripo', 410, 'EXPIRED', 'Tripo no longer holds this task’s files: they are kept 7 days.');
    }
    const ext = extOf(task.output.model_url);
    if (!(accept.includes('*') || accept.includes(`.${ext}`))) throw new ApiError('Tripo', 415, 'UNSUPPORTED_FORMAT', `Tripo made this model as .${ext}, which the destination doesn't take.`);
    const fileName = `${safeName(model.name, 'model')}.${ext}`;
    const path = join(dir, fileName);
    await downloadToFile(task.output.model_url, path, { service: 'Tripo', signal, onProgress });
    const { size } = await stat(path);
    let thumbnail = null;
    if (task.output.rendered_image_url) {
      thumbnail = join(dir, `thumbnail${extOf(task.output.rendered_image_url) === 'glb' ? '.png' : `.${extOf(task.output.rendered_image_url)}`}`);
      await downloadToFile(task.output.rendered_image_url, thumbnail, { service: 'Tripo', signal }).catch(() => (thumbnail = null));
    }
    return { files: [{ path, name: fileName, sizeBytes: size }], main: fileName, format: 'original', thumbnail, note: null };
  }
}
