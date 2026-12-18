// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The canonical model record every provider speaks, and the conversions around it: the description
// footer that carries what a platform has no field for, Sketchfab's tag rules, the model.json sidecar
// of the folder layouts (Local, S3), and packaging a model's files into one upload.

import { extname, join } from 'node:path';
import { stat } from 'node:fs/promises';
import { licenseText, resolveLicense } from './licenses.js';
import { safeName, shortHash } from '../util.js';
import { writeZip } from '../zip.js';
import { ApiError } from '../http.js';

export const APP_SOURCE = 'modelmover';
/** What v1.0 called itself; uploads made by it are still recognised as ours. */
export const LEGACY_APP_SOURCE = 'sketchfab-to-lepoly';
export const SIDECAR_SCHEMA = 'modelmover/model@1';
/** What v1.0 wrote in model.json. Still read as ours. */
export const LEGACY_SIDECAR_SCHEMA = 'sketchfab-to-lepoly/model@1';
/** Whether a parsed model.json is one of ours (any version), or at least names its model. */
export const isSidecar = (json) => Boolean(json?.schema === SIDECAR_SCHEMA || json?.schema === LEGACY_SIDECAR_SCHEMA || json?.name);

/** Extensions that are a 3D model on their own (a .zip is a packed model). */
export const MODEL_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.ply', '.usdz', '.usda', '.usdc', '.blend', '.3mf', '.step', '.stp', '.iges', '.igs', '.dae', '.3ds', '.abc', '.x3d', '.wrl', '.zip'];

export const PLATFORM_NAMES = { sketchfab: 'Sketchfab', lepoly: 'Lepoly', local: 'a local folder', s3: 'S3 storage', scenario: 'Scenario', polycam: 'Polycam', echo3d: 'echo3D', fab: 'Fab', cgtrader: 'CGTrader', aps: 'Autodesk Platform Services', huggingface: 'Hugging Face', cesium: 'Cesium ion', meshy: 'Meshy', tripo: 'Tripo', rodin: 'Hyper3D Rodin', gdrive: 'Google Drive', dropbox: 'Dropbox', unity: 'Unity Asset Manager', thingiverse: 'Thingiverse', myminifactory: 'MyMiniFactory' };

/**
 * @typedef {object} CanonicalModel
 * @property {string} sourceProvider  provider id ('sketchfab', 'lepoly', 'local', 's3', 'scenario', 'polycam', 'echo3d')
 * @property {string} sourceId        the model's id on its platform (Sketchfab uid, Lepoly asset id, relative path, key)
 * @property {string} name
 * @property {string} description     the model's own text (a footer this app wrote is parsed out)
 * @property {string[]} tags
 * @property {string[]} categories
 * @property {{id: string, label: string, url: string|null}|null} license
 * @property {string|null} url        where the model lives on its platform
 * @property {number|null} sizeBytes  of the file that would be downloaded by default, when known
 * @property {Record<string, {sizeBytes: number|null}>} formats  what the source can hand over
 * @property {string|null} thumbnail  an image URL or a local path
 * @property {string|null} createdAt  ISO date
 * @property {boolean} noAI           the author opted out of AI training ("NoAI")
 * @property {string|null} attribution  author credit ("Name (profile url)")
 * @property {string[]} collections   names of the collections holding it
 * @property {string|null} visibility 'public' · 'private' · 'draft' · null when unknown
 * @property {string|null} ownerId    the account that owns it, for the ownership guard
 * @property {object} extra           provider-specific fields, kept in the sidecar
 */

