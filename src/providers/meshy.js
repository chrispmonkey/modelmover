// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Meshy (meshy.ai) as a provider: a source only. Meshy's API v2 (https://docs.meshy.ai/api/v2) lists
// the API key's account's past tasks and hands back signed links to the models they made, but it has
// no route that takes a finished model as a library item (Remesh, Retexture and the like take one as
// the *input* of a new paid task, not as something stored), so it can't be a destination.
//
//   - Authorization: Bearer msy_…; base https://api.meshy.ai/openapi.
//   - GET /v2/tasks?page_num(1..255)&page_size(≤100)&sort_by=-created_at → { data: Task[], has_more }.
//     No total count, and page_num stops at 255, so at most 25,500 tasks can be reached this way.
//   - GET /v2/tasks/{id} → one Task (fresh signed links); 404 task_not_found once Meshy deleted it.
//   - Task: { id, type, status (PENDING|IN_PROGRESS|SUCCEEDED|FAILED|CANCELED), created_at,
//     finished_at, expires_at (Unix ms; null on Enterprise), input (what was sent: prompt…),
//     output ({ model_urls: { glb, fbx, obj, usdz, stl, 3mf, mtl… }, thumbnail_url, texture_urls }) }.
//   - Errors: { type, code, message, doc_url }; a request refused before the key is read: { message }.
//   - Retention: files (and the task) go 3 days after the task finishes (14 on a Studio team for
//     Text to 3D); Enterprise keeps them. So the list is usually short: only recent generations.
//
// Undocumented, and handled cautiously here: whether tasks made in the Meshy web app (not through the
// API) appear in this list — the docs only say "your tasks". And whether an OBJ's .mtl names the
// texture files by the names their signed links end in; the OBJ package copies the textures beside
// it under those names, which is the best that can be done.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { fileNameFromUrl, safeName } from '../util.js';
import { downloadToFile, statusCode } from './transport.js';
import { canonicalModel } from './metadata.js';

const BASE = 'https://api.meshy.ai/openapi';

/** What a task's model_urls can hold, the first being the default. */
export const MESHY_FORMATS = ['glb', 'fbx', 'obj', 'usdz', 'stl', '3mf'];

/** Task types whose output is a 3D model the user generated (the brief's set, newest names first). */
export const MESHY_MODEL_TYPES = {
  'text-to-3d': 'Text to 3D',
  'text-to-3d-refine': 'Text to 3D',
  'text-to-3d-preview': 'Text to 3D preview',
  'image-to-3d': 'Image to 3D',
  'multi-image-to-3d': 'Multi-Image to 3D',
  remesh: 'Remesh',
  retexture: 'Retexture',
};

export const MESHY_CAPABILITIES = {
  source: true,
  destination: false,
  formats: { in: [], out: MESHY_FORMATS },
  metadata: { name: false, description: false, tags: false, license: false, categories: false, collections: false, versions: false, visibility: false, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: null,
  auth: 'token',
};

function parseError(response, body) {
  const said = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : '';
  const code = typeof body?.code === 'string' ? body.code : null;
  let message = said || `Meshy answered ${response.status}.`;
  if (response.status === 401) message = `Meshy did not accept this API key${said ? ` (${said})` : ''}.`;
  if (response.status === 403) message = said || 'This Meshy API key may not read tasks.';
  if (response.status === 404 && code === 'task_not_found') message = 'Meshy no longer has this task: its files are kept 3 days (14 on a Studio team), then deleted.';
  const appCode = code === 'task_not_found' ? 'EXPIRED' : statusCode(response.status);
  return new ApiError('Meshy', response.status, appCode, message, { details: body });
}

const isoDate = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : typeof value === 'string' ? value : null);

