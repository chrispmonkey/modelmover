// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Hugging Face Hub (huggingface.co) as a provider: a dataset or model repo, in the same layout as a
// local folder or a bucket: <prefix><model name>/ holding the files and model.json.
//
// From the Hub API (https://huggingface.co/docs/hub/api, the OpenAPI spec at
// https://huggingface.co/.well-known/openapi.md) and the upload flow of huggingface_hub
// (_commit_api.py, lfs.py), December 2026:
//   - GET  /api/whoami-v2                                   checks the token
//   - GET  /api/{models|datasets}/{repo}                    the repo (X-Error-Code: RepoNotFound)
//   - POST /api/repos/create { name, organization, type, private }   409 when it exists
//   - GET  /api/{models|datasets}/{repo}/tree/{rev}/{path}?recursive=true   paged by a Link: rel="next" header
//   - GET  /{datasets/}{repo}/resolve/{rev}/{path}          the file (a redirect to the CDN)
//   - POST /api/{…}/{repo}/preupload/{rev} { files: [{ path, size, sample (first 512 bytes, base64) }] }
//          → { files: [{ path, uploadMode: 'regular'|'lfs', shouldIgnore }] }
//   - POST /{datasets/}{repo}.git/info/lfs/objects/batch (Git LFS batch API, sha256 oids)
//          → per object: no actions (already stored), or actions.upload: one PUT to href, or, when
//            header.chunk_size is set, one PUT per numbered part URL in `header`, then a POST of
//            { oid, parts: [{ partNumber, etag }] } to href; then actions.verify: POST { oid, size }
//   - POST /api/{…}/{repo}/commit/{rev}  application/x-ndjson: a header line, then file (base64),
//          lfsFile (sha256 oid + size) and deletedFile lines. One commit is atomic.
//
// Xet: the Hub now stores large files with Xet, whose upload protocol (content-defined chunking,
// xorbs and shards to a CAS server) is only practical through the hf_xet library. The Hub keeps the
// Git LFS path for clients that don't ask for Xet (preupload without supportsXetUploadMode): "Uploads
// from legacy / non-Xet-aware clients still follow the standard Git LFS path, even if the repo is
// already Xet-backed" and are migrated to Xet in the background. This adapter uploads with LFS only,
// so it gets none of Xet's deduplication: each file is sent whole. Downloads use /resolve/, which
// serves Xet-backed files through the LFS bridge.

import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createHash } from 'node:crypto';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { downloadToFile, statusCode, withRetries } from './transport.js';
import { MODEL_EXTENSIONS, canonicalModel, folderName, fromSidecar, row, summarize, toSidecar, isSidecar } from './metadata.js';

const BASE = 'https://huggingface.co';
const SAMPLE_BYTES = 512;
const FILE_LIMIT = 500 * 1000 ** 3; // the Hub's hard limit for one file (500 GB)

export const HUGGINGFACE_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['as stored'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: false, thumbnail: true, noAI: true },
  idempotent: true, // the same paths are committed again; LFS objects are addressed by their hash
  maxFileBytes: FILE_LIMIT,
  auth: 'token',
};

/** Error codes that mean the token or the repo is wrong: stop, don't fail each model. */
export const HUGGINGFACE_BLOCKING = new Set(['INVALID_TOKEN', 'NO_REPO', 'NO_BRANCH', 'READ_ONLY_TOKEN', 'GATED']);

export const REPO_PATTERN = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;

