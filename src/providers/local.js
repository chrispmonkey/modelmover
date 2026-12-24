// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A folder on this computer (or a .zip of one) as a provider.
//
// Source: every model file under the folder is a model (glb, gltf with its .bin and textures, obj
// with its .mtl and textures, fbx, stl, ply, usdz, blend, 3mf, step…; a .zip is a packed model). Its
// metadata comes from a sidecar: "<file>.json" or "<name>.json" beside it, an entry of a models.json
// at the root keyed by relative path, or the model.json of a folder this app wrote.
//
// Destination: <folder>/<model name>/ holding the model's files, a thumbnail when the source has one,
// and model.json with everything known about it; collections.json at the root lists the collections.

import { copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ApiError } from '../http.js';
import { shortHash, writeJsonAtomic } from '../util.js';
import { extractZip } from '../zip.js';
import { MODEL_EXTENSIONS, canonicalModel, folderName, fromSidecar, modelKey, row, summarize, toSidecar, isSidecar } from './metadata.js';

export const LOCAL_CAPABILITIES = {
  source: true,
  destination: true,
  formats: { in: ['*'], out: ['as stored'] },
  metadata: { name: true, description: true, tags: true, license: true, categories: true, collections: true, versions: false, visibility: true, thumbnail: true, noAI: true },
  idempotent: true, // a model goes to the same folder every time and replaces it whole
  maxFileBytes: null,
  auth: 'folder',
};

export const STATE_DIR_NAME = '.modelmover';
const SKIP_DIRS = new Set(['node_modules', STATE_DIR_NAME, '.sketchfab-to-lepoly', '__MACOSX']); // the second is v1.0's
const SIDECAR_NAMES = new Set(['model.json', 'models.json', 'collections.json', 'manifest.json']);

const toPosix = (path) => path.split(sep).join('/');
const isModelFile = (name) => MODEL_EXTENSIONS.includes(extname(name).toLowerCase()) && !name.startsWith('.');

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The files a glTF or OBJ points at (buffers, textures, materials), as absolute paths that exist. */
export async function companions(file) {
  const ext = extname(file).toLowerCase();
  const dir = dirname(file);
  const found = new Set();
  const add = async (uri) => {
    if (!uri || /^[a-z][a-z0-9+.-]*:/i.test(uri)) return; // data:, http:… stay inside or outside the file
    let decoded = uri;
    try {
      decoded = decodeURIComponent(uri);
    } catch {}
    const path = resolve(dir, decoded);
    if (await exists(path)) found.add(path);
  };
  if (ext === '.gltf') {
    const json = await readJson(file);
    for (const buffer of json?.buffers ?? []) await add(buffer.uri);
    for (const image of json?.images ?? []) await add(image.uri);
  } else if (ext === '.obj') {
    const text = await readFile(file, 'utf8').catch(() => '');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*mtllib\s+(.+?)\s*$/.exec(line);
      if (!m) continue;
      const mtl = resolve(dir, m[1]);
      if (!(await exists(mtl))) continue;
      found.add(mtl);
      const mtlText = await readFile(mtl, 'utf8').catch(() => '');
      for (const l of mtlText.split(/\r?\n/)) {
        const t = /^\s*(map_\w+|bump|disp|decal|norm|refl)\s+(.+?)\s*$/i.exec(l);
        if (!t) continue;
        const parts = t[2].split(/\s+/);
        const name = parts.at(-1); // options (-bm 1 …) come first
        const path = resolve(dirname(mtl), name);
        if (await exists(path)) found.add(path);
      }
    }
  }
  return [...found];
}

/**
 * `name` as a file inside `dir`, links followed, or null. A sidecar is someone else's text: it must
 * not be able to name a file elsewhere on the computer, which a copy would then upload.
 */
async function fileWithin(dir, name) {
  if (typeof name !== 'string' || !name) return null;
  try {
    const path = resolve(dir, name);
    const real = await realpath(path);
    if (!real.startsWith((await realpath(dir)) + sep)) return null;
    return (await stat(real)).isFile() ? path : null;
  } catch {
    return null;
  }
}

