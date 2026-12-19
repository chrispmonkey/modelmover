// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The catalog's controls, shared by the Copy tab (web/app.js) and the Lepoly library (web/library.js):
// Grid | List, the pagers, models per page, the list's sortable header and its page checkbox, the
// select-all / this page / none row, checkbox picking with Shift ranges, and what a page change does
// (announce, scroll, focus). Each screen keeps its own state and passes callbacks; the numbers come
// from web/paging.js.

import { h, svg } from '/ui.js';
import { dropdown } from '/menu.js';
import { PAGE_SIZES, pageNumbers, rangeBetween, showingText, columnSort, nextColumnSort, SORT_COLUMNS, otherPagesText } from '/paging.js';

// Per-browser conveniences (the layout, the page size): fine to lose, so storage may fail quietly.
export const readPref = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
export const writePref = (key, value) => {
  try {
    localStorage.setItem(key, String(value));
  } catch {}
};

export const ICON_PREV = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ICON_NEXT = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ICON_GRID = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.25" y="2.25" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.5"/><rect x="9.25" y="2.25" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.5"/><rect x="2.25" y="9.25" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.5"/><rect x="9.25" y="9.25" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.5"/></svg>';
export const ICON_LIST = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.75 4h8M5.75 8h8M5.75 12h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="2.75" cy="4" r="1" fill="currentColor"/><circle cx="2.75" cy="8" r="1" fill="currentColor"/><circle cx="2.75" cy="12" r="1" fill="currentColor"/></svg>';
export const ICON_SORT = '<svg class="sort-icon" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 2.5v7M3 6.5l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Grid | List. `el.set(layout)` shows another one pressed without calling back. */
export function layoutToggle({ value, onChange }) {
  const option = (id, label, icon) =>
    h('button', { class: 'seg', type: 'button', 'data-layout': id, 'aria-pressed': String(value === id), 'aria-label': label, title: label, onclick: () => onChange(id) }, svg(icon), h('span', { class: 'seg-label', text: label }));
  const el = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Layout' }, option('grid', 'Grid', ICON_GRID), option('list', 'List', ICON_LIST));
  el.set = (layout) => {
    for (const button of el.querySelectorAll('[data-layout]')) button.setAttribute('aria-pressed', String(button.dataset.layout === layout));
  };
  return el;
}

/** The compact pager for the toolbar: previous, "3 of 26", next. `el.update({ page, pages })`. */
export function miniPager({ onPage }) {
  let at = 1;
  const prev = h('button', { class: 'pg-btn', type: 'button', 'aria-label': 'Previous page', title: 'Previous page', onclick: () => onPage(at - 1) }, svg(ICON_PREV));
  const next = h('button', { class: 'pg-btn', type: 'button', 'aria-label': 'Next page', title: 'Next page', onclick: () => onPage(at + 1) }, svg(ICON_NEXT));
  const label = h('span', { class: 'pg-at num' });
  const el = h('div', { class: 'mini-pager', role: 'group', 'aria-label': 'Pages', hidden: true }, prev, label, next);
  el.update = ({ page, pages }) => {
    at = page;
    el.hidden = pages < 2;
    label.textContent = `${page} of ${pages}`;
    prev.disabled = page <= 1;
    next.disabled = page >= pages;
  };
  return el;
}

/**
 * The pager under the models: "Showing 49–96 of 1,240", the page buttons with gaps, and how many to a
 * page. render(slice, pageSize, mini?) redraws only when something it shows changed, so the focus
 * stays on the button just pressed. `reset()` forces the next render.
 */