/** A short name from the prompt: its first line, cut at a word near 60 characters. */
function nameFromPrompt(prompt) {
  const line = String(prompt ?? '').split('\n')[0].trim();
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60)}…`;
}

export class MeshyProvider {
  /** config: { apiKey, base?, includePreviews? } */
  constructor(config = {}) {
    this.id = 'meshy';
    this.name = 'Meshy';
    this.capabilities = { ...MESHY_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.apiKey = config.apiKey ?? '';
    // A preview that was later refined is the same model without textures: left out unless asked for.
    this.includePreviews = config.includePreviews === true;
    this.now = config.now ?? (() => Date.now());
    this.scope = '';
    this.account = null;
  }

  async call(path, { query = {}, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry('Meshy', url, { headers: { authorization: `Bearer ${this.apiKey}`, accept: 'application/json' } }, { parseError, signal });
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }

  async connect() {
    // The task list itself: it is what the key must be allowed to read.
    await this.call('/v2/tasks', { query: { page_size: 1 } });
    this.account = { id: null, name: 'Meshy account' };
    return this.account;
  }

  /** The account's finished model tasks whose files Meshy still holds, newest first. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const tasks = [];
    for (let page = 1; page <= 255; page++) {
      const data = await this.call('/v2/tasks', { query: { page_num: page, page_size: 100, sort_by: '-created_at' }, signal });
      tasks.push(...(data.data ?? []));
      if (!data.has_more) break;
    }
    const refined = new Set(tasks.filter((t) => t.type === 'text-to-3d-refine').map((t) => t.input?.preview_task_id).filter(Boolean));
    const now = this.now();
    const models = [];
    for (const task of tasks) {
      if (!MESHY_MODEL_TYPES[task.type]) continue; // images, motions, rigs, printing checks…
      if (task.status !== 'SUCCEEDED') continue;
      if (Number.isFinite(task.expires_at) && task.expires_at <= now) continue; // its links no longer work
      if (!this.availableFormats(task).length) continue;
      if (task.type === 'text-to-3d-preview' && refined.has(task.id) && !this.includePreviews) continue;
      models.push(this.toCanonical(task));
    }
    return models;
  }

  availableFormats(task) {
    const urls = task.output?.model_urls ?? {};
    return MESHY_FORMATS.filter((f) => typeof urls[f] === 'string' && urls[f]);
  }

  toCanonical(task) {
    const input = task.input ?? {};
    const kind = MESHY_MODEL_TYPES[task.type];
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    // Retexture calls its prompt text_style_prompt; Text to 3D's refine step, texture_prompt.
    const textureText = input.texture_prompt ?? input.text_style_prompt;
    const texturePrompt = typeof textureText === 'string' ? textureText.trim() : '';
    const lines = [];
    if (prompt) lines.push(`Prompt: ${prompt}`);
    if (texturePrompt) lines.push(`Texture prompt: ${texturePrompt}`);
    lines.push(`Made with Meshy (${kind}${input.ai_model ? `, ${input.ai_model}` : ''}).`);
    return canonicalModel({
      sourceProvider: 'meshy',
      sourceId: task.id,
      name: nameFromPrompt(prompt || texturePrompt) || `${kind} ${String(task.id).slice(0, 8)}`,
      description: lines.join('\n'),
      tags: [],
      // Meshy's API docs don't say whose license generated output carries: the user's plan sets it.
      license: null,
      url: null, // Meshy publishes no page per API task
      sizeBytes: null, // not said until the file is fetched
      formats: Object.fromEntries(this.availableFormats(task).map((f) => [f, { sizeBytes: null }])),
      thumbnail: task.output?.thumbnail_url ?? null,
      createdAt: isoDate(task.created_at),
      extra: { type: task.type, aiModel: input.ai_model ?? null, artStyle: input.art_style ?? null, expiresAt: isoDate(task.expires_at), previewTaskId: input.preview_task_id ?? null },
    });
  }

  async collections() {
    return []; // Meshy's API has no collections
  }

  /**
   * The chosen format (GLB by default), or the next one the task has that the destination takes.
   * Signed links are read fresh from the task first, since a listing may be hours old.
   */
  async download(model, { dir, format = 'glb', accept = ['*'], onProgress = () => {}, signal } = {}) {
    const task = await this.call(`/v2/tasks/${encodeURIComponent(model.sourceId)}`, { signal });
    const has = this.availableFormats(task);
    const takes = (f) => accept.includes('*') || accept.includes(`.${f}`);
    const order = [format, ...MESHY_FORMATS.filter((f) => f !== format)].filter((f) => has.includes(f) && takes(f));
    if (!order.length) throw new ApiError('Meshy', 415, 'UNSUPPORTED_FORMAT', `The destination takes none of the formats this Meshy task has (${has.join(', ') || 'none'}).`);
    const f = order[0];
    const urls = task.output.model_urls;
    const base = safeName(model.name, 'model');
    const main = `${base}.${f}`;
    const files = [];
    const fetchFile = async (url, name, progress) => {
      const path = join(dir, name);
      await downloadToFile(url, path, { service: 'Meshy', signal, onProgress: progress });
      files.push({ path, name, sizeBytes: (await stat(path)).size });
    };
    await fetchFile(urls[f], main, onProgress);
    if (f === 'obj') {
      // An OBJ needs its .mtl and textures beside it. Undocumented: whether the .mtl names the
      // textures as their links do; they are saved under those names.
      if (urls.mtl) await fetchFile(urls.mtl, fileNameFromUrl(urls.mtl, `${base}.mtl`), () => {});
      const maps = task.output.texture_urls?.[0] ?? {};
      for (const url of Object.values(maps)) if (typeof url === 'string' && url) await fetchFile(url, fileNameFromUrl(url, 'texture.png'), () => {});
    }
    let thumbnail = null;
    if (task.output.thumbnail_url) {
      thumbnail = join(dir, 'thumbnail.png');
      await downloadToFile(task.output.thumbnail_url, thumbnail, { service: 'Meshy', signal }).catch(() => (thumbnail = null));
    }
    return { files, main, format: f, thumbnail, note: f !== format ? `This Meshy task has no ${format} the destination takes; sent ${f} instead.` : null };
  }
}