export class LocalProvider {
  /** config: { path, cacheDir? } — a folder, or a .zip that is unpacked into cacheDir and read from there. */
  constructor(config = {}) {
    if (!config.path) throw new ApiError('app', 400, 'NO_PATH', 'Choose a folder.');
    this.id = 'local';
    this.name = 'Local folder';
    this.capabilities = { ...LOCAL_CAPABILITIES };
    this.path = resolve(config.path);
    this.cacheDir = config.cacheDir ?? join(tmpdir(), 'modelmover', 'zips');
    this.root = this.path;
    this.scope = this.path;
    this.index = new Map(); // sourceId → { files: [{ path, name }], main, thumbnail }
    this.account = null;
  }

  async connect() {
    if (extname(this.path).toLowerCase() === '.zip') {
      const info = await stat(this.path).catch(() => null);
      if (!info?.isFile()) throw new ApiError('app', 404, 'NOT_FOUND', `There is no zip at ${this.path}.`);
      this.root = join(this.cacheDir, `${basename(this.path, '.zip')}-${shortHash(`${this.path}|${info.size}|${info.mtimeMs}`)}`);
      if (!(await exists(join(this.root, '.unpacked')))) {
        await rm(this.root, { recursive: true, force: true });
        await extractZip(this.path, this.root);
        await writeJsonAtomic(join(this.root, '.unpacked'), { from: this.path });
      }
      this.capabilities = { ...this.capabilities, destination: false }; // a zip is read, not written
    } else {
      await mkdir(this.path, { recursive: true });
    }
    this.account = { id: this.path, name: basename(this.path) };
    return this.account;
  }

  // ---- source --------------------------------------------------------------------------------

