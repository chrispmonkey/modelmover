// Sketchfab → Lepoly: the browser half. One store, a few render functions, cards built once and
// updated in place so progress glides instead of flickering.

const app = document.getElementById('app');
const accountsEl = document.getElementById('accounts');

const state = {
  session: null,
  models: null,
  modelsError: null,
  libraries: null,
  collectionsCount: null,
  selected: new Set(),
  query: '',
  filter: 'all',
  options: { libraryId: null, format: 'glb', keepFiles: true, includeTags: true, mapCollections: true },
  run: null,
  items: new Map(),
  creatingLibrary: false,
  slipOpen: false,
  pending: false,
  rate: null,
};

// ---- helpers ------------------------------------------------------------------------------------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) el.append(child);
  return el;
}

const svg = (markup) => {
  const template = document.createElement('template');
  template.innerHTML = markup.trim();
  return template.content.firstChild;
};
const ICON_CHECK = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 7.4 5.7 10 11 4.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_SEARCH = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.75" stroke="currentColor" stroke-width="1.5"/><path d="m10.5 10.5 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

function bytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1000)));
  const v = n / 1000 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const compact = (n) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

async function api(path, body) {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(path, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(data?.error?.message ?? `Request failed (${res.status}).`);
    error.code = data?.error?.code;
    throw error;
  }
  return data;
}

/** Shows a pending state only if the wait passes 300ms, then holds it at least 500ms. */
async function withPending(button, label, work) {
  const original = button.textContent;
  button.disabled = true;
  let shownAt = 0;
  const timer = setTimeout(() => {
    button.textContent = label;
    shownAt = performance.now();
  }, 300);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    if (shownAt) await new Promise((r) => setTimeout(r, Math.max(0, 500 - (performance.now() - shownAt))));
    if (button.isConnected) {
      button.textContent = original;
      button.disabled = false;
    }
  }
}

const mode = () => {
  const status = state.run?.status;
  if (!status || status === 'idle') return 'select';
  return status === 'done' ? 'done' : 'run';
};
const formatSize = (model, format = state.options.format) => model.archives?.[format]?.size ?? model.archives?.glb?.size ?? 0;
const lepolyHome = () => (state.session?.lepoly?.space?.slug ? `https://lepoly.com/app/${state.session.lepoly.space.slug}` : 'https://lepoly.com');

// ---- accounts in the bar ------------------------------------------------------------------------

function renderAccounts() {
  accountsEl.replaceChildren();
  const s = state.session;
  if (!s?.connected) return;
  accountsEl.append(
    h('span', { class: 'route' }, h('b', { text: s.sketchfab.username }), ' on Sketchfab → ', h('b', { text: s.lepoly.space?.name ?? 'Lepoly' })),
    h('button', {
      class: 'btn btn-text',
      type: 'button',
      text: 'Disconnect',
      onclick: async (event) => {
        try {
          await withPending(event.currentTarget, 'Disconnecting…', () => api('/api/disconnect', {}));
          location.reload();
        } catch (error) {
          alertInline(error.message);
        }
      },
    }),
  );
}

function alertInline(message) {
  const slip = document.querySelector('.slip');
  const note = h('p', { class: 'error-text', role: 'alert', text: message });
  (slip ?? app).prepend(note);
  setTimeout(() => note.remove(), 6000);
}

// ---- connect -----------------------------------------------------------------------------------