export function pager({ pageSize, onPage, onPageSize, sizeLabel = 'Models per page', noun }) {
  const showing = h('p', { class: 'pager-showing num' });
  const pages = h('div', { class: 'pager-pages' });
  const sizeSelect = dropdown({
    label: sizeLabel,
    size: 'small',
    value: pageSize,
    options: PAGE_SIZES.map((n) => ({ value: n, label: `${n} per page` })),
    onChange: (value) => onPageSize(value),
  });
  const el = h('nav', { class: 'pager', 'aria-label': 'Pages', hidden: true }, showing, pages, h('div', { class: 'pager-size' }, sizeSelect));
  let key = null;
  return {
    el,
    sizeSelect,
    reset: () => (key = null),
    render(slice, size, mini) {
      const { page, pages: count, total } = slice;
      const now = `${page}/${count}/${total}/${size}`;
      if (key === now) return false;
      key = now;
      mini?.update({ page, pages: count });
      el.hidden = total <= PAGE_SIZES[0];
      showing.textContent = showingText(slice, noun);
      const button = (n) =>
        h('button', { class: 'pg-btn pg-num num', type: 'button', 'aria-label': `Page ${n}`, 'aria-current': n === page ? 'page' : null, text: n.toLocaleString(), onclick: () => onPage(n) });
      pages.replaceChildren(
        h('button', { class: 'pg-btn pg-step', type: 'button', 'aria-label': 'Previous page', disabled: page <= 1, onclick: () => onPage(page - 1) }, svg(ICON_PREV), h('span', { text: 'Previous' })),
        ...pageNumbers(page, count).map((n) => (n === 'gap' ? h('span', { class: 'pg-gap', 'aria-hidden': 'true', text: '…' }) : button(n))),
        h('button', { class: 'pg-btn pg-step', type: 'button', 'aria-label': 'Next page', disabled: page >= count, onclick: () => onPage(page + 1) }, h('span', { text: 'Next' }), svg(ICON_NEXT)),
      );
      pages.hidden = count < 2;
      sizeSelect.setValue(size);
      return true;
    },
  };
}

/**
 * The list view: a real table whose header buttons sort it (the same sorts as the sort menu), with a
 * checkbox that picks the page. columns: [{ key, label, cls, sortable?, hidden? }]; `key: 'pick'`
 * draws the page checkbox, a column with `hiddenLabel` names itself to screen readers only.
 * `sortColumns` maps a sortable column to its [asc, desc] sorts (paging.js SORT_COLUMNS by default).
 */
export function listTable({ columns, onSort, getSort, onPageCheck, pageCheckLabel = 'Select every model on this page', sortColumns = SORT_COLUMNS }) {
  const pageCheck = h('input', { type: 'checkbox', 'aria-label': pageCheckLabel, onchange: (event) => onPageCheck(event.target.checked) });
  const th = (c) => {
    if (c.key === 'pick') return h('th', { scope: 'col', class: c.cls }, h('label', { class: 'pick-hit' }, pageCheck));
    if (c.sortable)
      return h('th', { scope: 'col', class: c.cls, 'data-col': c.key }, h('button', { class: 'th-sort', type: 'button', onclick: () => onSort(nextColumnSort(getSort(), c.key, sortColumns)) }, h('span', { text: c.label }), svg(ICON_SORT)));
    if (c.hiddenLabel) return h('th', { scope: 'col', class: c.cls }, h('span', { class: 'visually-hidden', text: c.hiddenLabel }));
    return h('th', { scope: 'col', class: c.cls, text: c.label });
  };
  const thead = h('thead', {}, h('tr', {}, columns.map(th)));
  const tbody = h('tbody');
  const table = h('table', { class: 'mtable', hidden: true }, thead, tbody);
  return {
    table,
    thead,
    tbody,
    pageCheck,
    /** aria-sort on the column the sort orders by (and the arrow that shows it). */
    updateSort(sort) {
      for (const cell of thead.querySelectorAll('th[data-col]')) {
        const way = columnSort(sort, cell.dataset.col, sortColumns);
        way ? cell.setAttribute('aria-sort', way) : cell.removeAttribute('aria-sort');
      }
    },
    /** The header's checkbox: checked when the whole page is picked, a dash when some of it is. */
    updatePageCheck({ on, can, enabled = true }) {
      pageCheck.disabled = !can || !enabled;
      pageCheck.checked = can > 0 && on === can;
      pageCheck.indeterminate = on > 0 && on < can;
    },
  };
}

/**
 * "Select all N" (everything the filters let through, every page), "Select this page" (only when
 * there are several), "Select none" (everything, filtered out or not), and "N selected · K on other
 * pages · M hidden by filters · Show", with a "Show selected" toggle that lists only the selected
 * ones. update({ count, shown, hidden, otherPages, onlySelected, filtered, manyPages }) sets their words.
 */