function parseError(response, body) {
  const said = typeof body?.error === 'string' ? body.error : typeof body?.message === 'string' ? body.message : typeof body?.raw === 'string' ? body.raw : '';
  const hfCode = response.headers?.get?.('x-error-code') ?? null;
  let code = statusCode(response.status);
  let message = said || `Hugging Face answered ${response.status}.`;
  if (hfCode === 'RepoNotFound') {
    code = 'NO_REPO';
    message = 'Hugging Face knows no repo of that name that this token can see.';
  } else if (hfCode === 'RevisionNotFound') {
    code = 'NO_BRANCH';
    message = 'The repo has no branch of that name.';
  } else if (hfCode === 'EntryNotFound') {
    code = 'NOT_FOUND';
  } else if (hfCode === 'GatedRepo') {
    code = 'GATED';
    message = 'The repo is gated: accept its conditions on huggingface.co first.';
  } else if (response.status === 401) {
    code = 'INVALID_TOKEN';
    message = 'Hugging Face didn’t accept this token.';
  } else if (response.status === 403) {
    code = /write|permission|read-only|fine-grained/i.test(said) ? 'READ_ONLY_TOKEN' : 'FORBIDDEN';
    message = `Hugging Face refused: ${said || 'this token may not write to the repo.'}`;
  }
  return new ApiError('Hugging Face', response.status, code, message, { details: body, requestId: response.headers?.get?.('x-request-id') ?? undefined });
}

/** The next page of a Link header (`<url>; rel="next"`), or null. */
export function nextLink(header) {
  for (const part of String(header ?? '').split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (m) return m[1];
  }
  return null;
}

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

/** sha256 (hex), size and the first 512 bytes of a file, in one read. */
async function fileInfo(path) {
  const hash = createHash('sha256');
  const head = [];
  let headBytes = 0;
  let size = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
    hash.update(chunk);
    size += chunk.length;
    if (headBytes < SAMPLE_BYTES) {
      head.push(chunk.subarray(0, SAMPLE_BYTES - headBytes));
      headBytes += Math.min(chunk.length, SAMPLE_BYTES - headBytes);
    }
  }
  return { oid: hash.digest('hex'), size, sample: Buffer.concat(head).toString('base64') };
}