/** Fills the gaps of a model record so every field has its type. */
export function canonicalModel(fields) {
  const tags = [...new Set((fields.tags ?? []).map((t) => String(t).trim()).filter(Boolean))];
  return {
    sourceProvider: fields.sourceProvider,
    sourceId: String(fields.sourceId),
    name: String(fields.name ?? '').trim() || 'Untitled model',
    description: fields.description ?? '',
    tags,
    categories: [...new Set((fields.categories ?? []).map((c) => String(c).trim()).filter(Boolean))],
    license: resolveLicense(fields.license),
    url: fields.url ?? null,
    sizeBytes: Number.isFinite(fields.sizeBytes) ? fields.sizeBytes : null,
    formats: fields.formats ?? {},
    thumbnail: fields.thumbnail ?? null,
    createdAt: fields.createdAt ?? null,
    noAI: Boolean(fields.noAI ?? tags.some((t) => /^no-?ai$/i.test(t))),
    attribution: fields.attribution ?? null,
    collections: [...new Set(fields.collections ?? [])],
    visibility: fields.visibility ?? null,
    ownerId: fields.ownerId ?? null,
    extra: fields.extra ?? {},
  };
}

/** The key of a model in the transfer manifest: provider, scope (library, bucket, folder) and id. */
export const modelKey = (provider, scope, id) => `${provider}|${scope ?? ''}|${id}`;

// ---- description footer ------------------------------------------------------------------------

const FOOTER = /\n*\*Imported from ([^*]*)\*\s*$/;

/**
 * The facts a platform has no field for, as one italic line:
 * "*Imported from [Sketchfab](url) · By Ann · Tags: a, b · Categories: c · License: CC Attribution · NoAI*".
 * Matches the line the Sketchfab → Lepoly migration has always written, so either can read the other.
 */
export function footerFacts(model, { include = {} } = {}) {
  const want = { source: true, attribution: true, tags: true, categories: true, license: true, noAI: true, ...include };
  const platform = model.sourceProvider === 'local' ? 'Local folder' : model.sourceProvider === 's3' ? 'S3' : PLATFORM_NAMES[model.sourceProvider] ?? model.sourceProvider ?? 'elsewhere';
  const facts = [];
  if (want.source) facts.push(`Imported from ${model.url && /^https?:/.test(model.url) ? `[${platform}](${model.url})` : platform}`);
  if (want.attribution && model.attribution) facts.push(`By ${model.attribution}`);
  const tags = want.noAI && model.noAI ? (model.tags ?? []).filter((t) => !/^no-?ai$/i.test(t)) : model.tags ?? [];
  if (want.tags && tags.length) facts.push(`Tags: ${tags.join(', ')}`);
  if (want.categories && model.categories?.length) facts.push(`Categories: ${model.categories.join(', ')}`);
  if (want.license && model.license) facts.push(`License: ${licenseText(model.license)}`);
  if (want.noAI && model.noAI) facts.push('NoAI');
  for (const extra of include.extraFacts ?? []) facts.push(extra);
  return facts;
}

/** The model's own description followed by the footer, cut to `limit` characters (the own text gives way). */
export function descriptionWithFooter(model, { limit = 5000, include } = {}) {
  const facts = footerFacts(model, { include });
  const footer = facts.length ? `*${facts.join(' · ')}*` : '';
  const own = (model.description ?? '').replace(/\r\n/g, '\n').trim();
  if (!footer) return own.length > limit ? `${own.slice(0, limit - 1).trimEnd()}…` : own;
  const room = limit - footer.length - 2;
  if (room < 0) return footer.slice(0, limit);
  const body = own.length > room ? `${own.slice(0, Math.max(0, room - 1)).trimEnd()}…` : own;
  return body ? `${body}\n\n${footer}` : footer;
}

/**
 * Reads a footer this app wrote back out of a description.
 * Returns { description, sourceUrl, sourcePlatform, attribution, tags, categories, license, noAI } (fields absent when not in it).
 */
export function parseFooter(text) {
  const match = FOOTER.exec(text ?? '');
  if (!match) return { description: text ?? '' };
  const result = { description: (text ?? '').slice(0, match.index).trimEnd() };
  const [first, ...rest] = match[1].split(' · ');
  const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(first.trim());
  result.sourcePlatform = link ? link[1] : first.trim();
  if (link) result.sourceUrl = link[2];
  for (const fact of rest) {
    const [label, ...value] = fact.split(': ');
    const joined = value.join(': ').trim();
    if (fact === 'NoAI') result.noAI = true;
    else if (fact.startsWith('By ')) result.attribution = fact.slice(3).trim();
    else if (label === 'Tags') result.tags = joined.split(', ').filter(Boolean);
    else if (label === 'Categories') result.categories = joined.split(', ').filter(Boolean);
    else if (label === 'License') result.license = joined;
  }
  return result;
}