  async listModels() {
    if (!this.account) await this.connect();
    this.index.clear();
    const rootMeta = await readJson(join(this.root, 'models.json'));
    const metaFor = (rel) => (Array.isArray(rootMeta) ? rootMeta.find((m) => m.file === rel || m.path === rel) : rootMeta?.[rel]) ?? null;
    const models = [];
    const walk = async (dir) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const names = new Set(entries.map((e) => e.name));
      if (names.has('model.json') && dir !== this.root) {
        const model = await this.folderModel(dir);
        if (model) return models.push(model);
      }
      const claimed = new Set();
      const loose = entries.filter((e) => e.isFile() && isModelFile(e.name));
      // glTF and OBJ first, so the files they point at aren't taken for models of their own.
      loose.sort((a, b) => Number(['.gltf', '.obj'].includes(extname(b.name).toLowerCase())) - Number(['.gltf', '.obj'].includes(extname(a.name).toLowerCase())));
      for (const entry of loose) {
        const file = join(dir, entry.name);
        if (claimed.has(file)) continue;
        const model = await this.looseModel(file, metaFor);
        for (const f of this.index.get(model.sourceId).files) claimed.add(f.path);
        models.push(model);
      }
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) await walk(join(dir, entry.name));
      }
    };
    await walk(this.root);
    models.sort((a, b) => a.sourceId.localeCompare(b.sourceId));
    this.models = models;
    return models;
  }

  /** A folder holding model.json (one this app wrote, or written by hand): one model. */
  async folderModel(dir) {
    const json = await readJson(join(dir, 'model.json'));
    if (!json) return null;
    const files = [];
    const collect = async (d) => {
      for (const entry of await readdir(d, { withFileTypes: true })) {
        const path = join(d, entry.name);
        if (entry.isDirectory()) await collect(path);
        else if (entry.isFile() && !(d === dir && (entry.name === 'model.json' || entry.name === json.thumbnail)) && !entry.name.endsWith('.part')) files.push(path);
      }
    };
    await collect(dir);
    const named = files.map((path) => ({ path, name: toPosix(relative(dir, path)) }));
    const main = named.find((f) => f.name === json.main) ?? named.find((f) => isModelFile(f.name)) ?? named[0];
    if (!main) return null;
    const meta = fromSidecar(json);
    const sourceId = toPosix(relative(this.root, dir));
    const thumbnail = await fileWithin(dir, json.thumbnail);
    this.index.set(sourceId, { files: named, main: main.name, thumbnail });
    const sizes = await Promise.all(named.map((f) => stat(f.path).then((s) => s.size)));
    return canonicalModel({
      sourceProvider: 'local',
      sourceId,
      ...meta,
      url: meta.url ?? meta.origin?.url ?? pathToFileURL(dir).href,
      sizeBytes: sizes.reduce((a, b) => a + b, 0),
      formats: { [extname(main.name).slice(1).toLowerCase() || 'file']: { sizeBytes: sizes.reduce((a, b) => a + b, 0) } },
      thumbnail,
      extra: { ...(meta.extra ?? {}), ...(meta.origin ? { origin: meta.origin } : {}) },
    });
  }

  /** A model file on its own, with the files it points at and an optional sidecar. */
  async looseModel(file, metaFor) {
    const dir = dirname(file);
    const rel = toPosix(relative(this.root, file));
    const base = basename(file, extname(file));
    const sidecar = (await readJson(`${file}.json`)) ?? (await readJson(join(dir, `${base}.json`))) ?? metaFor(rel) ?? {};
    const meta = fromSidecar(sidecar);
    const extras = (await companions(file)).filter((path) => !relative(dir, path).startsWith('..'));
    const files = [file, ...extras].map((path) => ({ path, name: toPosix(relative(dir, path)) }));
    const info = await stat(file);
    const sizes = await Promise.all(files.map((f) => stat(f.path).then((s) => s.size)));
    const thumbnail = await fileWithin(dir, sidecar.thumbnail);
    this.index.set(rel, { files, main: files[0].name, thumbnail });
    return canonicalModel({
      sourceProvider: 'local',
      sourceId: rel,
      name: base.replace(/[_]+/g, ' ').trim(),
      createdAt: (info.birthtime?.getTime() ? info.birthtime : info.mtime).toISOString(),
      ...meta,
      url: meta.url ?? pathToFileURL(file).href,
      sizeBytes: sizes.reduce((a, b) => a + b, 0),
      formats: { [extname(file).slice(1).toLowerCase()]: { sizeBytes: sizes.reduce((a, b) => a + b, 0) } },
      thumbnail,
      extra: { ...(meta.extra ?? {}), ...(meta.origin ? { origin: meta.origin } : {}) },
    });
  }

  /** Collections named in sidecars, plus those of a collections.json at the root. */
  async collections() {
    if (!this.models) await this.listModels();
    const byName = new Map();
    const add = (name, description, id) => {
      if (!byName.has(name)) byName.set(name, { id: name, name, description: description ?? '', modelIds: [] });
      if (id && !byName.get(name).modelIds.includes(id)) byName.get(name).modelIds.push(id);
    };
    for (const model of this.models) for (const name of model.collections) add(name, null, model.sourceId);
    const listed = await readJson(join(this.root, 'collections.json'));
    for (const c of Array.isArray(listed) ? listed : []) {
      add(c.name, c.description, null);
      for (const id of c.models ?? []) if (this.index.has(id)) add(c.name, null, id);
    }
    return [...byName.values()];
  }

  /** The model's files where they are: nothing is copied. */
  async download(model) {
    if (!this.index.has(model.sourceId)) await this.listModels();
    const entry = this.index.get(model.sourceId);
    if (!entry) throw new ApiError('app', 404, 'NOT_FOUND', `${model.sourceId} is no longer in ${this.path}.`);
    const files = await Promise.all(entry.files.map(async (f) => ({ ...f, sizeBytes: (await stat(f.path)).size })));
    return { files, main: entry.main, format: extname(entry.main).slice(1).toLowerCase(), thumbnail: entry.thumbnail, note: null };
  }

  // ---- destination ---------------------------------------------------------------------------

  mapFields(model) {
    const fields = ['name', 'description', 'tags', 'categories', 'license', 'noAI', 'attribution', 'source', 'collections', 'visibility', 'createdAt'].map((field) => {
      const value = field === 'source' ? model.url : model[field];
      return row(field, summarize(value), 'model.json', 'sidecar');
    });
    fields.push(row('thumbnail', model.thumbnail ? 'image' : null, model.thumbnail ? 'thumbnail file' : null, 'kept'));
    return { payload: null, fields, warnings: [] };
  }

  /** The folder a model goes to: its name, or its name and a hash when another model has the name. */
  async folderFor(model) {
    const plain = folderName(model);
    const json = await readJson(join(this.path, plain, 'model.json'));
    const taken = json && !(json.source?.provider === model.sourceProvider && String(json.source?.id) === model.sourceId);
    const occupied = !json && (await exists(join(this.path, plain)));
    return taken || occupied ? folderName(model, { withHash: true }) : plain;
  }

  async upload(pkg, model, { onProgress = () => {} } = {}) {
    const folder = await this.folderFor(model);
    const target = join(this.path, folder);
    const staging = join(this.path, `.incoming-${shortHash(modelKey(model.sourceProvider, '', model.sourceId))}`);
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    const total = pkg.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);
    let done = 0;
    const written = [];
    for (const file of pkg.files) {
      const name = toPosix(file.name).replace(/^(\.\.\/)+/, '');
      if (!name || SIDECAR_NAMES.has(name)) continue;
      const out = join(staging, name);
      if (!resolve(out).startsWith(resolve(staging) + sep)) continue;
      await mkdir(dirname(out), { recursive: true });
      await copyFile(file.path, out);
      done += file.sizeBytes ?? 0;
      onProgress(done, total);
      written.push({ name, sizeBytes: file.sizeBytes ?? (await stat(out)).size, role: name === pkg.main ? 'main' : 'resource' });
    }
    let thumbnail = null;
    if (pkg.thumbnail) {
      thumbnail = `thumbnail${extname(pkg.thumbnail).toLowerCase() || '.jpg'}`;
      if (written.some((f) => f.name === thumbnail)) thumbnail = `model-thumbnail${extname(thumbnail)}`;
      await copyFile(pkg.thumbnail, join(staging, thumbnail)).catch(() => (thumbnail = null));
    }
    await writeJsonAtomic(join(staging, 'model.json'), toSidecar(model, { files: written, main: pkg.main, thumbnail }));
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
    return { id: folder, url: pathToFileURL(target).href, pending: false, sizeBytes: total, fileName: pkg.main };
  }

  async exists(id) {
    const json = await readJson(join(this.path, this.safeId(id), 'model.json'));
    return isSidecar(json);
  }

  safeId(id) {
    const clean = String(id);
    if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\')) throw new ApiError('app', 400, 'BAD_ID', `Not a model folder: ${id}`);
    return clean;
  }

  async removeModel(id) {
    await rm(join(this.path, this.safeId(id)), { recursive: true, force: true });
  }

  /** Writes (merges into) collections.json at the root: [{ name, description, models: [folder] }]. */
  async ensureCollections(collections) {
    const path = join(this.path, 'collections.json');
    const current = (await readJson(path)) ?? [];
    const list = Array.isArray(current) ? current : [];
    for (const c of collections) {
      if (!c.destIds.length) continue;
      let entry = list.find((e) => e.name === c.name);
      if (!entry) list.push((entry = { name: c.name, description: c.description ?? '', models: [] }));
      entry.models = [...new Set([...(entry.models ?? []), ...c.destIds])];
    }
    await writeJsonAtomic(path, list);
    return { made: collections.filter((c) => c.destIds.length).map((c) => ({ name: c.name, id: c.name, models: c.destIds.length })) };
  }
}