function renderConnect() {
  const errors = { sketchfab: h('p', { class: 'error-text', id: 'sf-error', role: 'alert' }), lepoly: h('p', { class: 'error-text', id: 'lp-error', role: 'alert' }) };
  const sketchfabInput = h('input', { class: 'input', id: 'sf', name: 'sketchfab', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, 'aria-describedby': 'sf-hint sf-error' });
  const lepolyInput = h('input', { class: 'input', id: 'lp', name: 'lepoly', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'lp_…', 'aria-describedby': 'lp-hint lp-error' });
  const submit = h('button', { class: 'btn btn-primary btn-wide', type: 'submit', text: 'Connect' });

  const form = h(
    'form',
    {
      class: 'connect-form',
      novalidate: true,
      onsubmit: async (event) => {
        event.preventDefault();
        for (const [key, input] of [['sketchfab', sketchfabInput], ['lepoly', lepolyInput]]) {
          errors[key].textContent = '';
          input.removeAttribute('aria-invalid');
        }
        const body = { sketchfabToken: sketchfabInput.value.trim(), lepolyKey: lepolyInput.value.trim() };
        try {
          const result = await withPending(submit, 'Connecting…', () => api('/api/connect', body));
          if (!result.ok) {
            for (const [key, input] of [['sketchfab', sketchfabInput], ['lepoly', lepolyInput]]) {
              if (result.errors[key]) {
                errors[key].textContent = result.errors[key];
                input.setAttribute('aria-invalid', 'true');
              }
            }
            (result.errors.sketchfab ? sketchfabInput : lepolyInput).focus();
            return;
          }
          state.session = result.session;
          renderAccounts();
          enterCatalog();
        } catch (error) {
          errors.lepoly.textContent = error.message;
        }
      },
    },
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'sf', text: 'Sketchfab API token' }),
      sketchfabInput,
      h('p', { class: 'hint', id: 'sf-hint' }, 'In Sketchfab: ', h('a', { href: 'https://sketchfab.com/settings/password', target: '_blank', rel: 'noreferrer', text: 'Settings → Password & API' }), '.'),
      errors.sketchfab,
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'lp', text: 'Lepoly API key' }),
      lepolyInput,
      h('p', { class: 'hint', id: 'lp-hint' }, 'In Lepoly: space settings → API keys. An edit or manage key, so it can upload.'),
      errors.lepoly,
    ),
    submit,
    h('p', { class: 'privacy', text: 'The keys stay in the program running in your terminal. They go to Sketchfab and Lepoly only, and are forgotten when you stop it.' }),
  );

  const carry = (title, detail, filled) =>
    h(
      'li',
      {},
      h('span', {}, relayEl(filled.map((p) => ({ p })))),
      h('span', {}, h('b', { text: title }), ` ${detail}`),
    );

  app.replaceChildren(
    h(
      'div',
      { class: 'connect' },
      h(
        'div',
        {},
        h('h1', { text: 'Move your 3D models from Sketchfab to Lepoly.' }),
        h('p', { class: 'lede', text: 'Pick the models, pick a Lepoly library, and watch each one travel: downloaded from Sketchfab, uploaded to Lepoly, processed and ready.' }),
        h(
          'ul',
          { class: 'carries' },
          carry('The file.', 'GLB by default, or the original you uploaded, or glTF.', [1, 0, 0]),
          carry('What describes it.', 'Name, description, tags, categories and license.', [1, 1, 0]),
          carry('How you sorted it.', 'Your Sketchfab collections become Lepoly collections.', [1, 1, 1]),
        ),
      ),
      form,
    ),
  );
  sketchfabInput.focus();
}

// ---- relay -------------------------------------------------------------------------------------

function relayEl(segments = [{}, {}, {}], label) {
  const el = h('div', { class: 'relay', role: label ? 'img' : null, 'aria-label': label ?? null, 'aria-hidden': label ? null : 'true' });
  for (let i = 0; i < 3; i++) el.append(h('i', {}, h('b')));
  setRelay(el, segments);
  return el;
}

function setRelay(el, segments) {
  [...el.children].forEach((segment, i) => {
    const { p = 0, cls = '' } = segments[i] ?? {};
    segment.className = cls;
    segment.firstChild.style.setProperty('--p', String(Math.max(0, Math.min(1, p))));
  });
}

function itemSegments(item) {
  const full = { p: 1 };
  switch (item.stage) {
    case 'downloading':
      return [{ p: item.progress, cls: 'is-live' }, {}, {}];
    case 'uploading':
      return [full, { p: item.progress, cls: 'is-live' }, {}];
    case 'processing':
      return [full, full, { p: item.progress, cls: 'is-live is-working' }];
    case 'done':
    case 'skipped':
      return [full, full, full];
    case 'failed': {
      const at = { download: 0, upload: 1, process: 2 }[item.error?.stage] ?? 0;
      return [0, 1, 2].map((i) => (i < at ? full : i === at ? { p: 1, cls: 'is-bad' } : {}));
    }
    default:
      return [{}, {}, {}];
  }
}

// ---- catalog -----------------------------------------------------------------------------------

const els = {};
const cards = new Map();

async function enterCatalog() {
  buildCatalog();
  const loadingTimer = setTimeout(() => {
    if (!state.models) renderHead();
  }, 300);
  connectEvents();
  try {
    const [models, libraries, snapshot] = await Promise.all([api('/api/models'), api('/api/libraries'), api('/api/migration')]);
    state.models = models;
    state.libraries = libraries;
    state.options.libraryId ??= libraries[0]?.id ?? null;
    if (snapshot) applySnapshot(snapshot);
    for (const model of models) if (model.available && !model.migrated) state.selected.add(model.uid);
  } catch (error) {
    state.modelsError = error.message;
  } finally {
    clearTimeout(loadingTimer);
  }
  buildCards();
  renderAll();
  api('/api/collections')
    .then(({ count }) => {
      state.collectionsCount = count;
      renderSlip(true);
    })
    .catch(() => {
      state.collectionsCount = 0;
      renderSlip(true);
    });
}

