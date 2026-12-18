// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// CGTrader (cgtrader.com) as a provider: a destination only. Each model becomes a new DRAFT on the
// account (POST /v1/models), with its file and thumbnail attached. It is never published.
//
// From the CGTrader API docs (https://api.cgtrader.com/docs/index.html, read December 2026; the pages
// date from about 2013–2016 with later additions, and contradict each other in places):
//   - Base https://api.cgtrader.com/. The authentication page speaks of "API keys" without naming a
//     header; the overview signs in with an OAuth2 app (https://www.cgtrader.com/oauth/applications/new,
//     authorization-code grant) and calls the API with the access token through Ruby's oauth2 gem,
//     which sends it as `Authorization: Bearer <token>`. That is what this adapter sends.
//   - GET /v1/users/me → { username, email }.
//   - GET /v1/categories → { categories: [{ id, slug, title, parent_category_id, type }] }; a
//     subcategory is a category whose parent_category_id is the category's id.
//   - POST /v1/models (JSON) makes a draft: title, description, tags (at least 5), category (slug),
//     subcategory (slug), license (royalty_free | editorial | custom; the PUT page says general for
//     the first), custom_license (when custom), price (default 0.00). Answers { success, id }.
//   - POST /v1/models/:id/files (multipart, field `file`) and POST /v1/models/:id/images (field `image`).
//   - PUT /v1/models/:id { status: 'published' } publishes. This adapter never sends it.
//   - GET /v1/models has no author filter: the account's own models can't be listed, so CGTrader
//     can't be a source, and a lost upload answer can't be looked up (no findUploaded).
//   - Errors: HTTP 400/404/403 and API codes 32 (could not authenticate), 34 (not found), 64
//     (account suspended). The error body's shape isn't documented; several are read.
// Not documented: upload size limits, rate limits, tag length or count limits.

import { extname } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { postMultipart, statusCode } from './transport.js';
import { licenseText } from './licenses.js';
import { MODEL_EXTENSIONS, descriptionWithFooter, row, singleFile, summarize } from './metadata.js';

const BASE = 'https://api.cgtrader.com';

export const CGTRADER_LICENSES = ['royalty_free', 'editorial', 'custom'];
export const CGTRADER_MIN_TAGS = 5;

export const CGTRADER_CAPABILITIES = {
  source: false,
  destination: true,
  formats: { in: MODEL_EXTENSIONS, out: [] }, // a model in several files goes as one zip
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: false, versions: false, visibility: false, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: null, // not published
  auth: 'token',
};

const DESCRIPTION_LIMIT = 5000; // not documented; kept modest
const FALLBACK_TAGS = ['3d', 'model', '3d-model', 'asset', 'mesh'];
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'of', 'a', 'an', 'in', 'on', 'to', 'by', 'v1', 'v2', 'final', 'copy', 'new']);
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

function errorText(body) {
  if (!body || typeof body !== 'object') return '';
  const first = Array.isArray(body.errors) ? body.errors[0] : null;
  if (first && typeof first === 'object') return String(first.message ?? '');
  if (typeof first === 'string') return first;
  if (body.errors && typeof body.errors === 'object') return Object.entries(body.errors).map(([k, v]) => `${k}: ${[].concat(v).join(' ')}`).join('; ');
  for (const key of ['error_description', 'message', 'error', 'raw']) if (typeof body[key] === 'string' && body[key]) return body[key];
  return '';
}

function apiCode(body) {
  const first = Array.isArray(body?.errors) ? body.errors[0] : null;
  const code = Number(first?.code ?? body?.code);
  return Number.isFinite(code) ? code : null;
}