export function selectionControls({ onSelectAll, onSelectPage, onSelectNone, onShowHidden, onShowSelected, hint = 'Shift-click selects a range.' }) {
  const selectShown = h('button', { class: 'btn btn-text', type: 'button', onclick: onSelectAll });
  const selectPage = h('button', { class: 'btn btn-text', type: 'button', text: 'Select this page', onclick: onSelectPage });
  const selectNone = h('button', { class: 'btn btn-text', type: 'button', text: 'Select none', onclick: onSelectNone });
  const hintEl = h('span', { class: 'hint', text: hint });
  const count = h('span', { class: 'count num' });
  const hiddenText = h('span', { class: 'num' });
  // Selected models the filters hide: said next to the count, so an action never holds surprises.
  const hiddenEl = h('span', { class: 'sel-hidden', hidden: true }, ' · ', hiddenText, ' ', h('button', { class: 'btn btn-text', type: 'button', text: 'Show', 'aria-label': 'Show them: clear the filters', onclick: onShowHidden }));
  // Selected models on other pages of the list: said too, so unticking a page doesn't look like a bug.
  const elsewhereEl = h('span', { class: 'sel-elsewhere num', hidden: true });
  const onlyBtn = onShowSelected
    ? h('button', { class: 'chip chip-sm sel-only', type: 'button', 'aria-pressed': 'false', hidden: true, text: 'Show selected', onclick: () => onShowSelected(onlyBtn.getAttribute('aria-pressed') !== 'true') })
    : null;
  const summary = h('span', { class: 'sel-summary' }, h('span', { role: 'status' }, count, elsewhereEl, hiddenEl), onlyBtn);
  return {
    selectShown,
    selectPage,
    selectNone,
    hint: hintEl,
    summary,
    update({ count: n, shown, hidden, otherPages = 0, onlySelected = false, filtered, manyPages }) {
      count.textContent = `${n.toLocaleString()} selected`;
      elsewhereEl.hidden = !otherPages;
      elsewhereEl.textContent = otherPages ? ` · ${otherPagesText(otherPages)}` : '';
      if (onlyBtn) {
        // Offered once something is selected and not all of it is in view, or while it's on.
        onlyBtn.hidden = !onlySelected && !(n && (otherPages || hidden || manyPages));
        onlyBtn.setAttribute('aria-pressed', String(onlySelected));
        onlyBtn.textContent = onlySelected ? 'Showing selected · Show all' : 'Show selected';
      }
      hiddenEl.hidden = !hidden;
      hiddenText.textContent = `${hidden.toLocaleString()} hidden by filters`;
      selectShown.textContent = manyPages ? `Select all ${shown.toLocaleString()}` : filtered ? `Select the ${shown.toLocaleString()} shown` : 'Select all';
      selectShown.disabled = !shown;
      selectPage.hidden = !manyPages;
    },
  };
}

/**
 * Checkbox picking: a click (or Space) picks one; with Shift, everything on the page between it and
 * the last one picked. order() gives the ids on the page in order; pickable(id) whether one may be
 * picked; set(id, on) records it; after(changedIds) redraws.
 */
export function picker({ order, pickable = () => true, set, after }) {
  let last = null;
  let shift = false;
  return {
    reset: () => (last = null),
    /** Seen before the checkbox changes: whether Shift was down (keyboard clicks have detail 0). */
    notePointer: (event) => {
      if (event.detail > 0) shift = event.shiftKey;
    },
    input(id, label, props = {}) {
      return h('input', {
        type: 'checkbox',
        'aria-label': label,
        ...props,
        onkeydown: (event) => {
          if (event.key === ' ') shift = event.shiftKey; // Shift+Space picks a range, like Shift-click
        },
        onchange: (event) => {
          const on = event.target.checked;
          const changed = [id];
          if (shift && last && last !== id) {
            for (const other of rangeBetween(order(), last, id)) {
              if (!pickable(other)) continue;
              set(other, on);
              changed.push(other);
            }
          }
          set(id, on);
          last = id;
          shift = false;
          after(changed);
        },
      });
    },
  };
}

/**
 * After moving to another page: says so to screen readers, scrolls to the top of the results (just
 * under the header and the sticky toolbar) and puts the focus on the results' heading.
 */
export function landOnPage({ live, heading, results, toolbar, text }) {
  live.textContent = text;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stuck = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-h')) || 56) + (toolbar?.offsetHeight ?? 0) + 12;
  const top = results.getBoundingClientRect().top;
  if (top < stuck || top > innerHeight - 120) window.scrollTo({ top: Math.max(0, scrollY + top - stuck), behavior: reduce ? 'auto' : 'smooth' });
  heading.focus({ preventScroll: true });
}