function buildCatalog() {
  els.h1 = h('h1');
  els.sub = h('p', { class: 'sub' });
  els.total = h('div', { class: 'total', hidden: true });
  els.notice = h('div', { class: 'notice', role: 'status', hidden: true });
  els.toolbar = h('div', { class: 'toolbar' });
  els.grid = h('div', { class: 'grid' });
  els.empty = h('p', { class: 'empty', hidden: true });
  els.slip = h('aside', { class: 'slip', 'aria-label': 'Move settings', hidden: true });
  els.slipKey = null;
  app.replaceChildren(
    h('div', { class: 'catalog' }, h('div', {}, h('div', { class: 'head' }, els.h1, els.sub, els.total, els.notice), els.toolbar, els.grid, els.empty), els.slip),
  );
  renderHead();
  buildCards(); // skeletons until the catalog arrives
}

function renderAll() {
  renderHead();
  renderToolbar(true);
  renderSlip(true);
  applyFilter();
}

let frame = 0;
function scheduleRender() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    renderHead();
    renderToolbar();
    renderSlip();
    applyFilter();
  });
}

function selectionStats() {
  let count = 0;
  let size = 0;
  for (const model of state.models ?? []) {
    if (!state.selected.has(model.uid)) continue;
    count++;
    size += formatSize(model);
  }
  return { count, size };
}

function renderHead() {
  const m = mode();
  els.total.hidden = m === 'select';
  els.notice.hidden = true;

  if (!state.models) {
    if (state.modelsError) {
      els.h1.textContent = 'Couldn’t read your Sketchfab models';
      els.sub.replaceChildren(state.modelsError, ' ', h('button', { class: 'btn btn-text', type: 'button', text: 'Try again', onclick: () => location.reload() }));
      return;
    }
    els.h1.replaceChildren(h('div', { class: 'skeleton-line' }));
    els.sub.textContent = 'Reading your Sketchfab catalog…';
    return;
  }

  if (m === 'select') {
    const models = state.models;
    if (!models.length) {
      els.h1.textContent = 'No models to move';
      els.sub.textContent = `${state.session.sketchfab.username} has no models on Sketchfab yet.`;
      return;
    }
    const size = models.reduce((sum, model) => sum + formatSize(model), 0);
    els.h1.textContent = `${plural(models.length, 'model')}, ${bytes(size)}`;
    const migrated = models.filter((model) => model.migrated).length;
    const missing = models.filter((model) => !model.available).length;
    const parts = [`On ${state.session.sketchfab.username}’s Sketchfab. Everything is selected; uncheck what should stay behind.`];
    if (migrated) parts.push(migrated === 1 ? '1 is already in Lepoly and starts unchecked.' : `${migrated} are already in Lepoly and start unchecked.`);
    if (missing) parts.push(missing === 1 ? '1 has no file Sketchfab will let you download.' : `${missing} have no file Sketchfab will let you download.`);
    els.sub.textContent = parts.join(' ');
    return;
  }

  const run = state.run;
  const c = run.counts;
  const landed = c.done + c.skipped;
  const libraryName = state.libraries?.find((l) => l.id === run.options?.libraryId)?.name ?? 'your library';

  if (m === 'done' && c.failed === 0) {
    els.h1.textContent = landed === 1 ? '1 model is in Lepoly' : `${landed.toLocaleString()} models are in Lepoly`;
    const kept = [`names`, `descriptions`, run.options?.includeTags && 'tags', run.collections?.made?.length && 'collections'].filter(Boolean);
    els.sub.textContent = `In ${libraryName}, with their ${kept.slice(0, -1).join(', ')} and ${kept.at(-1)}.${run.options?.keepFiles ? ' A copy of every file is on this computer.' : ''}`;
  } else {
    els.h1.replaceChildren(h('span', { class: 'num', text: landed.toLocaleString() }), h('span', { class: 'of', text: ` of ${run.total.toLocaleString()} moved` }));
    if (m === 'done') els.sub.textContent = `${plural(c.failed, 'model', 'models')} didn’t make it. Each card says where it stopped and why; Retry sends it again.`;
    else if (run.status === 'running') els.sub.textContent = `${bytes(run.uploadedBytes)} of ${bytes(run.totalBytes)} uploaded${eta()}. You can close this tab: the move continues while the terminal window stays open.`;
    else if (run.status === 'pausing') els.sub.textContent = 'Pausing once the models in flight land.';
    else if (run.status === 'paused') els.sub.textContent = 'Paused. Nothing is half-sent; Resume picks up with the next model.';
    else if (run.status === 'organizing') els.sub.textContent = 'Recreating your Sketchfab collections in Lepoly.';
    else if (run.status === 'blocked') els.sub.textContent = 'Stopped before the next model. Everything that landed is safe in Lepoly.';
  }

  if (run.blocked) {
    els.notice.hidden = false;
    els.notice.replaceChildren(
      h('div', {}, h('p', { text: `${run.blocked.service ?? 'Lepoly'} stopped new uploads: ${run.blocked.message}` }), h('p', { class: 'code mono', text: run.blocked.code })),
    );
  }

  // The total, on the same relay as each card.
  const total = run.totalBytes || 1;
  const live = run.status === 'running';
  const segments = [
    { p: run.downloadedBytes / total, cls: live && run.downloadedBytes < total ? 'is-live' : '' },
    { p: run.uploadedBytes / total, cls: live && run.uploadedBytes < total ? 'is-live' : '' },
    { p: landed / Math.max(1, run.total), cls: live && landed < run.total ? 'is-live' : '' },
  ];
  if (!els.totalRelay) {
    els.totalRelay = relayEl(segments, 'Overall progress');
    els.legend = h('div', { class: 'total-legend' });
    els.total.append(els.totalRelay, els.legend);
  }
  setRelay(els.totalRelay, segments);
  els.totalRelay.setAttribute('aria-label', `${landed} of ${run.total} models in Lepoly`);
  els.legend.replaceChildren(
    h('span', {}, 'Downloaded ', h('b', { class: 'num', text: bytes(run.downloadedBytes) })),
    h('span', {}, 'Uploaded ', h('b', { class: 'num', text: bytes(run.uploadedBytes) })),
    h('span', {}, 'Ready in Lepoly ', h('b', { class: 'num', text: landed.toLocaleString() })),
  );
}