/** PUTs a file range (or a buffer) to a URL; no credentials (LFS hrefs are signed). Resolves with { status, headers, text }. */
function putRange(url, { path, start = 0, end, buffer, headers = {} }, { onBytes = () => {}, signal } = {}) {
  const target = new URL(url);
  const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
  const length = buffer ? buffer.length : end - start;
  return new Promise((resolve, reject) => {
    const req = send(target, { method: 'PUT', headers: { ...headers, 'content-length': String(length) }, signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', (error) => reject(signal?.aborted ? error : new ApiError('Hugging Face storage', 0, 'NETWORK_ERROR', `The upload was interrupted: ${error.code ?? error.message}`)));
    if (buffer) return req.end(buffer);
    if (length === 0) return req.end();
    const stream = createReadStream(path, { start, end: end - 1, highWaterMark: 1 << 20 });
    stream.on('data', (chunk) => onBytes(chunk.length));
    stream.on('error', (error) => req.destroy(error));
    stream.pipe(req);
  });
}

export class HuggingFaceProvider {
  /** config: { token, repo ('user/name'), repoType ('dataset' | 'model'), prefix?, branch?, base? } */
  constructor(config = {}) {
    this.id = 'huggingface';
    this.name = 'Hugging Face';
    this.capabilities = { ...HUGGINGFACE_CAPABILITIES };
    this.base = String(config.base ?? BASE).replace(/\/+$/, '');
    this.token = String(config.token ?? '').trim();
    this.repo = String(config.repo ?? '').trim().replace(/^https?:\/\/[^/]+\/(datasets\/)?/, '').replace(/\/+$/, '');
    this.repoType = config.repoType === 'model' ? 'model' : 'dataset';
    if (/^https?:\/\/[^/]+\/datasets\//.test(String(config.repo ?? ''))) this.repoType = 'dataset';
    const prefix = String(config.prefix ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    this.prefix = prefix ? `${prefix}/` : '';
    this.branch = String(config.branch || 'main');
    this.scope = `${this.repoType}s/${this.repo}@${this.branch}/${this.prefix}`;
    this.index = new Map();
    this.account = null;
    this.repoExists = null;
  }

  get api() {
    return `${this.base}/api/${this.repoType}s/${this.repo}`;
  }

  /** The git-side prefix: models live at /{repo}, datasets at /datasets/{repo}. */
  get gitBase() {
    return `${this.base}/${this.repoType === 'dataset' ? 'datasets/' : ''}${this.repo}`;
  }

  get auth() {
    return { authorization: `Bearer ${this.token}` };
  }

  resolveUrl(path) {
    return `${this.gitBase}/resolve/${encodeURIComponent(this.branch)}/${encodePath(path)}`;
  }

  webUrl(path = '') {
    return `${this.gitBase}/tree/${encodeURIComponent(this.branch)}${path ? `/${encodePath(path)}` : ''}`;
  }

  async call(url, init = {}, { signal } = {}) {
    return fetchWithRetry('Hugging Face', url, { ...init, headers: { ...this.auth, ...(init.headers ?? {}) } }, { parseError, signal });
  }

  async json(url, init, opts) {
    const response = await this.call(url, init, opts);
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new ApiError('Hugging Face', 502, 'BAD_RESPONSE', `Hugging Face answered with something other than JSON: ${text.slice(0, 120)}`);
    }
  }

  async connect() {
    if (!this.token) throw new ApiError('Hugging Face', 401, 'INVALID_TOKEN', 'Paste a Hugging Face access token (it starts with hf_).');
    if (!REPO_PATTERN.test(this.repo)) throw new ApiError('Hugging Face', 400, 'BAD_REPO', 'Name the repo as owner/name, such as ann/3d-models.');
    const me = await this.json(`${this.base}/api/whoami-v2`);
    this.whoami = me;
    try {
      const info = await this.json(this.api);
      this.repoExists = true;
      this.private = Boolean(info.private);
    } catch (error) {
      if (error.code !== 'NO_REPO' && error.status !== 404) throw error;
      this.repoExists = false; // made, private, on the first upload
    }
    const writes = me?.auth?.accessToken?.role;
    this.account = { id: me.name, name: me.name, repo: this.repo, repoType: this.repoType, branch: this.branch, exists: this.repoExists, tokenRole: writes ?? null };
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  /** Every file under `path`: [{ path, size }], following the tree's pages. A path that isn't there is empty. */
  async tree(path = '', { signal } = {}) {
    const clean = path.replace(/\/+$/, '');
    let url = `${this.api}/tree/${encodeURIComponent(this.branch)}${clean ? `/${encodePath(clean)}` : ''}?recursive=true&expand=false`;
    const files = [];
    while (url) {
      let response;
      try {
        response = await this.call(url, {}, { signal });
      } catch (error) {
        if (error.code === 'NOT_FOUND' && clean) return files; // the folder isn't there yet
        throw error;
      }
      const page = await response.json();
      for (const item of Array.isArray(page) ? page : []) {
        if (item.type !== 'file') continue;
        files.push({ path: item.path, size: Number(item.lfs?.size ?? item.size ?? 0), lfs: Boolean(item.lfs || item.xetHash) });
      }
      const next = nextLink(response.headers.get('link'));
      url = next ? new URL(next, this.base).toString() : null;
    }
    return files;
  }

  async getJson(path, { signal } = {}) {
    try {
      const response = await this.call(this.resolveUrl(path), {}, { signal });
      return JSON.parse(await response.text());
    } catch (error) {
      if (error.status === 404 || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async listModels({ signal } = {}) {
    if (this.repoExists === false) throw new ApiError('Hugging Face', 404, 'NO_REPO', `There is no ${this.repoType} repo ${this.repo} to read from.`);
    const objects = await this.tree(this.prefix, { signal });
    const byPath = new Map(objects.map((o) => [o.path, o]));
    const folders = objects.filter((o) => o.path === `${this.prefix}model.json` || o.path.endsWith('/model.json')).map((o) => o.path.slice(0, -'model.json'.length));
    const owner = (path) => folders.filter((f) => path.startsWith(f)).sort((a, b) => b.length - a.length)[0];
    this.index.clear();
    const models = [];
    for (const folder of folders) {
      if (!folder) continue; // a model.json at the prefix itself isn't a model folder
      const json = (await this.getJson(`${folder}model.json`, { signal })) ?? {};
      const members = objects.filter((o) => owner(o.path) === folder && o.path !== `${folder}model.json` && !(json.thumbnail && o.path === folder + json.thumbnail));
      const files = members.map((o) => ({ path: o.path, name: o.path.slice(folder.length), sizeBytes: o.size }));
      const main = files.find((f) => f.name === json.main) ?? files.find((f) => MODEL_EXTENSIONS.includes(extname(f.name).toLowerCase())) ?? files[0];
      if (!main) continue;
      const sourceId = folder.slice(this.prefix.length).replace(/\/$/, '');
      const thumbnailPath = json.thumbnail && byPath.has(folder + json.thumbnail) ? folder + json.thumbnail : null;
      this.index.set(sourceId, { files, main: main.name, thumbnailPath });
      const meta = fromSidecar(json);
      const size = files.reduce((sum, f) => sum + f.sizeBytes, 0);
      models.push(
        canonicalModel({
          sourceProvider: 'huggingface',
          sourceId,
          ...meta,
          url: meta.url ?? meta.origin?.url ?? this.webUrl(folder.replace(/\/$/, '')),
          sizeBytes: size,
          formats: { [extname(main.name).slice(1).toLowerCase() || 'file']: { sizeBytes: size } },
          thumbnail: thumbnailPath ? `hf-file:${thumbnailPath}` : null,
          extra: { ...(meta.extra ?? {}), ...(meta.origin ? { origin: meta.origin } : {}) },
        }),
      );
    }
    for (const object of objects) {
      if (owner(object.path) || !MODEL_EXTENSIONS.includes(extname(object.path).toLowerCase())) continue;
      const sidecar = byPath.has(`${object.path}.json`) ? await this.getJson(`${object.path}.json`, { signal }) : null;
      const meta = fromSidecar(sidecar ?? {});
      const name = object.path.split('/').pop();
      const sourceId = object.path.slice(this.prefix.length);
      this.index.set(sourceId, { files: [{ path: object.path, name, sizeBytes: object.size }], main: name, thumbnailPath: null });
      models.push(
        canonicalModel({
          sourceProvider: 'huggingface',
          sourceId,
          name: name.replace(/\.[^.]+$/, '').replace(/_+/g, ' '),
          ...meta,
          url: meta.url ?? `${this.gitBase}/blob/${encodeURIComponent(this.branch)}/${encodePath(object.path)}`,
          sizeBytes: object.size,
          formats: { [extname(name).slice(1).toLowerCase()]: { sizeBytes: object.size } },
        }),
      );
    }
    this.models = models;
    return models;
  }

  async collections() {
    if (!this.models) await this.listModels();
    const byName = new Map();
    for (const model of this.models) {
      for (const name of model.collections) {
        if (!byName.has(name)) byName.set(name, { id: name, name, description: '', modelIds: [] });
        byName.get(name).modelIds.push(model.sourceId);
      }
    }
    const listed = await this.getJson(`${this.prefix}collections.json`);
    for (const c of Array.isArray(listed) ? listed : []) {
      if (!byName.has(c.name)) byName.set(c.name, { id: c.name, name: c.name, description: c.description ?? '', modelIds: [] });
      const entry = byName.get(c.name);
      entry.description ||= c.description ?? '';
      for (const id of c.models ?? []) if (this.index.has(id) && !entry.modelIds.includes(id)) entry.modelIds.push(id);
    }
    return [...byName.values()];
  }

  async download(model, { dir, onProgress = () => {}, signal } = {}) {
    if (!this.index.has(model.sourceId)) await this.listModels({ signal });
    const entry = this.index.get(model.sourceId);
    if (!entry) throw new ApiError('Hugging Face', 404, 'NOT_FOUND', `${model.sourceId} is no longer in the repo.`);
    const total = entry.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let done = 0;
    const files = [];
    for (const file of entry.files) {
      const path = join(dir, ...file.name.split('/'));
      if (!path.startsWith(dir)) continue;
      const existing = await stat(path).catch(() => null);
      if (existing?.size === file.sizeBytes) done += file.sizeBytes; // from an interrupted run
      else {
        const before = done;
        // fetch drops the Authorization header when the redirect leaves huggingface.co for the CDN.
        await withRetries(
          () => downloadToFile(this.resolveUrl(file.path), path, { service: 'Hugging Face', headers: this.auth, signal, expectedBytes: file.sizeBytes || null, onProgress: (n) => onProgress((done = before + n), total) }),
          { signal },
        );
        done = before + file.sizeBytes;
      }
      files.push({ path, name: file.name, sizeBytes: file.sizeBytes });
    }
    let thumbnail = null;
    if (entry.thumbnailPath) {
      thumbnail = join(dir, `.thumbnail${extname(entry.thumbnailPath)}`);
      await downloadToFile(this.resolveUrl(entry.thumbnailPath), thumbnail, { service: 'Hugging Face', headers: this.auth, signal }).catch(() => (thumbnail = null));
    }
    return { files, main: entry.main, format: extname(entry.main).slice(1).toLowerCase(), thumbnail, note: null };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model) {
    const fields = ['name', 'description', 'tags', 'categories', 'license', 'noAI', 'attribution', 'source', 'collections', 'createdAt'].map((field) =>
      row(field, summarize(field === 'source' ? model.url : model[field]), 'model.json', 'sidecar'),
    );
    fields.push(row('visibility', model.visibility, null, model.visibility ? 'dropped' : 'kept', 'The whole repo is private or public, not each model. A repo the app makes is private.'));
    fields.push(row('thumbnail', model.thumbnail ? 'image' : null, model.thumbnail ? 'thumbnail file' : null, 'kept'));
    return { payload: null, fields, warnings: [] };
  }

  /** Makes the repo, private, when connect() found none. A 409 (made meanwhile) is fine. */
  async ensureRepo({ signal } = {}) {
    if (this.repoExists) return;
    const [organization, name] = this.repo.split('/');
    try {
      await this.json(`${this.base}/api/repos/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, organization, private: true, ...(this.repoType === 'dataset' ? { type: 'dataset' } : {}) }) }, { signal });
    } catch (error) {
      if (error.status !== 409) throw error;
    }
    this.repoExists = true;
  }

  async folderFor(model) {
    const plain = folderName(model);
    const json = await this.getJson(`${this.prefix}${plain}/model.json`);
    if (!json) {
      const occupied = (await this.tree(`${this.prefix}${plain}`)).length > 0;
      return occupied ? folderName(model, { withHash: true }) : plain;
    }
    const same = json.source?.provider === model.sourceProvider && String(json.source?.id) === model.sourceId;
    return same ? plain : folderName(model, { withHash: true });
  }

  /** Asks the Hub which files go through LFS: { path → 'regular' | 'lfs' | 'ignore' }. */
  async preupload(files, { signal } = {}) {
    const modes = new Map();
    for (let i = 0; i < files.length; i += 250) {
      const batch = files.slice(i, i + 250);
      const answer = await this.json(`${this.api}/preupload/${encodeURIComponent(this.branch)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files: batch.map((f) => ({ path: f.repoPath, size: f.size, sample: f.sample })) }) }, { signal });
      for (const f of answer.files ?? []) modes.set(f.path, f.shouldIgnore ? 'ignore' : f.uploadMode === 'lfs' ? 'lfs' : 'regular');
    }
    return modes;
  }

  /** Sends LFS objects the Hub doesn't have yet (Git LFS batch API: basic or multipart). */
  async uploadLfs(files, { onBytes = () => {}, signal } = {}) {
    if (!files.length) return;
    const lfsHeaders = { ...this.auth, accept: 'application/vnd.git-lfs+json', 'content-type': 'application/vnd.git-lfs+json' };
    const answer = await this.json(
      `${this.gitBase}.git/info/lfs/objects/batch`,
      { method: 'POST', headers: lfsHeaders, body: JSON.stringify({ operation: 'upload', transfers: ['basic', 'multipart'], objects: files.map((f) => ({ oid: f.oid, size: f.size })), hash_algo: 'sha256', ref: { name: this.branch } }) },
      { signal },
    );
    for (const object of answer.objects ?? []) {
      const file = files.find((f) => f.oid === object.oid);
      if (!file) continue;
      if (object.error) throw new ApiError('Hugging Face', object.error.code ?? 422, 'LFS_REFUSED', `Hugging Face refused ${file.repoPath}: ${object.error.message ?? 'no reason given'}`);
      const upload = object.actions?.upload;
      if (!upload) {
        onBytes(file.size); // already stored (same content elsewhere)
        continue;
      }
      const header = upload.header ?? {};
      const chunkSize = Number(header.chunk_size);
      if (chunkSize > 0) {
        const urls = Object.keys(header).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b)).map((k) => header[k]);
        if (urls.length !== Math.ceil(file.size / chunkSize)) throw new ApiError('Hugging Face', 502, 'BAD_MULTIPART', `Hugging Face sent ${urls.length} part links for ${Math.ceil(file.size / chunkSize)} parts.`);
        const parts = [];
        for (let i = 0; i < urls.length; i++) {
          const start = i * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          let sent = 0;
          const res = await withRetries(async () => {
            onBytes(-sent);
            sent = 0;
            const r = await putRange(urls[i], { path: file.path, start, end }, { signal, onBytes: (n) => onBytes(n, (sent += n)) });
            if (r.status < 200 || r.status >= 300) throw new ApiError('Hugging Face storage', r.status, statusCode(r.status), `A part of ${file.repoPath} was refused (${r.status}).`);
            return r;
          }, { signal });
          const etag = res.headers.etag;
          if (!etag) throw new ApiError('Hugging Face storage', 502, 'NO_ETAG', `The storage gave no ETag for part ${i + 1} of ${file.repoPath}.`);
          parts.push({ partNumber: i + 1, etag });
        }
        // The completion goes to the Hub with the LFS headers only, as huggingface_hub sends it.
        await fetchWithRetry('Hugging Face', upload.href, { method: 'POST', headers: { accept: 'application/vnd.git-lfs+json', 'content-type': 'application/vnd.git-lfs+json' }, body: JSON.stringify({ oid: file.oid, parts }) }, { parseError, signal }).then((r) => r.text());
      } else {
        let sent = 0;
        await withRetries(async () => {
          onBytes(-sent);
          sent = 0;
          const r = await putRange(upload.href, { path: file.path, start: 0, end: file.size }, { signal, onBytes: (n) => onBytes(n, (sent += n)) });
          if (r.status < 200 || r.status >= 300) throw new ApiError('Hugging Face storage', r.status, statusCode(r.status), `${file.repoPath} was refused by the storage (${r.status}).`);
        }, { signal });
      }
      const verify = object.actions?.verify;
      if (verify?.href) await this.call(verify.href, { method: 'POST', headers: { 'content-type': 'application/vnd.git-lfs+json', ...(verify.header ?? {}) }, body: JSON.stringify({ oid: file.oid, size: file.size }) }, { signal }).then((r) => r.text());
    }
  }

  /** One commit: lines of { key, value } as ndjson. Resolves with { commitOid, commitUrl }. */
  async commit(summary, operations, { signal } = {}) {
    const lines = [{ key: 'header', value: { summary, description: '' } }, ...operations];
    const body = `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
    return this.json(`${this.api}/commit/${encodeURIComponent(this.branch)}`, { method: 'POST', headers: { 'content-type': 'application/x-ndjson' }, body }, { signal });
  }

  async upload(pkg, model, { onProgress = () => {}, signal } = {}) {
    await this.ensureRepo({ signal });
    const folder = await this.folderFor(model);
    const base = `${this.prefix}${folder}/`;
    const entries = [];
    const written = [];
    for (const file of pkg.files) {
      const name = file.name.replace(/\\/g, '/').replace(/^(\.\.\/)+/, '');
      if (!name || name === 'model.json') continue;
      entries.push({ path: file.path, repoPath: base + name, ...(await fileInfo(file.path)) });
      written.push({ name, sizeBytes: entries.at(-1).size, role: name === pkg.main ? 'main' : 'resource' });
    }
    let thumbnail = null;
    if (pkg.thumbnail) {
      thumbnail = `thumbnail${extname(pkg.thumbnail).toLowerCase() || '.jpg'}`;
      if (written.some((f) => f.name === thumbnail)) thumbnail = `model-thumbnail${extname(thumbnail)}`;
      const info = await fileInfo(pkg.thumbnail).catch(() => null);
      if (info) entries.push({ path: pkg.thumbnail, repoPath: base + thumbnail, ...info });
      else thumbnail = null;
    }
    const tooBig = entries.find((e) => e.size > FILE_LIMIT);
    if (tooBig) throw new ApiError('Hugging Face', 413, 'TOO_LARGE', `${tooBig.repoPath.slice(base.length)} is over the Hub’s 500 GB limit for one file.`);
    const total = entries.reduce((sum, e) => sum + e.size, 0);
    let done = 0;
    const modes = await this.preupload(entries, { signal });
    const lfs = entries.filter((e) => modes.get(e.repoPath) === 'lfs');
    await this.uploadLfs(lfs, { signal, onBytes: (n) => onProgress((done = Math.max(0, done + n)), total) });
    const operations = [];
    for (const e of entries) {
      const mode = modes.get(e.repoPath) ?? 'regular';
      if (mode === 'ignore') continue;
      if (mode === 'lfs') operations.push({ key: 'lfsFile', value: { path: e.repoPath, algo: 'sha256', oid: e.oid, size: e.size } });
      else {
        operations.push({ key: 'file', value: { path: e.repoPath, encoding: 'base64', content: readFileSync(e.path).toString('base64') } });
        onProgress((done += e.size), total);
      }
    }
    // Files left from an earlier, different copy of this model.
    const keep = new Set(entries.map((e) => e.repoPath).concat(`${base}model.json`));
    for (const old of await this.tree(base, { signal })) if (!keep.has(old.path)) operations.push({ key: 'deletedFile', value: { path: old.path } });
    // model.json goes last; the commit is atomic, so a folder with one is complete.
    const sidecar = toSidecar(model, { files: written, main: pkg.main, thumbnail });
    operations.push({ key: 'file', value: { path: `${base}model.json`, encoding: 'base64', content: Buffer.from(JSON.stringify(sidecar, null, 2)).toString('base64') } });
    const result = await this.commit(`Add ${model.name} (Model Mover)`, operations, { signal });
    return { id: folder, url: this.webUrl(`${base}`.replace(/\/$/, '')), pending: false, sizeBytes: total, fileName: pkg.main, commit: result?.commitOid ?? null };
  }

  async exists(id) {
    const json = await this.getJson(`${this.prefix}${id}/model.json`);
    return isSidecar(json);
  }

  async removeModel(id) {
    if (!id || String(id).includes('..')) throw new ApiError('app', 400, 'BAD_ID', `Not a model folder: ${id}`);
    const files = await this.tree(`${this.prefix}${id}`);
    if (!files.length) return;
    await this.commit(`Remove ${id} (Model Mover)`, files.map((f) => ({ key: 'deletedFile', value: { path: f.path } })));
  }

  async ensureCollections(collections) {
    const path = `${this.prefix}collections.json`;
    const current = await this.getJson(path);
    const list = Array.isArray(current) ? current : [];
    for (const c of collections) {
      if (!c.destIds.length) continue;
      let entry = list.find((e) => e.name === c.name);
      if (!entry) list.push((entry = { name: c.name, description: c.description ?? '', models: [] }));
      entry.models = [...new Set([...(entry.models ?? []), ...c.destIds])];
    }
    await this.ensureRepo();
    await this.commit('Update collections (Model Mover)', [{ key: 'file', value: { path, encoding: 'base64', content: Buffer.from(JSON.stringify(list, null, 2)).toString('base64') } }]);
    return { made: collections.filter((c) => c.destIds.length).map((c) => ({ name: c.name, id: c.name, models: c.destIds.length })) };
  }
}

