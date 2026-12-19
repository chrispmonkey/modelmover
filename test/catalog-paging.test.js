// The catalog's paging and column sorting (web/paging.js): what a page holds, which page buttons show,
// what a shift-click covers, and how the list's headers drive the sort menu.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_SIZES,
  DEFAULT_PAGE_SIZE,
  validPageSize,
  pageCount,
  clampPage,
  pageSlice,
  pageNumbers,
  rangeBetween,
  hiddenSelected,
  showingText,
  selectionSpread,
  otherPagesText,
  notOnPageText,
  onlySelected,
  SORT_COLUMNS,
  columnSort,
  nextColumnSort,
} from '../web/paging.js';

const ids = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('paging: page sizes we offer, and a stored one that is not among them falls back', () => {
  assert.deepEqual(PAGE_SIZES, [24, 48, 96, 200]);
  assert.equal(validPageSize('96'), 96);
  assert.equal(validPageSize(200), 200);
  assert.equal(validPageSize(50), DEFAULT_PAGE_SIZE);
  assert.equal(validPageSize(null), DEFAULT_PAGE_SIZE);
  assert.equal(validPageSize('lots'), DEFAULT_PAGE_SIZE);
});

test('paging: page count is never below one', () => {
  assert.equal(pageCount(0, 48), 1);
  assert.equal(pageCount(1, 48), 1);
  assert.equal(pageCount(48, 48), 1);
  assert.equal(pageCount(49, 48), 2);
  assert.equal(pageCount(1240, 48), 26);
  assert.equal(pageCount(5000, 200), 25);
});

test('paging: a page out of range is pulled back in', () => {
  assert.equal(clampPage(0, 100, 24), 1);
  assert.equal(clampPage(-3, 100, 24), 1);
  assert.equal(clampPage(9, 100, 24), 5);
  assert.equal(clampPage(3, 0, 24), 1);
  assert.equal(clampPage(NaN, 100, 24), 1);
  assert.equal(clampPage(2.7, 100, 24), 2);
});

test('paging: a slice holds its page and says where it starts and ends', () => {
  const list = ids(1240);
  const second = pageSlice(list, 2, 48);
  assert.equal(second.items.length, 48);
  assert.equal(second.items[0], 49);
  assert.equal(second.start, 49);
  assert.equal(second.end, 96);
  assert.equal(second.pages, 26);
  const last = pageSlice(list, 26, 48);
  assert.deepEqual([last.start, last.end, last.items.length], [1201, 1240, 40]);
  // Past the end: the last page.
  assert.equal(pageSlice(list, 99, 48).page, 26);
  const none = pageSlice([], 1, 48);
  assert.deepEqual([none.start, none.end, none.items.length, none.pages], [0, 0, 0, 1]);
});

test('paging: every item is on exactly one page', () => {
  for (const size of PAGE_SIZES) {
    const list = ids(1001);
    const seen = [];
    for (let p = 1; p <= pageCount(list.length, size); p++) seen.push(...pageSlice(list, p, size).items);
    assert.deepEqual(seen, list);
  }
});

test('paging: page numbers show every page when there are few', () => {
  assert.deepEqual(pageNumbers(1, 1), [1]);
  assert.deepEqual(pageNumbers(3, 7), [1, 2, 3, 4, 5, 6, 7]);
});

test('paging: page numbers keep the first, last and neighbours, with gaps', () => {
  assert.deepEqual(pageNumbers(1, 26), [1, 2, 3, 4, 5, 'gap', 26]);
  assert.deepEqual(pageNumbers(4, 26), [1, 2, 3, 4, 5, 'gap', 26]);
  assert.deepEqual(pageNumbers(5, 26), [1, 'gap', 4, 5, 6, 'gap', 26]);
  assert.deepEqual(pageNumbers(13, 26), [1, 'gap', 12, 13, 14, 'gap', 26]);
  assert.deepEqual(pageNumbers(22, 26), [1, 'gap', 21, 22, 23, 'gap', 26]);
  assert.deepEqual(pageNumbers(23, 26), [1, 'gap', 22, 23, 24, 25, 26]);
  assert.deepEqual(pageNumbers(26, 26), [1, 'gap', 22, 23, 24, 25, 26]);
  assert.deepEqual(pageNumbers(4, 8), [1, 2, 3, 4, 5, 'gap', 8]);
  assert.deepEqual(pageNumbers(5, 8), [1, 'gap', 4, 5, 6, 7, 8]);
});

test('paging: page numbers are always as long, include the current page, and never hide just one page', () => {
  for (const pages of [8, 9, 12, 26, 250]) {
    for (let page = 1; page <= pages; page++) {
      const list = pageNumbers(page, pages);
      assert.equal(list.length, 7, `${page} of ${pages}`);
      assert.ok(list.includes(page));
      assert.equal(list[0], 1);
      assert.equal(list.at(-1), pages);
      list.forEach((n, i) => {
        if (n !== 'gap') return;
        assert.ok(list[i + 1] - list[i - 1] > 2, `a gap hides at least two pages: ${list}`);
      });
      const numbers = list.filter((n) => n !== 'gap');
      assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
    }
  }
});

