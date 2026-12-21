// The lepoly library's catalog (web/library-catalog.js): an API asset as a card, the filters and their
// counts, the sorts, and how the list's headers map onto them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOf,
  asCard,
  stateOf,
  DEFAULT_FILTERS,
  filtered,
  matches,
  stateCounts,
  formatCounts,
  SORTS,
  SORT_COLUMNS,
  validSort,
  sortCards,
  READ_AT_ONCE,
} from '../web/library-catalog.js';
import { columnSort, nextColumnSort, hiddenSelected, showingText } from '../web/paging.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 864e5).toISOString();
const MB = 1024 ** 2;

const asset = (id, over = {}) => ({
  id,
  name: `Model ${id}`,
  createdAt: daysAgo(100),
  updatedAt: daysAgo(10),
  currentVersion: { id: `v-${id}`, number: 1, processing: 'ready', original: { fileName: 'a.glb', format: 'glb', sizeBytes: 5 * MB }, stats: { triangles: 1000 } },
  thumbnails: { '1:1': { url: `https://cdn.test/${id}.png` } },
  ...over,
});
const f = (over = {}) => ({ ...DEFAULT_FILTERS, ...over });

test('library: a version’s format, from lepoly or else the file name', () => {
  assert.equal(formatOf({ original: { format: 'glb' } }), 'GLB');
  assert.equal(formatOf({ original: { format: '.usdz' } }), 'USDZ');
  assert.equal(formatOf({ original: { fileName: 'chair.FBX' } }), 'FBX');
  assert.equal(formatOf({ original: { fileName: 'cube.glb.zip' } }), 'GLB'); // lepoly zips an original that wasn't an archive
  assert.equal(formatOf({ original: {} }), null);
  assert.equal(formatOf(null), null);
});

test('library: an API asset as a card uses only what the API gave', () => {
  const card = asCard(asset('a', { versionCounts: { published: 2, drafts: 1 }, viewerUrl: 'https://lepoly.test/a' }));
  assert.equal(card.id, 'a');
  assert.equal(card.thumb, 'https://cdn.test/a.png');
  assert.equal(card.number, 1);
  assert.equal(card.format, 'GLB');
  assert.equal(card.sizeBytes, 5 * MB);
  assert.equal(card.faces, 1000);
  assert.equal(card.versions, 3);
  assert.equal(card.drafts, 1);
  const bare = asCard({ id: 'b', name: 'B' });
  assert.equal(bare.version, null);
  assert.equal(bare.sizeBytes, null);
  assert.equal(bare.faces, null);
  assert.equal(bare.versions, null);
  assert.equal(bare.drafts, null);
  assert.equal(stateOf(bare), 'none');
  // A search result: its thumbnails and version sit beside the asset.
  const hit = asCard({ id: 'c', name: 'C' }, { thumbnails: { '1:1': { url: 'x' } }, version: { number: 4, processing: 'queued' }, matchedBy: 'semantic' });
  assert.equal(hit.thumb, 'x');
  assert.equal(hit.number, 4);
  assert.equal(stateOf(hit), 'processing');
  assert.equal(hit.matchedBy, 'semantic');
});

test('library: filters combine with the search, and the search takes lepoly’s own hits', () => {
  const cards = [
    asCard(asset('1', { name: 'Red chair' })),
    asCard(asset('2', { name: 'Blue lamp', currentVersion: { number: 3, processing: 'failed', original: { format: 'fbx', sizeBytes: 80 * MB } }, updatedAt: daysAgo(400) })),
    asCard(asset('3', { name: 'Old chair', currentVersion: { number: 2, processing: 'processing', original: { format: 'glb', sizeBytes: 20 * MB } }, updatedAt: daysAgo(3) })),
  ];
  const ids = (filters, opts) => cards.filter((c) => matches(c, filters, { now: NOW, ...opts })).map((c) => c.id);
  assert.deepEqual(ids(f()), ['1', '2', '3']);
  assert.deepEqual(ids(f({ query: 'CHAIR' })), ['1', '3']);
  assert.deepEqual(ids(f({ query: 'chair', state: 'ready' })), ['1']);
  assert.deepEqual(ids(f({ query: 'seat' }), { hits: new Set(['3']) }), ['3']);
  assert.deepEqual(ids(f({ state: 'failed' })), ['2']);
  assert.deepEqual(ids(f({ state: 'processing' })), ['3']);
  assert.deepEqual(ids(f({ format: 'FBX' })), ['2']);
  assert.deepEqual(ids(f({ size: 'small' })), ['1']);
  assert.deepEqual(ids(f({ size: 'medium' })), ['3']);
  assert.deepEqual(ids(f({ size: 'large' })), ['2']);
  assert.deepEqual(ids(f({ date: 'week' })), ['3']);
  assert.deepEqual(ids(f({ date: 'month' })), ['1', '3']);
  assert.deepEqual(ids(f({ date: 'older' })), ['2']);
  assert.deepEqual(ids(f({ versions: 'one' })), ['1']);
  assert.deepEqual(ids(f({ versions: 'several' })), ['2', '3']);
  // Unknown sizes and dates never pass a size or date filter.
  const bare = asCard({ id: 'x', name: 'x', currentVersion: { number: 1 } });
  assert.equal(matches(bare, f({ size: 'small' }), { now: NOW }), false);
  assert.equal(matches(bare, f({ date: 'year' }), { now: NOW }), false);
  assert.equal(matches(bare, f(), { now: NOW }), true);
  assert.equal(filtered(f()), false);
  assert.equal(filtered(f({ query: '  ' })), false);
  assert.equal(filtered(f({ format: 'GLB' })), true);
});

