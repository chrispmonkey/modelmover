// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// MyMiniFactory (myminifactory.com) as a provider: a source (the signed-in user's own objects, with
// their files) and a destination (a new private object per model, through the upload API).
//
// From MyMiniFactory's API documentation (https://github.com/MyMiniFactory/api-documentation:
// myminifactory-api.yaml, upload-instructions.md and oauth2-instructions.md, last changed June 2024):
//   - Base https://www.myminifactory.com/api/v2. User calls take an OAuth 2 access token as
//     `Authorization: Bearer`; an API key (?key=) reads public data only and gets no download links.
//   - GET /user is the signed-in user ({ username, name, profile_url }).
//   - GET /users/{username}/objects?page=&per_page= → { total_count, items: [Object] } (30 a page by
//     default). An Object has name, description, printing_details, visibility ("0" private, "2"
//     public), tags (strings), categories, license (text), licenses ([{ type, value }]), designer,
//     images, files, published_at.
//   - GET /objects/{id}/files → { total_count, items: [File] }; File.download_url is "available ONLY
//     with OAuth connected user"; File.size is a string of bytes.
//   - Upload: POST /object { name, description, visibility, tags (comma-separated), licenses, files:
//     [{ filename, size }], images: [...] } → { id, object_url, files: [{ upload_id, filename }],
//     images: [...] } (in request order); then POST /file?upload_id= (and /image?upload_id=) with the
//     raw bytes; GET /objects/{id}/upload_status gives each file's status. 100 MB a file at most.
//     Supported formats are listed in upload-instructions.md; "only stl files are verified and
//     available to download", and objects are curated before they are public.
// Not documented, and handled carefully here:
//   - Whether a user's own private objects are in /users/{username}/objects (the basic scope says
//     it reads "private objects"; private ones are copied when they are there).
//   - What download_url answers. It redirects to signed storage; when MyMiniFactory has no file to
//     hand over it can redirect to the object page instead, so an HTML answer is refused.
//   - The meaning of each `licenses` flag. The flags are read as: mention = credit required, remix =
//     derivatives allowed, commercial-use, share = may be shared. exclusivity and store are left alone.
//   - Rate limits: MyMiniFactory throttles downloads (403 without a Cloudflare header, or 429).
//   - No delete endpoint is documented, so nothing is ever deleted.

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError, fetchWithRetry } from '../http.js';
import { safeName } from '../util.js';
import { downloadToFile, statusCode, withRetries } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, descriptionWithFooter, parseFooter, row, singleFile, summarize } from './metadata.js';
import { resolveLicense } from './licenses.js';

const BASE = 'https://www.myminifactory.com/api/v2';
const MB = 1000 ** 2;

/** The formats upload-instructions.md lists, plus .zip (named in the OpenAPI file). */
export const MMF_UPLOAD_EXTENSIONS = ['.3dc', '.3ds', '.ac', '.asc', '.blend', '.bvh', '.dae', '.dw', '.dwf', '.dxf', '.fbx', '.flt', '.gcode', '.geo', '.gra', '.iv', '.ive', '.kmz', '.lwo', '.lwz', '.mu', '.obj', '.osg', '.osgb', '.osgt', '.pdf', '.ply', '.scad', '.shp', '.stl', '.vpk', '.wrl', '.wrz', '.x', '.x3g', '.zip'];

export const MYMINIFACTORY_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: MMF_UPLOAD_EXTENSIONS, out: ['original'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: false, collections: false, versions: false, visibility: true, thumbnail: true, noAI: false },
  idempotent: false,
  maxFileBytes: 100 * MB, // "The maximum per-file upload size is 100 MB"
  auth: 'token',
};

const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };

function parseError(response, body) {
  const said = (typeof body?.error_description === 'string' && body.error_description) || (typeof body?.message === 'string' && body.message) || (typeof body?.error === 'string' && body.error) || '';
  const challenged = response.headers?.get?.('cf-mitigated');
  const message =
    response.status === 401
      ? 'MyMiniFactory did not accept this access token. It may have expired (they last a few hours); get a new one.'
      : response.status === 403 && !challenged
        ? `MyMiniFactory refused: ${said || 'this token may not do that, or downloads are being throttled. Wait a while and try again.'}`
        : challenged
          ? 'MyMiniFactory’s firewall is holding requests back. Wait half an hour and try again.'
          : said || `MyMiniFactory answered ${response.status}.`;
  return new ApiError('MyMiniFactory', response.status, challenged ? 'CHALLENGED' : statusCode(response.status), message, { details: body });
}

