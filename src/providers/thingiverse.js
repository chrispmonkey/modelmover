// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Thingiverse (thingiverse.com) as a provider: a source (the signed-in user's own things, unpublished
// ones included, with every file of each) and a destination (a new, unpublished thing per model).
//
// From Thingiverse's OpenAPI description (https://www.thingiverse.com/developers/swagger, the YAML under
// /swagger/docs/, read December 2026 through the Internet Archive because the live page sits behind a
// bot check):
//   - Every call takes `Authorization: Bearer <token>`. Only a user access token acts as the user; the
//     "App Token" of an app is not one (it can't see unpublished things or make any).
//   - GET /users/{username}/things?page=&per_page= lists a user's things; "if an authenticated user is
//     requesting their own list of things, unpublished things will also appear".
//   - GET /things/{id} (description, instructions, license as a display name, tags), GET
//     /things/{id}/categories, GET /things/{id}/files (name, size, download_url, direct_url).
//   - GET /files/{id}/download redirects to the file (and counts a download); direct_url is the CDN
//     copy, null for files outside the "printable" list.
//   - POST /things/ { name, license, category, description, tags } makes a thing. license is one of
//     cc, cc-sa, cc-nd, cc-nc-sa, cc-nc-nd, pd0, gpl, lgpl, bsd; category is a full category name.
//     A new thing is unpublished until POST /things/{id}/publish.
//   - DELETE /things/{id} deletes one.
// Not in that description, taken from Thingiverse's own client and long-standing behaviour:
//   - GET /users/me is the signed-in user (the YAML only lists /users/{username}).
//   - The file upload: POST /things/{id}/files { filename } answers { action, fields } (a presigned S3
//     form, schema "pending_upload_form_data"); the file is POSTed to `action` with the fields first;
//     then POSTing the same fields, form-encoded, to fields.success_action_redirect (the API's
//     /files/{id}/finalize) attaches it to the thing. An image file uploaded this way becomes an image
//     of the thing. The newer /files/0/uploadFile + /files/0/FinalizeFiles pair is marked deprecated
//     in the same YAML, so the S3 form is used.
//   - No published rate limits or file size limit; pages of /users/{u}/things come newest first.

import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { safeName } from '../util.js';
import { downloadToFile, postMultipart, statusCode, withRetries } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, descriptionWithFooter, parseFooter, row, summarize } from './metadata.js';
import { resolveLicense } from './licenses.js';

const BASE = 'https://api.thingiverse.com';
const SITE = 'https://www.thingiverse.com';

export const THINGIVERSE_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['original'] }, // a thing holds any files; each is uploaded as it is
  metadata: { name: true, description: true, tags: true, license: true, categories: false, collections: false, versions: false, visibility: true, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: null, // not published
  auth: 'token',
};

/** Thingiverse's license codes (POST /things/), by canonical license id. */
const LICENSE_CODES = {
  'CC-BY-4.0': 'cc',
  'CC-BY-SA-4.0': 'cc-sa',
  'CC-BY-ND-4.0': 'cc-nd',
  'CC-BY-NC-SA-4.0': 'cc-nc-sa',
  'CC-BY-NC-ND-4.0': 'cc-nc-nd',
  'CC0-1.0': 'pd0',
};
const OTHER_CODES = { gpl: /^(gnu[\s-]*)?(gpl|general public license)/i, lgpl: /^(gnu[\s-]*)?(lgpl|lesser general public)/i, bsd: /^bsd/i };
/** The most restrictive license Thingiverse offers: what a model gets when its own has no match. */
const FALLBACK_CODE = 'cc-nc-nd';
const CODE_LABELS = { cc: 'CC Attribution', 'cc-sa': 'CC Attribution-ShareAlike', 'cc-nd': 'CC Attribution-NoDerivs', 'cc-nc-sa': 'CC Attribution-NonCommercial-ShareAlike', 'cc-nc-nd': 'CC Attribution-NonCommercial-NoDerivs', pd0: 'CC0 Public Domain', gpl: 'GNU GPL', lgpl: 'GNU LGPL', bsd: 'BSD License' };

/**
 * A thing's license, as Thingiverse names it ("Creative Commons - Attribution - Non-Commercial"),
 * as a canonical license. Thingiverse names no Creative Commons version; the current one is assumed.
 */
