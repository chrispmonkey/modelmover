// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Unity Asset Manager (Unity Cloud) as a provider: a source (the 3D assets of one project, with their
// collections) and a destination (new "3D Model" assets, their files sent through signed URLs).
//
// From the Asset Manager REST reference, assets v1 (https://services.docs.unity.com/assets-manager/v1,
// now served at https://docs.unity.com/legacy-services-docs/assets-manager/v1), read December 2026:
//   - Auth: a service account's key id and secret key as HTTP Basic auth, accepted directly by every
//     Asset Manager operation ("ServiceAccount: basic"; https://services.docs.unity.com/docs/service-account-auth/).
//     The token exchange (POST /auth/v2/token-exchange) is not needed.
//   - Base https://services.api.unity.com/assets/v1. An asset is addressed by project, assetId and
//     assetVersion (a uuid); its files live in datasets.
//   - GET  /organizations/{org}/projects?Page&Limit (≤ 100) → { projects: [{ id, name, … }] }
//   - POST /projects/{p}/assets/search { filter: { collections? , includeQuery? }, includeFields,
//          pagination: { token, limit ≤ 100, sortingField, sortingOrder } } → { next, assets }.
//          Eventually consistent; without a labels filter only "latest" or "pending" versions come back.
//   - GET  /projects/{p}/assets/{id}/versions/{v}/datasets?token&limit → { results, next }
//   - GET  …/datasets/{d}/files?token&limit → { results: [{ filePath, fileSize, status, mainFile }], next }
//   - GET  …/datasets/{d}/files/{filePath}/download-url → { url } (valid ten minutes)
//   - POST /projects/{p}/assets { name, description, tags, primaryType } → { assetId, assetVersion,
//          datasets: [{ datasetId, name, systemTags }] } ("by default, an asset has a source dataset
//          and a preview dataset")
//   - POST …/datasets/{d}/files { filePath, fileSize, mainFile } → { uploadUrl } (valid one hour; a
//          206 means the file was made but no URL: GET …/files/{filePath}/upload-url?fileSize → { url })
//   - PUT  uploadUrl with x-ms-blob-type: BlockBlob (it is Azure Blob storage), then
//     POST …/datasets/{d}/files/{filePath}/finalize. Previews are generated when the asset has one file.
//   - POST …/versions/{v}/autosubmit: submits (freezes) the version once its transformations end.
//   - GET  /projects/{p}/collections?offset&limit → [{ name, description, parentPath }]
//   - POST /projects/{p}/collections { name, parentPath, description } → { path } ('%' not allowed)
//   - POST /projects/{p}/collections/{collectionPath}/assets { assetIds } → { addedAssetIds, … }
//
// Not documented, chosen here (each marked "Undocumented" where it is used):
//   - which values sortingField takes ('name' is used, a field every asset has);
//   - the dataset system tags ('Source', 'Preview' as the SDKs name them): the source dataset is found
//     by tag, then by name, then as the first one that isn't a preview;
//   - path parameters (filePath, collectionPath) are encoded twice, as the reference's curl samples do
//     (my-folder%252Fmy-file.txt): the value is "the encoded path", put in a URL escaped again;
//   - the exact primaryType strings: the reference lists "Other | 3D Model | Audio | Video | 2D Asset |
//     Script | Material";
//   - the dashboard address of an asset, and limits on names, descriptions and file sizes.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ApiError, fetchWithRetry } from '../http.js';
import { fileNameFromUrl } from '../util.js';
import { downloadToFile, statusCode, withRetries } from './transport.js';
import { canonicalModel, descriptionWithFooter, parseFooter, row, summarize } from './metadata.js';

const BASE = 'https://services.api.unity.com/assets/v1';
const DASHBOARD = 'https://cloud.unity.com/home/organizations';
const PAGE = 100;
const MODEL_TYPE = '3D Model';