const extOf = (name) => extname(String(name ?? '')).toLowerCase();
const withoutExt = (name) => String(name ?? '').replace(/\.[^.]+$/, '');
const flag = (licenses, type) => (licenses ?? []).find((l) => l?.type === type)?.value;

/** An object's license: its own text, else a label made from its flags. */
export function mmfLicense(object) {
  const text = String(object?.license ?? '').trim();
  if (text) {
    // The text is "name and description"; a Creative Commons name is read from its words.
    const low = text.toLowerCase();
    if (/creative commons|\bcc[\s-]?(by|0)\b/.test(low)) {
      if (/public domain|cc[\s-]?0|zero/.test(low)) return resolveLicense('CC0-1.0');
      let id = 'CC-BY';
      if (/non-?commercial|\bnc\b/.test(low)) id += '-NC';
      if (/share[\s-]?alike|\bsa\b/.test(low)) id += '-SA';
      else if (/no[\s-]?deriv|\bnd\b/.test(low)) id += '-ND';
      return resolveLicense(`${id}-4.0`);
    }
    return resolveLicense(text);
  }
  const flags = object?.licenses ?? [];
  if (!flags.length) return null;
  const terms = [flag(flags, 'mention') ? 'credit required' : null, flag(flags, 'remix') === false ? 'no remixes' : null, flag(flags, 'commercial-use') === false ? 'no commercial use' : null].filter(Boolean);
  return { id: 'custom', label: `MyMiniFactory license${terms.length ? `: ${terms.join(', ')}` : ''}`, url: null };
}

/** The `licenses` flags for a canonical license; anything but Creative Commons gets the narrowest. */
export function mmfLicenseFlags(license) {
  const resolved = resolveLicense(license);
  const id = resolved?.id ?? '';
  const set = (mention, remix, commercial, share) => [
    { type: 'mention', value: mention },
    { type: 'remix', value: remix },
    { type: 'commercial-use', value: commercial },
    { type: 'share', value: share },
  ];
  if (id === 'CC0-1.0') return { flags: set(false, true, true, true), exact: true };
  if (/^CC-BY/.test(id)) return { flags: set(true, !id.includes('-ND'), !id.includes('-NC'), true), exact: !id.includes('-SA') };
  return { flags: set(true, false, false, false), exact: false };
}