function parseError(response, body) {
  const text = errorText(body);
  const code = apiCode(body);
  if (response.status === 401 || code === 32) return new ApiError('CGTrader', response.status, 'UNAUTHORIZED', 'CGTrader did not accept this access token. It may be mistyped or expired; get a new one from your OAuth application.', { details: body });
  if (code === 64) return new ApiError('CGTrader', response.status, 'ACCOUNT_SUSPENDED', 'CGTrader says this account is suspended.', { details: body });
  if (response.status === 403) return new ApiError('CGTrader', 403, 'FORBIDDEN', `CGTrader refused: ${text || 'this token may not do that.'}`, { details: body });
  return new ApiError('CGTrader', response.status, code === 34 ? 'NOT_FOUND' : statusCode(response.status), text || `CGTrader answered ${response.status}.`, { details: body });
}

const parseBody = (text) => {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: String(text).slice(0, 300) };
  }
};

const tagKey = (t) => t.toLowerCase();

export class CGTraderProvider {
  /**
   * config: { token, category, subcategory, license?, price?, base? }
   *   category, subcategory: CGTrader slugs, checked against GET /v1/categories at connect()
   *   license: royalty_free (default) | editorial | custom
   *   price: the download price, default 0 (free)
   */
  constructor(config = {}) {
    this.id = 'cgtrader';
    this.name = 'CGTrader';
    this.capabilities = { ...CGTRADER_CAPABILITIES };
    this.base = (config.base ?? BASE).replace(/\/+$/, '');
    this.token = String(config.token ?? '').trim();
    this.category = String(config.category ?? '').trim().toLowerCase();
    this.subcategory = String(config.subcategory ?? '').trim().toLowerCase();
    this.license = String(config.license ?? 'royalty_free').trim().toLowerCase() || 'royalty_free';
    this.price = config.price === undefined || config.price === null || config.price === '' ? 0 : Number(config.price);
    this.scope = '';
    this.account = null;
    this.categoryInfo = null;
    this.subcategoryInfo = null;
  }

  headers(extra = {}) {
    return { authorization: `Bearer ${this.token}`, accept: 'application/json', ...extra };
  }

  async call(method, path, { json, signal, attempts } = {}) {
    const response = await fetchWithRetry(
      'CGTrader',
      this.base + path,
      { method, headers: this.headers(json ? { 'content-type': 'application/json' } : {}), body: json ? JSON.stringify(json) : undefined },
      { parseError, signal, ...(attempts ? { attempts } : {}) },
    );
    return parseBody(await response.text());
  }

  /** The options, checked before anything is sent. */
  checkOptions() {
    if (!CGTRADER_LICENSES.includes(this.license)) throw new ApiError('CGTrader', 400, 'BAD_LICENSE', `The CGTrader license is one of ${CGTRADER_LICENSES.join(', ')}, not "${this.license}".`);
    if (!Number.isFinite(this.price) || this.price < 0) throw new ApiError('CGTrader', 400, 'BAD_PRICE', 'The price is a number of dollars, 0 or more (0 makes the models free).');
  }

  async connect() {
    this.checkOptions();
    if (!this.token) throw new ApiError('CGTrader', 401, 'UNAUTHORIZED', 'Give a CGTrader access token.');
    const me = await this.call('GET', '/v1/users/me');
    if (!me?.username) throw new ApiError('CGTrader', 502, 'BAD_RESPONSE', 'CGTrader did not say whose token this is.');
    const { categories = [] } = await this.call('GET', '/v1/categories');
    const top = categories.filter((c) => c.parent_category_id === null || c.parent_category_id === undefined);
    const slugs = (list) => list.map((c) => c.slug).filter(Boolean).sort().join(', ');
    if (!this.category) throw new ApiError('CGTrader', 400, 'NO_CATEGORY', `Choose a CGTrader category for the models. One of: ${slugs(top)}.`);
    const category = top.find((c) => String(c.slug).toLowerCase() === this.category);
    if (!category) throw new ApiError('CGTrader', 400, 'UNKNOWN_CATEGORY', `CGTrader has no category "${this.category}". One of: ${slugs(top)}.`);
    const children = categories.filter((c) => c.parent_category_id === category.id);
    if (!this.subcategory) throw new ApiError('CGTrader', 400, 'NO_SUBCATEGORY', `Choose a subcategory of ${category.title ?? category.slug}. One of: ${slugs(children)}.`);
    const subcategory = children.find((c) => String(c.slug).toLowerCase() === this.subcategory);
    if (!subcategory) throw new ApiError('CGTrader', 400, 'UNKNOWN_SUBCATEGORY', `${category.title ?? category.slug} has no subcategory "${this.subcategory}". One of: ${slugs(children)}.`);
    this.categoryInfo = category;
    this.subcategoryInfo = subcategory;
    this.account = { id: me.username, name: me.username, username: me.username, category: category.slug, subcategory: subcategory.slug };
    this.scope = me.username;
    return this.account;
  }