function eta() {
  const run = state.run;
  const now = performance.now();
  if (!state.rate || run.status !== 'running') state.rate = { t0: now, b0: run.uploadedBytes };
  const elapsed = (now - state.rate.t0) / 1000;
  const sent = run.uploadedBytes - state.rate.b0;
  if (elapsed < 15 || sent <= 0) return '';
  const left = (run.totalBytes - run.uploadedBytes) / (sent / elapsed);
  if (!Number.isFinite(left) || left < 30) return '';
  return left < 3600 ? `, about ${Math.max(1, Math.round(left / 60))} min left` : `, about ${(left / 3600).toFixed(1)} h left`;
}

// ---- toolbar -----------------------------------------------------------------------------------

function renderToolbar(rebuild = false) {
  const m = mode();
  const key = m === 'select' ? 'select' : 'run';
  if (rebuild || els.toolbarKey !== key) {
    els.toolbarKey = key;
    const search = h('input', {
      class: 'input',
      type: 'search',
      placeholder: 'Filter by name',
      'aria-label': 'Filter models by name',
      value: state.query,
      oninput: (event) => {
        state.query = event.target.value;
        applyFilter();
      },
      onkeydown: (event) => {
        if (event.key === 'Escape') {
          event.target.value = '';
          state.query = '';
          applyFilter();
        }
      },
    });
    els.search = search;
    const searchWrap = h('div', { class: 'search' }, svg(ICON_SEARCH), search, h('kbd', { text: '/' }));
    if (key === 'select') {
      els.selCount = h('span', { class: 'count num' });
      els.toolbar.replaceChildren(
        searchWrap,
        h('button', { class: 'btn btn-text', type: 'button', text: 'Select all', onclick: () => setAll(true) }),
        h('button', { class: 'btn btn-text', type: 'button', text: 'Select none', onclick: () => setAll(false) }),
        h('span', { class: 'spacer' }),
        els.selCount,
      );
    } else {
      els.chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
      els.toolbar.replaceChildren(searchWrap, h('span', { class: 'spacer' }), els.chips);
    }
  }
  if (key === 'select') {
    const { count } = selectionStats();
    els.selCount.textContent = `${count.toLocaleString()} selected`;
    return;
  }
  const c = state.run.counts;
  const chips = [
    ['all', 'All', state.run.total],
    ['moving', 'Moving', c.downloading + c.uploading + c.processing],
    ['waiting', 'Waiting', c.queued],
    ['landed', 'In Lepoly', c.done + c.skipped],
    ['failed', 'Failed', c.failed],
  ];
  if (state.filter !== 'all' && !chips.find(([id, , n]) => id === state.filter && n > 0)) state.filter = 'all';
  const existing = els.chips.children;
  if (existing.length !== chips.length) {
    els.chips.replaceChildren(
      ...chips.map(([id, label]) =>
        h('button', { class: 'chip', type: 'button', 'data-id': id, onclick: () => ((state.filter = id), renderToolbar(), applyFilter()) }, label, h('span', { class: 'n' })),
      ),
    );
  }
  chips.forEach(([id, , n], i) => {
    const chip = els.chips.children[i];
    chip.setAttribute('aria-pressed', String(state.filter === id));
    chip.lastChild.textContent = n.toLocaleString();
    chip.hidden = id !== 'all' && n === 0 && state.filter !== id;
  });
}

