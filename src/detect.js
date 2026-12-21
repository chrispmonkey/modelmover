// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// What is already on the destination: one listing of it, an index in memory, and for each source
// model the copy found there, if any. Two kinds, never mixed up:
//
//   exact     The copy says where it came from, in what Model Mover writes on every upload: the line
//             "*Imported from [Sketchfab](https://sketchfab.com/3d-models/…-<uid>) · …*" at the end
//             of a description (lepoly, Sketchfab, Cesium ion, echo3D, Thingiverse, MyMiniFactory,
//             Scenario, Unity), or "source": { provider, id, url } in the model.json beside a folder
//             copy (a local folder, S3, Google Drive, Dropbox, Hugging Face, APS). The source's id or
//             address has to be in it: a name alone is never exact.
//   probable  A copy made before that line existed, or by hand: no origin, but the same name (letters
//             and digits, any case, a file extension or a "-0f7c0ef4" id suffix aside) and, where both
//             sides know them, a size within 5 % ("strong") or no size to compare ("weak"). A face
//             count that differs rules it out. Shown to the user, never skipped without them seeing it.
//
// Copies that name an origin are only ever exact matches: a copy of another model never stands in as
// a "probably" for this one.

import { parseFooter } from './providers/metadata.js';
import { formatBytes } from './util.js';

const GENERIC = new Set(['', 'untitled', 'untitled model', 'untitled scene', 'model', 'scene', 'new model', 'object', 'mesh', 'test', 'export']);
const EXTENSION = /\.(glb|gltf|obj|fbx|stl|ply|usdz|usda|usdc|blend|3mf|step|stp|iges|igs|dae|3ds|abc|x3d|wrl|zip)$/i;
export const SIZE_TOLERANCE = 0.05;
export const FACE_TOLERANCE = 0.02;
/** Past this many models on the destination, the rest isn't looked at (the check says so). */
export const INDEX_LIMIT = 50_000;

/**
 * A name as the "probably" match compares it: accents, case, punctuation and spacing aside, without
 * a model file's extension or the "-0f7c0ef4" a folder copy adds (8 or 32 hex characters, at least
 * one a letter, so "Chair-20241231" keeps its date).
 */
