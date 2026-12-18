// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Dropbox as a provider, in the same layout as S3 and a local folder: under a root path, one folder
// per model holding its files, a thumbnail and model.json (written last). As a source it reads
// folders like these and loose model files too.
//
// From the Dropbox API v2 docs (https://www.dropbox.com/developers/documentation/http/documentation,
// and the route spec at github.com/dropbox/dropbox-api-spec):
//   - RPC routes are POSTs of JSON to https://api.dropboxapi.com/2/<route>; content routes go to
//     https://content.dropboxapi.com/2/<route> with their argument as JSON in the Dropbox-API-Arg
//     header, where characters outside ASCII (and 0x7F) must be escaped as \uXXXX.
//   - files/list_folder { path, recursive, limit } and files/list_folder/continue { cursor } list a
//     tree; entries are tagged file / folder / deleted. The root is the path "" (for an "App folder"
//     app, its app folder).
//   - files/download streams a file; files/upload takes up to 150 MB in one request; larger files
//     go through files/upload_session/start, append_v2 and finish (up to 350 GB). mode "overwrite"
//     replaces a file at the same path.
//   - Errors on a route are 409 with { error_summary: "path/not_found/..", error }; 401 says
//     expired_access_token / invalid_access_token / missing_scope; 429 carries Retry-After.
//   - A short-lived access token is renewed at https://api.dropboxapi.com/oauth2/token with
//     grant_type=refresh_token, the refresh token and the app key (client_id) and secret.
// Not relied on: the exact lifetime of a short-lived token (renewed on 401 instead), Dropbox's
// per-file ownership (it has none: everything in the account's Dropbox under the root path is read,
// including shared folders the user has added to their Dropbox).
//
// Removing uses files/delete_v2: the files go to Dropbox's deleted files, which can be restored.

import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError, fetchWithRetry } from '../http.js';
import { statusCode } from './transport.js';
import { folderName, toSidecar, isSidecar } from './metadata.js';
import { folderLayoutModels, layoutCollections, layoutMapFields, mergeCollections, readRange, relativeName } from './gdrive.js';

const MiB = 1024 ** 2;

export const DROPBOX_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['as stored'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: true, thumbnail: true, noAI: true },
  idempotent: true, // the same paths are written again, in overwrite mode
  maxFileBytes: 350 * 1024 ** 3, // an upload session's documented limit (the account's space may be less)
  auth: 'token',
};

/** The Dropbox-API-Arg header: JSON with everything outside printable ASCII escaped. */
export const apiArg = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** "/3D/Models" from "3D/Models/", "/3D/Models" or ""; "" is the root. */
export const dropboxRoot = (path) => {
  const clean = String(path ?? '').trim().replace(/\\/g, '/').split('/').filter((s) => s && s !== '.' && s !== '..').join('/');
  return clean ? `/${clean}` : '';
};

function dropboxError(response, body) {
  const status = response.status;
  if (typeof body?.error === 'string' && !body.error_summary) {
    // the token endpoint: { error: 'invalid_grant', error_description }
    const code = body.error === 'invalid_grant' ? 'INVALID_GRANT' : /client/.test(body.error) ? 'INVALID_CLIENT' : statusCode(status);
    const messages = {
      INVALID_GRANT: 'Dropbox did not accept this refresh token: it was revoked, or made for another app.',
      INVALID_CLIENT: 'Dropbox did not accept this app key and secret.',
    };
    return new ApiError('Dropbox', status, code, messages[code] ?? body.error_description ?? body.error, { details: body });
  }
  const summary = String(body?.error_summary ?? body?.raw ?? '');
  let code = statusCode(status);
  let message = summary ? `Dropbox: ${summary}` : `Dropbox answered ${status}.`;
  if (status === 401) {
    if (/expired_access_token/.test(summary)) {
      code = 'EXPIRED_TOKEN';
      message = 'The Dropbox access token has expired. Give a refresh token with the app key and secret, which the app can renew.';
    } else if (/missing_scope/.test(summary)) {
      code = 'MISSING_SCOPE';
      message = `The Dropbox app is missing the ${body?.error?.required_scope ?? 'needed'} permission. Tick it on the app’s Permissions tab, then make a new token.`;
    } else {
      code = 'UNAUTHORIZED';
      message = 'Dropbox did not accept this access token.';
    }
  } else if (status === 409) {
    if (/not_found/.test(summary)) code = 'NOT_FOUND';
    else if (/insufficient_space/.test(summary)) {
      code = 'QUOTA_EXCEEDED';
      message = 'The Dropbox is full.';
    } else if (/no_write_permission|restricted_content|team_folder|disallowed_name/.test(summary)) code = 'FORBIDDEN';
    else if (/conflict/.test(summary)) code = 'CONFLICT';
    else if (/incorrect_offset/.test(summary)) code = 'INCORRECT_OFFSET';
    else code = 'CONFLICT';
  } else if (status === 400) code = 'BAD_REQUEST';
  return new ApiError('Dropbox', status, code, message, { details: body });
}