/** The files that make an asset a 3D model, the likeliest main file first. */
const MAIN_ORDER = ['.glb', '.gltf', '.fbx', '.obj', '.usdz', '.usd', '.usda', '.usdc', '.blend', '.dae', '.stl', '.ply', '.3ds', '.3mf', '.abc', '.x3d', '.wrl', '.step', '.stp', '.iges', '.igs', '.zip'];

export const UNITY_CAPABILITIES = {
  source: true,
  destination: true,
  // Asset Manager keeps any file; a model in several files (glTF + bin + textures) goes up as is.
  formats: { in: ['*'], out: ['original'] },
  metadata: { name: true, description: true, tags: true, license: false, categories: false, collections: true, versions: false, visibility: false, thumbnail: false, noAI: false },
  idempotent: false, // creating an asset takes no idempotency key
  maxFileBytes: null, // Undocumented. Files go up in one PUT to Azure Blob storage.
  auth: 'keys',
};

const DESCRIPTION_LIMIT = 5000; // Undocumented; kept to what the other platforms take.

function parseError(response, body) {
  const said = body?.message || body?.detail || body?.title || body?.details?.[0]?.errorMessage || null;
  const message =
    response.status === 401
      ? 'Unity did not accept this key id and secret key.'
      : response.status === 403
        ? `Unity refused: ${said || 'this service account has no Asset Manager role in this project.'}`
        : said || `Unity answered ${response.status}.`;
  return new ApiError('Unity', response.status, statusCode(response.status), message, { details: body, requestId: response.headers.get('x-request-id') ?? undefined });
}

/** Undocumented: a path parameter is "the encoded path", escaped again in the URL (see the header). */
const pathParam = (value) => encodeURIComponent(encodeURIComponent(value));

/** A file path from the API, safe to write under a work folder (folders kept, nothing climbs out). */
function safeRelative(filePath) {
  const parts = String(filePath)
    .split(/[\\/]+/)
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '') || 'file');
  return parts.join('/') || 'file';
}

const extOf = (name) => extname(String(name)).toLowerCase();
const rank = (name) => {
  const i = MAIN_ORDER.indexOf(extOf(name));
  return i === -1 ? Infinity : i;
};

/** The dataset that holds an asset's own files (not its previews). Undocumented tags, see the header. */
export function pickSourceDataset(datasets = []) {
  const tagged = (d, re) => (d.systemTags ?? []).some((t) => re.test(String(t)));
  return (
    datasets.find((d) => tagged(d, /^sources?$/i)) ??
    datasets.find((d) => /^sources?$/i.test(d.name ?? '')) ??
    datasets.find((d) => !tagged(d, /preview|thumbnail/i) && !/preview|thumbnail/i.test(d.name ?? '')) ??
    null
  );
}

const isPreview = (d) => (d.systemTags ?? []).some((t) => /preview|thumbnail/i.test(String(t))) || /preview|thumbnail/i.test(d.name ?? '');

/** "Main/Trees" from { name: 'Trees', parentPath: 'Main' }. */
const collectionPath = (c) => (c.parentPath ? `${String(c.parentPath).replace(/\/+$/, '')}/${c.name}` : c.name);

export class UnityProvider {
  /**
   * config: { keyId, secretKey, organizationId, projectId?, collections?, submit?, base? }
   *   projectId:   the Asset Manager project to read from or upload into; found by itself when the
   *                service account reaches one project of the organization.
   *   collections: (source) collection paths to read; the whole project when empty.
   *   submit:      (destination) submit each new asset version once its files are in (default true).
   */
  constructor(config = {}) {
    this.id = 'unity';
    this.name = 'Unity Asset Manager';
    this.capabilities = { ...UNITY_CAPABILITIES };
    this.base = config.base ?? BASE;
    this.auth = `Basic ${Buffer.from(`${config.keyId ?? ''}:${config.secretKey ?? ''}`).toString('base64')}`;
    this.organizationId = config.organizationId ? String(config.organizationId).trim() : null;
    this.projectId = config.projectId ? String(config.projectId).trim() : null;
    this.only = (config.collections ?? []).map((c) => String(c).trim()).filter(Boolean);
    this.submit = config.submit !== false;
    this.scope = this.projectId ?? '';
    this.account = null;
    this.collectionsCache = null;
  }

