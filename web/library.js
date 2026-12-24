// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The lepoly tab: everything the lepoly API can do to a space, on this computer.
// Libraries, models, versions, collections, search, downloads and uploads, through the local proxy
// (/api/lepoly/…, /api/files). The key stays in the terminal process; this page never sees it.
//
// mountLibrary(root, { session, pricingUrl, plan }) renders into `root` and returns { refresh() }.

import { dropdown } from '/menu.js';
import { open3d, textButton, thumbButton, versionSources } from '/view3d.js';
import { showNoSession, typing, withPending } from '/ui.js';
import { loadInto, statusLine, progressLine, errorBlock, spinner, cardSkeletons, rowSkeletons, sideSkeleton, drawerSkeleton } from '/loading.js';
import { validPageSize, pageCount, pageSlice, showingText, selectionSpread, notOnPageText, onlySelected } from '/paging.js';
import { readPref, writePref, layoutToggle, miniPager, pager, listTable, selectionControls, picker, landOnPage } from '/catalog-ui.js';
import { asCard, stateOf, STATES, SIZE_BUCKETS, DATE_BUCKETS, VERSION_BUCKETS, DEFAULT_FILTERS, filtered, matches, stateCounts, formatCounts, SORTS, SORT_COLUMNS, validSort, sortCards, READ_AT_ONCE } from '/library-catalog.js';

const ACCEPT = ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.ply', '.usdz', '.usda', '.usdc', '.zip', '.step', '.stp', '.iges', '.igs', '.blend'];

// ---- small helpers ------------------------------------------------------------------------------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const ICONS = {
  search: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>',
  check: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 6.2 2.3 2.3 4.7-5"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
  cube: '<svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M14 3.5 23.5 9v10L14 24.5 4.5 19V9L14 3.5Z"/><path d="M4.5 9 14 14.5 23.5 9M14 14.5v10"/></svg>',
};
const icon = (name) => {
  const span = h('span', { class: 'lib-icon', 'aria-hidden': 'true' });
  span.innerHTML = ICONS[name];
  return span;
};

