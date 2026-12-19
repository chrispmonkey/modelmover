// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The Lepoly library's catalog, with no DOM: an asset from the API in the shape the cards and rows
// read, the filters (state, format, size, date, versions), their counts, and the sorts. Only fields
// the API returns are used; a filter whose field no asset carries offers nothing.
// web/library.js draws them; test/library-catalog.test.js checks them.

const MB = 1024 ** 2;
const DAY = 24 * 60 * 60 * 1000;

/** The file format of a version: what Lepoly says, else the original file's extension; upper case. */
export function formatOf(version) {
  const stated = version?.original?.format;
  if (stated) return String(stated).replace(/^\./, '').toUpperCase();
  const ext = String(version?.original?.fileName ?? '').match(/\.([a-z0-9]+)(?:\.zip)?$/i)?.[1];
  return ext ? ext.toUpperCase() : null;
}

const num = (n) => (Number.isFinite(Number(n)) && n !== null && n !== '' ? Number(n) : null);

/** An asset of a list (or a search result's asset), as a card. */
export function asCard(asset, extra = {}) {
  const version = extra.version ?? asset.currentVersion ?? null;
  const counts = asset.versionCounts ?? null;
  return {
    id: asset.id,
    name: asset.name ?? 'Untitled',
    thumb: (extra.thumbnails ?? asset.thumbnails)?.['1:1']?.url ?? null,
    version,
    number: num(version?.number),
    processing: version?.processing ?? (version ? 'ready' : null),
    format: formatOf(version),
    sizeBytes: num(version?.original?.sizeBytes),
    faces: num(version?.stats?.triangles ?? asset.stats?.triangles),
    createdAt: asset.createdAt ?? null,
    updatedAt: asset.updatedAt ?? asset.createdAt ?? null,
    versions: counts ? (num(counts.published) ?? 0) + (num(counts.drafts) ?? 0) : null,
    drafts: counts ? num(counts.drafts) ?? 0 : null,
    viewerUrl: extra.viewerUrl ?? asset.viewerUrl ?? null,
    type: asset.type ?? null,
    matchedBy: extra.matchedBy ?? null,
  };
}

/** The state of the current version, for the chips: ready, processing (queued too) or failed. */
export const stateOf = (card) => (!card.version ? 'none' : card.processing === 'failed' ? 'failed' : card.processing && card.processing !== 'ready' ? 'processing' : 'ready');

// The chips: one state at a time. "Has drafts" only shows when Lepoly said how many drafts there are.
export const STATES = [
  ['all', 'All'],
  ['ready', 'Ready'],
  ['processing', 'Processing'],
  ['failed', 'Failed'],
  ['drafts', 'Has drafts'],
];

export const SIZE_BUCKETS = {
  any: { label: 'Any size', test: () => true },
  small: { label: 'Under 10 MB', test: (n) => n != null && n < 10 * MB },
  medium: { label: '10 – 50 MB', test: (n) => n != null && n >= 10 * MB && n <= 50 * MB },
  large: { label: 'Over 50 MB', test: (n) => n != null && n > 50 * MB },
};

export const DATE_BUCKETS = {
  any: { label: 'Updated any time', test: () => true },
  week: { label: 'Past 7 days', test: (age) => age <= 7 * DAY },
  month: { label: 'Past 30 days', test: (age) => age <= 30 * DAY },
  year: { label: 'Past year', test: (age) => age <= 365 * DAY },
  older: { label: 'Over a year ago', test: (age) => age > 365 * DAY },
};

// Versions: from the count when Lepoly gives one, else from the current version's number (a v3 has
// had at least three versions).
const versionsOf = (card) => card.versions ?? card.number;
export const VERSION_BUCKETS = {
  any: { label: 'Any versions', test: () => true },
  one: { label: 'One version', test: (n) => n === 1 },
  several: { label: 'Several versions', test: (n) => n != null && n > 1 },
};

export const DEFAULT_FILTERS = Object.freeze({ query: '', state: 'all', format: 'any', size: 'any', date: 'any', versions: 'any' });

/** Whether anything narrows the list (the search included). */
export const filtered = (f) => Boolean(f.query?.trim()) || f.state !== 'all' || f.format !== 'any' || f.size !== 'any' || f.date !== 'any' || f.versions !== 'any';

const ageOf = (card, now) => {
  const t = Date.parse(card.updatedAt ?? '');
  return Number.isFinite(t) ? now - t : null;
};

/**
 * Whether a card passes the filters. The search matches the name, or Lepoly's own search found it
 * (`hits`: ids, from /search, which also matches descriptions and meaning).
 */