export function thingiverseLicense(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const low = t.toLowerCase();
  if (low.startsWith('creative commons')) {
    if (/public domain|cc0|zero/.test(low)) return resolveLicense('CC0-1.0');
    let id = 'CC-BY';
    if (/non-?commercial/.test(low)) id += '-NC';
    if (/share[\s-]?alike/.test(low)) id += '-SA';
    else if (/no[\s-]?deriv/.test(low)) id += '-ND';
    return resolveLicense(`${id}-4.0`);
  }
  return resolveLicense(t);
}

/** The license code to send for a canonical license, and whether it is the model's own. */
export function licenseCode(license) {
  const resolved = resolveLicense(license);
  if (!resolved) return { code: FALLBACK_CODE, exact: false };
  if (LICENSE_CODES[resolved.id]) return { code: LICENSE_CODES[resolved.id], exact: true };
  for (const [code, pattern] of Object.entries(OTHER_CODES)) if (pattern.test(resolved.label ?? '')) return { code, exact: true };
  return { code: FALLBACK_CODE, exact: false };
}

function parseError(response, body) {
  const said = (Array.isArray(body?.errors) && body.errors.join(' ')) || (typeof body?.error === 'string' && body.error) || (typeof body?.message === 'string' && body.message) || (typeof body?.raw === 'string' && body.raw.trim()) || '';
  const message =
    response.status === 401
      ? 'Thingiverse did not accept this access token. It may have expired or been revoked.'
      : response.status === 403
        ? `Thingiverse refused: ${said || 'this token may not do that.'}`
        : said || `Thingiverse answered ${response.status}.`;
  return new ApiError('Thingiverse', response.status, statusCode(response.status), message, { details: body });
}