function bytes(n) {
  if (n == null || !Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let unit = 0;
  // Binary units, as lepoly's plans count them (its "500 MB" is 500 × 1024² bytes).
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;
const compact = (n) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const extOf = (name) => (name.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase();

class LibError extends Error {
  constructor(status, error = {}) {
    super(error.message ?? `The request failed (${status}).`);
    Object.assign(this, { status, code: error.code ?? `HTTP_${status}`, details: error.details, requestId: error.requestId, explained: error.explained ?? null });
  }
}

/** One call to lepoly through the local proxy. Resolves with { data, location, retryAfter }. */
async function lp(method, path, { query, body } = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) if (value != null && value !== '') params.set(key, String(value));
  const qs = params.size ? `?${params}` : '';
  const init = { method, headers: {} };
  if (method !== 'GET') {
    init.headers['content-type'] = 'application/json'; // the local server refuses anything else
    init.body = JSON.stringify(body ?? {});
  }
  let response;
  try {
    response = await fetch(`/api/lepoly${path}${qs}`, init);
  } catch {
    throw new LibError(0, { code: 'OFFLINE', message: 'The app in your terminal is not answering. Is it still running?' });
  }
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (response.status === 401 && data?.error?.code === 'NO_SESSION') showNoSession(data.error.message);
  if (!response.ok) throw new LibError(response.status, data?.error);
  return {
    data,
    location: response.headers.get('x-lepoly-location'),
    retryAfter: Number(response.headers.get('x-lepoly-retry-after')) || null,
  };
}

const get = async (path, query) => (await lp('GET', path, { query })).data;

/** Every item of a paged list. */
async function all(path, query = {}) {
  const items = [];
  let cursor;
  do {
    const page = await get(path, { ...query, limit: 100, cursor });
    items.push(...(page?.data ?? []));
    cursor = page?.nextCursor;
  } while (cursor);
  return items;
}

/** Polls a version (by the location lepoly gave) until it is processed. */
async function followVersion(location, onTick = () => {}, retryAfter = 3) {
  const path = location.replace(/^\/v1(?=\/)/, '');
  for (let ticks = 0; ; ticks++) {
    const version = await get(path);
    onTick(version, ticks);
    if (version?.processing === 'ready' || version?.processing === 'failed') return version;
    await sleep(Math.max(2, retryAfter) * 1000);
  }
}

// ---- the manager --------------------------------------------------------------------------------

let offKeys = null; // removes the previous mount's Escape handler

export function mountLibrary(root, ctx = {}) {
  if (!document.querySelector('link[href="/library.css"]')) {
    document.head.append(h('link', { rel: 'stylesheet', href: '/library.css' }));
  }

  const state = {
    key: null,
    plan: ctx.plan ?? null,
    libraries: [],
    libraryId: null,
    collections: [],
    collectionId: null,
    assets: [], // every model read so far, as cards (library-catalog.js asCard), in lepoly's order
    cursor: null, // where reading stopped, when a library holds more than READ_AT_ONCE
    complete: false,
    loadingAssets: false,
    booting: true, // the key, plan and libraries aren't in yet
    failed: false, // they didn't come
    assetsError: null,
    collectionsLoading: false,
    searching: false,
    noStats: false, // lepoly refused include=stats: list without face counts
    extras: [], // search results not among the models read (only while reading is incomplete)
    hits: null, // ids lepoly's own search found for the query, or null
    matchedBy: new Map(),
    membership: null, // asset id → names of the collections it is in, when that was cheap to read
    rev: 0, // bumped when the cards change, so the page in view is drawn again
    filters: { ...DEFAULT_FILTERS },
    sort: validSort(readPref('mm.library.sort')),
    layout: readPref('mm.library.layout') === 'list' ? 'list' : 'grid',
    pageSize: validPageSize(readPref('mm.library.pageSize')),
    page: 1,
    pageOrder: [],
    selected: new Set(),
    uploads: [],
    uploadQueue: Promise.resolve(),
    drawer: null, // { assetId, asset, versions, downloads: { [versionId+file]: {...} } }
  };
  const els = {};

  const scopes = () => state.key?.scopes ?? ctx.session?.lepoly?.scopes ?? [];
  const can = (...wanted) => wanted.some((scope) => scopes().includes(scope));
  const cannot = (action) => `This key may not ${action}. Create a key with the manage preset for full control.`;
  const library = () => state.libraries.find((l) => l.id === state.libraryId) ?? null;
  const collection = () => state.collections.find((c) => c.id === state.collectionId) ?? null;
  const readOnly = () => Boolean(state.plan?.overPlan);
  const pricingUrl = ctx.pricingUrl ?? 'https://lepoly.com/pricing';

  // ---- layout ----------------------------------------------------------------------------------

  els.libraries = h('nav', { class: 'lib-list', 'aria-label': 'Libraries' });
  els.newLibrary = h('div');
  els.collections = h('nav', { class: 'lib-list', 'aria-label': 'Collections' });
  els.newCollection = h('div');
  els.account = h('section', { class: 'lib-account', 'aria-label': 'Plan and key' });
  els.side = h(
    'aside',
    { class: 'lib-side' },
    els.account,
    h('section', { class: 'lib-side-group' }, h('h2', { class: 'label-caps' }, 'Libraries'), els.libraries, els.newLibrary),
    h('section', { class: 'lib-side-group' }, h('h2', { class: 'label-caps' }, 'Collections'), els.collections, els.newCollection),
  );

  els.title = h('h1');
  els.sub = h('p', { class: 'lib-sub' });
  els.headActions = h('div', { class: 'lib-head-actions' });
  els.notice = h('div', { class: 'lib-notice-slot', role: 'alert' });
  els.fileInput = h('input', { type: 'file', multiple: true, accept: ACCEPT.join(','), hidden: true, onchange: () => onFilesChosen([...els.fileInput.files]) });
  els.uploads = h('section', { class: 'lib-uploads', 'aria-label': 'Uploads', hidden: true });

  // The toolbar, as on the Copy tab: search and filters, the sort, Grid | List; then the selection
  // and the compact pager; then what to do with the selection. It stays at the top as you scroll.
  els.search = h('input', { class: 'input', type: 'search', placeholder: 'Search this library', 'aria-label': 'Search models', enterkeyhint: 'search' });
  els.search.addEventListener('input', () => setQuery(els.search.value));
  els.search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSearch();
    } else if (event.key === 'Escape' && els.search.value) {
      event.preventDefault();
      event.stopPropagation();
      els.search.value = '';
      setQuery('');
    }
  });
  els.searchWrap = h('div', { class: 'search lib-search', role: 'search' }, icon('search'), els.search, h('kbd', {}, '/'));
  els.stateChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
  els.formatSelect = dropdown({ label: 'Format', size: 'small', value: 'any', options: [{ value: 'any', label: 'Any format' }], onChange: (value) => setFilter('format', value) });
  els.formatKey = '';
  const bucketOptions = (buckets) => Object.entries(buckets).map(([value, b]) => ({ value, label: b.label }));
  els.sizeSelect = dropdown({ label: 'File size', size: 'small', value: 'any', options: bucketOptions(SIZE_BUCKETS), onChange: (value) => setFilter('size', value) });
  els.dateSelect = dropdown({ label: 'Updated', size: 'small', value: 'any', options: bucketOptions(DATE_BUCKETS), onChange: (value) => setFilter('date', value) });
  els.versionSelect = dropdown({ label: 'Versions', size: 'small', value: 'any', options: bucketOptions(VERSION_BUCKETS), onChange: (value) => setFilter('versions', value) });
  els.sortSelect = dropdown({ label: 'Sort', size: 'small', value: state.sort, options: Object.entries(SORTS).map(([value, [label]]) => ({ value, label })), onChange: (value) => setSort(value) });
  els.layoutToggle = layoutToggle({ value: state.layout, onChange: (layout) => setLayout(layout) });
  els.miniPager = miniPager({ onPage: (page) => goToPage(page) });
  els.sel = selectionControls({ onSelectAll: () => selectShown(), onSelectPage: () => selectPage(true), onSelectNone: () => selectNone(), onShowHidden: () => clearFilters(), onShowSelected: (on) => { state.onlySet = on && state.selected.size ? new Set(state.selected) : null; refilter(); } });
  els.bulk = h('div', { class: 'toolbar-row lib-bulk' });
  els.toolbar = h(
    'div',
    { class: 'toolbar lib-toolbar' },
    h('div', { class: 'toolbar-row' }, els.searchWrap, els.stateChips, els.formatSelect, els.sizeSelect, els.dateSelect, els.versionSelect, els.sortSelect, h('span', { class: 'spacer' }), els.layoutToggle),
    h('div', { class: 'toolbar-row' }, els.sel.selectShown, els.sel.selectPage, els.sel.selectNone, els.sel.hint, h('span', { class: 'spacer' }), els.miniPager, els.sel.summary),
    els.bulk,
  );

  els.grid = h('div', { class: 'grid lib-grid' });
  els.list = listTable({
    getSort: () => state.sort,
    onSort: (sort) => setSort(sort),
    onPageCheck: (on) => selectPage(on),
    sortColumns: SORT_COLUMNS,
    columns: [
      { key: 'pick', cls: 'c-pick' },
      { key: 'thumb', cls: 'c-thumb', hiddenLabel: 'Preview' },
      { key: 'name', label: 'Name', cls: 'c-name', sortable: true },
      { key: 'version', label: 'Version', cls: 'c-version' },
      { key: 'format', label: 'Format', cls: 'c-format' },
      { key: 'size', label: 'Size', cls: 'c-size', sortable: true },
      { key: 'faces', label: 'Faces', cls: 'c-faces', sortable: true },
      { key: 'colls', label: 'Collections', cls: 'c-colls' },
      { key: 'date', label: 'Updated', cls: 'c-date', sortable: true },
      { key: 'actions', cls: 'c-actions', hiddenLabel: '3D' },
    ],
  });
  els.list.table.classList.add('lib-table');
  // Paging moves focus here, so a screen reader starts the new page at its top.
  els.resultsHeading = h('h2', { class: 'visually-hidden', id: 'lib-results-heading', tabindex: '-1' }, 'Models');
  els.pageLive = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  els.results = h('section', { class: 'results', 'aria-labelledby': 'lib-results-heading' }, els.resultsHeading, els.pageLive, els.grid, els.list.table);
  els.empty = h('div', { class: 'empty lib-empty', hidden: true });
  els.pages = pager({ pageSize: state.pageSize, onPage: (page) => goToPage(page), onPageSize: (size) => setPageSize(size) });
  els.readNote = h('div', { class: 'lib-read', role: 'status', hidden: true });

  els.main = h(
    'div',
    { class: 'lib-main' },
    h('header', { class: 'head lib-head' }, h('div', { class: 'lib-head-text' }, els.title, els.sub), els.headActions),
    els.notice,
    els.uploads,
    els.toolbar,
    els.readNote,
    els.results,
    els.empty,
    els.pages.el,
    els.fileInput,
  );

  // The drawer: one model, its versions.
  els.drawerBody = h('div', { class: 'lib-drawer-body' });
  els.drawerClose = h('button', { class: 'btn lib-icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => closeDrawer() }, icon('close'));
  els.drawerTitle = h('h2', { class: 'lib-drawer-title', id: 'lib-drawer-title' });
  els.drawer = h(
    'aside',
    { class: 'lib-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lib-drawer-title', inert: true },
    h('div', { class: 'lib-drawer-head' }, els.drawerTitle, els.drawerClose),
    els.drawerBody,
  );
  els.scrim = h('div', { class: 'lib-scrim', onclick: () => closeDrawer() });
  els.versionInput = h('input', { type: 'file', accept: ACCEPT.join(','), hidden: true, onchange: () => onVersionChosen(els.versionInput.files[0]) });

  els.dialog = h('dialog', { class: 'lib-dialog' });

  root.replaceChildren(h('div', { class: 'lib' }, els.side, els.main), els.scrim, els.drawer, els.versionInput, els.dialog);

  // `root` outlives this view (the Move tab reuses it): one listener per mount, and none left behind.
  offKeys?.();
  const onKey = (event) => {
    if (!els.drawer.isConnected) return offKeys?.();
    if (event.key === 'Escape' && state.drawer && !els.dialog.open) {
      event.preventDefault();
      closeDrawer();
    }
  };
  // "/" goes to the search, as on the Copy tab (which leaves the key to this view while it shows).
  const onSlash = (event) => {
    if (!els.drawer.isConnected) return offKeys?.();
    if (event.key === '/' && !typing(event) && !state.drawer && !document.querySelector('dialog[open]') && !els.toolbar.hidden) {
      event.preventDefault();
      els.search.focus();
    }
  };
  root.addEventListener('keydown', onKey);
  document.addEventListener('keydown', onSlash);
  offKeys = () => {
    root.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', onSlash);
    offKeys = null;
  };

  // ---- errors ----------------------------------------------------------------------------------

  /** A refusal, in words: lepoly's explanation when it is a limit, else its message and code. */
  function errorView(error, { compact: small = false } = {}) {
    const explained = error?.explained;
    const lines = explained
      ? [h('p', {}, h('b', {}, explained.title), ' ', explained.detail), explained.action && h('p', {}, explained.action)]
      : [h('p', {}, error?.message ?? String(error))];
    const meta = [error?.code, error?.requestId && `request ${error.requestId}`].filter(Boolean).join(' · ');
    return h(
      'div',
      { class: `notice lib-notice${small ? ' is-small' : ''}` },
      h(
        'div',
        {},
        lines,
        explained?.upgrade && h('p', {}, h('a', { href: explained.upgrade.url ?? pricingUrl, target: '_blank', rel: 'noopener' }, `Upgrade to ${explained.upgrade.name}`)),
        meta && h('p', { class: 'code mono' }, meta),
      ),
    );
  }

  function showError(error, slot = els.notice) {
    slot.replaceChildren(errorView(error));
    if (slot === els.notice) slot.scrollIntoView({ block: 'nearest' });
  }
  const clearError = (slot = els.notice) => slot.replaceChildren();

  /** Runs a write; shows the refusal in `slot` instead of throwing. Resolves with the result or null. */
  async function attempt(work, slot = els.notice, label = null) {
    clearError(slot);
    // A write from a dialog or a menu has no button left to show it is working: `label` says it here.
    const timer = label && setTimeout(() => slot.replaceChildren(statusLine(label)), 300);
    try {
      const result = await work();
      if (label) clearError(slot);
      return result;
    } catch (error) {
      showError(error, slot);
      if (error.code === 'PLAN_SPACE_OVER_PLAN' || error.code?.startsWith('PLAN_')) refreshPlan();
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- dialogs ---------------------------------------------------------------------------------

  /**
   * A modal question. fields: [{ name, label, value, multiline, required, maxLength }].
   * Resolves with the field values (or true when there are none), or null when cancelled.
   */
  function ask({ title, body, fields = [], confirm, destructive = false }) {
    return new Promise((resolve) => {
      const inputs = fields.map((field) =>
        h(field.multiline ? 'textarea' : 'input', {
          class: `input${field.multiline ? ' lib-textarea' : ''}`,
          name: field.name,
          value: field.value ?? '',
          maxLength: field.maxLength ?? 200,
          required: Boolean(field.required),
          rows: field.multiline ? 4 : null,
          id: `lib-ask-${field.name}`,
        }),
      );
      inputs.forEach((input, i) => (input.value = fields[i].value ?? '')); // a textarea takes its text as a property
      const error = h('p', { class: 'error-text' });
      const cancel = h('button', { class: 'btn', type: 'button', value: 'cancel', autofocus: !fields.length }, 'Cancel');
      const ok = h('button', { class: `btn ${destructive ? 'lib-btn-danger' : 'btn-primary'}`, type: 'submit', value: 'ok' }, confirm);
      const form = h(
        'form',
        { method: 'dialog', class: 'lib-dialog-form' },
        h('h2', {}, title),
        body && (Array.isArray(body) ? body : [body]).map((line) => (line instanceof Node ? line : h('p', {}, line))),
        fields.map((field, i) => h('div', { class: 'field' }, h('label', { for: `lib-ask-${field.name}` }, field.label), inputs[i])),
        error,
        h('div', { class: 'lib-dialog-actions' }, cancel, ok),
      );
      if (fields.length) inputs[0].autofocus = true;
      cancel.addEventListener('click', () => els.dialog.close('cancel'));
      form.addEventListener('submit', (event) => {
        const missing = fields.find((field, i) => field.required && !inputs[i].value.trim());
        if (missing) {
          event.preventDefault();
          error.textContent = `Give it a ${missing.label.toLowerCase()}.`;
          inputs[fields.indexOf(missing)].focus();
        }
      });
      els.dialog.replaceChildren(form);
      els.dialog.addEventListener(
        'close',
        () => {
          if (els.dialog.returnValue !== 'ok') return resolve(null);
          if (!fields.length) return resolve(true);
          resolve(Object.fromEntries(fields.map((field, i) => [field.name, inputs[i].value.trim()])));
        },
        { once: true },
      );
      els.dialog.returnValue = '';
      els.dialog.showModal();
    });
  }

  const nameList = (names) => {
    const shown = names.slice(0, 5);
    return h('ul', { class: 'lib-namelist' }, shown.map((name) => h('li', {}, name)), names.length > 5 && h('li', { class: 'lib-muted' }, `and ${names.length - 5} more`));
  };

  // ---- account: plan and key -------------------------------------------------------------------

  async function refreshPlan() {
    try {
      const response = await fetch('/api/plan?refresh=1');
      if (response.ok) state.plan = await response.json();
    } catch {}
    renderAccount();
    renderHead();
  }

  function renderAccount() {
    const plan = state.plan;
    const key = state.key ?? ctx.session?.lepoly ?? {};
    const rows = [];
    if (plan?.tier || plan?.name) {
      const limits = [
        plan.storageBytes && `${bytes(plan.storageBytes)} storage`,
        plan.maxUploadBytes && `${bytes(plan.maxUploadBytes)} per file`,
        plan.modelsPerDay && `${plan.modelsPerDay} models a day`,
      ].filter(Boolean);
      rows.push(h('p', { class: 'lib-plan' }, h('b', {}, `${plan.name} plan`), limits.length ? ` · ${limits.join(' · ')}` : ''));
    }
    if (plan?.overPlan) {
      rows.push(
        h(
          'div',
          { class: 'notice lib-notice is-small' },
          h(
            'div',
            {},
            h('p', {}, h('b', {}, 'Read-only.'), ` This space is over its ${plan.name} plan${plan.overPlanReasons?.includes('STORAGE_EXCEEDED') ? ': it holds more than its storage allows' : ''}. lepoly takes no new models or versions until it is back under, or upgraded.`),
            h('p', {}, 'Deleting models you no longer need makes room.'),
            plan.upgradeTo && h('p', {}, h('a', { href: pricingUrl, target: '_blank', rel: 'noopener' }, `Upgrade to ${plan.upgradeTo[0].toUpperCase()}${plan.upgradeTo.slice(1)}`)),
            h('p', {}, h('button', { class: 'btn btn-text', type: 'button', onclick: (event) => withPending(event.currentTarget, 'Checking…', refreshPlan) }, 'Check again')),
          ),
        ),
      );
    }
    const keyBits = [key.preset && `${key.preset[0].toUpperCase()}${key.preset.slice(1)} key`, key.expiresAt && `expires ${date(key.expiresAt)}`].filter(Boolean);
    if (keyBits.length) rows.push(h('p', { class: 'lib-muted' }, keyBits.join(', ')));
    if (key.preset && key.preset !== 'manage') rows.push(h('p', { class: 'lib-muted' }, 'Some actions need a manage key; they show why when unavailable.'));
    els.account.replaceChildren(...rows);
    els.account.hidden = !rows.length;
  }

  // ---- libraries and collections ---------------------------------------------------------------

  function listButton({ label, count, current, onclick }) {
    return h(
      'button',
      { class: 'lib-list-item', type: 'button', 'aria-current': current ? 'true' : null, onclick },
      h('span', { class: 'lib-list-label' }, label),
      count != null && h('span', { class: 'lib-list-count num' }, compact(count)),
    );
  }

  function renderLibraries() {
    if (state.booting) return els.libraries.replaceChildren(sideSkeleton(2));
    if (state.failed) return els.libraries.replaceChildren();
    els.libraries.replaceChildren(
      ...state.libraries.map((lib) =>
        listButton({ label: lib.name, count: lib.assetCount, current: lib.id === state.libraryId, onclick: () => openLibrary(lib.id) }),
      ),
    );
    if (!state.libraries.length) els.libraries.replaceChildren(h('p', { class: 'lib-muted' }, 'No libraries yet.'));
    els.newLibrary.replaceChildren(
      h(
        'button',
        {
          class: 'btn btn-text lib-side-action',
          type: 'button',
          disabled: !can('library.create'),
          title: can('library.create') ? null : cannot('create libraries'),
          onclick: createLibrary,
        },
        'New library',
      ),
    );
  }

  function renderCollections() {
    if (state.booting || state.collectionsLoading) return els.collections.replaceChildren(sideSkeleton());
    if (state.failed) return els.collections.replaceChildren();
    const items = [
      listButton({ label: 'All models', count: library()?.assetCount, current: !state.collectionId, onclick: () => openCollection(null) }),
      ...state.collections.map((c) => listButton({ label: c.name, count: c.assetCount, current: c.id === state.collectionId, onclick: () => openCollection(c.id) })),
    ];
    els.collections.replaceChildren(...items);
    els.newCollection.replaceChildren(
      h(
        'button',
        {
          class: 'btn btn-text lib-side-action',
          type: 'button',
          disabled: !state.libraryId || !can('collection.create'),
          title: can('collection.create') ? null : cannot('create collections'),
          onclick: () => createCollection(),
        },
        'New collection',
      ),
    );
  }

  async function loadLibraries() {
    state.libraries = await all('/libraries', { include: 'assetCount' });
    state.booting = false;
    if (!state.libraries.some((l) => l.id === state.libraryId)) state.libraryId = state.libraries[0]?.id ?? null;
    renderLibraries();
  }

  async function loadCollections({ reset = false } = {}) {
    if (reset) {
      state.collections = [];
      state.collectionsLoading = true;
      els.newCollection.replaceChildren();
      renderCollections();
    }
    try {
      await readCollections();
    } finally {
      state.collectionsLoading = false;
      renderCollections();
    }
  }

  async function readCollections() {
    state.collections = state.libraryId ? await all(`/libraries/${state.libraryId}/collections`, { include: 'assetCount' }) : [];
    if (!state.collections.some((c) => c.id === state.collectionId)) state.collectionId = null;
    renderCollections();
    loadMembership(); // in the background: the list's Collections column
  }

  async function openLibrary(id) {
    state.libraryId = id;
    state.collectionId = null;
    resetView();
    renderLibraries();
    renderHead();
    await Promise.all([loadCollections({ reset: true }).catch(showError), loadAssets(true)]);
  }

  async function openCollection(id) {
    state.collectionId = id;
    resetView();
    renderCollections();
    renderHead();
    await loadAssets(true);
  }

  /** Another library or collection: its models, from the first page, with no filters or selection. */
  function resetView() {
    assetsTicket++;
    searchTicket++;
    clearTimeout(searchTimer);
    Object.assign(state, { assets: [], extras: [], cursor: null, complete: false, hits: null, page: 1, pageOrder: [] });
    state.matchedBy.clear();
    state.filters = { ...DEFAULT_FILTERS };
    els.search.value = '';
    for (const select of [els.formatSelect, els.sizeSelect, els.dateSelect, els.versionSelect]) select.setValue('any');
    state.selected.clear();
    state.onlySet = null;
    picks.reset();
    touched();
    clearError();
    renderGrid();
  }

  async function createLibrary() {
    const values = await ask({
      title: 'New library',
      body: 'A library holds models and their collections.',
      fields: [{ name: 'name', label: 'Name', required: true, maxLength: 100 }, { name: 'description', label: 'Description (optional)', multiline: true, maxLength: 1000 }],
      confirm: 'Create library',
    });
    if (!values) return;
    const created = await attempt(() => lp('POST', '/libraries', { body: { name: values.name, ...(values.description ? { description: values.description } : {}) } }), els.notice, 'Creating the library…');
    if (!created) return;
    await loadLibraries();
    await openLibrary(created.data.id);
  }

  async function deleteLibrary() {
    const lib = library();
    if (!lib) return;
    const ok = await ask({
      title: `Delete “${lib.name}”?`,
      body: 'The library is empty. Deleting it can’t be undone.',
      confirm: 'Delete library',
      destructive: true,
    });
    if (!ok) return;
    const done = await attempt(() => lp('DELETE', `/libraries/${lib.id}`), els.notice, 'Deleting the library…');
    if (done === null) return;
    state.libraryId = null;
    await loadLibraries();
    if (state.libraryId) await openLibrary(state.libraryId);
    else renderAll();
  }

  async function createCollection(thenAdd = []) {
    const values = await ask({
      title: 'New collection',
      body: thenAdd.length ? `${plural(thenAdd.length, 'selected model')} will go in it.` : 'A collection groups models inside this library. A model can be in several.',
      fields: [{ name: 'name', label: 'Name', required: true, maxLength: 120 }, { name: 'description', label: 'Description (optional)', multiline: true, maxLength: 1000 }],
      confirm: 'Create collection',
    });
    if (!values) return null;
    const created = await attempt(() =>
      lp('POST', `/libraries/${state.libraryId}/collections`, { body: { name: values.name, ...(values.description ? { description: values.description } : {}) } }),
      els.notice,
      'Creating the collection…',
    );
    if (!created) return null;
    await loadCollections();
    return created.data;
  }

  async function editCollection() {
    const c = collection();
    if (!c) return;
    const values = await ask({
      title: 'Rename collection',
      fields: [
        { name: 'name', label: 'Name', value: c.name, required: true, maxLength: 120 },
        { name: 'description', label: 'Description', value: c.description ?? '', multiline: true, maxLength: 1000 },
      ],
      confirm: 'Save',
    });
    if (!values) return;
    const done = await attempt(() => lp('PATCH', `/collections/${c.id}`, { body: { name: values.name, description: values.description || null } }), els.notice, 'Saving the collection…');
    if (!done) return;
    await loadCollections();
    renderHead();
  }

  async function deleteCollection() {
    const c = collection();
    if (!c) return;
    const ok = await ask({
      title: `Delete the collection “${c.name}”?`,
      body: `Its ${plural(c.assetCount ?? 0, 'model')} stay in the library; only the grouping goes. This can’t be undone.`,
      confirm: 'Delete collection',
      destructive: true,
    });
    if (!ok) return;
    const done = await attempt(() => lp('DELETE', `/collections/${c.id}`), els.notice, 'Deleting the collection…');
    if (done === null) return;
    state.collectionId = null;
    await loadCollections();
    await openCollection(null);
  }

  // ---- head ------------------------------------------------------------------------------------

  function renderHead() {
    const lib = library();
    const c = collection();
    if (state.booting || state.failed) {
      els.title.textContent = state.failed ? 'Couldn’t open your library' : 'lepoly library';
      els.sub.replaceChildren(state.failed ? '' : statusLine('Reading your libraries…', { retry: state.slow ? refresh : null }));
      els.headActions.replaceChildren(...(state.failed ? [h('button', { class: 'btn btn-primary', type: 'button', onclick: refresh }, 'Try again')] : []));
      els.toolbar.hidden = true;
      return;
    }
    if (!lib) {
      els.title.textContent = state.libraries.length ? 'Choose a library' : 'No libraries yet';
      els.sub.textContent = can('library.create') ? 'Create one to hold your models.' : '';
      els.headActions.replaceChildren(...(can('library.create') ? [h('button', { class: 'btn btn-primary', type: 'button', onclick: createLibrary }, 'New library')] : []));
      els.toolbar.hidden = true;
      return;
    }
    els.toolbar.hidden = false;
    els.title.textContent = c ? c.name : lib.name;
    const count = c ? c.assetCount : lib.assetCount;
    els.sub.textContent = c
      ? [`${plural(count ?? 0, 'model')} in this collection of ${lib.name}.`, c.description].filter(Boolean).join(' ')
      : `${plural(count ?? 0, 'model')}${lib.description ? `. ${lib.description}` : '.'}`;

    const uploadBlocked = !can('asset.create') ? cannot('upload models') : readOnly() ? 'The space is read-only until it is back under its plan.' : null;
    const actions = [
      h(
        'button',
        { class: 'btn btn-primary', type: 'button', disabled: Boolean(uploadBlocked), title: uploadBlocked, onclick: () => els.fileInput.click() },
        c ? 'Upload models here' : 'Upload models',
      ),
    ];
    if (c) {
      actions.push(
        h('button', { class: 'btn', type: 'button', disabled: !can('collection.update'), title: can('collection.update') ? null : cannot('edit collections'), onclick: editCollection }, 'Rename'),
        h('button', { class: 'btn', type: 'button', disabled: !can('collection.delete'), title: can('collection.delete') ? null : cannot('delete collections'), onclick: deleteCollection }, 'Delete collection'),
      );
    } else {
      const empty = (lib.assetCount ?? 0) === 0;
      const why = !can('library.delete') ? cannot('delete libraries') : empty ? null : 'Only an empty library can be deleted: delete or move its models first.';
      actions.push(h('button', { class: 'btn', type: 'button', disabled: Boolean(why), title: why, onclick: deleteLibrary }, 'Delete library'));
    }
    els.headActions.replaceChildren(...actions);
    if (uploadBlocked && readOnly()) els.headActions.append(h('p', { class: 'lib-muted lib-why' }, uploadBlocked));
  }

  // ---- models: read, filter, sort, page, select ----------------------------------------------------
  // lepoly lists a library 100 models at a time behind a cursor, with no total and no offset, so a
  // page can't be asked for by number. The page reads the whole library (or collection) instead, up
  // to READ_AT_ONCE models, showing the first page as soon as it arrives; then search, filters, sorts,
  // pages and Select all work on all of it here, at once, as on the Copy tab. A bigger library says
  // how much was read and offers the rest (library-catalog.js READ_AT_ONCE).

  const touched = () => state.rev++;
  const allCards = () => (state.extras.length ? [...state.assets, ...state.extras] : state.assets);
  const findCard = (id) => state.assets.find((a) => a.id === id) ?? state.extras.find((a) => a.id === id) ?? null;
  const nowMs = () => Date.now();

  let sorted = { rev: -1, sort: '', list: [] };
  function orderedCards() {
    if (sorted.rev !== state.rev || sorted.sort !== state.sort) sorted = { rev: state.rev, sort: state.sort, list: sortCards(allCards(), state.sort) };
    return sorted.list;
  }
  /** Every model the search and filters let through, in order, across all pages. */
  const shownCards = () => {
    const opts = { now: nowMs(), hits: state.hits };
    // "Show selected" narrows the list to the ones picked when it was turned on.
    return onlySelected(orderedCards().filter((card) => matches(card, state.filters, opts)), state.onlySet, 'id');
  };

  // Each read takes a ticket; an answer for an older one (another library, collection or query
  // picked meanwhile) is dropped instead of landing in the new view.
  let assetsTicket = 0;

  async function loadAssets(reset) {
    const ticket = ++assetsTicket;
    if (!state.libraryId) {
      state.loadingAssets = false;
      return renderGrid();
    }
    if (reset) {
      state.assets = [];
      state.cursor = null;
      state.complete = false;
      touched();
    }
    state.loadingAssets = true;
    state.assetsError = null;
    renderGrid();
    const path = state.collectionId ? `/collections/${state.collectionId}/assets` : `/libraries/${state.libraryId}/assets`;
    let read = 0;
    try {
      for (;;) {
        let page;
        try {
          page = await get(path, { limit: 100, cursor: state.cursor ?? undefined, thumbnails: '1:1', include: state.noStats ? undefined : 'stats' });
        } catch (error) {
          // Face counts are a nicety: a lepoly that refuses include=stats still lists.
          if (error.status === 400 && !state.noStats) {
            state.noStats = true;
            continue;
          }
          throw error;
        }
        if (ticket !== assetsTicket) return;
        const known = new Set(state.assets.map((a) => a.id));
        const cards = (page?.data ?? []).map((asset) => asCard(asset)).filter((card) => !known.has(card.id));
        state.assets.push(...cards);
        read += cards.length;
        state.cursor = page?.nextCursor ?? null;
        touched();
        scheduleRender();
        if (!state.cursor || read >= READ_AT_ONCE) break;
      }
      state.complete = !state.cursor;
      if (state.extras.length) {
        const ids = new Set(state.assets.map((a) => a.id));
        state.extras = state.extras.filter((e) => !ids.has(e.id));
      }
    } catch (error) {
      if (ticket === assetsTicket) {
        state.assetsError = error;
        if (state.assets.length) showError(error);
      }
    } finally {
      if (ticket === assetsTicket) {
        state.loadingAssets = false;
        touched();
        renderGrid();
      }
    }
  }

  let frame = 0;
  function scheduleRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderGrid();
    });
  }

  /** Which collections each model is in: one read per collection, so only when there are few. */
  let membershipTicket = 0;
  async function loadMembership() {
    const ticket = ++membershipTicket;
    const list = state.collections;
    const total = list.reduce((n, c) => n + (c.assetCount ?? 0), 0);
    if (!list.length || list.length > 30 || total > READ_AT_ONCE) {
      if (state.membership) touched();
      state.membership = list.length ? null : new Map();
      return renderGrid();
    }
    const map = new Map();
    try {
      for (const c of list) {
        for (const asset of await all(`/collections/${c.id}/assets`)) {
          if (!map.has(asset.id)) map.set(asset.id, []);
          map.get(asset.id).push(c.name);
        }
        if (ticket !== membershipTicket) return;
      }
    } catch {
      return;
    }
    if (ticket !== membershipTicket) return;
    state.membership = map;
    touched();
    renderGrid();
  }

  // The search: the name filter is instant, over everything read; lepoly's own search (names,
  // descriptions, meaning) runs a moment later and adds what it finds. Filters apply to both.
  let searchTimer = 0;
  let searchTicket = 0;
  function setQuery(q) {
    state.filters.query = q;
    clearTimeout(searchTimer);
    if (!q.trim()) {
      searchTicket++;
      state.hits = null;
      state.searching = false;
      state.extras = [];
      state.matchedBy.clear();
      touched();
    } else searchTimer = setTimeout(runSearch, 350);
    refilter();
  }

  async function runSearch() {
    clearTimeout(searchTimer);
    const q = state.filters.query.trim();
    if (!q || !state.libraryId) return;
    const ticket = ++searchTicket;
    state.searching = true;
    renderGrid();
    try {
      const page = await get('/search', { q, libraryId: state.libraryId, collectionId: state.collectionId ?? undefined, limit: 50, thumbnails: '1:1' });
      if (ticket !== searchTicket || state.filters.query.trim() !== q) return;
      const results = page?.data ?? [];
      const ids = new Set(state.assets.map((a) => a.id));
      state.hits = new Set(results.map((r) => r.asset?.id).filter(Boolean));
      state.matchedBy = new Map(results.map((r) => [r.asset?.id, r.matchedBy]));
      state.extras = results
        .filter((r) => r.asset?.id && !ids.has(r.asset.id))
        .map((r) => asCard(r.asset, { thumbnails: r.thumbnails, viewerUrl: r.viewerUrl, version: r.version ?? r.asset.currentVersion, matchedBy: r.matchedBy }));
      touched();
      renderGrid();
    } catch {
      // The name filter still works; lepoly's search adding nothing is not worth a warning.
    } finally {
      if (ticket === searchTicket) {
        state.searching = false;
        renderGrid();
      }
    }
  }

  function setFilter(key, value) {
    if (state.filters[key] === value) return;
    state.filters[key] = value;
    refilter();
  }

  /** A filter, the search or the sort changed: back to the first page of the new list. */
  function refilter() {
    state.page = 1;
    renderGrid();
  }

  /** "Show" next to "N hidden by filters", and the empty state's button: every model again. */
  function clearFilters() {
    state.onlySet = null;
    els.search.value = '';
    if (state.filters.query) setQuery('');
    state.filters = { ...DEFAULT_FILTERS };
    els.formatSelect.setValue('any');
    els.sizeSelect.setValue('any');
    els.dateSelect.setValue('any');
    els.versionSelect.setValue('any');
    refilter();
  }

  function setSort(sort) {
    if (!SORTS[sort]) return;
    state.sort = sort;
    writePref('mm.library.sort', sort);
    els.sortSelect.setValue(sort);
    refilter();
  }

  function setLayout(layout) {
    if (state.layout === layout) return;
    state.layout = layout;
    writePref('mm.library.layout', layout);
    els.layoutToggle.set(layout);
    renderGrid(); // the same page, drawn the other way
  }

  function setPageSize(size) {
    state.pageSize = validPageSize(size);
    writePref('mm.library.pageSize', state.pageSize);
    state.page = 1;
    renderGrid();
  }

  function goToPage(page) {
    const before = state.page;
    state.page = page;
    renderGrid();
    if (state.page === before) return;
    const total = shownCards().length;
    const start = (state.page - 1) * state.pageSize + 1;
    landOnPage({
      live: els.pageLive,
      heading: els.resultsHeading,
      results: els.results,
      toolbar: els.toolbar,
      text: `Page ${state.page} of ${pageCount(total, state.pageSize)}. ${showingText({ start, end: start + state.pageOrder.length - 1, total })}.`,
    });
  }

  // ---- selection: across pages, as on the Copy tab --------------------------------------------------

  const picks = picker({
    order: () => state.pageOrder,
    set: (id, on) => (on ? state.selected.add(id) : state.selected.delete(id)),
    after: (changed) => afterSelection(changed),
  });

  /** Select all: everything the search and filters let through, on every page. */
  function selectShown() {
    for (const card of shownCards()) state.selected.add(card.id);
    afterSelection();
  }
  function selectPage(on) {
    for (const id of state.pageOrder) on ? state.selected.add(id) : state.selected.delete(id);
    afterSelection();
  }
  /** None means none, filtered out or not. */
  function selectNone() {
    state.selected.clear();
    afterSelection();
  }
  /** Forgets models that are gone (deleted, taken out of the collection in view). */
  function dropCards(ids) {
    const gone = new Set(ids);
    state.assets = state.assets.filter((a) => !gone.has(a.id));
    state.extras = state.extras.filter((a) => !gone.has(a.id));
    for (const id of gone) state.selected.delete(id);
    touched();
  }

  /** After a pick: only the cards (or rows) that changed are redrawn; never other pages'. */
  function afterSelection(ids = [...shownEls.keys()]) {
    for (const id of ids) paintPicked(id);
    updatePageCheck();
    renderToolbar(shownCards());
    renderBulk();
  }

  const shownEls = new Map(); // id → { el, input }, for the page in view
  function paintPicked(id) {
    const shown = shownEls.get(id);
    if (!shown) return;
    const on = state.selected.has(id);
    shown.el.classList.toggle('is-picked', on);
    shown.input.checked = on;
  }
  function updatePageCheck() {
    let on = 0;
    for (const id of state.pageOrder) if (state.selected.has(id)) on++;
    els.list.updatePageCheck({ on, can: state.pageOrder.length });
  }

  // ---- cards and rows ------------------------------------------------------------------------------

  function processingLabel(version) {
    if (!version) return '';
    if (version.processing === 'failed') return 'lepoly could not read it';
    if (version.processing && version.processing !== 'ready') return 'Processing';
    return `v${version.number ?? 1}`;
  }

  const view3d = (card) =>
    ctx.session?.viewer && card.version && stateOf(card) === 'ready' && thumbButton('view', `View ${card.name} in 3D`, (event) => open3d({ title: card.name, sources: [{ id: 'current', label: 'Current version', url: `/api/view/lepoly/${card.id}/current` }] }, event));

  /** Why a search found a model whose name doesn't hold the words: lepoly matched it otherwise. */
  function matchNote(card) {
    const q = state.filters.query.trim().toLowerCase();
    if (!q || card.name.toLowerCase().includes(q)) return null;
    const by = state.matchedBy.get(card.id) ?? card.matchedBy;
    return by ? `matched by ${by}` : null;
  }

  const facts = (card) => [processingLabel(card.version), card.format, card.sizeBytes != null && bytes(card.sizeBytes)].filter(Boolean);

  function cardEl(card) {
    const picked = state.selected.has(card.id);
    // The corner label toggles the hidden checkbox (Space and Shift+Space on it, too); the thumbnail opens the drawer.
    const input = picks.input(card.id, `Select ${card.name}`, { class: 'visually-hidden' });
    input.checked = picked;
    const pick = h('label', { class: 'pick lib-pick', onclick: (event) => event.stopPropagation() }, input, icon('check'));
    const thumb = h(
      'div',
      { class: 'thumb lib-thumb', onclick: (event) => openDrawer(card.id, event.currentTarget.closest('.lib-card')?.querySelector('.lib-card-open')) },
      card.thumb ? h('img', { src: card.thumb, alt: '', loading: 'lazy', decoding: 'async' }) : h('div', { class: 'lib-thumb-empty' }, icon('cube')),
      pick,
      view3d(card) && h('span', { class: 'v3d-thumb-actions' }, view3d(card)),
    );
    const note = matchNote(card);
    const el = h(
      'article',
      { class: `card lib-card${picked ? ' is-picked' : ''}${stateOf(card) === 'failed' ? ' is-failed' : ''}`, dataset: { id: card.id } },
      thumb,
      h(
        'div',
        { class: 'body' },
        h('button', { class: 'lib-card-open', type: 'button', onclick: (event) => openDrawer(card.id, event.currentTarget) }, h('span', { class: 'name', title: card.name }, card.name)),
        h('div', { class: 'meta' }, h('span', {}, facts(card).join(' · ')), note && h('span', {}, `· ${note}`)),
      ),
    );
    el.addEventListener('click', picks.notePointer, true); // seen before the checkbox changes
    shownEls.set(card.id, { el, input });
    return el;
  }

  const dash = '—';
  function rowEl(card) {
    const picked = state.selected.has(card.id);
    const input = picks.input(card.id, `Select ${card.name}`);
    input.checked = picked;
    const colls = state.membership?.get(card.id) ?? [];
    const note = matchNote(card);
    const el = h(
      'tr',
      { class: `mrow lib-mrow${picked ? ' is-picked' : ''}${stateOf(card) === 'failed' ? ' is-failed' : ''}`, dataset: { id: card.id } },
      h('td', { class: 'c-pick' }, h('label', { class: 'pick-hit' }, input)),
      h('td', { class: 'c-thumb' }, h('span', { class: 'mthumb' }, card.thumb ? h('img', { src: card.thumb, alt: '', loading: 'lazy', decoding: 'async', width: 40, height: 40 }) : icon('cube'))),
      h(
        'th',
        { scope: 'row', class: 'c-name' },
        h('button', { class: 'lib-row-open', type: 'button', title: card.name, onclick: (event) => openDrawer(card.id, event.currentTarget) }, h('span', { class: 'name' }, card.name)),
        h('span', { class: 'sub' }, [...facts(card), note].filter(Boolean).join(' · ')),
        note && h('span', { class: 'lib-match' }, note),
      ),
      h('td', { class: 'c-version num', title: processingLabel(card.version) || null }, processingLabel(card.version) || dash),
      h('td', { class: 'c-format' }, card.format ?? dash),
      h('td', { class: 'c-size num' }, card.sizeBytes != null ? bytes(card.sizeBytes) : dash),
      h('td', { class: 'c-faces num' }, card.faces != null ? compact(card.faces) : dash),
      h('td', { class: 'c-colls', title: colls.join(', ') || null }, colls.length ? colls.join(', ') : dash),
      h('td', { class: 'c-date' }, card.updatedAt ? date(card.updatedAt) : dash),
      h('td', { class: 'c-actions' }, view3d(card) && h('span', { class: 'row-actions' }, view3d(card))),
    );
    el.addEventListener('click', picks.notePointer, true);
    // A click anywhere on the row (but its buttons and links) picks it.
    el.addEventListener('click', (event) => {
      if (event.target.closest('button, a, input, label')) return;
      input.click();
    });
    el.addEventListener('mousedown', (event) => event.shiftKey && event.preventDefault()); // no text selection on Shift-click
    shownEls.set(card.id, { el, input });
    return el;
  }

  const rendered = { layout: '', ids: [], rev: -1 };
  const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

  function renderPage(cards) {
    shownEls.clear();
    const list = state.layout === 'list';
    els.grid.classList.remove('is-loading-list');
    if (list) {
      els.grid.replaceChildren();
      els.list.tbody.replaceChildren(...cards.map(rowEl));
    } else {
      els.list.tbody.replaceChildren();
      els.grid.replaceChildren(...cards.map(cardEl));
    }
    els.grid.hidden = list || !cards.length;
    els.list.table.hidden = !list || !cards.length;
  }

  function renderGrid() {
    const nothingYet = state.booting || !state.libraryId || ((state.loadingAssets || state.assetsError) && !state.assets.length);
    if (nothingYet) {
      shownEls.clear();
      rendered.ids = [];
      rendered.layout = '';
      state.pageOrder = [];
      els.list.table.hidden = true;
      els.list.tbody.replaceChildren();
      const waiting = state.booting || (state.libraryId && !state.assetsError);
      els.grid.hidden = !waiting;
      els.grid.classList.toggle('is-loading-list', state.layout === 'list');
      els.grid.replaceChildren(...(waiting ? (state.layout === 'list' ? rowSkeletons : cardSkeletons)() : []));
      els.results.toggleAttribute('aria-busy', Boolean(waiting));
      els.pages.el.hidden = true;
      els.pages.reset();
      els.empty.hidden = !state.assetsError;
      if (state.assetsError) els.empty.replaceChildren(errorBlock(`Couldn’t read these models: ${state.assetsError.message}`, () => loadAssets(true)));
      renderReadNote();
      renderToolbar([]);
      renderBulk();
      return;
    }
    els.results.removeAttribute('aria-busy');
    const list = shownCards();
    const slice = pageSlice(list, state.page, state.pageSize);
    state.page = slice.page;
    const ids = slice.items.map((card) => card.id);
    if (rendered.layout !== state.layout || rendered.rev !== state.rev || !sameIds(rendered.ids, ids)) {
      renderPage(slice.items);
      Object.assign(rendered, { layout: state.layout, ids, rev: state.rev });
    }
    state.pageOrder = ids;
    const table = els.list.table;
    table.classList.toggle('no-faces', !allCards().some((c) => c.faces != null));
    table.classList.toggle('no-colls', !state.membership || state.collections.length === 0);
    els.list.updateSort(state.sort);
    updatePageCheck();
    if (els.pages.render(slice, state.pageSize, els.miniPager)) els.resultsHeading.textContent = slice.pages > 1 ? `Models, page ${slice.page} of ${slice.pages}` : 'Models';
    renderEmpty(list);
    renderReadNote();
    renderToolbar(list);
    renderBulk();
  }

  function renderEmpty(list) {
    const none = !state.assets.length && !state.extras.length && !state.loadingAssets;
    els.empty.hidden = list.length > 0 || (state.loadingAssets && !none);
    if (els.empty.hidden) return;
    if (state.searching) return els.empty.replaceChildren(statusLine('Searching lepoly…'));
    const where = collection()?.name ?? library()?.name ?? 'this library';
    if (none && !state.filters.query.trim()) {
      els.empty.replaceChildren(
        h('p', {}, state.collectionId ? 'This collection is empty. Select models in All models and add them here.' : 'No models in this library yet. Upload some, or copy them in from another platform on the Copy tab.'),
      );
      return;
    }
    const q = state.filters.query.trim();
    els.empty.replaceChildren(
      h('p', { class: 'lib-empty-title' }, q ? `Nothing in ${where} matches “${q}”${filtered({ ...state.filters, query: '' }) ? ' with these filters' : ''}.` : 'No models match these filters.'),
      h('p', {}, h('button', { class: 'btn', type: 'button', onclick: () => clearFilters() }, q ? 'Clear the search and filters' : 'Clear filters')),
    );
  }

  /** While reading: how far it got. A library bigger than READ_AT_ONCE: how much was read, and the rest on request. */
  function renderReadNote() {
    const total = (state.collectionId ? collection()?.assetCount : library()?.assetCount) ?? null;
    const n = state.assets.length;
    if (state.loadingAssets && n) {
      els.readNote.hidden = false;
      els.readNote.replaceChildren(progressLine(total ? `Reading models… ${n.toLocaleString()} of ${total.toLocaleString()}` : `Reading models… ${n.toLocaleString()}`, n, total));
      return;
    }
    if (!state.loadingAssets && state.cursor) {
      els.readNote.hidden = false;
      els.readNote.replaceChildren(
        h('p', { class: 'lib-muted' }, `Read the newest ${n.toLocaleString()}${total ? ` of ${total.toLocaleString()}` : ''} models. Search, filters, sorting and Select all cover those.`),
        h('button', { class: 'btn btn-text', type: 'button', onclick: (event) => withPending(event.currentTarget, 'Reading…', () => loadAssets(false)) }, total ? `Read the other ${Math.max(0, total - n).toLocaleString()}` : 'Read more'),
      );
      return;
    }
    els.readNote.hidden = true;
    els.readNote.replaceChildren();
  }

  function renderToolbar(list) {
    const cards = allCards();
    const opts = { now: nowMs(), hits: state.hits };
    // State chips: counts under the other filters; an empty one hides unless it is the one chosen.
    const counts = stateCounts(cards, state.filters, opts);
    if (state.filters.state === 'drafts' && !counts.draftsKnown) state.filters.state = 'all';
    if (els.stateChips.children.length !== STATES.length) {
      els.stateChips.replaceChildren(
        ...STATES.map(([id, label]) => {
          const n = document.createElement('span');
          n.className = 'n';
          return h('button', { class: 'chip', type: 'button', dataset: { id }, onclick: () => setFilter('state', id) }, label, n);
        }),
      );
    }
    STATES.forEach(([id], i) => {
      const chip = els.stateChips.children[i];
      chip.setAttribute('aria-pressed', String(state.filters.state === id));
      chip.lastChild.textContent = counts[id].toLocaleString();
      chip.hidden = id !== 'all' && state.filters.state !== id && (id === 'drafts' ? !counts.draftsKnown || !counts.drafts : !counts[id]);
    });
    // Formats: those present, most common first. With only one there is nothing to choose.
    const formats = formatCounts(cards);
    const key = formats.map((f) => `${f.format}:${f.n}`).join('|');
    if (key !== els.formatKey) {
      els.formatKey = key;
      els.formatSelect.setOptions([{ value: 'any', label: 'Any format' }, ...formats.map((f) => ({ value: f.format, label: f.format, hint: f.n.toLocaleString() }))]);
      els.formatSelect.setValue(state.filters.format);
    }
    els.formatSelect.hidden = formats.length < 2 && state.filters.format === 'any';
    const facesKnown = cards.some((c) => c.faces != null);
    els.sortSelect.setOption('most-faces', { hidden: !facesKnown });
    els.sortSelect.setOption('fewest-faces', { hidden: !facesKnown });
    const spread = selectionSpread(state.selected, list, (state.pageOrder ?? []).map((id) => ({ id })), 'id');
    els.sel.update({
      count: state.selected.size,
      shown: list.length,
      hidden: spread.hidden,
      otherPages: spread.otherPages,
      onlySelected: Boolean(state.onlySet),
      filtered: filtered(state.filters) || Boolean(state.onlySet),
      manyPages: pageCount(list.length, state.pageSize) > 1,
    });
  }

  function renderBulk() {
    // A background refresh must not pull an open menu out from under the pointer; the next
    // render after it closes catches up.
    if (els.bulk.querySelector('.dd[aria-expanded="true"]')) return;
    const n = state.selected.size;
    els.bulk.hidden = !n;
    if (!n) return els.bulk.replaceChildren();
    const chosen = allCards().filter((a) => state.selected.has(a.id));
    const others = state.collections.filter((c) => c.id !== state.collectionId);
    const addSelect = dropdown({
      mode: 'menu',
      size: 'small',
      text: 'Add to collection',
      label: `Add ${plural(n, 'model')} to a collection`,
      disabled: !can('collection.update', 'collection.create'),
      options: [
        ...others.map((c) => ({ value: c.id, label: c.name, hint: c.assetCount != null ? plural(c.assetCount, 'model') : undefined })),
        ...(can('collection.create') ? [{ value: '__new', label: 'New collection…', separator: others.length > 0 }] : []),
      ],
      onChange: async (value) => {
        if (value === '__new') {
          const made = await createCollection(chosen.map((a) => a.id));
          if (made) await addToCollection(made.id, chosen);
        } else await addToCollection(value, chosen);
      },
    });
    // Selected ones on other pages are acted on too: said, so the number matches what's ticked in view.
    const away = notOnPageText({ count: n, here: (state.pageOrder ?? []).filter((id) => state.selected.has(id)).length });
    const actions = [h('span', { class: 'lib-muted lib-bulk-label' }, `With the ${plural(n, 'selected model')}${away ? ` ${away}` : ''}:`), addSelect];
    if (state.collectionId) {
      actions.push(h('button', { class: 'btn', type: 'button', disabled: !can('collection.update'), onclick: (event) => removeFromCollection(chosen, event.currentTarget) }, 'Take out of collection'));
    }
    actions.push(
      h(
        'button',
        { class: 'btn lib-btn-danger-quiet', type: 'button', disabled: !can('asset.delete'), title: can('asset.delete') ? null : cannot('delete models'), onclick: () => deleteAssets(chosen) },
        `Delete ${plural(n, 'model')}`,
      ),
    );
    els.bulk.replaceChildren(...actions);
  }

  async function addToCollection(collectionId, chosen) {
    const target = state.collections.find((c) => c.id === collectionId);
    const result = await attempt(() => lp('POST', `/collections/${collectionId}/assets`, { body: { assetIds: chosen.map((a) => a.id) } }), els.notice, `Adding ${plural(chosen.length, 'model')}…`);
    if (!result) return;
    const added = result.data?.added ?? chosen.length;
    flash(`${plural(added, 'model')} added to ${target?.name ?? 'the collection'}${result.data?.alreadyPresent ? `; ${result.data.alreadyPresent} already there` : ''}.`);
    state.selected.clear();
    state.onlySet = null;
    await loadCollections();
    renderGrid();
  }

  async function removeFromCollection(chosen, button) {
    const c = collection();
    let done = 0;
    await withPending(button, 'Taking out…', async () => {
      for (const [i, asset] of chosen.entries()) {
        const ok = await attempt(() => lp('DELETE', `/collections/${c.id}/assets/${asset.id}`));
        if (ok === null) return; // the refusal is on screen
        dropCards([asset.id]);
        done++;
        if (i + 1 < chosen.length) els.notice.replaceChildren(progressLine(`Taking out ${i + 1} of ${chosen.length}…`, i + 1, chosen.length));
      }
    });
    if (done === chosen.length) clearError();
    await loadCollections();
    renderHead();
    renderGrid();
  }

  async function deleteAssets(chosen) {
    const ok = await ask({
      title: chosen.length === 1 ? `Delete “${chosen[0].name}”?` : `Delete ${plural(chosen.length, 'model')}?`,
      body: [
        chosen.length > 1 && nameList(chosen.map((a) => a.name)),
        h('p', {}, `${chosen.length === 1 ? 'It goes' : 'They go'} from lepoly with every version, and out of every collection. This can’t be undone.`),
      ].filter(Boolean),
      confirm: chosen.length === 1 ? 'Delete model' : `Delete ${plural(chosen.length, 'model')}`,
      destructive: true,
    });
    if (!ok) return;
    const failures = [];
    for (const [i, asset] of chosen.entries()) {
      els.notice.replaceChildren(progressLine(`Deleting ${i + 1} of ${chosen.length}…`, i, chosen.length));
      try {
        await lp('DELETE', `/assets/${asset.id}`);
        dropCards([asset.id]);
        scheduleRender();
      } catch (error) {
        failures.push({ asset, error });
        if (error.status === 401 || error.status === 403) break; // the key, not the model
      }
    }
    if (failures.length) showError(failures[0].error);
    else flash(`${plural(chosen.length, 'model')} deleted.`);
    if (state.drawer && chosen.some((a) => a.id === state.drawer.assetId)) closeDrawer();
    await Promise.all([loadLibraries().catch(() => {}), loadCollections().catch(() => {})]);
    renderHead();
    refreshPlan();
  }

  /** A quiet confirmation line under the head. */
  let flashTimer;
  function flash(text) {
    clearTimeout(flashTimer);
    els.notice.replaceChildren(h('p', { class: 'lib-flash', role: 'status' }, text));
    flashTimer = setTimeout(() => {
      if (els.notice.querySelector('.lib-flash')) els.notice.replaceChildren();
    }, 6000);
  }

  // ---- uploads ---------------------------------------------------------------------------------

  function onFilesChosen(files) {
    els.fileInput.value = '';
    for (const file of files) queueUpload({ file, libraryId: state.libraryId, collectionId: state.collectionId });
  }

  function queueUpload({ file, libraryId, collectionId, assetId }) {
    const upload = { id: `${Date.now()}-${Math.random()}`, name: file.name, size: file.size, phase: 'waiting', progress: 0, error: null, assetId };
    const ext = extOf(file.name);
    if (!ACCEPT.includes(ext)) {
      upload.phase = 'failed';
      upload.error = { message: `lepoly doesn’t take ${ext || 'files without an extension'}. It takes ${ACCEPT.join(' ')}.` };
    } else if (state.plan?.maxUploadBytes && file.size > state.plan.maxUploadBytes) {
      upload.phase = 'failed';
      upload.error = {
        code: 'PLAN_UPLOAD_TOO_LARGE',
        message: `${bytes(file.size)} is over the ${state.plan.name} plan’s ${bytes(state.plan.maxUploadBytes)} per file.`,
        explained: state.plan.upgradeTo ? { title: 'File too large for your plan', detail: `The ${state.plan.name} plan takes files up to ${bytes(state.plan.maxUploadBytes)}; this one is ${bytes(file.size)}.`, action: 'Send a smaller or optimized file, or upgrade.', upgrade: { name: state.plan.upgradeTo[0].toUpperCase() + state.plan.upgradeTo.slice(1), url: pricingUrl } } : null,
      };
    }
    state.uploads.push(upload);
    renderUploads();
    if (upload.phase === 'failed') return;
    // One at a time: a key holds at most 20 unused uploads, and the files share one connection anyway.
    state.uploadQueue = state.uploadQueue.then(() => sendUpload(upload, file, { libraryId, collectionId, assetId })).catch(() => {});
  }

  function sendFile(file, query, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/files?${new URLSearchParams(query)}`);
      xhr.setRequestHeader('x-modelmover', '1');
      xhr.setRequestHeader('content-type', 'application/octet-stream');
      xhr.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
      xhr.upload.onload = () => onProgress(1, true);
      xhr.onload = () => {
        let body = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new LibError(xhr.status, body?.error));
      };
      xhr.onerror = () => reject(new LibError(0, { code: 'OFFLINE', message: 'The app in your terminal is not answering. Is it still running?' }));
      xhr.send(file);
    });
  }

  async function sendUpload(upload, file, { libraryId, collectionId, assetId }) {
    const set = (patch) => {
      Object.assign(upload, patch);
      renderUploads();
    };
    try {
      set({ phase: 'sending', progress: 0 });
      const query = assetId ? { assetId, fileName: file.name } : { libraryId, fileName: file.name, name: file.name.replace(/\.[^.]+$/, '') };
      const created = await sendFile(file, query, (share, sent) => set(sent ? { phase: 'lepoly', progress: 1 } : { progress: share }));
      set({ phase: 'processing', progress: 0, assetId: created.asset?.id ?? assetId });
      const version = await followVersion(created.location, (_v, ticks) => set({ progress: Math.min(0.92, 1 - 0.85 ** (ticks + 1)) }), created.retryAfter ?? 3);
      if (version.processing === 'failed') {
        set({ phase: 'failed', error: { code: version.failure?.code ?? 'ingest.failed', message: version.failure?.message ?? 'lepoly could not read this file.' } });
        return;
      }
      set({ phase: 'ready', progress: 1 });
      if (!assetId && collectionId && created.asset?.id) await lp('POST', `/collections/${collectionId}/assets`, { body: { assetIds: [created.asset.id] } }).catch(() => {});
      if (assetId) {
        if (state.drawer?.assetId === assetId) await loadDrawer(assetId);
      } else if (libraryId === state.libraryId && (!state.collectionId || state.collectionId === collectionId)) {
        try {
          const asset = await get(`/assets/${created.asset.id}`, { thumbnails: '1:1', include: state.noStats ? undefined : 'stats' });
          if (!findCard(asset.id)) state.assets.unshift(asCard(asset));
          touched();
          renderGrid();
        } catch {}
        loadLibraries().then(renderHead).catch(() => {});
        if (collectionId) loadCollections().catch(() => {});
      }
    } catch (error) {
      set({ phase: 'failed', error });
      if (String(error.code).startsWith('PLAN_')) refreshPlan();
    }
  }

  const PHASES = {
    waiting: 'Waiting',
    sending: 'Sending to the app',
    lepoly: 'Uploading to lepoly',
    processing: 'lepoly is processing',
    ready: 'Ready',
    failed: 'Failed',
  };

  function renderUploads() {
    const visible = state.uploads.filter((u) => !u.dismissed);
    els.uploads.hidden = !visible.length;
    if (!visible.length) return els.uploads.replaceChildren();
    const active = visible.filter((u) => !['ready', 'failed'].includes(u.phase)).length;
    els.uploads.replaceChildren(
      h(
        'div',
        { class: 'lib-uploads-head' },
        h('h2', {}, active ? `Uploading ${plural(active, 'file')}` : 'Uploads'),
        !active && h('button', { class: 'btn btn-text', type: 'button', onclick: () => ((state.uploads = []), renderUploads()) }, 'Clear'),
      ),
      h(
        'ul',
        { class: 'lib-upload-list' },
        visible.map((u) =>
          h(
            'li',
            { class: `lib-upload is-${u.phase}` },
            h('div', { class: 'lib-upload-line' }, h('span', { class: 'lib-upload-name' }, u.name), h('span', { class: 'lib-muted num' }, bytes(u.size))),
            h(
              'div',
              { class: 'lib-bar', role: 'progressbar', 'aria-label': `${u.name}: ${PHASES[u.phase]}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(u.progress * 100) },
              h('b'),
            ),
            h('div', { class: 'lib-upload-status' }, u.phase === 'failed' ? errorView(u.error, { compact: true }) : PHASES[u.phase]),
          ),
        ),
      ),
    );
    // Progress through a custom property: inline style attributes are blocked by the page's CSP, the CSSOM is not.
    els.uploads.querySelectorAll('.lib-upload').forEach((li, i) => {
      const u = visible[i];
      const bar = li.querySelector('.lib-bar');
      bar.style.setProperty('--p', String(u.phase === 'ready' ? 1 : u.progress));
      bar.classList.toggle('is-working', u.phase === 'lepoly' || u.phase === 'processing');
    });
  }

  // ---- the drawer: one model -----------------------------------------------------------------------

  let drawerReturn = null;

  async function openDrawer(assetId, from) {
    drawerReturn = from ?? document.activeElement;
    state.drawer = { assetId, asset: null, versions: null, downloads: {} };
    els.drawerTitle.textContent = findCard(assetId)?.name ?? 'Model';
    els.drawer.inert = false;
    els.side.inert = els.main.inert = true; // modal: the page behind can't take focus
    els.drawer.classList.add('is-open');
    els.scrim.classList.add('is-open');
    els.drawerClose.focus();
    await loadDrawer(assetId);
  }

  function closeDrawer() {
    if (!state.drawer) return;
    const { assetId } = state.drawer;
    state.drawer = null;
    els.drawer.classList.remove('is-open');
    els.scrim.classList.remove('is-open');
    els.drawer.inert = true;
    els.side.inert = els.main.inert = false;
    // Back to what opened it; the page may have been redrawn meanwhile, so else to the same model's name.
    const back = drawerReturn?.isConnected ? drawerReturn : els.main.querySelector(`[data-id="${CSS.escape(assetId)}"] .lib-row-open, [data-id="${CSS.escape(assetId)}"] .lib-card-open`);
    back?.focus();
  }

  const readModel = (assetId) => Promise.all([get(`/assets/${assetId}`, { thumbnails: '1:1' }), all(`/assets/${assetId}/versions`)]);

  async function loadDrawer(assetId) {
    // The first read has placeholders; a read after a change keeps the model on screen.
    if (!state.drawer?.asset) {
      return loadInto(els.drawerBody, { status: 'Reading the model…', placeholder: drawerSkeleton, load: () => readModel(assetId), render: (read) => showModel(assetId, read), failed: errorView });
    }
    try {
      showModel(assetId, await readModel(assetId));
    } catch (error) {
      if (state.drawer?.assetId === assetId) els.drawerBody.replaceChildren(errorView(error));
    }
  }

  function showModel(assetId, [asset, versions]) {
    if (state.drawer?.assetId !== assetId) return;
    Object.assign(state.drawer, { asset, versions });
    // Keep the card in step with what the drawer learned.
    const card = findCard(assetId);
    if (card) {
      // What the drawer read (it has version counts and collections) over what the list said, keeping what it lacks.
      for (const [key, value] of Object.entries(asCard(asset))) if (value != null) card[key] = value;
      if (asset.collections && state.membership) {
        state.membership.set(asset.id, asset.collections.filter((c) => c.libraryId == null || c.libraryId === state.libraryId).map((c) => c.name));
      }
      touched();
    }
    renderDrawer();
    renderGrid();
  }

  function renderDrawer() {
    const { asset, versions } = state.drawer;
    els.drawerTitle.textContent = asset.name;
    const slot = h('div', { class: 'lib-notice-slot', role: 'alert' });

    // Name and description.
    const name = h('input', { class: 'input', id: 'lib-asset-name', value: asset.name, maxLength: 200, disabled: !can('asset.update') });
    const description = h('textarea', { class: 'input lib-textarea', id: 'lib-asset-description', rows: 6, maxLength: 5000, disabled: !can('asset.update') });
    description.value = asset.description ?? '';
    const save = h('button', { class: 'btn', type: 'submit', disabled: true }, 'Save');
    const dirty = () => (save.disabled = !can('asset.update') || (name.value.trim() === asset.name && description.value.trim() === (asset.description ?? '').trim()) || !name.value.trim());
    name.addEventListener('input', dirty);
    description.addEventListener('input', dirty);
    const details = h(
      'form',
      {
        class: 'lib-drawer-section',
        onsubmit: async (event) => {
          event.preventDefault();
          await withPending(save, 'Saving…', async () => {
            const done = await attempt(() => lp('PATCH', `/assets/${asset.id}`, { body: { name: name.value.trim(), description: description.value.trim() || null } }), slot);
            if (done) {
              await loadDrawer(asset.id);
              flash('Saved.');
            }
          });
        },
      },
      h('div', { class: 'field' }, h('label', { for: 'lib-asset-name' }, 'Name'), name),
      h('div', { class: 'field' }, h('label', { for: 'lib-asset-description' }, 'Description'), description, h('p', { class: 'hint' }, 'Markdown: bold, italic, lists and links. Up to 5000 characters.')),
      h('div', { class: 'lib-row' }, save, !can('asset.update') && h('span', { class: 'lib-muted' }, cannot('edit models'))),
    );

    const facts = h(
      'p',
      { class: 'lib-facts' },
      h('a', { href: asset.viewerUrl, target: '_blank', rel: 'noopener' }, 'Open in lepoly'),
      ` · ${asset.library?.name ?? library()?.name ?? ''} · ${asset.visibility ?? 'private'} · updated ${date(asset.updatedAt)}`,
    );

    const memberships = (asset.collections ?? []).length
      ? h(
          'section',
          { class: 'lib-drawer-section' },
          h('h3', {}, 'In collections'),
          h(
            'ul',
            { class: 'lib-tags' },
            asset.collections.map((c) =>
              h(
                'li',
                {},
                h('span', {}, c.name),
                can('collection.update') &&
                  h(
                    'button',
                    {
                      class: 'btn lib-icon-btn',
                      type: 'button',
                      'aria-label': `Take it out of ${c.name}`,
                      onclick: async () => {
                        const done = await attempt(() => lp('DELETE', `/collections/${c.id}/assets/${asset.id}`), slot, 'Taking it out…');
                        if (done === null) return;
                        if (state.collectionId === c.id) {
                          dropCards([asset.id]);
                          renderGrid();
                        }
                        await Promise.all([loadDrawer(asset.id), loadCollections()]);
                      },
                    },
                    icon('close'),
                  ),
              ),
            ),
          ),
        )
      : null;

    // Versions.
    const versionBlocked = !can('version.create') ? cannot('add versions') : readOnly() ? 'The space is read-only until it is back under its plan.' : (asset.versionCounts?.published ?? 0) + (asset.versionCounts?.drafts ?? 0) >= 20 ? 'A model holds 20 versions at most; delete one first.' : null;
    const versionList = h(
      'section',
      { class: 'lib-drawer-section' },
      h(
        'div',
        { class: 'lib-row lib-row-between' },
        h('h3', {}, `Versions`),
        h(
          'div',
          { class: 'lib-row' },
          ctx.session?.viewer && versions.length > 1 && textButton('Compare versions', (event) => open3d({ title: asset.name, sources: versionSources(asset, versions), compare: versionSources(asset, versions).slice(0, 2).map((s) => s.id).reverse() }, event), { compare: true }),
          h(
            'button',
            { class: 'btn', type: 'button', disabled: Boolean(versionBlocked), title: versionBlocked, onclick: () => els.versionInput.click() },
            'Upload a new version',
          ),
        ),
      ),
      versionBlocked && readOnly() && h('p', { class: 'lib-muted' }, versionBlocked),
      h('ol', { class: 'lib-versions' }, [...versions].sort((a, b) => b.number - a.number).map((v) => versionEl(asset, v, slot))),
    );

    const danger = h(
      'section',
      { class: 'lib-drawer-section lib-danger' },
      h(
        'button',
        {
          class: 'btn lib-btn-danger-quiet',
          type: 'button',
          disabled: !can('asset.delete'),
          title: can('asset.delete') ? null : cannot('delete models'),
          onclick: () => deleteAssets([{ id: asset.id, name: asset.name }]),
        },
        'Delete model',
      ),
      h('p', { class: 'lib-muted' }, 'Deletes every version and takes it out of its collections.'),
    );

    els.drawerBody.replaceChildren(...[slot, facts, details, memberships, versionList, danger].filter(Boolean));
  }

  function versionEl(asset, v, slot) {
    const status = [v.status === 'draft' ? 'Draft' : 'Published', v.current && 'Current', v.processing !== 'ready' && (v.processing === 'failed' ? 'Failed' : 'Processing')].filter(Boolean);
    const stats = v.stats ? [v.stats.triangles != null && `${compact(v.stats.triangles)} triangles`, v.stats.materials != null && plural(v.stats.materials, 'material')].filter(Boolean).join(' · ') : '';
    const actions = [];
    const canPublish = can('version.create', 'asset.update');
    if (v.status === 'draft') {
      actions.push(
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            disabled: v.processing !== 'ready' || !canPublish,
            title: v.processing !== 'ready' ? 'A version can be published once lepoly has processed it.' : canPublish ? null : cannot('publish versions'),
            onclick: (event) =>
              withPending(event.currentTarget, 'Publishing…', async () => {
                const done = await attempt(() => lp('POST', `/assets/${asset.id}/versions/${v.id}/publish`), slot);
                if (done) await loadDrawer(asset.id);
              }),
          },
          'Publish',
        ),
      );
    } else if (!v.current) {
      actions.push(
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            disabled: !canPublish,
            title: canPublish ? null : cannot('change the current version'),
            onclick: (event) =>
              withPending(event.currentTarget, 'Switching…', async () => {
                const done = await attempt(() => lp('POST', `/assets/${asset.id}/versions/${v.id}/make-current`), slot);
                if (done) await loadDrawer(asset.id);
              }),
          },
          'Make current',
        ),
      );
    }
    if (ctx.session?.viewer) actions.push(textButton('View in 3D', (event) => open3d({ title: asset.name, sources: versionSources(asset, state.drawer?.versions ?? [v]), initial: v.id }, event)));
    actions.push(downloadEl(asset, v, 'glb', slot), downloadEl(asset, v, 'original', slot));
    if (!v.current) {
      actions.push(
        h(
          'button',
          {
            class: 'btn btn-text lib-text-danger',
            type: 'button',
            disabled: !can('version.delete'),
            title: can('version.delete') ? null : cannot('delete versions'),
            onclick: async () => {
              const ok = await ask({
                title: `Delete version ${v.number} of “${asset.name}”?`,
                body: `Its files go from lepoly; the other versions stay. Version numbers are never reused. This can’t be undone.`,
                confirm: `Delete version ${v.number}`,
                destructive: true,
              });
              if (!ok) return;
              const done = await attempt(() => lp('DELETE', `/assets/${asset.id}/versions/${v.id}`), slot, `Deleting version ${v.number}…`);
              if (done !== null) await loadDrawer(asset.id);
            },
          },
          'Delete',
        ),
      );
    }
    return h(
      'li',
      { class: `lib-version${v.current ? ' is-current' : ''}` },
      h('div', { class: 'lib-version-head' }, h('b', { class: 'num' }, `v${v.number}`), h('span', { class: 'lib-muted' }, status.join(' · ')), h('span', { class: 'lib-muted num' }, bytes(v.original?.sizeBytes))),
      v.note && h('p', { class: 'lib-version-note' }, v.note),
      (stats || v.publishedAt || v.createdAt) && h('p', { class: 'lib-muted' }, [stats, date(v.publishedAt ?? v.createdAt)].filter(Boolean).join(' · ')),
      v.failure && h('p', { class: 'error-text' }, v.failure.message ?? v.failure.code),
      h('div', { class: 'lib-row lib-version-actions' }, actions),
    );
  }

  /**
   * Getting a file is two steps: the GLB is prepared on demand, then a signed link is made. The link
   * shows up for a click (a navigation), because a page may only fetch from this computer.
   */
  function downloadEl(asset, v, file, slot) {
    const key = `${v.id}:${file}`;
    const known = state.drawer.downloads[key];
    if (known?.url) {
      return h('a', { class: 'btn', href: known.url, target: '_blank', rel: 'noopener', download: known.fileName ?? '' }, `Download ${file === 'glb' ? 'GLB' : 'original'}${known.sizeBytes ? ` · ${bytes(known.sizeBytes)}` : ''}`);
    }
    const unavailable = file === 'glb' && (v.status === 'draft' || v.processing !== 'ready') ? 'A GLB can be made once the version is published and processed.' : null;
    return h(
      'button',
      {
        class: 'btn btn-text',
        type: 'button',
        disabled: Boolean(unavailable),
        title: unavailable,
        onclick: (event) =>
          withPending(event.currentTarget, file === 'glb' ? 'Preparing GLB…' : 'Getting link…', async () => {
            await attempt(async () => {
              const base = `/assets/${asset.id}/versions/${v.id}`;
              if (file === 'glb') {
                let exp = (await lp('POST', `${base}/exports`, { body: { format: 'glb' } })).data;
                while (exp?.status !== 'ready') {
                  if (exp?.status === 'failed') throw new LibError(422, { code: 'EXPORT_FAILED', message: 'lepoly could not prepare a GLB of this version.' });
                  const { data, retryAfter } = await lp('GET', `${base}/exports/glb`);
                  exp = data;
                  if (exp?.status !== 'ready') await sleep(Math.max(2, retryAfter ?? 3) * 1000);
                }
              }
              const link = await get(`${base}/download`, { file });
              if (state.drawer?.assetId !== asset.id) return;
              state.drawer.downloads[key] = link;
              renderDrawer();
            }, slot);
          }),
      },
      file === 'glb' ? 'Get GLB' : 'Get original',
    );
  }

  function onVersionChosen(file) {
    els.versionInput.value = '';
    if (!file || !state.drawer) return;
    queueUpload({ file, assetId: state.drawer.assetId });
    flash(`Uploading ${file.name} as a new version of ${state.drawer.asset?.name ?? 'this model'}. It arrives as a draft: publish it when it’s ready.`);
  }

  // ---- start -------------------------------------------------------------------------------------

  function renderAll() {
    renderAccount();
    renderLibraries();
    renderCollections();
    renderHead();
    renderGrid();
  }

  let refreshTicket = 0;
  async function refresh() {
    const ticket = ++refreshTicket;
    Object.assign(state, { booting: true, failed: false, slow: false });
    clearError();
    renderAll();
    const slow = setTimeout(() => {
      if (ticket !== refreshTicket || !state.booting) return;
      state.slow = true;
      renderHead();
    }, 15000);
    try {
      const [key, plan] = await Promise.all([
        get('/key').catch(() => null),
        state.plan ? Promise.resolve(state.plan) : fetch('/api/plan').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (ticket !== refreshTicket) return;
      state.key = key;
      state.plan = plan;
      await loadLibraries();
      if (ticket !== refreshTicket) return;
      // From here the models and collections have their own placeholders.
      state.booting = false;
      state.loadingAssets = Boolean(state.libraryId);
      state.collectionsLoading = Boolean(state.libraryId);
      renderAll();
      if (state.libraryId) await Promise.all([loadCollections().catch(showError), loadAssets(true)]);
      renderHead();
    } catch (error) {
      if (ticket !== refreshTicket) return;
      Object.assign(state, { booting: false, failed: true });
      renderAll();
      showError(error);
    } finally {
      clearTimeout(slow);
    }
  }

  refresh();
  return { refresh };
}
