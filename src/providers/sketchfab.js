// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Sketchfab as a provider: a source (the token owner's own models, never purchases, and their
// collections) and a destination (POST /v3/models, then following status.processing).
// Wraps the client in ../sketchfab.js.
//
// Upload fields from the Data API v3 reference (https://docs.sketchfab.com/data-api/v3/swagger.json)
// and the developer guidelines (https://sketchfab.com/developers/guidelines): name ≤ 48 characters,
// description ≤ 1024, ≤ 42 tags of ≤ 48 characters, a constant lower-case `source`, drafts unless the
// person chooses to publish, and private models only on Pro plans and up.

import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { Sketchfab, SKETCHFAB_FORMATS, normalizeModel } from '../sketchfab.js';
import { ApiError, fetchWithRetry, sleep } from '../http.js';
import { fileNameFromUrl, formatBytes } from '../util.js';
import { downloadToFile, postMultipart, statusCode } from './transport.js';
import { sketchfabLicense } from './licenses.js';
import { APP_SOURCE, LEGACY_APP_SOURCE, canonicalModel, descriptionWithFooter, row, sketchfabCategory, sketchfabTags, singleFile, summarize } from './metadata.js';

const BASE = 'https://api.sketchfab.com/v3';
const MiB = 1024 ** 2;

/**
 * Per-file upload limits by `account` of GET /v3/me. Basic, Pro and Premium are from Sketchfab's
 * plans page; Plus, Business and Enterprise are assumptions (not confirmed against a live account).
 */
export const SKETCHFAB_PLAN_LIMITS = {
  basic: { name: 'Basic', maxUploadBytes: 100 * MiB, private: false },
  plus: { name: 'Plus', maxUploadBytes: 200 * MiB, private: false },
  pro: { name: 'Pro', maxUploadBytes: 200 * MiB, private: true },
  prem: { name: 'Premium', maxUploadBytes: 500 * MiB, private: true },
  premium: { name: 'Premium', maxUploadBytes: 500 * MiB, private: true },
  biz: { name: 'Business', maxUploadBytes: 500 * MiB, private: true },
  ent: { name: 'Enterprise', maxUploadBytes: 500 * MiB, private: true },
};

/** What Sketchfab reads (https://help.sketchfab.com, "Supported 3D file formats"), the common ones. */
export const SKETCHFAB_UPLOAD_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.ply', '.usdz', '.blend', '.3mf', '.dae', '.3ds', '.abc', '.x3d', '.wrl', '.step', '.stp', '.iges', '.igs', '.zip', '.rar', '.7z'];

export const SKETCHFAB_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: SKETCHFAB_UPLOAD_EXTENSIONS, out: SKETCHFAB_FORMATS },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: true, thumbnail: false, noAI: true },
  idempotent: false, // POST /v3/models takes no idempotency key
  maxFileBytes: null, // from the account's plan, after connect()
  auth: 'token',
};

export const NAME_LIMIT = 48;
export const DESCRIPTION_LIMIT = 1024;

function parseError(response, body) {
  const message =
    body?.detail ||
    (typeof body?.message === 'string' && body.message) ||
    (body && typeof body === 'object' && !body.raw ? Object.entries(body).map(([field, value]) => `${field}: ${[].concat(value).join(' ')}`).join('; ') : '') ||
    (response.status === 401 ? 'Sketchfab did not accept this API token.' : `Sketchfab answered ${response.status}.`);
  return new ApiError('Sketchfab', response.status, statusCode(response.status), message, { details: body });
}