function setAll(on) {
  for (const model of state.models ?? []) {
    if (!model.available) continue;
    if (state.query && !matches(model)) continue; // "Select all" acts on what's visible
    on ? state.selected.add(model.uid) : state.selected.delete(model.uid);
  }
  for (const uid of cards.keys()) updateCard(uid);
  renderToolbar();
  renderSlip();
}

const matches = (model) => !state.query || model.name.toLowerCase().includes(state.query.trim().toLowerCase());

function applyFilter() {
  const m = mode();
  let visible = 0;
  for (const model of state.models ?? []) {
    const card = cards.get(model.uid);
    if (!card) continue;
    const item = state.items.get(model.uid);
    let show = matches(model);
    if (m !== 'select') {
      if (!item) show = false;
      else if (state.filter === 'moving') show &&= ['downloading', 'uploading', 'processing'].includes(item.stage);
      else if (state.filter === 'waiting') show &&= item.stage === 'queued';
      else if (state.filter === 'landed') show &&= item.stage === 'done' || item.stage === 'skipped';
      else if (state.filter === 'failed') show &&= item.stage === 'failed';
    }
    card.el.hidden = !show;
    if (show) visible++;
  }
  els.empty.hidden = visible > 0 || !state.models?.length;
  els.empty.textContent = state.query ? `No model’s name contains “${state.query}”.` : 'Nothing here right now.';
}

// ---- cards -------------------------------------------------------------------------------------

function buildCards() {
  els.grid.replaceChildren();
  cards.clear();
  if (!state.models) {
    for (let i = 0; i < 8; i++) els.grid.append(h('div', { class: 'skeleton' }));
    return;
  }
  for (const model of state.models) {
    const input = h('input', {
      type: 'checkbox',
      class: 'visually-hidden',
      'aria-label': `Move ${model.name}`,
      onchange: (event) => {
        event.target.checked ? state.selected.add(model.uid) : state.selected.delete(model.uid);
        updateCard(model.uid);
        renderToolbar();
        renderSlip();
      },
    });
    const img = model.thumbnail ? h('img', { src: model.thumbnail, alt: '', loading: 'lazy', decoding: 'async', width: 480, height: 270 }) : null;
    const pick = h('span', { class: 'pick', 'aria-hidden': 'true' }, svg(ICON_CHECK));
    const name = h('span', { class: 'name', title: model.name, text: model.name });
    const meta = h('span', { class: 'meta' });
    const relay = relayEl();
    const status = h('span', { class: 'status' });
    const el = h('label', { class: 'card' }, input, h('span', { class: 'thumb' }, img, pick), h('span', { class: 'body' }, name, meta, relay, status));
    cards.set(model.uid, { el, input, meta, relay, status, model });
    els.grid.append(el);
    updateCard(model.uid);
  }
}

const STAGE_WORD = { download: 'Stopped downloading', upload: 'Stopped uploading', process: 'Lepoly couldn’t process it' };
const FORMAT_LABEL = { glb: 'GLB', source: 'Original', gltf: 'glTF', usdz: 'USDZ' };

function updateCard(uid) {
  const card = cards.get(uid);
  if (!card) return;
  const { el, input, meta, relay, status, model } = card;
  const m = mode();
  const item = state.items.get(uid);
  const selecting = m === 'select';

  el.classList.toggle('selectable', selecting && model.available);
  el.classList.toggle('is-unavailable', selecting && !model.available);
  el.classList.toggle('is-picked', selecting && state.selected.has(uid));
  el.classList.toggle('is-failed', !selecting && item?.stage === 'failed');
  input.disabled = !selecting || !model.available;
  input.checked = selecting && state.selected.has(uid);

  // Meta line: what it is.
  const size = item?.sizeBytes ?? formatSize(model);
  const metaParts = [bytes(size)];
  if (model.faceCount) metaParts.push(`${compact(model.faceCount)} faces`);
  meta.replaceChildren(metaParts.join(' · '));
  if (selecting && model.migrated) meta.prepend(h('span', { class: 'tag', text: 'In Lepoly' }), ' · ');
  if (!model.available) meta.replaceChildren(h('span', { text: 'No download on Sketchfab' }));

  relay.hidden = selecting;
  if (selecting) {
    status.hidden = true;
    return;
  }
  status.hidden = false;
  setRelay(relay, item ? itemSegments(item) : [{}, {}, {}]);
  if (!item) return status.replaceChildren();

  const formatTag = item.format ? h('span', { class: 'mono', text: FORMAT_LABEL[item.format] ?? item.format }) : null;
  status.title = item.note ?? '';
  switch (item.stage) {
    case 'queued':
      status.replaceChildren(h('span', { text: state.run?.status === 'running' ? 'Waiting its turn' : 'Waiting' }));
      break;
    case 'downloading':
      status.replaceChildren(h('span', { class: 'num', text: `Downloading · ${bytes(item.downloadedBytes)} of ${bytes(item.sizeBytes ?? size)}` }));
      break;
    case 'uploading':
      status.replaceChildren(h('span', { class: 'num', text: `Uploading · ${Math.round(item.progress * 100)}%` }), formatTag);
      break;
    case 'processing':
      status.replaceChildren(h('span', { text: 'Lepoly is processing' }), formatTag);
      break;
    case 'done':
    case 'skipped':
      status.replaceChildren(
        item.viewerUrl
          ? h('a', { href: item.viewerUrl, target: '_blank', rel: 'noreferrer', text: item.stage === 'skipped' ? 'Already in Lepoly' : 'Open in Lepoly' })
          : h('span', { text: 'In Lepoly' }),
        formatTag,
      );
      break;
    case 'failed': {
      const why = `${STAGE_WORD[item.error?.stage] ?? 'Stopped'}: ${item.error?.message ?? 'unknown error'}`;
      status.title = [why, item.error?.code, item.error?.requestId && `request ${item.error.requestId}`].filter(Boolean).join(' · ');
      status.replaceChildren(
        h('span', { class: 'why', text: why }),
        item.error?.code !== 'NO_ARCHIVE'
          ? h('button', {
              class: 'btn btn-text',
              type: 'button',
              text: 'Retry',
              onclick: (event) => {
                event.preventDefault();
                api('/api/migration/retry', { uids: [uid] }).catch((error) => alertInline(error.message));
              },
            })
          : null,
      );
      break;
    }
  }
}