test('paging: wider neighbourhoods', () => {
  assert.deepEqual(pageNumbers(10, 20, 2), [1, 'gap', 8, 9, 10, 11, 12, 'gap', 20]);
  assert.deepEqual(pageNumbers(1, 9, 2), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('paging: a shift-click range covers both ends, either way round', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(rangeBetween(order, 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(rangeBetween(order, 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(rangeBetween(order, 'c', 'c'), ['c']);
  // The last pick is on another page (or filtered out): no range.
  assert.deepEqual(rangeBetween(order, 'z', 'c'), []);
  assert.deepEqual(rangeBetween(order, 'c', null), []);
});

test('paging: what the pager says', () => {
  assert.equal(showingText({ start: 49, end: 96, total: 1240 }), 'Showing 49–96 of 1,240');
  assert.equal(showingText({ start: 1, end: 12, total: 12 }), 'Showing all 12');
  assert.equal(showingText({ start: 1, end: 1, total: 1 }), 'Showing 1 model');
  assert.equal(showingText({ start: 0, end: 0, total: 0 }), 'No models');
  assert.equal(showingText({ start: 4801, end: 5000, total: 5000 }), 'Showing 4,801–5,000 of 5,000');
});

test('sorting: a column header says which way it sorts, and only the sorted one does', () => {
  assert.equal(columnSort('name', 'name'), 'ascending');
  assert.equal(columnSort('name-desc', 'name'), 'descending');
  assert.equal(columnSort('newest', 'date'), 'descending');
  assert.equal(columnSort('oldest', 'date'), 'ascending');
  assert.equal(columnSort('largest', 'size'), 'descending');
  assert.equal(columnSort('fewest-faces', 'faces'), 'ascending');
  assert.equal(columnSort('newest', 'name'), null);
  assert.equal(columnSort('newest', 'status'), null);
});

test('sorting: a header click picks its first way, then flips', () => {
  assert.equal(nextColumnSort('newest', 'name'), 'name');
  assert.equal(nextColumnSort('name', 'name'), 'name-desc');
  assert.equal(nextColumnSort('name-desc', 'name'), 'name');
  assert.equal(nextColumnSort('name', 'size'), 'largest');
  assert.equal(nextColumnSort('largest', 'size'), 'smallest');
  assert.equal(nextColumnSort('name', 'date'), 'newest');
  assert.equal(nextColumnSort('newest', 'date'), 'oldest');
  assert.equal(nextColumnSort('oldest', 'faces'), 'most-faces');
  assert.equal(nextColumnSort('most-faces', 'faces'), 'fewest-faces');
  for (const column of Object.keys(SORT_COLUMNS)) assert.equal(columnSort(nextColumnSort('x', column), column) !== null, true);
});

test('selection: selected models the filters hide are counted', () => {
  const shown = [{ uid: 'a' }, { uid: 'b' }, { uid: 'c' }];
  assert.equal(hiddenSelected(new Set(), shown), 0);
  assert.equal(hiddenSelected(new Set(['a', 'b']), shown), 0);
  assert.equal(hiddenSelected(new Set(['a', 'x', 'y']), shown), 2);
  assert.equal(hiddenSelected(new Set(['x']), []), 1);
});

test('the selection, spread over pages: this page, other pages, hidden by filters', () => {
  // 71 models, 48 a page; everything selected, then page 1 unticked but one: 24 selected, 23 elsewhere.
  const all = Array.from({ length: 71 }, (_, i) => ({ uid: `m${i}` }));
  const page1 = pageSlice(all, 1, 48).items;
  const selected = new Set(all.map((m) => m.uid));
  for (const m of page1.slice(1)) selected.delete(m.uid);
  assert.deepEqual(selectionSpread(selected, all, page1), { count: 24, here: 1, otherPages: 23, hidden: 0 });
  // A filter hides five of the page-2 ones: they are hidden, not on other pages.
  const shown = all.filter((m) => !['m60', 'm61', 'm62', 'm63', 'm64'].includes(m.uid));
  assert.deepEqual(selectionSpread(selected, shown, page1), { count: 24, here: 1, otherPages: 18, hidden: 5 });
  assert.deepEqual(selectionSpread(new Set(), all, page1), { count: 0, here: 0, otherPages: 0, hidden: 0 });
  assert.deepEqual(selectionSpread(new Set(['a']), [{ id: 'a' }], [{ id: 'a' }], 'id'), { count: 1, here: 1, otherPages: 0, hidden: 0 });
});

test('words for the selection that is out of view', () => {
  assert.equal(otherPagesText(23), '23 on other pages');
  assert.equal(otherPagesText(1), '1 on another page');
  assert.equal(otherPagesText(0), '');
  assert.equal(otherPagesText(1200), '1,200 on other pages');
  assert.equal(notOnPageText({ count: 24, here: 1 }), '(23 not on this page)');
  assert.equal(notOnPageText({ count: 3, here: 3 }), '');
});

test('"Show selected" lists the ones picked when it was turned on, whatever is unticked since', () => {
  const list = [{ uid: 'a' }, { uid: 'b' }, { uid: 'c' }];
  assert.equal(onlySelected(list, null), list);
  assert.deepEqual(onlySelected(list, new Set(['a', 'c'])).map((m) => m.uid), ['a', 'c']);
  assert.deepEqual(onlySelected([{ id: 'x' }, { id: 'y' }], new Set(['y']), 'id'), [{ id: 'y' }]);
});