export class DropboxClient {
  /** { accessToken?, refreshToken?, appKey?, appSecret?, apiBase?, contentBase? } */
  constructor({ accessToken, refreshToken, appKey, appSecret, apiBase = 'https://api.dropboxapi.com', contentBase = 'https://content.dropboxapi.com' } = {}) {
    this.refreshToken = String(refreshToken ?? '').trim();
    this.appKey = String(appKey ?? '').trim();
    this.appSecret = String(appSecret ?? '').trim();
    this.token = String(accessToken ?? '').trim() || null;
    this.tokenExpires = this.token ? Infinity : 0;
    this.apiBase = apiBase;
    this.contentBase = contentBase;
    if (!this.refreshToken && !this.token) throw new ApiError('Dropbox', 401, 'NO_CREDENTIALS', 'An access token, or a refresh token with the app key, is needed.');
    if (this.refreshToken && !this.appKey) throw new ApiError('Dropbox', 401, 'NO_CLIENT', 'A refresh token needs the app key (and app secret) it was made with.');
  }

  get refreshable() {
    return Boolean(this.refreshToken && this.appKey);
  }

  async bearer({ fresh = false, signal } = {}) {
    if (!fresh && this.token && Date.now() < this.tokenExpires - 60_000) return this.token;
    if (!this.refreshable) {
      if (this.token && !fresh) return this.token;
      throw new ApiError('Dropbox', 401, 'EXPIRED_TOKEN', 'The Dropbox access token has expired. Give a refresh token with the app key and secret, which the app can renew.');
    }
    const form = { grant_type: 'refresh_token', refresh_token: this.refreshToken, client_id: this.appKey };
    if (this.appSecret) form.client_secret = this.appSecret; // a PKCE refresh token needs no secret
    const response = await fetchWithRetry('Dropbox', `${this.apiBase}/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }, { parseError: dropboxError, signal });
    const data = await response.json();
    if (!data.access_token) throw new ApiError('Dropbox', 502, 'NO_TOKEN', 'Dropbox gave no access token.');
    this.token = data.access_token;
    this.tokenExpires = Date.now() + (Number(data.expires_in) || 14_400) * 1000;
    return this.token;
  }

  /** A call with the token; a token Dropbox rejects is renewed once (when it can be). */
  async authed(send, { signal } = {}) {
    for (let renewed = false; ; renewed = true) {
      const token = await this.bearer({ signal });
      try {
        return await send(token);
      } catch (error) {
        if ((error.code === 'EXPIRED_TOKEN' || error.code === 'UNAUTHORIZED') && !renewed && this.refreshable) {
          this.tokenExpires = 0;
          continue;
        }
        throw error;
      }
    }
  }

  /** An RPC route: JSON in, JSON out. */
  rpc(route, arg, { signal } = {}) {
    return this.authed(async (token) => {
      const response = await fetchWithRetry(
        'Dropbox',
        `${this.apiBase}/2/${route}`,
        { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: arg === null ? 'null' : JSON.stringify(arg) },
        { parseError: dropboxError, signal },
      );
      const text = await response.text();
      return text ? JSON.parse(text) : null;
    }, { signal });
  }

  /** A content route: the argument in Dropbox-API-Arg, bytes in the body (or none). */
  content(route, arg, { body, signal } = {}) {
    return this.authed(
      (token) =>
        fetchWithRetry(
          'Dropbox',
          `${this.contentBase}/2/${route}`,
          { method: 'POST', headers: { authorization: `Bearer ${token}`, 'dropbox-api-arg': apiArg(arg), ...(body ? { 'content-type': 'application/octet-stream' } : {}) }, body },
          { parseError: dropboxError, signal },
        ),
      { signal },
    );
  }

  account({ signal } = {}) {
    return this.rpc('users/get_current_account', null, { signal });
  }

  /** Every file under a path, recursively: [{ path_lower, path_display, id, size, server_modified }]. */
  async listFiles(path, { signal, recursive = true } = {}) {
    const entries = [];
    let page = await this.rpc('files/list_folder', { path, recursive, include_deleted: false, limit: 2000 }, { signal });
    for (;;) {
      entries.push(...(page.entries ?? []));
      if (!page.has_more) break;
      page = await this.rpc('files/list_folder/continue', { cursor: page.cursor }, { signal });
    }
    return entries;
  }

  async metadata(path, { signal } = {}) {
    try {
      return await this.rpc('files/get_metadata', { path }, { signal });
    } catch (error) {
      if (error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  async getJson(path, { signal } = {}) {
    try {
      const response = await this.content('files/download', { path }, { signal });
      return JSON.parse(await response.text());
    } catch (error) {
      if (error.code === 'NOT_FOUND' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** Streams a file to `path` (through .part). */
  async download(ref, path, { signal, onProgress = () => {}, expectedBytes } = {}) {
    const response = await this.content('files/download', { path: ref }, { signal });
    await mkdir(dirname(path), { recursive: true });
    const partial = `${path}.part`;
    let received = 0;
    const counter = new Transform({
      transform(chunk, _e, cb) {
        received += chunk.length;
        onProgress(received, expectedBytes ?? 0);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(partial));
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {});
      if (signal?.aborted) throw error;
      throw new ApiError('Dropbox', 0, 'DOWNLOAD_INCOMPLETE', `The download from Dropbox ended early: ${error.code ?? error.message}`);
    }
    const { size } = await stat(partial);
    if (expectedBytes && size !== expectedBytes) {
      await rm(partial, { force: true }).catch(() => {});
      throw new ApiError('Dropbox', 0, 'DOWNLOAD_INCOMPLETE', `The download from Dropbox has ${size} bytes; ${expectedBytes} were expected.`);
    }
    await rename(partial, path);
    return size;
  }

  /**
   * Writes a file path or a Buffer at `path`, replacing what is there: one files/upload up to
   * `threshold`, an upload session above it. Resolves with the file's metadata.
   */
  async upload(source, path, { threshold = 128 * MiB, chunkBytes = 32 * MiB, onBytes = () => {}, signal } = {}) {
    const size = Buffer.isBuffer(source) ? source.length : (await stat(source)).size;
    const commit = { path, mode: 'overwrite', autorename: false, mute: true, strict_conflict: false };
    let sent = 0;
    const count = (n) => {
      sent += n;
      onBytes(n);
    };
    try {
      if (size <= threshold) {
        const body = await readRange(source, 0, size);
        const response = await this.content('files/upload', commit, { body, signal });
        count(size);
        return response.json();
      }
      const chunk = Math.max(4 * MiB, Math.floor(chunkBytes / (4 * MiB)) * 4 * MiB);
      const first = await readRange(source, 0, Math.min(size, chunk));
      const started = await this.content('files/upload_session/start', { close: false }, { body: first, signal }).then((r) => r.json());
      count(first.length);
      let offset = first.length;
      while (size - offset > chunk) {
        const body = await readRange(source, offset, offset + chunk);
        try {
          await this.content('files/upload_session/append_v2', { cursor: { session_id: started.session_id, offset }, close: false }, { body, signal });
        } catch (error) {
          // A retried append Dropbox had already taken: carry on from where it says it is.
          const correct = error.details?.error?.correct_offset;
          if (error.code !== 'INCORRECT_OFFSET' || !Number.isFinite(correct)) throw error;
          count(correct - offset);
          offset = correct;
          continue;
        }
        count(body.length);
        offset += body.length;
      }
      const last = await readRange(source, offset, size);
      const response = await this.content('files/upload_session/finish', { cursor: { session_id: started.session_id, offset }, commit }, { body: last, signal });
      count(last.length);
      return response.json();
    } catch (error) {
      onBytes(-sent);
      throw error;
    }
  }

  async delete(path, { signal } = {}) {
    try {
      await this.rpc('files/delete_v2', { path }, { signal });
    } catch (error) {
      if (error.code !== 'NOT_FOUND') throw error;
    }
  }
}

export class DropboxProvider {
  /**
   * config: { accessToken? | refreshToken + appKey + appSecret?, path? ("/3D/Models"; empty: the
   *           top of the Dropbox, or of the app's folder), apiBase?, contentBase?,
   *           uploadThresholdBytes?, chunkBytes?, client? }
   */
  constructor(config = {}) {
    this.id = 'dropbox';
    this.name = 'Dropbox';
    this.capabilities = { ...DROPBOX_CAPABILITIES };
    this.client = config.client ?? new DropboxClient(config);
    this.root = dropboxRoot(config.path);
    this.threshold = config.uploadThresholdBytes ?? 128 * MiB;
    this.chunkBytes = config.chunkBytes ?? 32 * MiB;
    this.scope = `dropbox${this.root.toLowerCase()}/`;
    this.index = new Map();
    this.account = null;
  }

  async connect() {
    const me = await this.client.account();
    let missing = false;
    if (this.root) {
      const meta = await this.client.metadata(this.root);
      if (meta && meta['.tag'] !== 'folder') throw new ApiError('Dropbox', 400, 'NOT_A_FOLDER', `${this.root} is a file, not a folder.`);
      missing = !meta;
    } else {
      await this.client.rpc('files/list_folder', { path: '', limit: 1 }); // checks the files scopes
    }
    this.scope = `dropbox/${me?.account_id ?? 'me'}${this.root.toLowerCase()}/`;
    this.account = { id: me?.account_id ?? null, name: me?.email ?? me?.name?.display_name ?? 'Dropbox', displayName: me?.name?.display_name ?? null, folder: this.root || '/', folderMissing: missing };
    return this.account;
  }

  path(rel) {
    return `${this.root}/${rel}`;
  }

  // ---- source --------------------------------------------------------------------------------

  async listModels({ signal } = {}) {
    let entries;
    try {
      entries = await this.client.listFiles(this.root, { signal });
    } catch (error) {
      if (error.code === 'NOT_FOUND') throw new ApiError('Dropbox', 404, 'NOT_FOUND', `There’s no folder ${this.root} in this Dropbox.`);
      throw error;
    }
    const lower = `${this.root.toLowerCase()}/`;
    const objects = entries
      .filter((e) => e['.tag'] === 'file' && String(e.path_lower ?? '').startsWith(lower))
      .map((e) => ({ key: String(e.path_display ?? e.path_lower).slice(lower.length), size: Number(e.size ?? 0), lastModified: e.server_modified ?? null, ref: e.id ?? e.path_lower }));
    const { models, index } = await folderLayoutModels(objects, {
      provider: 'dropbox',
      urlOf: (object, folder) => `https://www.dropbox.com/home${encodeURI(folder !== null ? this.path(folder.replace(/\/$/, '')) : this.path(object.key))}`,
      thumbnailOf: (ref) => `dropbox://${ref}`,
      getJson: (ref, opts) => this.client.getJson(ref, opts),
      signal,
    });
    this.index = index;
    this.models = models;
    return models;
  }

  async collections() {
    if (!this.models) await this.listModels();
    return layoutCollections(this.models, await this.client.getJson(this.path('collections.json')), this.index);
  }

  async download(model, { dir, onProgress = () => {}, signal } = {}) {
    if (!this.index.has(model.sourceId)) await this.listModels({ signal });
    const entry = this.index.get(model.sourceId);
    if (!entry) throw new ApiError('Dropbox', 404, 'NOT_FOUND', `${model.sourceId} is no longer in the Dropbox folder.`);
    const total = entry.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let done = 0;
    const files = [];
    for (const file of entry.files) {
      const path = join(dir, ...file.name.split('/'));
      if (!path.startsWith(dir)) continue;
      const existing = await stat(path).catch(() => null);
      if (existing?.size !== file.sizeBytes) {
        const before = done;
        await this.client.download(file.ref, path, { signal, expectedBytes: file.sizeBytes, onProgress: (n) => onProgress(before + n, total) });
      }
      done += file.sizeBytes;
      onProgress(done, total);
      files.push({ path, name: file.name, sizeBytes: file.sizeBytes });
    }
    let thumbnail = null;
    if (entry.thumbnail) {
      thumbnail = join(dir, `.thumbnail${extname(entry.thumbnail.name)}`);
      await this.client.download(entry.thumbnail.ref, thumbnail, { signal }).catch(() => (thumbnail = null));
    }
    return { files, main: entry.main, format: extname(entry.main).slice(1).toLowerCase(), thumbnail, note: null };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model) {
    return layoutMapFields(model);
  }

  async folderFor(model) {
    const plain = folderName(model);
    const json = await this.client.getJson(this.path(`${plain}/model.json`));
    if (!json) {
      const occupied = await this.client.metadata(this.path(plain));
      return occupied ? folderName(model, { withHash: true }) : plain;
    }
    const same = json.source?.provider === model.sourceProvider && String(json.source?.id) === model.sourceId;
    return same ? plain : folderName(model, { withHash: true });
  }

  async upload(pkg, model, { onProgress = () => {}, signal } = {}) {
    const folder = await this.folderFor(model);
    const base = this.path(folder);
    const total = pkg.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);
    let done = 0;
    const written = [];
    const opts = { threshold: this.threshold, chunkBytes: this.chunkBytes, signal };
    for (const file of pkg.files) {
      const name = relativeName(file.name);
      if (!name || name === 'model.json') continue;
      const result = await this.client.upload(file.path, `${base}/${name}`, { ...opts, onBytes: (n) => onProgress((done = Math.max(0, done + n)), total) });
      written.push({ name, sizeBytes: Number(result?.size ?? file.sizeBytes ?? 0), role: name === pkg.main ? 'main' : 'resource' });
    }
    let thumbnail = null;
    if (pkg.thumbnail) {
      thumbnail = `thumbnail${extname(pkg.thumbnail).toLowerCase() || '.jpg'}`;
      if (written.some((f) => f.name === thumbnail)) thumbnail = `model-thumbnail${extname(thumbnail)}`;
      await this.client.upload(pkg.thumbnail, `${base}/${thumbnail}`, opts).catch(() => (thumbnail = null));
    }
    // model.json goes last: its presence says the folder is complete.
    await this.client.upload(Buffer.from(JSON.stringify(toSidecar(model, { files: written, main: pkg.main, thumbnail }), null, 2)), `${base}/model.json`, opts);
    // Files left from an earlier, different copy of this model.
    const keep = new Set([...written.map((f) => f.name), 'model.json', ...(thumbnail ? [thumbnail] : [])].map((n) => `${base}/${n}`.toLowerCase()));
    const present = await this.client.listFiles(base, { signal }).catch(() => []);
    for (const entry of present) if (entry['.tag'] === 'file' && !keep.has(String(entry.path_lower))) await this.client.delete(entry.path_lower).catch(() => {});
    return { id: folder, url: `https://www.dropbox.com/home${encodeURI(base)}`, pending: false, sizeBytes: total, fileName: pkg.main };
  }

  async exists(id) {
    const json = await this.client.getJson(this.path(`${id}/model.json`));
    return isSidecar(json);
  }

  /** Deletes the model's folder (Dropbox keeps deleted files for a while; they can be restored). */
  async removeModel(id) {
    if (!id || String(id).includes('..') || String(id).includes('/')) throw new ApiError('app', 400, 'BAD_ID', `Not a model folder: ${id}`);
    await this.client.delete(this.path(id));
  }

  async ensureCollections(collections) {
    const key = this.path('collections.json');
    const list = mergeCollections(await this.client.getJson(key), collections);
    await this.client.upload(Buffer.from(JSON.stringify(list, null, 2)), key);
    return { made: collections.filter((c) => c.destIds.length).map((c) => ({ name: c.name, id: c.name, models: c.destIds.length })) };
  }
}
