// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
import { ApiError, fetchWithRetry } from './http.js';

const BASE = 'https://api.sketchfab.com/v3';

/** The archives Sketchfab offers for a model, in the order we prefer them by default. */
export const SKETCHFAB_FORMATS = ['glb', 'source', 'gltf', 'usdz'];

function parseError(response, body) {
  const message =
    body?.detail ||
    (typeof body?.message === 'string' && body.message) ||
    (response.status === 401 ? 'Sketchfab did not accept this API token.' : `Sketchfab answered ${response.status}.`);
  const code = response.status === 401 ? 'UNAUTHORIZED' : response.status === 404 ? 'NOT_FOUND' : response.status === 429 ? 'RATE_LIMITED' : `HTTP_${response.status}`;
  return new ApiError('Sketchfab', response.status, code, message);
}

/** Picks the thumbnail closest to `width` pixels wide. */
export function pickThumbnail(thumbnails, width) {
  const images = thumbnails?.images ?? [];
  if (!images.length) return null;
  const sorted = [...images].sort((a, b) => Math.abs(a.width - width) - Math.abs(b.width - width));
  return sorted[0].url;
}

/** The fields the app and the migration use, from one model of /me/models. */
export function normalizeModel(model) {
  const archives = {};
  for (const [format, archive] of Object.entries(model.archives ?? {})) {
    if (archive && typeof archive.size === 'number') archives[format] = { size: archive.size };
  }
  return {
    uid: model.uid,
    name: model.name?.trim() || 'Untitled model',
    description: model.description ?? '',
    tags: (model.tags ?? []).map((tag) => tag.name ?? tag.slug).filter(Boolean),
    categories: (model.categories ?? []).map((category) => category.name).filter(Boolean),
    license: model.license?.label ?? null,
    viewerUrl: model.viewerUrl ?? `https://sketchfab.com/3d-models/${model.uid}`,
    createdAt: model.createdAt,
    publishedAt: model.publishedAt ?? null,
    isPrivate: Boolean(model.isPrivate),
    faceCount: model.faceCount ?? null,
    vertexCount: model.vertexCount ?? null,
    animationCount: model.animationCount ?? 0,
    thumbnail: pickThumbnail(model.thumbnails, 480),
    thumbnailLarge: pickThumbnail(model.thumbnails, 1920),
    archives,
    available: Object.keys(archives).length > 0,
    // Whether Sketchfab lets anyone download it (its "Download" setting). Not the same as `available`:
    // on Pro plans and up the owner can download their own models either way.
    isDownloadable: model.isDownloadable === true,
    // Listed for sale in the Store: never made downloadable by the Beta option.
    forSale: Number(model.price) > 0 || ['st', 'ed'].includes(model.license?.slug),
  };
}

export class Sketchfab {
  constructor(token, { base = BASE } = {}) {
    if (!token) throw new ApiError('Sketchfab', 401, 'UNAUTHORIZED', 'A Sketchfab API token is required.');
    this.token = token.trim();
    this.base = base;
  }

  async get(pathOrUrl, { signal } = {}) {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : this.base + pathOrUrl;
    const response = await fetchWithRetry(
      'Sketchfab',
      url,
      { headers: { authorization: `Token ${this.token}`, accept: 'application/json' } },
      { parseError, signal },
    );
    return response.json();
  }

  /**
   * A model's 3D settings from Sketchfab's editor (lighting, effects, camera, materials), or null when
   * it has none. This is the endpoint Sketchfab's own viewer reads; it isn't part of the documented
   * API and may change, so callers must treat any failure as "no settings".
   */
  async viewerOptions(uid, { signal, web = 'https://sketchfab.com' } = {}) {
    const response = await fetchWithRetry(
      'Sketchfab',
      `${web}/i/models/${encodeURIComponent(uid)}/options`,
      { headers: { authorization: `Token ${this.token}`, accept: 'application/json' } },
      { parseError, signal, attempts: 2 },
    );
    const options = await response.json();
    return options && typeof options === 'object' && !Array.isArray(options) ? options : null;
  }

  async *paginate(path, { signal } = {}) {
    let url = path;
    while (url) {
      const page = await this.get(url, { signal });
      yield* page.results ?? [];
      // Only follow a next page on the API's own host: the token goes with every request.
      url = page.next && new URL(page.next, this.base).origin === new URL(this.base).origin ? page.next : null;
    }
  }

  async me() {
    const me = await this.get('/me');
    return {
      uid: me.uid,
      username: me.username,
      displayName: me.displayName || me.username,
      account: me.account,
      avatar: pickThumbnail(me.avatar, 64),
      profileUrl: me.profileUrl,
    };
  }

  /** Every model of the token's owner, drafts and private ones included. */
  async listModels({ signal } = {}) {
    const models = [];
    for await (const model of this.paginate('/me/models?count=24', { signal })) models.push(normalizeModel(model));
    return models;
  }

  /**
   * Sends JSON (PATCH /v3/models/{uid} takes it, as Sketchfab's own Python example does:
   * https://sketchfab.com/developers/data-api/v3/python). Resolves with the parsed body, or null.
   */
  async send(method, path, body, { signal } = {}) {
    const response = await fetchWithRetry(
      'Sketchfab',
      this.base + path,
      { method, headers: { authorization: `Token ${this.token}`, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) },
      { parseError, signal },
    );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  /** One model's details (GET /v3/models/{uid}), read with the token so nothing cached is seen. */
  model(uid, { signal } = {}) {
    return this.get(`/models/${encodeURIComponent(uid)}`, { signal });
  }

  /** The plan's limits (GET /v3/me/account), among them viewOnlyLimit: { remaining, renews_at }. */
  account({ signal } = {}) {
    return this.get('/me/account', { signal });
  }

  /** Changes a model's fields (PATCH /v3/models/{uid}, JSON). Only the download window calls it. */
  patchModel(uid, fields, { signal } = {}) {
    return this.send('PATCH', `/models/${encodeURIComponent(uid)}`, fields, { signal });
  }

  /** Signed URLs (valid about 5 minutes) for every archive of a model the owner can download. */
  async downloadLinks(uid, { signal } = {}) {
    let links;
    try {
      links = await this.get(`/models/${uid}/download`, { signal });
    } catch (error) {
      // "400 Bad Request. Model is not downloadable." (the Data API reference)
      if (error.status === 400) error.code = 'NOT_DOWNLOADABLE';
      throw error;
    }
    const result = {};
    for (const [format, value] of Object.entries(links)) {
      if (value && typeof value === 'object' && value.url) result[format] = { url: value.url, size: value.size ?? null };
    }
    return result;
  }

  /** The owner's collections, each with the uids of the models in it. */
  async collectionsWithModels({ signal } = {}) {
    const collections = [];
    for await (const collection of this.paginate('/me/collections?count=24', { signal })) {
      const uids = [];
      for await (const model of this.paginate(`/collections/${collection.uid}/models?count=24`, { signal })) uids.push(model.uid);
      collections.push({ uid: collection.uid, name: collection.name, description: collection.description ?? '', modelUids: uids });
    }
    return collections;
  }
}