export function matches(card, f, { now = Date.now(), hits = null, skip = null } = {}) {
  const q = f.query?.trim().toLowerCase();
  if (q && skip !== 'query' && !card.name.toLowerCase().includes(q) && !hits?.has(card.id)) return false;
  if (skip !== 'state' && f.state !== 'all') {
    if (f.state === 'drafts' ? !(card.drafts > 0) : stateOf(card) !== f.state) return false;
  }
  if (skip !== 'format' && f.format !== 'any' && card.format !== f.format) return false;
  if (skip !== 'size' && !(SIZE_BUCKETS[f.size] ?? SIZE_BUCKETS.any).test(card.sizeBytes)) return false;
  if (skip !== 'date' && f.date !== 'any') {
    const age = ageOf(card, now);
    if (age == null || !(DATE_BUCKETS[f.date] ?? DATE_BUCKETS.any).test(age)) return false;
  }
  if (skip !== 'versions' && !(VERSION_BUCKETS[f.versions] ?? VERSION_BUCKETS.any).test(versionsOf(card))) return false;
  return true;
}

/**
 * The chips' counts: how many cards each state would show with the other filters as they are (so the
 * numbers say what a click leads to), and whether drafts are known at all.
 */
export function stateCounts(cards, f, opts = {}) {
  const counts = { all: 0, ready: 0, processing: 0, failed: 0, drafts: 0, draftsKnown: false };
  for (const card of cards) {
    if (card.drafts != null) counts.draftsKnown = true;
    if (!matches(card, f, { ...opts, skip: 'state' })) continue;
    counts.all++;
    const s = stateOf(card);
    if (s in counts) counts[s]++;
    if (card.drafts > 0) counts.drafts++;
  }
  return counts;
}

/** The formats present, most common first, each with how many cards have it. */
export function formatCounts(cards) {
  const counts = new Map();
  for (const card of cards) if (card.format) counts.set(card.format, (counts.get(card.format) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([format, n]) => ({ format, n }));
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); // "Model 2" before "Model 10"
const time = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? t : 0;
};
// Unknowns (no size, no faces) go last whichever way a number sorts.
const numeric = (key, way) => (a, b) => {
  const x = a[key];
  const y = b[key];
  if (x == null || y == null) return (x == null) - (y == null);
  return way * (x - y);
};

export const SORTS = {
  updated: ['Recently updated', (a, b) => time(b.updatedAt) - time(a.updatedAt)],
  'updated-oldest': ['Least recently updated', (a, b) => time(a.updatedAt) - time(b.updatedAt)],
  newest: ['Newest first', (a, b) => time(b.createdAt) - time(a.createdAt)],
  oldest: ['Oldest first', (a, b) => time(a.createdAt) - time(b.createdAt)],
  name: ['Name, A to Z', (a, b) => byName.compare(a.name, b.name)],
  'name-desc': ['Name, Z to A', (a, b) => byName.compare(b.name, a.name)],
  largest: ['Largest first', numeric('sizeBytes', -1)],
  smallest: ['Smallest first', numeric('sizeBytes', 1)],
  'most-faces': ['Most faces', numeric('faces', -1)],
  'fewest-faces': ['Fewest faces', numeric('faces', 1)],
  'most-versions': ['Most versions', (a, b) => (versionsOf(b) ?? 0) - (versionsOf(a) ?? 0)],
};
export const DEFAULT_SORT = 'updated';
export const validSort = (sort) => (SORTS[sort] ? sort : DEFAULT_SORT);

/** The list's sortable columns, as sorts of the menu (see paging.js SORT_COLUMNS). */
export const SORT_COLUMNS = {
  name: { asc: 'name', desc: 'name-desc', first: 'asc' },
  size: { asc: 'smallest', desc: 'largest', first: 'desc' },
  faces: { asc: 'fewest-faces', desc: 'most-faces', first: 'desc' },
  date: { asc: 'updated-oldest', desc: 'updated', first: 'desc' },
};

/** The cards in `sort` order; ties keep Lepoly's order (newest created first). */
export const sortCards = (cards, sort) => {
  const compare = SORTS[validSort(sort)][1];
  return cards.map((card, i) => [card, i]).sort((a, b) => compare(a[0], b[0]) || a[1] - b[1]).map(([card]) => card);
};

// How much of a library the page reads at once. Lepoly lists 100 at a time with a cursor and no
// total or offset, so pages, filters and sorts can only be exact over what has been read: up to this
// many are read straight away (a few seconds even at the limit); past it the page says how many it
// has and offers to read the rest.
export const READ_AT_ONCE = 5000;