// ---- slip --------------------------------------------------------------------------------------

function renderSlip(force = false) {
  els.slip.hidden = !state.models;
  if (!state.models) return;
  const m = mode();
  const run = state.run;
  const key = m === 'select' ? `select:${state.creatingLibrary}:${state.collectionsCount}:${state.libraries?.length}` : `${m}:${run.status}:${run.counts.failed > 0}:${Boolean(run.collections)}`;
  if (force || key !== els.slipKey) {
    els.slipKey = key;
    if (m === 'select') buildSelectSlip();
    else buildRunSlip();
  }
  if (m === 'select') updateSelectSlip();
  else updateRunSlip();
}

function option({ type, name, value, checked, title, detail, badge, onchange }) {
  return h(
    'label',
    { class: 'option' },
    h('input', { type, name, value, checked, onchange }),
    h('span', { class: 't' }, title, badge ? h('em', { text: badge }) : null),
    detail ? h('span', { class: 'd' }, detail) : null,
  );
}

function buildSelectSlip() {
  const libs = state.libraries ?? [];
  const librarySelect = h(
    'select',
    {
      class: 'select',
      'aria-label': 'Lepoly library',
      onchange: (event) => {
        if (event.target.value === '__new') {
          state.creatingLibrary = true;
          renderSlip();
          els.newLibraryInput?.focus();
        } else {
          state.options.libraryId = event.target.value;
          renderSlip();
        }
      },
    },
    libs.map((library) => h('option', { value: library.id, selected: library.id === state.options.libraryId }, `${library.name}${library.assetCount ? ` (${plural(library.assetCount, 'model')})` : ''}`)),
    h('option', { value: '__new', text: 'New library…' }),
  );

  let newLibrary = null;
  if (state.creatingLibrary || !libs.length) {
    els.newLibraryInput = h('input', { class: 'input', type: 'text', value: 'Sketchfab', 'aria-label': 'New library name', maxlength: 100 });
    const create = h('button', { class: 'btn', type: 'submit', text: 'Create' });
    newLibrary = h(
      'form',
      {
        class: 'new-library',
        onsubmit: async (event) => {
          event.preventDefault();
          try {
            const library = await withPending(create, 'Creating…', () => api('/api/libraries', { name: els.newLibraryInput.value }));
            state.libraries = await api('/api/libraries');
            state.options.libraryId = library.id;
            state.creatingLibrary = false;
            renderSlip(true);
          } catch (error) {
            alertInline(error.message);
          }
        },
      },
      els.newLibraryInput,
      create,
    );
    if (!libs.length) librarySelect.hidden = true;
  }

  const formats = [
    ['glb', 'GLB', 'One file, textures inside.', 'Recommended'],
    ['source', 'Original upload', 'Exactly the file you gave Sketchfab.'],
    ['gltf', 'glTF', 'Separate textures, in one zip.'],
  ];
  els.formatSizes = {};
  const formatOptions = formats.map(([value, title, detail, badge]) => {
    const size = h('span', { class: 'num' });
    els.formatSizes[value] = size;
    return option({
      type: 'radio',
      name: 'format',
      value,
      checked: state.options.format === value,
      title,
      badge,
      detail: [detail, ' ', size],
      onchange: () => {
        state.options.format = value;
        for (const uid of cards.keys()) updateCard(uid);
        renderHead();
        renderSlip();
      },
    });
  });

  const collectionsDetail =
    state.collectionsCount === null ? 'Counting your collections…' : `${plural(state.collectionsCount, 'collection')} on Sketchfab, recreated in the library.`;
  const also = [
    option({
      type: 'checkbox',
      checked: state.options.keepFiles,
      title: 'Keep a copy on this computer',
      detail: h('span', { class: 'mono', text: state.session.outDir ?? './sketchfab-export' }),
      onchange: (event) => (state.options.keepFiles = event.target.checked),
    }),
    option({
      type: 'checkbox',
      checked: state.options.includeTags,
      title: 'Add tags to descriptions',
      detail: 'Lepoly has no tag field; its search reads descriptions.',
      onchange: (event) => (state.options.includeTags = event.target.checked),
    }),
    state.collectionsCount !== 0
      ? option({
          type: 'checkbox',
          checked: state.options.mapCollections,
          title: 'Recreate my collections',
          detail: collectionsDetail,
          onchange: (event) => (state.options.mapCollections = event.target.checked),
        })
      : null,
  ];

  els.summaryCount = h('span', { class: 'num' });
  els.summarySize = h('b', { class: 'num' });
  els.go = h('button', { class: 'btn btn-primary btn-wide', type: 'button', onclick: startRun });
  els.reason = h('p', { class: 'reason', hidden: true });
  els.moreToggle = h('button', {
    class: 'btn btn-text more-toggle',
    type: 'button',
    'aria-expanded': String(state.slipOpen),
    text: state.slipOpen ? 'Hide options' : 'Destination and options',
    onclick: () => {
      state.slipOpen = !state.slipOpen;
      els.slip.classList.toggle('is-open', state.slipOpen);
      renderSlip(true);
    },
  });

  els.slip.classList.toggle('is-open', state.slipOpen);
  els.slip.replaceChildren(
    h('section', { class: 'collapsible' }, h('p', { class: 'label-caps', text: 'Destination' }), librarySelect, newLibrary),
    h('section', { class: 'collapsible', role: 'radiogroup', 'aria-label': 'Format' }, h('p', { class: 'label-caps', text: 'Format' }), h('div', { class: 'options' }, formatOptions)),
    h('section', { class: 'collapsible' }, h('p', { class: 'label-caps', text: 'Also' }), h('div', { class: 'options' }, also)),
    h('div', {}, h('div', { class: 'summary' }, els.summaryCount, els.summarySize), h('div', { style: { 'margin-top': '12px' } }, els.go), els.reason, els.moreToggle),
  );
}