export class MyMiniFactoryProvider {
  /** config: { token, base? } — token: a user access token (see docs/help/connect-myminifactory.md) */
  constructor(config = {}) {
    this.id = 'myminifactory';
    this.name = 'MyMiniFactory';
    this.capabilities = { ...MYMINIFACTORY_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.token = config.token ?? '';
    this.pollMs = config.pollMs ?? 2000;
    this.scope = '';
    this.account = null;
  }

  async call(method, path, { query = {}, body, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const response = await fetchWithRetry(
      'MyMiniFactory',
      url,
      { method, headers: { authorization: `Bearer ${this.token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json; charset=utf-8' } : {}) }, body: body ? JSON.stringify(body) : undefined },
      { parseError, signal },
    );
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new ApiError('MyMiniFactory', 502, 'BAD_RESPONSE', `MyMiniFactory answered with something other than JSON: ${text.slice(0, 120)}`);
    }
  }

  async *pages(path, { signal, perPage = 30 } = {}) {
    let seen = 0;
    for (let page = 1; ; page++) {
      const data = await this.call('GET', path, { query: { page, per_page: perPage }, signal });
      const items = data.items ?? [];
      for (const item of items) yield item;
      seen += items.length;
      if (!items.length || items.length < perPage || (Number.isFinite(data.total_count) && seen >= data.total_count)) return;
    }
  }

  async connect() {
    const me = await this.call('GET', '/user');
    if (!me?.username) throw new ApiError('MyMiniFactory', 401, 'NOT_A_USER', 'This token does not act as a MyMiniFactory user. Use a user access token, not an API key.');
    this.account = { id: me.username, name: me.name || me.username, username: me.username, url: me.profile_url ?? null };
    this.scope = me.username;
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  /** The user's own objects (designer = the signed-in user); never likes, purchases or collections. */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const me = this.account.username;
    const models = [];
    for await (const object of this.pages(`/users/${encodeURIComponent(me)}/objects`, { signal })) {
      if (object.designer?.username && object.designer.username !== me) continue; // ownership guard
      models.push(this.toCanonical(object));
    }
    return models;
  }

  toCanonical(object) {
    const parsed = parseFooter(object.description ?? '');
    const details = String(object.printing_details ?? '').trim();
    const description = [parsed.description, details && `## Printing details\n\n${details}`].filter(Boolean).join('\n\n');
    const sizes = (object.files ?? []).map((f) => Number(f.size)).filter((n) => Number.isFinite(n) && n > 0);
    const image = (object.images ?? []).find((i) => i.is_primary) ?? object.images?.[0];
    return canonicalModel({
      sourceProvider: 'myminifactory',
      sourceId: object.id,
      name: object.name || 'Untitled object',
      description,
      tags: [...(object.tags ?? []).map((t) => (typeof t === 'string' ? t : t?.name)), ...(parsed.tags ?? [])],
      categories: [...(object.categories ?? []).map((c) => c?.name), ...(parsed.categories ?? [])],
      license: mmfLicense(object) ?? parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: object.url ?? null,
      sizeBytes: sizes.length ? sizes.reduce((a, b) => a + b, 0) : null,
      formats: { original: { sizeBytes: sizes.length ? sizes.reduce((a, b) => a + b, 0) : null } },
      thumbnail: image?.standard?.url ?? image?.original?.url ?? image?.thumbnail?.url ?? null,
      createdAt: object.published_at ?? null,
      visibility: String(object.visibility) === '0' ? 'private' : String(object.visibility) === '2' ? 'public' : null,
      ownerId: object.designer?.username ?? null,
      extra: { licenses: object.licenses ?? [], dimensions: object.dimensions ?? null, importedFrom: parsed.sourceUrl ?? null },
    });
  }

  async collections() {
    return []; // MyMiniFactory collections gather anyone's objects; they are not copied
  }

  async objectFiles(id, { signal } = {}) {
    const files = [];
    for await (const file of this.pages(`/objects/${id}/files`, { signal, perPage: 100 })) files.push(file);
    return files;
  }

  /** One file through its download link; the token never goes past the redirect to storage. */
  async fetchFile(file, path, { signal, onProgress } = {}) {
    if (!file.download_url) throw new ApiError('MyMiniFactory', 403, 'NO_DOWNLOAD', `MyMiniFactory gave no download link for ${file.filename}. The token must be a user access token.`);
    let url = file.download_url;
    let headers = { authorization: `Bearer ${this.token}` };
    for (let hop = 0; hop < 5; hop++) {
      let response;
      try {
        response = await fetch(url, { headers, redirect: 'manual', signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ApiError('MyMiniFactory', 0, 'NETWORK_ERROR', `Could not reach MyMiniFactory: ${error.cause?.code ?? error.message}`);
      }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => {});
        const next = new URL(location, url);
        if (next.origin !== new URL(url).origin) headers = undefined; // signed storage: no credentials
        url = next.toString();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw parseError(response, {});
      }
      if (/text\/html/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel().catch(() => {});
        throw new ApiError('MyMiniFactory', 404, 'NO_FILE', `MyMiniFactory sent a web page instead of ${file.filename}. It may not offer this file for download.`);
      }
      await saveResponse(response, path, { signal, onProgress });
      await refuseHtml(path, file.filename);
      return;
    }
    throw new ApiError('MyMiniFactory', 508, 'TOO_MANY_REDIRECTS', `MyMiniFactory redirected too often for ${file.filename}.`);
  }

  /**
   * Every file of the object. A destination that takes neither the files nor a zip of them gets
   * the largest model file it does take, and the card says so.
   */
  async download(model, { dir, accept = ['*'], onProgress = () => {}, signal } = {}) {
    const files = (await this.objectFiles(model.sourceId, { signal })).filter((f) => f?.filename);
    if (!files.length) throw new ApiError('MyMiniFactory', 404, 'NO_FILES', 'This object has no files to copy.');
    const takes = (name) => accept.includes('*') || accept.includes(extOf(name));
    let chosen = files;
    let note = null;
    if (files.length > 1 && !takes('x.zip') && !files.every((f) => takes(f.filename))) {
      const usable = files.filter((f) => takes(f.filename) && MODEL_EXTENSIONS.includes(extOf(f.filename)));
      if (!usable.length) throw new ApiError('MyMiniFactory', 415, 'UNSUPPORTED_FORMAT', 'The destination takes none of this object’s files.');
      chosen = [usable.sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0))[0]];
      note = `Only ${chosen[0].filename} of the object’s ${files.length} files: the destination takes one file per model.`;
    }
    const total = chosen.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    const used = new Set();
    const out = [];
    let before = 0;
    for (const file of chosen) {
      const ext = extOf(file.filename).replace(/[^a-z0-9.]/g, '');
      let name = `${safeName(withoutExt(file.filename), 'file')}${ext}`;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${safeName(withoutExt(file.filename), 'file')}-${n}${ext}`;
      used.add(name.toLowerCase());
      const path = join(dir, name);
      await this.fetchFile(file, path, { signal, onProgress: (done) => onProgress(before + done, total) });
      const { size } = await stat(path);
      before += size;
      out.push({ path, name, sizeBytes: size });
    }
    const main = (out.find((f) => extOf(f.name) === '.stl') ?? out.find((f) => MODEL_EXTENSIONS.includes(extOf(f.name))) ?? out[0]).name;
    let thumbnail = null;
    if (model.thumbnail) {
      const thumb = join(dir, `thumbnail${IMAGE_TYPES[extOf(new URL(model.thumbnail).pathname)] ? extOf(new URL(model.thumbnail).pathname) : '.jpg'}`);
      thumbnail = await downloadToFile(model.thumbnail, thumb, { service: 'MyMiniFactory', signal }).then(() => thumb, () => null); // images are public
    }
    return { files: out, main, format: 'original', thumbnail, note };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model, { includeTags = true } = {}) {
    const { flags, exact } = mmfLicenseFlags(model.license);
    const description = descriptionWithFooter(model, { limit: 10_000, include: { tags: false } });
    const tags = includeTags ? model.tags.map((t) => String(t).replace(/,/g, ' ').trim()).filter(Boolean) : [];
    const warnings = [];
    if (!exact) {
      warnings.push({
        code: 'LICENSE_CHANGED',
        text: `MyMiniFactory sets licenses as permissions; ${model.license ? `“${model.license.label}” has no exact match, so` : 'the model has none, so'} the object asks for credit and allows no remixes, commercial use or sharing. The license is named in the description.`,
      });
    }
    if (model.sizeBytes && model.sizeBytes > this.capabilities.maxFileBytes) warnings.push({ code: 'UPLOAD_TOO_LARGE', text: 'MyMiniFactory takes at most 100 MB a file.' });
    const fields = [
      row('name', model.name, 'name', 'kept'),
      row('description', summarize(model.description), 'description', 'kept', 'Followed by a line with what MyMiniFactory has no field for.'),
      row('tags', summarize(model.tags), includeTags ? 'tags' : null, model.tags.length && !includeTags ? 'dropped' : 'kept'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept', 'The upload API takes no category.'),
      row('license', summarize(model.license) ?? '(none)', 'licenses + description', exact ? 'kept' : 'changed', 'As credit, remix, commercial-use and share permissions; the name goes in the description.'),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'source_url + description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), null, model.collections.length ? 'dropped' : 'kept'),
      row('thumbnail', model.thumbnail ? 'image' : null, model.thumbnail ? 'image' : null, 'kept', 'Uploaded as the object’s image.'),
      row('visibility', model.visibility, 'private', model.visibility && model.visibility !== 'private' ? 'changed' : 'kept', 'New objects are private; make them public on MyMiniFactory (they are reviewed first).'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    const payload = { name: model.name.slice(0, 255), description, visibility: 0, tags: tags.join(', '), licenses: flags, ...(model.url && /^https?:/.test(model.url) ? { source_url: model.url } : {}) };
    return { payload, fields, warnings };
  }

  /** The files to send: each as it is when MyMiniFactory takes them all, else one zip. */
  async uploadFiles(pkg, workDir) {
    const flat = pkg.files.every((f) => !f.name.includes('/') && this.capabilities.formats.in.includes(extOf(f.name)));
    if (flat) return Promise.all(pkg.files.map(async (f) => ({ path: f.path, fileName: f.name, sizeBytes: f.sizeBytes ?? (await stat(f.path)).size })));
    return [await singleFile(pkg, this.capabilities.formats.in, workDir)];
  }

  async upload(pkg, model, { onProgress = () => {}, signal, workDir, includeTags } = {}) {
    const files = await this.uploadFiles(pkg, workDir);
    const tooBig = files.find((f) => f.sizeBytes > this.capabilities.maxFileBytes);
    if (tooBig) throw new ApiError('MyMiniFactory', 413, 'UPLOAD_TOO_LARGE', `${tooBig.fileName} is over MyMiniFactory’s 100 MB a file.`);
    const used = new Set();
    for (const f of files) {
      // The name rides in the Content-Disposition header, a byte string: anything outside ASCII is made safe.
      const plain = /^[\x20-\x7e]+$/.test(f.fileName) ? f.fileName : `${safeName(withoutExt(f.fileName), 'file')}${extOf(f.fileName)}`;
      let name = plain;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${withoutExt(plain)}-${n}${extOf(plain)}`;
      used.add(name.toLowerCase());
      f.fileName = name;
    }
    const image = pkg.thumbnail && IMAGE_TYPES[extOf(pkg.thumbnail)] ? { path: pkg.thumbnail, fileName: `${safeName(model.name, 'image')}${extOf(pkg.thumbnail)}`, sizeBytes: (await stat(pkg.thumbnail)).size } : null;
    const { payload } = this.mapFields(model, { includeTags });
    const made = await this.call('POST', '/object', {
      body: { ...payload, files: files.map((f) => ({ filename: f.fileName, size: f.sizeBytes })), ...(image ? { images: [{ filename: image.fileName, size: image.sizeBytes }] } : {}) },
      signal,
    });
    if (!made?.id || (made.files ?? []).length !== files.length) throw new ApiError('MyMiniFactory', 502, 'NO_UPLOAD', 'MyMiniFactory made no object, or gave no place for every file.');
    const total = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let sent = 0;
    // The answer lists the files in request order; match by name when it gives names.
    const ids = files.map((f, i) => made.files.find((m) => m.filename === f.fileName)?.upload_id ?? made.files[i].upload_id);
    for (const [i, file] of files.entries()) {
      await withRetries(async () => {
        let mine = 0;
        try {
          await this.sendBytes('/file', ids[i], file, { signal, onBytes: (n) => { mine += n; onProgress(sent + mine, total); } });
        } catch (error) {
          onProgress(sent, total);
          throw error;
        }
      }, { signal });
      sent += file.sizeBytes;
    }
    if (image && made.images?.[0]?.upload_id) {
      await this.sendBytes('/image', made.images[0].upload_id, image, { signal }).catch((error) => {
        if (signal?.aborted) throw error; // a missing image is not worth failing the model for
      });
    }
    await this.checkUploaded(made.id, files, ids, { signal });
    return { id: String(made.id), url: made.object_url ?? null, pending: false, sizeBytes: total };
  }

  /** POST /file?upload_id= (or /image) with the file's bytes as the body. */
  async sendBytes(path, uploadId, file, { signal, onBytes = () => {} } = {}) {
    const url = new URL(this.base + path);
    url.searchParams.set('upload_id', uploadId);
    // Counted as fetch pulls each chunk. A 'data' listener would set the stream flowing before fetch reads
    // it, and under load the bytes could go by unread, sending an empty file.
    const stream = createReadStream(file.path, { highWaterMark: 1 << 20 });
    const body = (async function* counted() {
      for await (const chunk of stream) {
        onBytes(chunk.length);
        yield chunk;
      }
    })();
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': IMAGE_TYPES[extOf(file.fileName)] ?? 'application/octet-stream', 'content-length': String(file.sizeBytes), 'content-disposition': `filename="${file.fileName.replace(/["\r\n\\]/g, '_')}"`, accept: 'application/json' },
        body,
        duplex: 'half',
        signal,
      });
    } catch (error) {
      stream.destroy();
      if (signal?.aborted) throw error;
      throw new ApiError('MyMiniFactory', 0, 'NETWORK_ERROR', `The upload to MyMiniFactory was interrupted: ${error.cause?.code ?? error.message}`);
    }
    const text = await response.text();
    if (!response.ok) {
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        body = { raw: text.slice(0, 300) };
      }
      throw parseError(response, body);
    }
  }

  /** Step 3 of the upload guide: every file uploaded, and a failed one sent again once. */
  async checkUploaded(objectId, files, ids, { signal } = {}) {
    let status;
    try {
      status = await this.call('GET', `/objects/${objectId}/upload_status`, { signal });
    } catch (error) {
      if (error.status >= 500 || error.code === 'NETWORK_ERROR') return; // the files were accepted; only the check is down
      throw error;
    }
    for (const [i, file] of files.entries()) {
      const entry = (status.files ?? []).find((f) => f.upload_id === ids[i]);
      if (entry && entry.status === 'failed') await this.sendBytes('/file', ids[i], file, { signal });
    }
  }

  async exists(id) {
    try {
      const object = await this.call('GET', `/objects/${id}`);
      return Boolean(object?.id);
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  /**
   * After an upload whose answer was lost: the user's newest private object of the same name. Private
   * objects have no publication date, so the newest is the one with the highest id.
   */
  async findUploaded(model, { since } = {}) {
    if (!this.account) await this.connect();
    const name = model.name.slice(0, 255);
    const after = since ? Date.parse(since) - 60_000 : 0;
    let best = null;
    for await (const object of this.pages(`/users/${encodeURIComponent(this.account.username)}/objects`)) {
      if (object.name !== name) continue;
      // Uploads are made private: a public object, or one published before the attempt, is another of the user's.
      if (object.visibility !== undefined && object.visibility !== null && String(object.visibility) !== '0') continue;
      if (after && object.published_at && Date.parse(object.published_at) < after) continue;
      if (!best || Number(object.id) > Number(best.id)) best = object;
    }
    return best ? { id: String(best.id), url: best.url ?? null, pending: false } : null;
  }
}

/** Streams an answer already in hand to `path` (through `<path>.part`), with progress. */
async function saveResponse(response, path, { signal, onProgress = () => {} } = {}) {
  if (!response.body) throw new ApiError('MyMiniFactory', 502, 'NO_DOWNLOAD', 'MyMiniFactory sent an empty answer.');
  const total = Number(response.headers.get('content-length')) || 0;
  let received = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      onProgress(received, total);
      callback(null, chunk);
    },
  });
  await mkdir(dirname(path), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(`${path}.part`));
  } catch (error) {
    await rm(`${path}.part`, { force: true }).catch(() => {});
    if (signal?.aborted) throw error;
    throw new ApiError('MyMiniFactory', 0, 'DOWNLOAD_INCOMPLETE', `The download from MyMiniFactory ended early: ${error.code ?? error.message}`);
  }
  await rename(`${path}.part`, path);
}

/** A "file" that is really a web page (a redirect to the object page) is not a model. */
async function refuseHtml(path, fileName) {
  const handle = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(64), 0, 64, 0);
    const head = buffer.subarray(0, bytesRead).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
      throw new ApiError('MyMiniFactory', 404, 'NO_FILE', `MyMiniFactory sent a web page instead of ${fileName}. It may not offer this file for download.`);
    }
  } finally {
    await handle.close();
  }
}