export function normalizeName(name) {
  let text = String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim();
  text = text.replace(EXTENSION, '');
  text = text.replace(/[-_ .]([0-9a-f]{32}|[0-9a-f]{8})$/i, (whole, hex) => (/[a-f]/i.test(hex) ? '' : whole));
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** An address as compared: no scheme, no www., no query or fragment, no trailing slash, lower case. */
export function normalizeUrl(url) {
  try {
    const u = new URL(String(url));
    return `${u.host.replace(/^www\./i, '')}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return String(url ?? '').trim().toLowerCase();
  }
}

/** The long words of an address (ids, slugs and the id at the end of a slug), lower case. */
function urlTokens(url) {
  let path;
  try {
    path = new URL(String(url)).pathname;
  } catch {
    path = String(url ?? '');
  }
  const out = new Set();
  for (const segment of path.split('/')) {
    const decoded = (() => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })().toLowerCase();
    if (decoded.length >= 10) out.add(decoded);
    for (const part of decoded.split(/[^a-z0-9]+/)) if (part.length >= 10) out.add(part);
  }
  return out;
}

/**
 * Where a destination model says it came from: { provider, id, url } (any of them may be null), or
 * null when it says nothing a source model can be found by.
 */
export function originOf(model) {
  const extra = model?.extra ?? {};
  const origin = extra.origin && typeof extra.origin === 'object' ? extra.origin : null;
  const url = origin?.url ?? extra.importedFrom ?? extra.sourceUrl ?? parseFooter(model?.description ?? '').sourceUrl ?? null;
  const id = origin?.id !== undefined && origin?.id !== null && String(origin.id) ? String(origin.id) : null;
  const provider = origin?.provider ? String(origin.provider) : null;
  if (!id && !(url && /^https?:/i.test(url))) return null;
  return { provider, id, url: url && /^https?:/i.test(url) ? String(url) : null };
}

const add = (map, key, value) => {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

const finite = (n) => (Number.isFinite(n) && n > 0 ? n : null);

/** The destination's models, indexed: by origin (provider + id), address, the ids in an address, and name. */
export function buildIndex(destModels, { limit = INDEX_LIMIT } = {}) {
  const index = { size: 0, capped: false, byOrigin: new Map(), byUrl: new Map(), byToken: new Map(), byName: new Map() };
  for (const model of destModels ?? []) {
    if (index.size >= limit) {
      index.capped = true;
      break;
    }
    index.size++;
    const entry = {
      id: String(model.sourceId ?? model.id),
      name: String(model.name ?? ''),
      url: /^https?:/i.test(model.url ?? '') ? model.url : null,
      sizeBytes: finite(model.sizeBytes),
      faceCount: finite(model.extra?.faceCount ?? model.faceCount),
    };
    const origin = originOf(model);
    if (origin) {
      if (origin.provider && origin.id) add(index.byOrigin, `${origin.provider}|${origin.id}`, entry);
      if (origin.url) {
        add(index.byUrl, normalizeUrl(origin.url), entry);
        for (const token of urlTokens(origin.url)) add(index.byToken, token, entry);
      }
      continue;
    }
    const name = normalizeName(entry.name);
    if (!GENERIC.has(name)) add(index.byName, name, entry);
  }
  return index;
}

const near = (a, b, tolerance) => Math.abs(a - b) / Math.max(a, b) <= tolerance;

/**
 * The copy of `model` (a canonical source model) on the destination, or null:
 * { kind: 'exact' | 'probable', strength: 'strong' | 'weak' (probable only), destId, destName, destUrl, reason }.
 * `rejected`: destination ids the user said are not this model.
 */
export function findCopy(index, model, { sourceProvider = model?.sourceProvider, rejected = null } = {}) {
  const ok = (entry) => !rejected?.has(entry.id);
  const id = String(model.sourceId ?? '');
  const exact = [
    ...(index.byOrigin.get(`${sourceProvider}|${id}`) ?? []),
    ...(model.url && /^https?:/i.test(model.url) ? index.byUrl.get(normalizeUrl(model.url)) ?? [] : []),
    ...(id.length >= 10 ? index.byToken.get(id.toLowerCase()) ?? [] : []),
  ].find(ok);
  if (exact) return { kind: 'exact', strength: null, destId: exact.id, destName: exact.name, destUrl: exact.url, reason: 'It says it was copied from this model.' };

  const name = normalizeName(model.name);
  if (GENERIC.has(name)) return null;
  const size = finite(model.sizeBytes);
  const faces = finite(model.extra?.faceCount ?? model.faceCount);
  let best = null;
  for (const entry of index.byName.get(name) ?? []) {
    if (!ok(entry)) continue;
    if (faces && entry.faceCount && !near(faces, entry.faceCount, FACE_TOLERANCE)) continue;
    const sized = size && entry.sizeBytes;
    const strong = Boolean((sized && near(size, entry.sizeBytes, SIZE_TOLERANCE)) || (faces && entry.faceCount));
    const distance = sized ? Math.abs(size - entry.sizeBytes) / Math.max(size, entry.sizeBytes) : 1;
    if (!best || (strong && !best.strong) || (strong === best.strong && distance < best.distance)) best = { entry, strong, distance, sized };
  }
  if (!best) return null;
  const { entry, strong, sized } = best;
  const reason = strong
    ? sized
      ? 'Same name and size.'
      : 'Same name and face count.'
    : sized
      ? `Same name, but ${formatBytes(size)} here and ${formatBytes(entry.sizeBytes)} there.`
      : 'Same name; no size to compare.';
  return { kind: 'probable', strength: strong ? 'strong' : 'weak', destId: entry.id, destName: entry.name, destUrl: entry.url, reason };
}

/** findCopy for each model: Map(sourceId → match). `rejected`: Map(sourceId → Set(destId)). */
export function findCopies(index, models, { sourceProvider, rejected = new Map() } = {}) {
  const out = new Map();
  for (const model of models) {
    const match = findCopy(index, model, { sourceProvider: sourceProvider ?? model.sourceProvider, rejected: rejected.get(String(model.sourceId)) ?? null });
    if (match) out.set(String(model.sourceId), match);
  }
  return out;
}

/** Whether Model Mover can look at what a destination holds. */
export const canLook = (provider) => typeof provider?.existingModels === 'function' || (provider?.capabilities?.source === true && typeof provider?.listModels === 'function');

/**
 * Lists the destination once (bounded by `timeoutMs` and `limit`, stopped by `signal`) and indexes it.
 * Resolves with { index, looked, capped, at } or null when the destination can't be listed.
 */
export async function lookAtDestination(provider, { signal, onProgress = () => {}, timeoutMs = 120_000, limit = INDEX_LIMIT, libraryId } = {}) {
  if (!canLook(provider)) return null;
  const timeout = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const listing =
    typeof provider.existingModels === 'function'
      ? provider.existingModels({ signal: stop, onProgress, limit, ...(libraryId ? { libraryId } : {}) })
      : provider.listModels({ signal: stop });
  const aborted = new Promise((_, reject) => {
    const fail = () => reject(stop.reason?.name === 'TimeoutError' || timeout.aborted ? Object.assign(new Error(`${provider.name} took too long to list its models.`), { code: 'CHECK_TIMEOUT' }) : Object.assign(new Error('The check was stopped.'), { code: 'CHECK_CANCELLED' }));
    if (stop.aborted) fail();
    else stop.addEventListener('abort', fail, { once: true });
  });
  listing.catch(() => {}); // a listing that fails after a stop is not news
  const models = await Promise.race([listing, aborted]);
  const index = buildIndex(models, { limit });
  return { index, looked: index.size, capped: index.capped, at: new Date().toISOString() };
}

/**
 * The key of a source and destination (their accounts and scopes; for lepoly, the library) in
 * matches.json, the same in the app, the CLI and the MCP server.
 */
export const pairKey = (source, destination, destScope = destination.scope) => `${source.id}|${source.scope ?? ''}=>${destination.id}|${destScope ?? ''}`;

/** One line for a match, for the CLI and the MCP server. */
export function matchLine(match, where) {
  if (!match) return null;
  const name = match.destName ? `“${match.destName}”` : match.destId;
  return match.kind === 'exact' ? `Already in ${where} as ${name} (${match.destId}).` : `Probably already in ${where} as ${name} (${match.destId}): ${match.reason}`;
}