function updateSelectSlip() {
  const { count, size } = selectionStats();
  for (const [format, el] of Object.entries(els.formatSizes ?? {})) {
    const total = (state.models ?? []).filter((m) => state.selected.has(m.uid)).reduce((sum, m) => sum + formatSize(m, format), 0);
    el.textContent = count ? bytes(total) : '';
  }
  els.summaryCount.textContent = `${plural(count, 'model')} selected`;
  els.summarySize.textContent = bytes(size);
  els.go.textContent = count ? `Move ${plural(count, 'model')} to Lepoly` : 'Move to Lepoly';
  const reason = !state.models?.length ? 'There’s nothing to move.' : !count ? 'Select at least one model.' : !state.options.libraryId ? 'Choose or create a Lepoly library.' : '';
  els.go.disabled = Boolean(reason) || state.pending;
  els.reason.hidden = !reason;
  els.reason.textContent = reason;
}

async function startRun(event) {
  const uids = [...state.selected];
  state.pending = true;
  try {
    const snapshot = await withPending(event.currentTarget, 'Starting…', () => api('/api/migration', { uids, ...state.options }));
    state.filter = 'all';
    applySnapshot(snapshot);
    for (const uid of cards.keys()) updateCard(uid);
    renderAll();
    window.scrollTo({ top: 0 });
  } catch (error) {
    alertInline(error.message);
  } finally {
    state.pending = false;
    if (mode() === 'select') renderSlip();
  }
}