test('library: chip counts follow the other filters; drafts only when lepoly says', () => {
  const cards = [
    asCard(asset('1')),
    asCard(asset('2', { currentVersion: { number: 1, processing: 'failed', original: { format: 'fbx' } } })),
    asCard(asset('3', { currentVersion: { number: 1, processing: 'queued', original: { format: 'glb' } } })),
  ];
  const all = stateCounts(cards, f({ state: 'failed' }), { now: NOW });
  assert.deepEqual({ ...all }, { all: 3, ready: 1, processing: 1, failed: 1, drafts: 0, draftsKnown: false });
  const glb = stateCounts(cards, f({ format: 'GLB' }), { now: NOW });
  assert.equal(glb.all, 2);
  assert.equal(glb.failed, 0);
  const withDrafts = [...cards, asCard(asset('4', { versionCounts: { published: 1, drafts: 2 } }))];
  const d = stateCounts(withDrafts, f(), { now: NOW });
  assert.equal(d.draftsKnown, true);
  assert.equal(d.drafts, 1);
  assert.deepEqual(withDrafts.filter((c) => matches(c, f({ state: 'drafts' }), { now: NOW })).map((c) => c.id), ['4']);
  assert.deepEqual(formatCounts(cards), [{ format: 'FBX', n: 1 }, { format: 'GLB', n: 2 }].sort((a, b) => b.n - a.n));
});

test('library: sorts, with unknown sizes and faces last either way, and ties in lepoly’s order', () => {
  const cards = [
    asCard(asset('a', { name: 'Model 10', createdAt: daysAgo(5), updatedAt: daysAgo(5) })),
    asCard(asset('b', { name: 'model 2', createdAt: daysAgo(50), updatedAt: daysAgo(1), currentVersion: { number: 2, original: { sizeBytes: 9 * MB }, stats: { triangles: 50 } } })),
    asCard(asset('c', { name: 'Model 3', createdAt: daysAgo(1), updatedAt: daysAgo(30), currentVersion: { number: 1, original: {} } })),
  ];
  const order = (sort) => sortCards(cards, sort).map((c) => c.id);
  assert.deepEqual(order('name'), ['b', 'c', 'a']);
  assert.deepEqual(order('name-desc'), ['a', 'c', 'b']);
  assert.deepEqual(order('updated'), ['b', 'a', 'c']);
  assert.deepEqual(order('updated-oldest'), ['c', 'a', 'b']);
  assert.deepEqual(order('newest'), ['c', 'a', 'b']);
  assert.deepEqual(order('oldest'), ['b', 'a', 'c']);
  assert.deepEqual(order('largest'), ['b', 'a', 'c']);
  assert.deepEqual(order('smallest'), ['a', 'b', 'c']);
  assert.deepEqual(order('most-faces'), ['a', 'b', 'c']);
  assert.deepEqual(order('fewest-faces'), ['b', 'a', 'c']);
  assert.deepEqual(order('most-versions'), ['b', 'a', 'c']);
  assert.deepEqual(order('nonsense'), order('updated'));
  assert.equal(validSort('largest'), 'largest');
  assert.equal(validSort(null), 'updated');
  assert.equal(sortCards(cards, 'name').length, 3);
  assert.deepEqual(cards.map((c) => c.id), ['a', 'b', 'c']); // not sorted in place
});

test('library: list headers sort by the library’s sorts, through the shared column helpers', () => {
  for (const [column, c] of Object.entries(SORT_COLUMNS)) {
    assert.ok(SORTS[c.asc] && SORTS[c.desc], column);
    assert.equal(nextColumnSort('name', column, SORT_COLUMNS), column === 'name' ? 'name-desc' : c[c.first]);
  }
  assert.equal(columnSort('updated', 'date', SORT_COLUMNS), 'descending');
  assert.equal(columnSort('updated-oldest', 'date', SORT_COLUMNS), 'ascending');
  assert.equal(nextColumnSort('updated', 'date', SORT_COLUMNS), 'updated-oldest');
  assert.equal(columnSort('newest', 'date', SORT_COLUMNS), null); // added date is a menu sort, not the column's
  // The Copy tab's columns are the default, unchanged.
  assert.equal(columnSort('newest', 'date'), 'descending');
});

test('library: selection hidden by filters counts by id; "Showing" names the noun', () => {
  assert.equal(hiddenSelected(new Set(['a', 'b', 'z']), [{ id: 'a' }, { id: 'c' }], 'id'), 2);
  assert.equal(hiddenSelected(new Set(['a']), [{ uid: 'a' }]), 0);
  assert.equal(showingText({ start: 0, end: 0, total: 0 }), 'No models');
  assert.equal(showingText({ start: 0, end: 0, total: 0 }, 'asset'), 'No assets');
  assert.equal(showingText({ start: 1, end: 1, total: 1 }, 'asset'), 'Showing 1 asset');
  assert.ok(READ_AT_ONCE >= 1000);
});
