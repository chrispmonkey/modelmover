// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Paging and sorting for the catalog, with no DOM: which models a page holds, the page numbers to
// offer (with gaps), the range a shift-click covers, and how the list's column headers map onto the
// sort menu. web/catalog-ui.js draws them for the Copy tab and the lepoly library; test/catalog-paging.test.js
// checks them.

export const PAGE_SIZES = [24, 48, 96, 200];
export const DEFAULT_PAGE_SIZE = 48;

/** A page size we offer, from whatever was stored. */
export const validPageSize = (n) => (PAGE_SIZES.includes(Number(n)) ? Number(n) : DEFAULT_PAGE_SIZE);

/** How many pages `total` items fill; never less than one, so "page 1 of 1" holds for an empty list. */
export const pageCount = (total, size) => Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, size)));

/** `page` kept within 1…pageCount (a filter that shrinks the list moves you to its last page). */
export function clampPage(page, total, size) {
  const n = Math.floor(Number(page));
  return Math.min(pageCount(total, size), Math.max(1, Number.isFinite(n) ? n : 1));
}

/** The items on one page, with where it starts and ends (1-based, inclusive, for "Showing 49–96"). */
export function pageSlice(list, page, size) {
  const total = list.length;
  const pages = pageCount(total, size);
  const at = clampPage(page, total, size);
  const from = (at - 1) * size;
  const items = list.slice(from, from + size);
  return { items, page: at, pages, total, start: total ? from + 1 : 0, end: from + items.length };
}

/**
 * The page buttons to show: the first, the last, and `siblings` either side of the current one, with
 * 'gap' where pages are left out. The list is always the same length once there are enough pages, so
 * the buttons don't jump about as you page: 1 … 4 5 6 … 20.
 * A gap that would hide a single page shows that page instead (1 2 3 rather than 1 … 3).
 */
export function pageNumbers(page, pages, siblings = 1) {
  const slots = siblings * 2 + 5; // first, last, current, the siblings, and two gaps
  if (pages <= slots) return Array.from({ length: pages }, (_, i) => i + 1);
  const at = Math.min(pages, Math.max(1, page));
  const lo = Math.max(at - siblings, 2);
  const hi = Math.min(at + siblings, pages - 1);
  const showLeftGap = lo > 3;
  const showRightGap = hi < pages - 2;
  const run = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  if (!showLeftGap) return [...run(1, slots - 2), 'gap', pages];
  if (!showRightGap) return [1, 'gap', ...run(pages - (slots - 3), pages)];
  return [1, 'gap', ...run(lo, hi), 'gap', pages];
}

/** The ids from `a` to `b` in `order` (either way round), or [] when either isn't there. */
export function rangeBetween(order, a, b) {
  const i = order.indexOf(a);
  const j = order.indexOf(b);
  if (i < 0 || j < 0) return [];
  return order.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** How many selected ids are not among the models shown (the filters hide them). */
export function hiddenSelected(selected, shown, key = 'uid') {
  if (!selected.size) return 0;
  let inView = 0;
  for (const model of shown) if (selected.has(model[key])) inView++;
  return selected.size - inView;
}

/**
 * Where the selected ids are: on the page in view, on other pages of the list, or hidden by the
 * filters. `shown` is the whole filtered list (every page), `page` the items on the page in view.
 * "24 selected" after unticking a whole page means 23 are elsewhere: the count says so.
 */
export function selectionSpread(selected, shown, page, key = 'uid') {
  const hidden = hiddenSelected(selected, shown, key);
  let here = 0;
  if (selected.size) for (const item of page) if (selected.has(item[key])) here++;
  return { count: selected.size, here, otherPages: selected.size - hidden - here, hidden };
}

/** The selection's place, after its count: "23 on other pages", or '' when it's all in view. */
export const otherPagesText = (n) => (n > 0 ? `${n.toLocaleString('en-US')} on ${n === 1 ? 'another page' : 'other pages'}` : '');

/** For the run button's summary: "(23 not on this page)", or '' when every selected one is in view. */
export const notOnPageText = ({ count, here }) => (count > here ? `(${(count - here).toLocaleString('en-US')} not on this page)` : '');

/** "Show selected": the list narrowed to the ids picked when it was turned on (null: off). Unticking one keeps it listed until it's turned off. */
export const onlySelected = (list, only, key = 'uid') => (only ? list.filter((item) => only.has(item[key])) : list);

/** "Showing 49–96 of 1,240", or "Showing all 12" when everything fits on one page. */
export function showingText({ start, end, total }, noun = 'model') {
  if (!total) return `No ${noun}s`;
  if (start === 1 && end === total) return total === 1 ? `Showing 1 ${noun}` : `Showing all ${total.toLocaleString('en-US')}`;
  return `Showing ${start.toLocaleString('en-US')}–${end.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
}

// The list's sortable columns, as sorts of the sort menu: [ascending, descending], and which way a
// first click goes (names A to Z; sizes, faces and dates biggest or newest first).
export const SORT_COLUMNS = {
  name: { asc: 'name', desc: 'name-desc', first: 'asc' },
  size: { asc: 'smallest', desc: 'largest', first: 'desc' },
  faces: { asc: 'fewest-faces', desc: 'most-faces', first: 'desc' },
  date: { asc: 'oldest', desc: 'newest', first: 'desc' },
};

/** Which way `sort` orders `column`: 'ascending', 'descending', or null when it sorts by another one. */
export function columnSort(sort, column, columns = SORT_COLUMNS) {
  const c = columns[column];
  if (!c) return null;
  return sort === c.asc ? 'ascending' : sort === c.desc ? 'descending' : null;
}

/** The sort a click on `column`'s header picks: the other way if it already sorts by it, else its first way. */
export function nextColumnSort(sort, column, columns = SORT_COLUMNS) {
  const c = columns[column];
  const now = columnSort(sort, column, columns);
  if (now === 'ascending') return c.desc;
  if (now === 'descending') return c.asc;
  return c[c.first];
}