export class SketchfabProvider {
  /**
   * config: { token, base?, publish?, private?, pollMs?, client? }
   *   publish: publish each model once processed (default false: drafts; never publish unasked)
   *   private: make each model private (Pro plans and up)
   */
  constructor(config = {}) {
    this.id = 'sketchfab';
    this.name = 'Sketchfab';
    this.capabilities = { ...SKETCHFAB_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.client = config.client ?? new Sketchfab(config.token, { base: this.base });
    this.publish = config.publish === true;
    this.private = config.private === true;
    this.pollMs = config.pollMs ?? 10_000;
    this.scope = '';
    this.account = null;
    this.ownUids = new Set();
  }

  async call(method, path, { form, signal } = {}) {
    const response = await fetchWithRetry(
      'Sketchfab',
      this.base + path,
      {
        method,
        headers: { authorization: `Token ${this.client.token}`, accept: 'application/json', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: form ? new URLSearchParams(form).toString() : undefined,
      },
      { parseError, signal },
    );
    const text = await response.text();
    return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
  }

  async connect() {
    const me = await this.client.get('/me');
    const plan = SKETCHFAB_PLAN_LIMITS[me.account] ?? null;
    this.account = { id: me.uid, name: me.displayName || me.username, username: me.username, plan: me.account ?? null, planName: plan?.name ?? me.account ?? null, profileUrl: me.profileUrl ?? null };
    this.plan = plan;
    this.capabilities.maxFileBytes = plan?.maxUploadBytes ?? null;
    this.scope = me.username ?? me.uid;
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  /** The signed-in user's own models (drafts and private ones included). Never purchases or likes. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const models = [];
    for await (const raw of this.client.paginate('/me/models?count=24', { signal })) {
      const ownerId = raw.user?.uid ?? this.account.id;
      if (ownerId !== this.account.id) continue; // ownership guard: only the token owner's models
      const model = normalizeModel(raw);
      const user = raw.user ?? {};
      const sizes = Object.values(model.archives).map((a) => a.size).filter(Number.isFinite);
      models.push(
        canonicalModel({
          sourceProvider: 'sketchfab',
          sourceId: model.uid,
          name: model.name,
          description: model.description,
          tags: model.tags,
          categories: model.categories,
          license: raw.license?.slug ?? model.license,
          url: model.viewerUrl,
          sizeBytes: model.archives.glb?.size ?? (sizes.length ? Math.max(...sizes) : null),
          formats: Object.fromEntries(Object.entries(model.archives).map(([format, a]) => [format, { sizeBytes: a.size }])),
          thumbnail: model.thumbnailLarge ?? model.thumbnail,
          createdAt: model.createdAt ?? null,
          attribution: user.displayName || user.username ? `${user.displayName || user.username}${user.profileUrl ? ` (${user.profileUrl})` : ''}` : this.account.name,
          visibility: model.isPrivate ? 'private' : model.publishedAt ? 'public' : 'draft',
          ownerId,
          extra: { faceCount: model.faceCount, vertexCount: model.vertexCount, animationCount: model.animationCount, available: model.available, forSale: model.forSale, thumbnailSmall: model.thumbnail },
        }),
      );
      this.ownUids.add(model.uid);
    }
    return models;
  }

  /** The owner's collections, holding only the owner's own models. */
  async collections({ signal } = {}) {
    if (!this.ownUids.size) await this.listModels({ signal });
    const collections = await this.client.collectionsWithModels({ signal });
    return collections.map((c) => ({ id: c.uid, name: c.name, description: c.description, modelIds: c.modelUids.filter((uid) => this.ownUids.has(uid)) }));
  }

  /**
   * Downloads one archive: `format` if Sketchfab has it and the destination takes it, else the next
   * one that works. The signed links last about five minutes: a failed attempt asks for new ones.
   */
  async download(model, { dir, format = 'glb', accept = ['*'], onProgress = () => {}, signal } = {}) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const links = await this.client.downloadLinks(model.sourceId, { signal });
      const order = [format, ...SKETCHFAB_FORMATS.filter((f) => f !== format)];
      let choice = null;
      for (const f of order) {
        const link = links[f];
        if (!link?.url) continue;
        const fileName = fileNameFromUrl(link.url, `model.${f === 'source' || f === 'gltf' ? 'zip' : f}`);
        if (accept.includes('*') || accept.some((ext) => fileName.toLowerCase().endsWith(ext))) {
          choice = { format: f, link, fileName };
          break;
        }
      }
      if (!choice) throw new ApiError('Sketchfab', 404, 'NO_ARCHIVE', 'Sketchfab has no downloadable file the destination takes for this model.');
      const path = join(dir, choice.fileName);
      try {
        await downloadToFile(choice.link.url, path, { service: 'Sketchfab', signal, expectedBytes: choice.link.size ?? null, onProgress: (done, total) => onProgress(done, total || choice.link.size || 0) });
      } catch (error) {
        lastError = error;
        if (signal?.aborted || !(error.status === 403 || error.code === 'NETWORK_ERROR' || error.code === 'DOWNLOAD_INCOMPLETE')) throw error;
        continue;
      }
      const { size } = await stat(path);
      let thumbnail = null;
      if (model.thumbnail) {
        thumbnail = join(dir, 'thumbnail.jpg');
        await downloadToFile(model.thumbnail, thumbnail, { service: 'Sketchfab', signal }).catch(() => (thumbnail = null));
      }
      return {
        files: [{ path, name: choice.fileName, sizeBytes: size }],
        main: choice.fileName,
        format: choice.format,
        thumbnail,
        note: choice.format !== format ? `No ${format} on Sketchfab the destination takes; sent ${choice.format} instead.` : null,
      };
    }
    throw lastError;
  }

  // ---- destination ---------------------------------------------------------------------------

  /** What each field becomes on Sketchfab, and the form fields that say so. */
  mapFields(model, { publish = this.publish, private: wantPrivate = this.private } = {}) {
    const warnings = [];
    const name = model.name.length > NAME_LIMIT ? `${model.name.slice(0, NAME_LIMIT - 1).trimEnd()}…` : model.name;
    const { tags, changed, dropped } = sketchfabTags(model.tags, { noAI: model.noAI });
    const categorySlugs = [];
    const otherCategories = [];
    for (const category of model.categories) {
      const slug = sketchfabCategory(category);
      if (slug && categorySlugs.length < 2 && !categorySlugs.includes(slug)) categorySlugs.push(slug);
      else otherCategories.push(category);
    }
    const licenseSlug = sketchfabLicense(model.license);
    const extraFacts = [];
    if (name !== model.name) extraFacts.push(`Full name: ${model.name}`);
    if (dropped.length) extraFacts.push(`More tags: ${dropped.join(', ')}`);
    const description = descriptionWithFooter(
      { ...model, categories: otherCategories, license: licenseSlug ? null : model.license },
      { limit: DESCRIPTION_LIMIT, include: { tags: false, noAI: false, extraFacts } },
    );
    const plan = this.plan;
    let isPrivate = wantPrivate;
    if (wantPrivate && plan && !plan.private) {
      isPrivate = false;
      warnings.push({ code: 'PRIVATE_NEEDS_PRO', text: `Private models need Sketchfab Pro or higher; on ${plan.name} it goes up as a draft that only you see until you publish it.` });
    }
    const limit = this.capabilities.maxFileBytes;
    if (limit && model.sizeBytes > limit) warnings.push({ code: 'UPLOAD_TOO_LARGE', text: `${formatBytes(model.sizeBytes)} is over Sketchfab ${plan?.name ?? ''}’s ${formatBytes(limit)} per upload.` });

    const fields = [
      row('name', model.name, 'name', name === model.name ? 'kept' : 'changed', name === model.name ? null : `Cut to ${NAME_LIMIT} characters; the full name goes in the description.`),
      row('description', summarize(model.description), 'description', 'kept', `At most ${DESCRIPTION_LIMIT} characters, with a line on where it came from.`),
      row('tags', summarize(model.tags), 'tags', changed.length || dropped.length ? 'changed' : 'kept', [changed.length && `${changed.length} made into slugs`, dropped.length && `${dropped.length} past the 42-tag limit go in the description`].filter(Boolean).join('; ') || null),
      row('categories', summarize(model.categories), otherCategories.length ? 'categories + description' : 'categories', otherCategories.length ? 'moved' : 'kept', otherCategories.length ? 'Those that aren’t Sketchfab categories (or past 2) go in the description.' : null),
      row('license', summarize(model.license), licenseSlug ? 'license' : 'description', !model.license ? 'kept' : licenseSlug ? 'kept' : 'moved', licenseSlug || !model.license ? null : 'Sketchfab has no such license; it is named in the description.'),
      row('noAI', model.noAI || null, 'tags', model.noAI ? 'moved' : 'kept', model.noAI ? 'As the "noai" tag.' : null),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved'),
      row('collections', summarize(model.collections), 'collections', 'kept', 'Collections of the same name on your account.'),
      row('thumbnail', model.thumbnail ? 'image' : null, null, model.thumbnail ? 'dropped' : 'kept', 'Sketchfab renders its own.'),
      row('visibility', model.visibility, isPrivate ? 'private draft' : publish ? 'published' : 'draft', 'changed', publish ? 'Published once processed.' : 'A draft: publish it on Sketchfab when you’re ready.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    const form = [
      ['name', name],
      ['description', description],
      ...tags.map((t) => ['tags', t]),
      ...categorySlugs.map((c) => ['categories', c]),
      ...(licenseSlug ? [['license', licenseSlug]] : []),
      ['isPublished', String(publish)],
      ...(isPrivate ? [['private', 'true']] : []),
      ['isInspectable', 'true'],
      ['source', APP_SOURCE],
    ];
    return { payload: { form, name, description, tags, categories: categorySlugs, license: licenseSlug, isPublished: publish, private: isPrivate }, fields, warnings };
  }

  async upload(pkg, model, options = {}) {
    const { onProgress = () => {}, signal, workDir } = options;
    const file = await singleFile(pkg, this.capabilities.formats.in, workDir);
    const limit = this.capabilities.maxFileBytes;
    if (limit && file.sizeBytes > limit) {
      throw new ApiError('Sketchfab', 413, 'UPLOAD_TOO_LARGE', `This file is ${formatBytes(file.sizeBytes)}; Sketchfab ${this.plan?.name ?? ''} takes uploads up to ${formatBytes(limit)}.`);
    }
    const { payload } = this.mapFields(model, options); // the same mapping the dry run showed
    let sent = 0;
    // No retry here: Sketchfab has no idempotency key, so a resent upload could make a second model.
    const response = await postMultipart(
      `${this.base}/models`,
      { fields: payload.form, file: { field: 'modelFile', path: file.path, name: file.fileName }, headers: { authorization: `Token ${this.client.token}`, accept: 'application/json' } },
      { onBytes: (n) => onProgress((sent += n), file.sizeBytes), signal },
    );
    let body = {};
    try {
      body = response.text ? JSON.parse(response.text) : {};
    } catch {
      body = { raw: response.text.slice(0, 300) };
    }
    if (response.status < 200 || response.status >= 300) {
      const error = parseError({ status: response.status }, body);
      const retryAfter = Number(response.headers['retry-after']);
      if (Number.isFinite(retryAfter)) error.retryAfter = retryAfter;
      throw error;
    }
    const uid = body.uid ?? String(response.headers.location ?? '').split('/').filter(Boolean).pop();
    if (!uid) throw new ApiError('Sketchfab', 502, 'NO_UID', 'Sketchfab accepted the upload but named no model.');
    return { id: uid, url: `https://sketchfab.com/3d-models/${uid}`, pending: true, sizeBytes: file.sizeBytes, fileName: file.fileName };
  }

  /** Follows GET /v3/models/{uid} until status.processing is SUCCEEDED or FAILED. */
  async waitReady(result, { onTick = () => {}, signal, timeoutMs = 60 * 60 * 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { data } = await this.call('GET', `/models/${result.id}`, { signal });
      const processing = String(data?.status?.processing ?? '').toUpperCase();
      onTick({ processing: processing.toLowerCase() });
      if (processing === 'SUCCEEDED') return { id: result.id, url: data.viewerUrl ?? result.url };
      if (processing === 'FAILED') {
        throw new ApiError('Sketchfab', 422, 'PROCESSING_FAILED', data?.status?.error || data?.status?.message || 'Sketchfab could not process this file.');
      }
      if (Date.now() > deadline) throw new ApiError('Sketchfab', 0, 'PROCESSING_TIMEOUT', 'Sketchfab is still processing this model. It may finish on its own; check it on Sketchfab.');
      await sleep(this.pollMs, signal);
    }
  }

  async exists(uid) {
    try {
      await this.call('GET', `/models/${uid}`);
      return true;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async removeModel(uid) {
    try {
      await this.call('DELETE', `/models/${uid}`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  /**
   * After an upload whose answer was lost: the model it may have made, from the newest of the
   * owner's models with the same name and our source, created since `since`. Null when none.
   */
  async findUploaded(model, { since } = {}) {
    const { name } = this.mapFields(model).payload;
    const { data } = await this.call('GET', '/me/models?count=24&sort_by=-createdAt');
    const after = since ? Date.parse(since) - 60_000 : 0;
    const match = (data?.results ?? []).find((m) => m.name === name && (!m.source || m.source === APP_SOURCE || m.source === LEGACY_APP_SOURCE) && (!after || Date.parse(m.createdAt) >= after));
    return match ? { id: match.uid, url: match.viewerUrl ?? `https://sketchfab.com/3d-models/${match.uid}`, pending: true } : null;
  }

  /** Collections of the same names on the account, holding the uploaded models. */
  async ensureCollections(collections) {
    const existing = new Map();
    for await (const c of this.client.paginate('/me/collections?count=24')) existing.set(c.name, c.uid);
    const made = [];
    for (const collection of collections) {
      if (!collection.destIds.length) continue;
      const models = collection.destIds.map((uid) => ['models', uid]);
      let uid = existing.get(collection.name.slice(0, 64)); // made under that name (cut to 64) on an earlier run
      if (uid) {
        await this.call('POST', `/collections/${uid}/models`, { form: models });
      } else {
        const { data, headers } = await this.call('POST', '/collections', { form: [['name', collection.name.slice(0, 64)], ...(collection.description ? [['description', collection.description]] : []), ...models] });
        uid = data?.uid ?? String(headers.get('location') ?? '').split('/').filter(Boolean).pop();
      }
      made.push({ name: collection.name, id: uid, models: collection.destIds.length });
    }
    return { made };
  }
}