// ---- Sketchfab tags ----------------------------------------------------------------------------

export const SKETCHFAB_TAG_LIMITS = { count: 42, length: 48 };

/**
 * Tags as Sketchfab takes them: slugs (lower-case letters, digits and hyphens), at most 48
 * characters each and 42 in all. Returns { tags, changed: [{ from, to }], dropped: [tag] }.
 */
export function sketchfabTags(tags, { noAI = false } = {}) {
  const out = [];
  const changed = [];
  const dropped = [];
  const wanted = [...tags];
  if (noAI && !wanted.some((t) => /^no-?ai$/i.test(t))) wanted.unshift('noai');
  for (const tag of wanted) {
    const slug = String(tag)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, SKETCHFAB_TAG_LIMITS.length)
      .replace(/-+$/, '');
    if (!slug) {
      dropped.push(tag);
      continue;
    }
    if (out.includes(slug)) continue;
    if (out.length >= SKETCHFAB_TAG_LIMITS.count) {
      dropped.push(tag);
      continue;
    }
    if (slug !== tag) changed.push({ from: tag, to: slug });
    out.push(slug);
  }
  return { tags: out, changed, dropped };
}

/** Sketchfab's categories (slug → name), from GET https://api.sketchfab.com/v3/categories (December 2026). */
export const SKETCHFAB_CATEGORIES = {
  'animals-pets': 'Animals & Pets',
  architecture: 'Architecture',
  'art-abstract': 'Art & Abstract',
  'cars-vehicles': 'Cars & Vehicles',
  'characters-creatures': 'Characters & Creatures',
  'cultural-heritage-history': 'Cultural Heritage & History',
  'electronics-gadgets': 'Electronics & Gadgets',
  'fashion-style': 'Fashion & Style',
  'food-drink': 'Food & Drink',
  'furniture-home': 'Furniture & Home',
  music: 'Music',
  'nature-plants': 'Nature & Plants',
  'news-politics': 'News & Politics',
  people: 'People',
  'places-travel': 'Places & Travel',
  'science-technology': 'Science & Technology',
  'sports-fitness': 'Sports & Fitness',
  'weapons-military': 'Weapons & Military',
};

/** The Sketchfab category slug for a category name or slug, or null. */
export function sketchfabCategory(category) {
  const wanted = String(category).toLowerCase().trim();
  for (const [slug, name] of Object.entries(SKETCHFAB_CATEGORIES)) if (wanted === slug || wanted === name.toLowerCase()) return slug;
  return null;
}

// ---- model.json sidecar ------------------------------------------------------------------------

/** The model.json written beside a model's files by the folder layouts. */
export function toSidecar(model, { files, main, thumbnail = null, collections } = {}) {
  return {
    schema: SIDECAR_SCHEMA,
    name: model.name,
    description: model.description ?? '',
    tags: model.tags ?? [],
    categories: model.categories ?? [],
    license: model.license ?? null,
    noAI: Boolean(model.noAI),
    attribution: model.attribution ?? null,
    visibility: model.visibility ?? null,
    createdAt: model.createdAt ?? null,
    collections: collections ?? model.collections ?? [],
    source: { provider: model.sourceProvider, id: model.sourceId, url: model.url ?? null },
    main: main ?? null,
    files: files ?? [],
    thumbnail,
    transferredAt: new Date().toISOString(),
    transferredBy: APP_SOURCE,
    extra: model.extra ?? {},
  };
}

const asList = (value) => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;]/) : []).map((v) => String(v).trim()).filter(Boolean);

/**
 * Canonical fields from a sidecar: model.json of this app, or a hand-written JSON with any of
 * name/title, description, tags (array or "a, b"), categories, license, noAI, attribution/author,
 * createdAt, collections, url.
 */