  // ---- destination ---------------------------------------------------------------------------

  /** At least five tags: the model's own, then its categories, words of its name, the CGTrader category, then generic ones. */
  tagsFor(model, { includeTags = true } = {}) {
    const own = [];
    const seen = new Set();
    const add = (list, t) => {
      const tag = String(t ?? '').replace(/\s+/g, ' ').trim();
      if (!tag || seen.has(tagKey(tag))) return;
      seen.add(tagKey(tag));
      list.push(tag);
    };
    if (includeTags) for (const t of model.tags) add(own, t);
    const tags = [...own];
    const added = [];
    const pad = (t) => {
      if (tags.length >= CGTRADER_MIN_TAGS) return;
      const before = tags.length;
      add(tags, t);
      if (tags.length > before) added.push(tags.at(-1));
    };
    for (const c of model.categories) pad(c.toLowerCase());
    for (const word of String(model.name).toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (word.length >= 3 && !STOPWORDS.has(word) && !/^\d+$/.test(word)) pad(word);
    for (const c of [this.subcategoryInfo?.title ?? this.subcategory, this.categoryInfo?.title ?? this.category]) if (c) pad(String(c).toLowerCase());
    for (const t of FALLBACK_TAGS) pad(t);
    return { tags, added };
  }

  /** What each field becomes on CGTrader, and the JSON body of POST /v1/models. */
  mapFields(model, { includeTags = true } = {}) {
    const warnings = [];
    const { tags, added } = this.tagsFor(model, { includeTags });
    if (added.length) {
      warnings.push({ code: 'TAGS_PADDED', text: `CGTrader needs at least ${CGTRADER_MIN_TAGS} tags; added ${added.map((t) => `"${t}"`).join(', ')} from the model’s categories and name${added.some((t) => FALLBACK_TAGS.includes(t)) ? ' and generic words' : ''}.` });
    }
    let customLicense = null;
    if (this.license === 'custom') {
      customLicense = model.license ? `${licenseText(model.license)}${model.license.url ? ` (${model.license.url})` : ''}` : null;
      if (!customLicense) warnings.push({ code: 'NO_CUSTOM_LICENSE', text: 'A custom CGTrader license needs its text, and this model names no license. Choose royalty_free or editorial, or give it a license first.' });
    } else if (model.license) {
      warnings.push({ code: 'LICENSE_REPLACED', text: `It goes up under CGTrader’s ${this.license.replace('_', '-')} license; its own license (${licenseText(model.license)}) is named in the description.` });
    }
    const description = descriptionWithFooter(model, { limit: DESCRIPTION_LIMIT, include: { tags: false } });
    const payload = {
      title: model.name,
      description,
      tags,
      category: this.categoryInfo?.slug ?? this.category,
      subcategory: this.subcategoryInfo?.slug ?? this.subcategory,
      license: this.license,
      ...(customLicense ? { custom_license: customLicense } : {}),
      price: this.price,
    };
    const fields = [
      row('name', model.name, 'title', 'kept'),
      row('description', summarize(model.description), 'description', 'kept', 'With a line on where it came from.'),
      row('tags', summarize(includeTags ? model.tags : []), 'tags', added.length ? 'changed' : 'kept', added.length ? `Padded to ${CGTRADER_MIN_TAGS}: ${added.join(', ')}.` : null),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept', `Every model goes in ${payload.category} › ${payload.subcategory}.`),
      row('license', summarize(model.license), this.license === 'custom' ? 'custom_license' : 'description', !model.license ? 'kept' : this.license === 'custom' ? 'kept' : 'moved', `CGTrader license: ${this.license}.`),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), null, model.collections.length ? 'dropped' : 'kept', 'The API has no collections.'),
      row('thumbnail', model.thumbnail ? 'image' : null, 'image', 'kept', 'Uploaded as the first image when the source has one.'),
      row('visibility', model.visibility, 'draft', 'changed', 'Always a draft. Check it and publish it on CGTrader yourself.'),
      row('price', null, 'price', 'changed', this.price > 0 ? `$${this.price.toFixed(2)}` : 'Free (0.00).'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    return { payload, fields, warnings };
  }

  async upload(pkg, model, { onProgress = () => {}, signal, workDir, includeTags } = {}) {
    if (!this.account) await this.connect();
    const file = await singleFile(pkg, this.capabilities.formats.in, workDir);
    const { payload, warnings } = this.mapFields(model, { includeTags });
    const blocking = warnings.find((w) => w.code === 'NO_CUSTOM_LICENSE');
    if (blocking) throw new ApiError('CGTrader', 400, blocking.code, blocking.text);

    // One attempt only: POST /v1/models takes no idempotency key, so a resent request could make a second draft.
    const created = await this.call('POST', '/v1/models', { json: payload, signal, attempts: 1 });
    const id = created?.id ?? created?.model?.id;
    if (!id) throw new ApiError('CGTrader', 502, 'NO_ID', `CGTrader accepted the model but named no draft: ${JSON.stringify(created).slice(0, 120)}`);

    let sent = 0;
    const fileResponse = await postMultipart(
      `${this.base}/v1/models/${encodeURIComponent(id)}/files`,
      { file: { field: 'file', path: file.path, name: file.fileName }, headers: this.headers() },
      { onBytes: (n) => onProgress((sent += n), file.sizeBytes), signal },
    );
    if (fileResponse.status < 200 || fileResponse.status >= 300) {
      const error = parseError({ status: fileResponse.status }, parseBody(fileResponse.text));
      error.message = `CGTrader made draft ${id} but did not take its file: ${error.message} Delete that draft on CGTrader before trying again.`;
      error.details = { ...(typeof error.details === 'object' ? error.details : {}), draftId: id };
      throw error;
    }

    let imageNote = null;
    if (pkg.thumbnail) {
      const ext = extname(pkg.thumbnail).toLowerCase();
      const imageResponse = await postMultipart(
        `${this.base}/v1/models/${encodeURIComponent(id)}/images`,
        { file: { field: 'image', path: pkg.thumbnail, name: `thumbnail${ext || '.jpg'}`, contentType: IMAGE_TYPES[ext] ?? 'image/jpeg' }, headers: this.headers() },
        { signal },
      ).catch((error) => ({ status: 0, text: error.message }));
      if (imageResponse.status < 200 || imageResponse.status >= 300) imageNote = 'CGTrader did not take the thumbnail; add images to the draft on CGTrader.';
    }

    let url = null;
    try {
      const data = await this.call('GET', `/v1/models/${encodeURIComponent(id)}`, { signal, attempts: 1 });
      url = data?.url ?? data?.model?.url ?? null;
    } catch {
      // the draft is there either way
    }
    return { id: String(id), url, pending: false, sizeBytes: file.sizeBytes, fileName: file.fileName, ...(imageNote ? { note: imageNote } : {}) };
  }

  async exists(id) {
    try {
      await this.call('GET', `/v1/models/${encodeURIComponent(id)}`);
      return true;
    } catch (error) {
      if (error.status === 404 || error.code === 'NOT_FOUND') return false;
      throw error;
    }
  }

  async removeModel(id) {
    try {
      await this.call('DELETE', `/v1/models/${encodeURIComponent(id)}`);
    } catch (error) {
      if (!(error.status === 404 || error.code === 'NOT_FOUND')) throw error;
    }
  }
}