const withoutExt = (name) => String(name ?? '').replace(/\.[^.]+$/, '');
const extOf = (name) => extname(String(name ?? '')).toLowerCase();
const isoDate = (value) => {
  if (!value) return null;
  const ms = Date.parse(String(value).replace(/^(\d{4}-\d{2}-\d{2}) (\d)/, '$1T$2'));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export class ThingiverseProvider {
  /**
   * config: { token, publish?, category?, base?, site? }
   *   token:    a user access token (see docs/help/connect-thingiverse.md)
   *   publish:  publish each new thing once its files are attached (default: leave it unpublished)
   *   category: the category new things go in (default "Other"; Thingiverse requires one)
   */
  constructor(config = {}) {
    this.id = 'thingiverse';
    this.name = 'Thingiverse';
    this.capabilities = { ...THINGIVERSE_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.site = config.site ?? SITE;
    this.token = config.token ?? '';
    this.publish = config.publish === true;
    this.category = config.category || 'Other';
    this.concurrency = config.concurrency ?? 4;
    this.scope = '';
    this.account = null;
  }

  async call(method, path, { query = {}, body, form, signal } = {}) {
    const url = new URL(/^https?:/.test(path) ? path : this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const headers = { authorization: `Bearer ${this.token}`, accept: 'application/json' };
    let payload;
    if (body) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    } else if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(form).toString();
    }
    const response = await fetchWithRetry('Thingiverse', url, { method, headers, body: payload }, { parseError, signal });
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new ApiError('Thingiverse', 502, 'BAD_RESPONSE', `Thingiverse answered with something other than JSON: ${text.slice(0, 120)}`);
    }
  }

  async connect() {
    const me = await this.call('GET', '/users/me');
    if (!me?.name) throw new ApiError('Thingiverse', 401, 'NOT_A_USER', 'This token does not act as a Thingiverse user. Use a user access token, not the app token.');
    this.account = { id: me.id ?? me.name, name: me.name, url: me.public_url ?? `${this.site}/${me.name}` };
    this.scope = me.name;
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  /** The user's own things, unpublished ones included, with their details. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const me = this.account.name;
    const listed = [];
    const perPage = 30;
    for (let page = 1; ; page++) {
      const things = await this.call('GET', `/users/${encodeURIComponent(me)}/things`, { query: { page, per_page: perPage }, signal });
      if (!Array.isArray(things) || !things.length) break;
      listed.push(...things);
      if (things.length < perPage) break;
    }
    // Ownership guard: only things this user made (the list is theirs; never likes or collections).
    const own = listed.filter((t) => !t.creator?.name || t.creator.name === me);
    const models = new Array(own.length);
    let next = 0;
    const worker = async () => {
      while (next < own.length) {
        const i = next++;
        models[i] = await this.details(own[i], { signal });
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, own.length) }, worker));
    return models;
  }

  /** The full thing (the list gives a summary) and its categories, as a canonical model. */
  async details(summary, { signal } = {}) {
    let thing = summary;
    try {
      thing = { ...summary, ...(await this.call('GET', `/things/${summary.id}`, { signal })) };
    } catch (error) {
      if (error.status !== 404 && error.status !== 403) throw error;
    }
    const categories = await this.call('GET', `/things/${summary.id}/categories`, { signal }).catch(() => []);
    return this.toCanonical(thing, Array.isArray(categories) ? categories.map((c) => c?.name).filter(Boolean) : []);
  }

  toCanonical(thing, categories = []) {
    const parsed = parseFooter(thing.description ?? '');
    const instructions = String(thing.instructions ?? '').trim();
    const description = [parsed.description, instructions && `## Instructions\n\n${instructions}`].filter(Boolean).join('\n\n');
    const tags = (thing.tags ?? []).map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean);
    return canonicalModel({
      sourceProvider: 'thingiverse',
      sourceId: thing.id,
      name: thing.name || 'Untitled thing',
      description,
      tags: [...tags, ...(parsed.tags ?? [])],
      categories: [...categories, ...(parsed.categories ?? [])],
      license: thingiverseLicense(thing.license) ?? parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: thing.public_url ?? `${this.site}/thing:${thing.id}`,
      sizeBytes: null, // known once the files are listed
      formats: { original: { sizeBytes: null } },
      thumbnail: thing.default_image?.url ?? thing.thumbnail ?? null,
      createdAt: isoDate(thing.added),
      visibility: thing.is_published === 0 || thing.is_published === false ? 'draft' : thing.is_published === undefined ? null : 'public',
      ownerId: thing.creator?.name ?? null,
      extra: { isWip: Boolean(thing.is_wip), fileCount: thing.file_count ?? null, importedFrom: parsed.sourceUrl ?? null },
    });
  }

  async collections() {
    return []; // Thingiverse collections gather anyone's things; they are not copied
  }

  /** Streams one file: its CDN copy when there is one, else the API's download link (no token past the redirect). */
  async fetchFile(file, path, { signal, onProgress } = {}) {
    if (file.direct_url) {
      try {
        return await downloadToFile(file.direct_url, path, { service: 'Thingiverse', signal, onProgress });
      } catch (error) {
        if (signal?.aborted || !(error.status === 403 || error.status === 404)) throw error;
      }
    }
    const url = file.download_url ?? `${this.base}/files/${file.id}/download`;
    let response;
    try {
      response = await fetch(url, { headers: { authorization: `Bearer ${this.token}` }, redirect: 'manual', signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError('Thingiverse', 0, 'NETWORK_ERROR', `Could not reach Thingiverse: ${error.cause?.code ?? error.message}`);
    }
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (response.status >= 300 && response.status < 400 && location) {
      return downloadToFile(new URL(location, url).toString(), path, { service: 'Thingiverse', signal, onProgress });
    }
    if (response.ok) return downloadToFile(url, path, { service: 'Thingiverse', headers: { authorization: `Bearer ${this.token}` }, signal, onProgress });
    throw new ApiError('Thingiverse', response.status, statusCode(response.status), `Thingiverse would not hand over ${file.name ?? 'a file'} (${response.status}).`);
  }

  /**
   * Every file of the thing, as uploaded. A destination that takes neither the files nor a zip of
   * them gets the largest model file it does take, and the card says so.
   */
  async download(model, { dir, accept = ['*'], onProgress = () => {}, signal } = {}) {
    const listed = await this.call('GET', `/things/${model.sourceId}/files`, { signal });
    const files = (Array.isArray(listed) ? listed : []).filter((f) => f?.name);
    if (!files.length) throw new ApiError('Thingiverse', 404, 'NO_FILES', 'This thing has no files to copy.');
    const takes = (name) => accept.includes('*') || accept.includes(extOf(name));
    let chosen = files;
    let note = null;
    if (files.length > 1 && !takes('x.zip') && !files.every((f) => takes(f.name))) {
      const usable = files.filter((f) => takes(f.name) && MODEL_EXTENSIONS.includes(extOf(f.name)));
      if (!usable.length) throw new ApiError('Thingiverse', 415, 'UNSUPPORTED_FORMAT', 'The destination takes none of this thing’s files.');
      chosen = [usable.sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0))[0]];
      note = `Only ${chosen[0].name} of the thing’s ${files.length} files: the destination takes one file per model.`;
    }
    const total = chosen.reduce((sum, f) => sum + Number(f.size ?? 0), 0);
    const used = new Set();
    const out = [];
    let before = 0;
    for (const file of chosen) {
      const ext = extOf(file.name).replace(/[^a-z0-9.]/g, '');
      let name = `${safeName(withoutExt(file.name), 'file')}${ext}`;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${safeName(withoutExt(file.name), 'file')}-${n}${ext}`;
      used.add(name.toLowerCase());
      const path = join(dir, name);
      await this.fetchFile(file, path, { signal, onProgress: (done) => onProgress(before + done, total || 0) });
      const { size } = await stat(path);
      before += size;
      out.push({ path, name, sizeBytes: size });
    }
    const main = (out.find((f) => ['.3mf', '.stl', '.obj', '.step', '.stp', '.glb', '.gltf', '.fbx', '.ply'].includes(extOf(f.name))) ?? out.find((f) => MODEL_EXTENSIONS.includes(extOf(f.name))) ?? out[0]).name;
    let thumbnail = null;
    if (model.thumbnail) {
      const thumb = join(dir, `thumbnail${extOf(new URL(model.thumbnail, this.site).pathname) || '.jpg'}`);
      thumbnail = await downloadToFile(model.thumbnail, thumb, { service: 'Thingiverse', signal }).then(() => thumb, () => null);
    }
    return { files: out, main, format: 'original', thumbnail, note };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model, { includeTags = true } = {}) {
    const { code, exact } = licenseCode(model.license);
    const description = descriptionWithFooter(model, { limit: 10_000, include: { tags: false, license: !exact } });
    const tags = includeTags ? model.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 50) : [];
    const warnings = [];
    if (!exact) {
      warnings.push({
        code: 'LICENSE_CHANGED',
        text: model.license
          ? `Thingiverse has no “${model.license.label}” license; the thing gets ${CODE_LABELS[code]}, the most restrictive it offers, and the original license is named in the description.`
          : `The model has no license; the thing gets ${CODE_LABELS[code]}, the most restrictive Thingiverse offers. Change it on Thingiverse if you mean another.`,
      });
    }
    const fields = [
      row('name', model.name, 'name', 'kept'),
      row('description', summarize(model.description), 'description', 'kept', 'Followed by a line with what Thingiverse has no field for.'),
      row('tags', summarize(model.tags), includeTags ? 'tags' : null, model.tags.length && !includeTags ? 'dropped' : 'kept'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept', `New things go in the “${this.category}” category.`),
      row('license', summarize(model.license) ?? '(none)', 'license', exact ? 'kept' : 'changed', exact ? null : `Set to ${CODE_LABELS[code]}.`),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), null, model.collections.length ? 'dropped' : 'kept'),
      row('thumbnail', model.thumbnail ? 'image' : null, model.thumbnail ? 'image' : null, 'kept', 'Uploaded as the thing’s first image.'),
      row('visibility', model.visibility, this.publish ? 'published' : 'unpublished', this.publish ? 'changed' : 'kept', this.publish ? 'Published once its files are attached.' : 'New things stay unpublished until you publish them on Thingiverse.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    return { payload: { name: model.name.slice(0, 255), description, tags, license: code, category: this.category }, fields, warnings };
  }

  async upload(pkg, model, { onProgress = () => {}, signal, includeTags } = {}) {
    const { payload } = this.mapFields(model, { includeTags });
    const total = pkg.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);
    const thing = await this.call('POST', '/things/', { body: payload, signal });
    if (!thing?.id) throw new ApiError('Thingiverse', 502, 'NO_THING', 'Thingiverse made no thing.');
    const url = thing.public_url ?? `${this.site}/thing:${thing.id}`;
    try {
      let sent = 0;
      const used = new Set();
      for (const file of pkg.files) {
        // A thing's files have no folders: a texture under textures/ keeps its own name.
        let name = file.name.split('/').pop();
        for (let n = 2; used.has(name.toLowerCase()); n++) name = `${withoutExt(file.name.split('/').pop())}-${n}${extOf(file.name)}`;
        used.add(name.toLowerCase());
        await this.attach(thing.id, file.path, name, { signal, onBytes: (n) => onProgress((sent += n), total) });
      }
      if (pkg.thumbnail) {
        await this.attach(thing.id, pkg.thumbnail, `${safeName(model.name, 'thumbnail')}${extOf(pkg.thumbnail) || '.jpg'}`, { signal }).catch((error) => {
          if (signal?.aborted) throw error; // a missing image is not worth failing the model for
        });
      }
      if (this.publish) await this.call('POST', `/things/${thing.id}/publish`, { signal });
    } catch (error) {
      // A thing without its files (or left unpublished when publishing was asked) would be made
      // again by a retry: remove it.
      await this.call('DELETE', `/things/${thing.id}`).catch(() => {});
      throw error;
    }
    return { id: String(thing.id), url, pending: false, sizeBytes: total };
  }

  /** One file onto a thing: the presigned S3 form, then the API's finalize. Returns the file record. */
  async attach(thingId, path, fileName, { signal, onBytes = () => {} } = {}) {
    const form = await this.call('POST', `/things/${thingId}/files`, { body: { filename: fileName }, signal });
    if (!form?.action || !form.fields) throw new ApiError('Thingiverse', 502, 'NO_UPLOAD', 'Thingiverse gave no place to send the file.');
    let sent = 0;
    await withRetries(
      async () => {
        onBytes(-sent);
        sent = 0;
        const response = await postMultipart(
          form.action,
          { fields: Object.entries(form.fields).map(([k, v]) => [k, String(v)]), file: { field: 'file', path, name: fileName, contentType: form.fields['Content-Type'] ?? 'application/octet-stream' } },
          { signal, onBytes: (n) => { sent += n; onBytes(n); } },
        );
        // S3 answers 201/204, or 303 to success_action_redirect, which is followed below with the token.
        if (response.status >= 400) {
          const code = /<Code>([^<]+)<\/Code>/.exec(response.text)?.[1];
          throw new ApiError('Thingiverse storage', response.status, code ?? statusCode(response.status), `Thingiverse’s storage refused ${fileName} (${code ?? response.status}).`);
        }
      },
      { signal },
    );
    // The token goes only to the API itself: a finalize address elsewhere is rebuilt from the upload id.
    let finalize = form.fields.success_action_redirect;
    if (!finalize || new URL(finalize, this.base).origin !== new URL(this.base).origin) {
      const id = form.pending_upload_id ?? /\/files\/(\d+)\/finalize/.exec(finalize ?? '')?.[1];
      if (!id) throw new ApiError('Thingiverse', 502, 'NO_FINALIZE', 'Thingiverse gave no way to finish the upload.');
      finalize = `${this.base}/files/${id}/finalize`;
    }
    return this.call('POST', new URL(finalize, this.base).toString(), { form: Object.fromEntries(Object.entries(form.fields).map(([k, v]) => [k, String(v)])), signal });
  }

  async exists(id) {
    try {
      const thing = await this.call('GET', `/things/${id}`);
      return Boolean(thing?.id);
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async removeModel(id) {
    try {
      await this.call('DELETE', `/things/${id}`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  /** After an upload whose answer was lost: the user's newest thing of the same name added since `since`. */
  async findUploaded(model, { since } = {}) {
    if (!this.account) await this.connect();
    const after = since ? Date.parse(since) - 60_000 : 0;
    const things = await this.call('GET', `/users/${encodeURIComponent(this.account.name)}/things`, { query: { page: 1, per_page: 30 } });
    const match = (Array.isArray(things) ? things : []).find((t) => t.name === model.name.slice(0, 255) && (!after || Date.parse(isoDate(t.added) ?? 0) >= after));
    return match ? { id: String(match.id), url: match.public_url ?? `${this.site}/thing:${match.id}`, pending: false } : null;
  }
}