export function fromSidecar(json = {}) {
  if (!json || typeof json !== 'object') return {};
  const out = {};
  const name = json.name ?? json.title;
  if (name) out.name = String(name);
  if (typeof json.description === 'string') out.description = json.description;
  if (json.tags !== undefined) out.tags = asList(json.tags);
  if (json.categories !== undefined) out.categories = asList(json.categories);
  if (json.license !== undefined) out.license = json.license;
  if (json.noAI !== undefined || json.noai !== undefined) out.noAI = Boolean(json.noAI ?? json.noai);
  const attribution = json.attribution ?? json.author;
  if (attribution) out.attribution = typeof attribution === 'string' ? attribution : attribution.name ?? null;
  if (json.createdAt) out.createdAt = json.createdAt;
  if (json.collections !== undefined) out.collections = asList(json.collections);
  if (json.visibility) out.visibility = json.visibility;
  if (json.url) out.url = json.url;
  if (json.source && typeof json.source === 'object') out.origin = json.source;
  if (json.extra && typeof json.extra === 'object') out.extra = json.extra;
  return out;
}

/** The folder name of a model in a folder layout; a hash keeps two models of one name apart. */
export function folderName(model, { withHash = false } = {}) {
  const base = safeName(model.name);
  return withHash ? `${base}-${shortHash(`${model.sourceProvider}|${model.sourceId}`).slice(0, 8)}` : base;
}

// ---- packaging ---------------------------------------------------------------------------------

/**
 * @typedef {object} ModelPackage  what a source's download() hands over
 * @property {{path: string, name: string, sizeBytes: number}[]} files  name: path inside the model (may hold folders)
 * @property {string} main          name of the file a viewer opens
 * @property {string} format        'glb', 'gltf', 'obj', 'original', 'zip'…
 * @property {string|null} thumbnail  a local image path, when the source has one
 * @property {string|null} note     a line for the card ("No GLB, sent the original")
 */

const extOf = (name) => extname(String(name)).toLowerCase();

/** Whether a destination's accepted list (['.glb', …] or ['*']) takes a file name. */
export const accepts = (accept, name) => accept.includes('*') || accept.includes(extOf(name));

/**
 * The one file to upload for a package: the file itself, or a stored zip of all of them when the
 * model is several files (glTF + bin + textures, OBJ + MTL + textures). Throws UNSUPPORTED_FORMAT
 * when the destination takes neither.
 */
export async function singleFile(pkg, accept, workDir) {
  if (pkg.files.length === 1 && accepts(accept, pkg.files[0].name)) {
    const [file] = pkg.files;
    return { path: file.path, fileName: file.name.split('/').pop(), sizeBytes: file.sizeBytes ?? (await stat(file.path)).size, packed: false };
  }
  if (pkg.files.length > 1 && accepts(accept, 'x.zip')) {
    const base = pkg.main.split('/').pop().replace(/\.[^.]+$/, '') || 'model';
    const out = join(workDir, 'packed', `${safeName(base)}.zip`);
    const { sizeBytes } = await writeZip(out, pkg.files.map((f) => ({ path: f.path, name: f.name })));
    return { path: out, fileName: `${safeName(base)}.zip`, sizeBytes, packed: true };
  }
  const names = pkg.files.map((f) => extOf(f.name)).join(', ');
  throw new ApiError('app', 415, 'UNSUPPORTED_FORMAT', `The destination doesn't take ${pkg.files.length > 1 ? `a model in several files (${names})` : `${extOf(pkg.main) || 'this'} files`}.`);
}

/** Totals a package's bytes. */
export const packageBytes = (pkg) => pkg.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);

// ---- mapping report ----------------------------------------------------------------------------

/**
 * One row of a mapping report: what a field of the source becomes on the destination.
 *   how: 'kept' (same field), 'changed' (same field, altered), 'moved' (into another field, usually
 *        the description), 'sidecar' (only in model.json), 'dropped' (nowhere)
 */
export const row = (field, value, to, how, note = null) => ({ field, value, to, how, note });

export const summarize = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.length ? value.join(', ') : null;
  if (typeof value === 'object') return value.label ?? value.id ?? JSON.stringify(value);
  const text = String(value);
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
};