function buildRunSlip() {
  const run = state.run;
  els.statDot = h('span', { class: 'dot' });
  els.statText = h('span');
  const control = (label, path, primary) =>
    h('button', {
      class: `btn${primary ? ' btn-primary btn-wide' : ''}`,
      type: 'button',
      text: label,
      onclick: (event) => withPending(event.currentTarget, `${label}…`, () => api(path, {})).catch((error) => alertInline(error.message)),
    });

  const actions = [];
  if (run.status === 'running') actions.push(control('Pause', '/api/migration/pause'));
  if (run.status === 'paused' || run.status === 'blocked') actions.push(control('Resume', '/api/migration/resume', true));
  if (run.status === 'done') {
    actions.push(h('a', { class: 'btn btn-primary btn-wide', href: lepolyHome(), target: '_blank', rel: 'noreferrer', text: 'Open Lepoly' }));
  }
  els.retry = h('button', {
    class: 'btn',
    type: 'button',
    hidden: !run.counts.failed,
    onclick: (event) => withPending(event.currentTarget, 'Retrying…', () => api('/api/migration/retry', {})).catch((error) => alertInline(error.message)),
  });
  actions.push(els.retry);
  if (run.status === 'done' || run.status === 'paused' || run.status === 'blocked') {
    actions.push(
      h('button', {
        class: 'btn btn-text',
        type: 'button',
        text: 'Choose other models',
        onclick: async (event) => {
          try {
            await withPending(event.currentTarget, 'One moment…', () => api('/api/migration/reset', {}));
            state.run = null;
            state.items.clear();
            state.models = await api('/api/models');
            state.selected = new Set(state.models.filter((m) => m.available && !m.migrated).map((m) => m.uid));
            buildCards();
            renderAll();
          } catch (error) {
            alertInline(error.message);
          }
        },
      }),
    );
  }

  const collections = run.collections?.made?.length
    ? h('p', { class: 'where', text: `Collections: ${run.collections.made.map((c) => `${c.name} (${c.assets})`).join(', ')}` })
    : run.collections?.error
      ? h('p', { class: 'where', text: `Collections weren’t recreated: ${run.collections.error}` })
      : null;

  els.slip.classList.remove('is-open');
  els.slip.replaceChildren(
    h('div', { class: 'statline', role: 'status' }, els.statDot, els.statText),
    h('div', { class: 'actions' }, actions),
    ...(collections ? [collections] : []),
    h(
      'p',
      { class: 'where' },
      run.options?.keepFiles ? ['Files and manifest: ', h('span', { class: 'mono', text: run.outDir }), '. '] : ['Manifest: ', h('span', { class: 'mono', text: run.outDir }), '. '],
      h('a', { href: '/api/manifest.csv', download: 'sketchfab-to-lepoly-manifest.csv', text: 'Download as CSV' }),
    ),
  );
}

function updateRunSlip() {
  const run = state.run;
  const c = run.counts;
  const inFlight = c.downloading + c.uploading + c.processing;
  const text = {
    running: inFlight ? `Moving ${plural(inFlight, 'model')}` : 'Moving',
    pausing: 'Pausing',
    paused: 'Paused',
    blocked: 'Stopped by Lepoly',
    organizing: 'Sorting into collections',
    done: c.failed ? 'Finished, with failures' : 'Finished',
  }[run.status];
  els.statText.textContent = text ?? run.status;
  els.statDot.className = `dot ${run.status === 'running' || run.status === 'organizing' ? 'is-live' : run.status === 'blocked' || (run.status === 'done' && c.failed) ? 'is-bad' : run.status === 'done' ? 'is-done' : ''}`;
  els.retry.hidden = !c.failed;
  els.retry.textContent = `Retry ${plural(c.failed, 'failed model')}`;
  if (run.status === 'done' && c.failed) els.retry.className = 'btn btn-primary btn-wide';
}

// ---- live updates ------------------------------------------------------------------------------

function applySnapshot(snapshot) {
  state.run = snapshot?.run ?? null;
  state.items = new Map((snapshot?.items ?? []).map((item) => [item.uid, item]));
  if (state.run?.options) Object.assign(state.options, state.run.options);
}

let events;
function connectEvents() {
  events?.close();
  events = new EventSource('/api/events');
  events.addEventListener('hello', (event) => {
    const snapshot = JSON.parse(event.data);
    if (!snapshot || !state.models) return;
    applySnapshot(snapshot);
    for (const uid of cards.keys()) updateCard(uid);
    renderAll();
  });
  events.addEventListener('items', (event) => {
    for (const item of JSON.parse(event.data)) {
      state.items.set(item.uid, item);
      updateCard(item.uid);
    }
    scheduleRender();
  });
  events.addEventListener('run', (event) => {
    const before = mode();
    state.run = JSON.parse(event.data);
    if (mode() !== before) for (const uid of cards.keys()) updateCard(uid);
    scheduleRender();
  });
}

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && document.activeElement?.tagName !== 'INPUT' && els.search?.isConnected) {
    event.preventDefault();
    els.search.focus();
  }
});

// ---- boot --------------------------------------------------------------------------------------

(async function boot() {
  try {
    state.session = await api('/api/session');
  } catch (error) {
    app.replaceChildren(h('div', { class: 'connect' }, h('div', {}, h('h1', { text: 'The app isn’t answering' }), h('p', { class: 'lede', text: `Is the terminal window still running? (${error.message})` }))));
    return;
  }
  renderAccounts();
  if (state.session.connected) enterCatalog();
  else renderConnect();
})();