  async call(method, path, { query = {}, body, signal } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(one));
    }
    const response = await fetchWithRetry(
      'Unity',
      url,
      { method, headers: { authorization: this.auth, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined },
      { parseError, signal },
    );
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : {} };
  }

  async get(path, opts) {
    return (await this.call('GET', path, opts)).data;
  }

  async post(path, body, opts = {}) {
    return (await this.call('POST', path, { ...opts, body })).data;
  }

  /** Pages of a { results, next } list. */
  async *pages(path, { query = {}, signal } = {}) {
    let token;
    do {
      const data = await this.get(path, { query: { ...query, limit: PAGE, token }, signal });
      const items = Array.isArray(data) ? data : data.results ?? [];
      for (const item of items) yield item;
      token = items.length ? data.next || undefined : undefined;
    } while (token);
  }

  /** Every match of an asset search. Undocumented: sortingField 'name' (see the header). */
  async *search(filter = {}, { includeFields = ['*'], signal } = {}) {
    let token = null;
    do {
      const data = await this.post(`/projects/${this.projectId}/assets/search`, { filter, includeFields, pagination: { token, limit: PAGE, sortingField: 'name', sortingOrder: 'Ascending' } }, { signal });
      const assets = data.assets ?? data.results ?? [];
      for (const asset of assets) yield asset;
      token = assets.length ? data.next || null : null;
    } while (token);
  }

  assetUrl(assetId) {
    // Undocumented: the Unity Cloud dashboard's address for an asset.
    return `${DASHBOARD}/${this.organizationId}/projects/${this.projectId}/assets?assetId=${encodeURIComponent(assetId)}`;
  }

  /** Checks the keys and the organization, and settles which project: the one named, or the only one. */
  async connect() {
    if (!this.organizationId) throw new ApiError('Unity', 400, 'NO_ORGANIZATION', 'Name the Unity organization id. It is in the Unity Cloud dashboard, under Administration → Organization.');
    const projects = [];
    try {
      for (let page = 1; ; page++) {
        const data = await this.get(`/organizations/${encodeURIComponent(this.organizationId)}/projects`, { query: { Page: page, Limit: PAGE } });
        const batch = data.projects ?? [];
        projects.push(...batch);
        if (batch.length < PAGE) break;
      }
    } catch (error) {
      if (error.status === 404) throw new ApiError('Unity', 404, 'NO_ORGANIZATION', `Unity knows no organization ${this.organizationId} that this service account belongs to.`);
      throw error;
    }
    if (!this.projectId) {
      if (projects.length === 1) this.projectId = projects[0].id;
      else if (!projects.length) throw new ApiError('Unity', 404, 'NO_PROJECT', 'This service account reaches no Asset Manager project. Add it to a project with an Asset Manager role.');
      else throw new ApiError('Unity', 400, 'CHOOSE_PROJECT', `This service account reaches ${projects.length} projects. Name one with its project id: ${projects.map((p) => `${p.name ?? 'untitled'} (${p.id})`).join(', ')}.`, { details: { projects: projects.map((p) => ({ id: p.id, name: p.name ?? null })) } });
    }
    const project = projects.find((p) => p.id === this.projectId);
    if (!project) throw new ApiError('Unity', 404, 'NO_PROJECT', `This service account reaches no project with the id ${this.projectId} in organization ${this.organizationId}.`);
    // The service account may read assets here (a role on the project, not only the organization).
    await this.post(`/projects/${this.projectId}/assets/search`, { filter: {}, includeFields: ['name'], pagination: { limit: 1, sortingField: 'name', sortingOrder: 'Ascending' } });
    this.account = { id: this.projectId, name: project.name ?? this.projectId, organizationId: this.organizationId, projects: projects.map((p) => ({ id: p.id, name: p.name ?? null })) };
    this.scope = this.projectId;
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async projectCollections({ signal } = {}) {
    const all = [];
    for (let offset = 0; ; offset += PAGE) {
      const data = await this.get(`/projects/${this.projectId}/collections`, { query: { offset, limit: PAGE }, signal });
      const batch = Array.isArray(data) ? data : data.results ?? data.collections ?? [];
      all.push(...batch);
      if (batch.length < PAGE) break;
    }
    return all.map((c) => ({ path: collectionPath(c), name: c.name, description: c.description ?? '' }));
  }

  /**
   * The project's 3D model assets: those of type "3D Model", and any other whose files include a 3D
   * model. Assets linked in from another project are left to that project.
   */
  async listModels({ signal } = {}) {
    if (!this.account) await this.connect();
    const filter = this.only.length ? { collections: this.only } : {};
    const byId = new Map();
    for await (const asset of this.search(filter, { signal })) {
      if (asset.sourceProjectId && asset.sourceProjectId !== this.projectId) continue; // ownership guard
      if (!this.isModel(asset)) continue;
      // Without a labels filter a search returns an asset's latest and its pending version: keep one,
      // the submitted (frozen) one when there are both.
      const had = byId.get(asset.assetId);
      if (!had || (!had.isFrozen && asset.isFrozen)) byId.set(asset.assetId, asset);
    }

    // Collections: one search per collection, for the ids it holds.
    const collections = await this.projectCollections({ signal }).catch(() => []);
    const members = new Map();
    for (const c of collections) {
      if (this.only.length && !this.only.includes(c.path)) continue;
      const ids = [];
      for await (const a of this.search({ collections: [c.path] }, { includeFields: ['name'], signal })) if (byId.has(a.assetId) && !ids.includes(a.assetId)) ids.push(a.assetId);
      if (ids.length) members.set(c.path, { ...c, ids });
      for (const id of ids) byId.get(id).__collections = [...(byId.get(id).__collections ?? []), c.path];
    }
    this.collectionsCache = [...members.values()].map((c) => ({ id: c.path, name: c.path, description: c.description, modelIds: c.ids }));
    return [...byId.values()].map((asset) => this.toCanonical(asset));
  }

  isModel(asset) {
    if (String(asset.primaryType ?? '').toLowerCase() === MODEL_TYPE.toLowerCase()) return true;
    return (asset.files ?? []).some((f) => rank(f.filePath) < Infinity && extOf(f.filePath) !== '.zip');
  }

  toCanonical(asset) {
    const parsed = parseFooter(asset.description ?? '');
    const sizes = (asset.files ?? []).map((f) => Number(f.fileSize)).filter(Number.isFinite);
    const sizeBytes = sizes.length ? sizes.reduce((a, b) => a + b, 0) : null;
    return canonicalModel({
      sourceProvider: 'unity',
      sourceId: asset.assetId,
      name: asset.name || 'Untitled model',
      description: parsed.description,
      tags: [...(asset.tags ?? []), ...(parsed.tags ?? [])],
      categories: parsed.categories ?? [],
      license: parsed.license ?? null,
      noAI: parsed.noAI ?? false,
      attribution: parsed.attribution ?? null,
      url: this.assetUrl(asset.assetId),
      sizeBytes,
      formats: { original: { sizeBytes } },
      thumbnail: asset.previewFileUrl || null,
      createdAt: asset.created ?? null,
      visibility: 'private',
      collections: asset.__collections ?? [],
      ownerId: asset.sourceProjectId ?? this.projectId,
      extra: { assetVersion: asset.assetVersion ?? null, versionNumber: asset.versionNumber ?? null, primaryType: asset.primaryType ?? null, status: asset.status ?? null, importedFrom: parsed.sourceUrl ?? null },
    });
  }

  async collections() {
    if (!this.collectionsCache) await this.listModels();
    return this.collectionsCache;
  }

  versionPath(model) {
    const version = model.extra?.assetVersion;
    if (!version) throw new ApiError('Unity', 404, 'NO_VERSION', 'This asset has no version to read.');
    return `/projects/${this.projectId}/assets/${encodeURIComponent(model.sourceId)}/versions/${encodeURIComponent(version)}`;
  }

  /** The files of the asset's source dataset (folders kept), the 3D model among them as main. */
  async download(model, { dir, onProgress = () => {}, signal } = {}) {
    const versionPath = this.versionPath(model);
    const datasets = [];
    for await (const d of this.pages(`${versionPath}/datasets`, { signal })) datasets.push(d);
    const first = pickSourceDataset(datasets);
    const order = [first, ...datasets.filter((d) => d !== first && !isPreview(d))].filter(Boolean);

    let dataset = null;
    let files = [];
    for (const d of order) {
      const found = [];
      for await (const f of this.pages(`${versionPath}/datasets/${encodeURIComponent(d.datasetId)}/files`, { signal })) {
        if (/^draft$/i.test(f.status ?? '')) continue; // Undocumented status: made but never finalized
        found.push(f);
      }
      if (found.some((f) => rank(f.filePath) < Infinity)) {
        dataset = d;
        files = found;
        break;
      }
    }
    if (!dataset) throw new ApiError('Unity', 415, 'NO_MODEL_FILE', 'This asset has no 3D model file to copy.');

    const total = files.reduce((sum, f) => sum + (Number(f.fileSize) || 0), 0) || model.sizeBytes || 0;
    const out = [];
    let done = 0;
    for (const f of files) {
      const name = safeRelative(f.filePath);
      const path = join(dir, ...name.split('/'));
      const urlPath = `${versionPath}/datasets/${encodeURIComponent(dataset.datasetId)}/files/${pathParam(f.filePath)}/download-url`;
      // A link lasts ten minutes: a fresh one for every attempt.
      await withRetries(
        async () => {
          const { url } = await this.get(urlPath, { signal });
          if (!url) throw new ApiError('Unity', 404, 'NO_DOWNLOAD', `Unity gave no link for ${f.filePath}.`);
          try {
            await downloadToFile(url, path, { service: 'Unity', signal, expectedBytes: Number(f.fileSize) || null, onProgress: (got) => onProgress(done + got, total) });
          } catch (error) {
            if (error.status === 403 || error.code === 'DOWNLOAD_INCOMPLETE') throw Object.assign(error, { code: 'NETWORK_ERROR' }); // retried
            throw error;
          }
        },
        { signal },
      );
      const { size } = await stat(path);
      done += size;
      out.push({ path, name, sizeBytes: size, mainFlag: f.mainFile === true });
    }

    const models = out.filter((f) => rank(f.name) < Infinity).sort((a, b) => rank(a.name) - rank(b.name));
    const main = (models.find((f) => f.mainFlag) ?? models[0]).name;
    const note = models.length > 1 ? `${models.length} model files in this asset; ${main.split('/').pop()} opens it.` : null;

    let thumbnail = null;
    if (model.thumbnail && /^https?:/.test(model.thumbnail)) {
      const ext = extOf(fileNameFromUrl(model.thumbnail, 'thumbnail.png')) || '.png';
      thumbnail = join(dir, `thumbnail${/^\.(png|jpe?g|webp|gif)$/.test(ext) ? ext : '.png'}`);
      await downloadToFile(model.thumbnail, thumbnail, { service: 'Unity', signal }).catch(() => (thumbnail = null));
    }
    return { files: out.map(({ mainFlag, ...f }) => f), main, format: 'original', thumbnail, note };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model, { includeTags = true } = {}) {
    const description = descriptionWithFooter(model, { limit: DESCRIPTION_LIMIT, include: { tags: !includeTags } });
    const tags = includeTags ? model.tags : [];
    const fields = [
      row('name', model.name, 'name', 'kept'),
      row('description', summarize(model.description), 'description', 'kept', 'Followed by a line with what Asset Manager has no field for.'),
      row('tags', summarize(model.tags), includeTags ? 'tags' : 'description', model.tags.length && !includeTags ? 'moved' : 'kept'),
      row('categories', summarize(model.categories), 'description', model.categories.length ? 'moved' : 'kept'),
      row('license', summarize(model.license), 'description', model.license ? 'moved' : 'kept', 'Asset Manager has no license field.'),
      row('noAI', model.noAI || null, 'description', model.noAI ? 'moved' : 'kept'),
      row('attribution', model.attribution, 'description', model.attribution ? 'moved' : 'kept'),
      row('source', model.url, 'description', 'moved', 'Where it came from.'),
      row('collections', summarize(model.collections), 'collections', 'kept', 'Collections of the same path in the project; a / makes a collection inside another.'),
      row('thumbnail', model.thumbnail ? 'image' : null, null, model.thumbnail ? 'dropped' : 'kept', 'Unity makes its own preview of an asset with one 3D file.'),
      row('visibility', model.visibility, 'project', model.visibility && model.visibility !== 'private' ? 'changed' : 'kept', 'Assets are seen by the project’s members.'),
      row('createdAt', model.createdAt, null, model.createdAt ? 'dropped' : 'kept'),
    ];
    return { payload: { name: model.name, description, tags, primaryType: MODEL_TYPE }, fields, warnings: [] };
  }

  /** A new 3D Model asset with every file of the package in its source dataset, then submitted. */
  async upload(pkg, model, { onProgress = () => {}, signal, includeTags } = {}) {
    if (!this.account) await this.connect();
    if (!pkg.files?.length) throw new ApiError('app', 415, 'UNSUPPORTED_FORMAT', 'There is no file to upload.');
    const { payload } = this.mapFields(model, { includeTags });
    const files = [];
    for (const f of pkg.files) files.push({ ...f, filePath: safeRelative(f.name), sizeBytes: f.sizeBytes ?? (await stat(f.path)).size });
    const total = files.reduce((sum, f) => sum + f.sizeBytes, 0);

    const created = await this.post(`/projects/${this.projectId}/assets`, { name: payload.name, description: payload.description, tags: payload.tags, primaryType: payload.primaryType }, { signal });
    const { assetId, assetVersion } = created;
    if (!assetId || !assetVersion) throw new ApiError('Unity', 502, 'NO_ASSET', 'Unity made no asset.', { details: created });
    const versionPath = `/projects/${this.projectId}/assets/${encodeURIComponent(assetId)}/versions/${encodeURIComponent(assetVersion)}`;

    let dataset = pickSourceDataset(created.datasets ?? []);
    if (!dataset) {
      const listed = [];
      for await (const d of this.pages(`${versionPath}/datasets`, { signal })) listed.push(d);
      dataset = pickSourceDataset(listed);
    }
    if (!dataset) dataset = { datasetId: (await this.post(`${versionPath}/datasets`, { name: 'Sources' }, { signal })).datasetId };
    const filesPath = `${versionPath}/datasets/${encodeURIComponent(dataset.datasetId)}/files`;

    let sent = 0;
    for (const f of files) {
      const { status, data } = await this.call('POST', filesPath, { body: { filePath: f.filePath, fileSize: f.sizeBytes, mainFile: f.name === pkg.main }, signal });
      let url = status === 206 ? null : data.uploadUrl;
      const fresh = async () => (await this.get(`${filesPath}/${pathParam(f.filePath)}/upload-url`, { query: { fileSize: f.sizeBytes }, signal })).url;
      const before = sent;
      await withRetries(
        async (attempt) => {
          if (!url || attempt > 0) url = await fresh(); // a link lasts an hour; a new one after a failure
          await putBlob(url, f.path, f.sizeBytes, { signal, onBytes: (n) => onProgress(before + n, total) });
        },
        { signal },
      );
      sent += f.sizeBytes;
      onProgress(sent, total);
      await this.post(`${filesPath}/${pathParam(f.filePath)}/finalize`, undefined, { signal });
    }

    if (this.submit) {
      // Submits now, or once the preview generation started by finalize is over.
      await this.post(`${versionPath}/autosubmit`, { changeLog: 'Copied with Model Mover' }, { signal }).catch((error) => {
        if (error.status >= 500 || error.code === 'NETWORK_ERROR') throw error; // the files are in; a refused submit leaves a draft
      });
    }
    return { id: assetId, url: this.assetUrl(assetId), pending: false, sizeBytes: total, fileName: pkg.main.split('/').pop(), assetVersion };
  }

  async exists(assetId) {
    for await (const asset of this.search({ includeQuery: { assetId } }, { includeFields: ['name'] })) if (asset.assetId === assetId) return true;
    return false;
  }

  /** After an upload whose answer was lost: the newest asset of the same name made since `since`. */
  async findUploaded(model, { since } = {}) {
    const after = since ? Date.parse(since) - 60_000 : 0;
    let best = null;
    for await (const a of this.search({ includeQuery: { name: { type: 'exact-match', value: model.name } } }, { includeFields: ['name', 'created'] })) {
      if (a.name !== model.name || (after && !(Date.parse(a.created) >= after))) continue;
      if (!best || Date.parse(a.created) > Date.parse(best.created)) best = a;
    }
    return best ? { id: best.assetId, url: this.assetUrl(best.assetId), pending: false } : null;
  }

  /** Collections of the same paths in the project (made, segment by segment, when missing), holding the moved assets. */
  async ensureCollections(collections) {
    if (!this.account) await this.connect();
    const existing = new Set((await this.projectCollections()).map((c) => c.path));
    const made = [];
    for (const collection of collections) {
      if (!collection.destIds?.length) continue;
      const segments = String(collection.name).split('/').map((s) => s.replace(/%/g, '-').trim()).filter(Boolean);
      if (!segments.length) continue;
      let parent = null;
      for (const name of segments) {
        const path = parent ? `${parent}/${name}` : name;
        if (!existing.has(path)) {
          const data = await this.post(`/projects/${this.projectId}/collections`, { name, ...(parent ? { parentPath: parent } : {}), ...(path === segments.join('/') && collection.description ? { description: collection.description } : {}) });
          existing.add(data.path || path);
        }
        parent = path;
      }
      for (let i = 0; i < collection.destIds.length; i += PAGE) {
        await this.post(`/projects/${this.projectId}/collections/${pathParam(parent)}/assets`, { assetIds: collection.destIds.slice(i, i + PAGE) });
      }
      made.push({ name: parent, id: parent, models: collection.destIds.length });
    }
    return { made };
  }
}

/** PUTs a whole file to a signed Azure Blob URL (no auth header: the URL is signed). */
async function putBlob(url, path, size, { signal, onBytes = () => {} } = {}) {
  let sent = 0;
  async function* chunks() {
    for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
      sent += chunk.length;
      onBytes(sent);
      yield chunk;
    }
  }
  let response;
  try {
    response = await fetch(url, {
      method: 'PUT',
      headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'application/octet-stream', 'content-length': String(size) },
      body: size > 0 ? chunks() : Buffer.alloc(0),
      duplex: 'half',
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('Unity storage', 0, 'NETWORK_ERROR', `The upload to Unity was interrupted: ${error.cause?.code ?? error.message}`);
  }
  await response.arrayBuffer().catch(() => {});
  if (!response.ok) {
    // An expired link answers 403: retried with a fresh one.
    const code = response.status === 403 ? 'NETWORK_ERROR' : statusCode(response.status);
    throw new ApiError('Unity storage', response.status, code, `Unity’s storage refused the file (${response.status}).`);
  }
}
