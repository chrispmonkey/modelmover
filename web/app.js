// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The browser half. One store, a few render functions, cards built once and updated in place so
// progress glides instead of flickering. Sketchfab → lepoly runs on the move's routes (/api/migration,
// optimize, full quality later); any other pair on /api/source and /api/transfer, in the same catalog.

import { dropdown } from '/menu.js';
import { fadingScrollbars } from '/scrollbars.js';

fadingScrollbars();
import { inLepoly, moveSources, open3d, thumbButton } from '/view3d.js';
import { h, svg, api, withPending, whileBusy, bytes, plural, compact, confirmDialog, typing, ICON_CHECK, ICON_MOVE, ICON_LIBRARY, ICON_SEARCH, ICON_HELP, libraryTabLabel, showNoSession } from '/ui.js';
import { startOnboarding, providers, stepper, screenFromHash } from '/onboarding.js';
import { loadInto, statusLine, spinner, cardSkeletons, rowSkeletons, toolbarSkeleton, slipSkeleton, pageSkeleton, librarySkeleton, bone } from '/loading.js';
import { routeSwitchers, accountsButton, openAccountsPanel, noteRoute, lastRoute, nameOf } from '/accounts.js';
import { helpButton, helpLink, mountHelpPage, openHelp } from '/help.js';
import { mountWelcome } from '/welcome.js';
import { validPageSize, pageCount, pageSlice, showingText, selectionSpread, notOnPageText, onlySelected } from '/paging.js';
import { readPref, writePref, layoutToggle, miniPager, pager, listTable, selectionControls, picker, landOnPage } from '/catalog-ui.js';
import { noSwitchText, OPTION_TITLE, OPTION_BADGE, OPTION_HEADING, optionDetail, confirmTitle, confirmAction, CONFIRM_BODY, CONFIRM_NOTE } from '/window-note.js';
import { found, matchOf, watchFound, checkDestination, onCheckEvent, setVerdict, foundLine, matchBadge } from '/found.js';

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
  filter: 'all', // run mode: all · moving · waiting · landed · failed
  have: 'all', // select mode: all · new · moved
  size: 'any', // any · small · medium · large · over
  sort: 'newest',
  layout: readPref('mm.catalog.layout') === 'list' ? 'list' : 'grid', // grid · list
  pageSize: validPageSize(readPref('mm.catalog.pageSize')),
  page: 1,
  pageOrder: [], // the uids on the page in view, in order: what a shift-click range runs over
  plan: null,
  preflight: [],
  view: 'move', // move · library
  options: { libraryId: null, format: 'glb', keepFiles: true, includeTags: true, mapCollections: true, quality: 'full' },
  run: null,
  items: new Map(),
  creatingLibrary: false,
  slipOpen: false,
  pending: false,
  rate: null,
};

// ---- the pair -----------------------------------------------------------------------------------

const isTransfer = () => state.session?.pair === 'transfer';
// How each platform is named in running text ("In lepoly", "In the folder").
const SHORT = { sketchfab: 'Sketchfab', lepoly: 'lepoly', local: 'the folder', s3: 'the bucket', scenario: 'Scenario', polycam: 'Polycam', echo3d: 'echo3D', fab: 'the Fab folder', cgtrader: 'CGTrader', aps: 'APS', huggingface: 'the repo', cesium: 'Cesium ion', meshy: 'Meshy', tripo: 'Tripo', rodin: 'Rodin', gdrive: 'Google Drive', dropbox: 'Dropbox', unity: 'Unity', thingiverse: 'Thingiverse', myminifactory: 'MyMiniFactory' };
const src = () => ({ local: 'the source folder', s3: 'the source bucket', fab: 'the Fab export folder', gdrive: 'the source Drive folder', dropbox: 'the source Dropbox folder' })[state.session?.source?.provider] ?? SHORT[state.session?.source?.provider] ?? state.session?.source?.name ?? 'the source';
const dst = () => SHORT[state.session?.destination?.provider] ?? state.session?.destination?.name ?? 'the destination';
// Starts a sentence with a capital, except a name that is always written in lowercase (lepoly, echo3D).
const cap = (text) => (/^(lepoly|echo3D)\b/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1));
const destIs = (id) => state.session?.destination?.provider === id;
const fromSketchfab = () => state.session?.source?.provider === 'sketchfab';
/**
 * Whether a model can be picked: Sketchfab lets it be downloaded, or (Beta, opt-in) it is one of the
 * owner's published, public models that can be made downloadable for a moment.
 */
const pickable = (model) => Boolean(model.available || (state.options.temporarilyDownloadable && model.switchable));
const baseName = (path) => String(path ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';

/** One side, briefly: whose account or which folder or bucket. */
function sideLabel(side) {
  const s = state.session?.[side];
  if (!s) return '';
  if (s.provider === 'sketchfab') return `${s.account?.username ?? s.account?.name ?? 'you'} on Sketchfab`;
  if (s.provider === 'lepoly') return `${s.account?.name ?? 'lepoly'} on lepoly`;
  if (s.provider === 'scenario') return `${s.account?.name ?? 'project'} on Scenario`;
  if (s.provider === 'polycam') return 'your Polycam workspace';
  if (s.provider === 'echo3d') return `${s.account?.name ?? 'collection'} on echo3D`;
  if (s.provider === 'thingiverse') return `${s.account?.name ?? 'you'} on Thingiverse`;
  if (s.provider === 'myminifactory') return `${s.account?.username ?? 'you'} on MyMiniFactory`;
  if (s.provider === 'unity') return `${s.account?.name ?? 'project'} on Unity Asset Manager`;
  if (s.provider === 'gdrive') return `${s.account?.folder ?? 'My Drive'} on Google Drive`;
  if (s.provider === 'dropbox') return `${s.account?.folder ?? '/'} on Dropbox`;
  if (s.provider === 'meshy') return 'your Meshy account';
  if (s.provider === 'tripo') return 'your Tripo API key';
  if (s.provider === 'rodin') return 'your Hyper3D account';
  if (s.provider === 'cesium') return `${s.account?.name ?? 'your account'} on Cesium ion`;
  if (s.provider === 'aps') return `bucket ${s.account?.name ?? ''} on APS`;
  if (s.provider === 'huggingface') return `${s.account?.repo ?? 'repo'} on Hugging Face`;
  if (s.provider === 'cgtrader') return `drafts on CGTrader`;
  if (s.provider === 'fab') return `Fab exports in ${baseName(s.scope)}`;
  if (s.provider === 'local') return `${s.zip ? '' : 'folder '}${baseName(s.scope)}`;
  return `bucket ${String(s.scope ?? '').split('/').slice(1).join('/')}`;
}

/** A source model from /api/source/models, in the shape the cards read. */
const asCatalogModel = (m) => ({
  uid: m.id,
  name: m.name,
  thumbnail: m.thumbnail,
  createdAt: m.createdAt,
  faceCount: m.faceCount,
  available: m.available,
  switchable: m.switchable,
  noSwitch: m.noSwitch ?? null,
  license: m.license ?? null,
  sizeBytes: m.sizeBytes,
  format: m.format,
  url: m.url,
  archives: {},
  migrated: m.transferred,
});

async function fetchModels() {
  return isTransfer() ? (await api('/api/source/models')).map(asCatalogModel) : api('/api/models');
}

const VIEWABLE = new Set(['glb', 'gltf']);
/** What the 3D viewer can show of a model in a transfer: each side on this computer or in lepoly. */
function transferSources(model, item) {
  const s = state.session;
  const sources = [];
  const landed = item && (item.stage === 'done' || item.stage === 'skipped') ? item.destId ?? item.assetId : model.migrated?.destId;
  if (s.source?.provider === 'local' && VIEWABLE.has(model.format)) sources.push({ id: 'source', label: 'Original', detail: 'In the source folder', url: `/api/transfer/view?side=source&id=${encodeURIComponent(model.uid)}` });
  if (s.source?.provider === 'lepoly') sources.push({ id: 'source', label: 'Original, in lepoly', detail: 'The current version', url: `/api/view/lepoly/${encodeURIComponent(model.uid)}/current?side=source` });
  if (landed && s.destination?.provider === 'local' && VIEWABLE.has(item?.format ?? model.format)) sources.push({ id: 'dest', label: 'The copy', detail: 'In the destination folder', url: `/api/transfer/view?id=${encodeURIComponent(model.uid)}` });
  if (landed && s.destination?.provider === 'lepoly') sources.push({ id: 'dest', label: 'The copy, in lepoly', detail: 'The current version', url: `/api/view/lepoly/${encodeURIComponent(landed)}/current?side=destination` });
  return sources;
}
const viewSources = (model, item) => (isTransfer() ? transferSources(model, item) : moveSources(model, item));
const canCompare = (model, item) => (isTransfer() ? transferSources(model, item).length > 1 : inLepoly(model, item));
const compareIds = () => (isTransfer() ? ['source', 'dest'] : ['sketchfab', 'lepoly']);

const mode = () => {
  const status = state.run?.status;
  if (!status || status === 'idle') return 'select';
  return status === 'done' ? 'done' : 'run';
};
const formatSize = (model, format = state.options.format) => model.archives?.[format]?.size ?? model.archives?.glb?.size ?? model.sizeBytes ?? 0;
const lepolyHome = () => (state.session?.lepoly?.space?.slug ? `https://lepoly.com/app/${state.session.lepoly.space.slug}` : 'https://lepoly.com');
const MB = 1024 ** 2;
const SIZE_BUCKETS = {
  any: { label: 'Any size', test: () => true },
  small: { label: 'Under 10 MB', test: (n) => n < 10 * MB },
  medium: { label: '10 – 50 MB', test: (n) => n >= 10 * MB && n <= 50 * MB },
  large: { label: 'Over 50 MB', test: (n) => n > 50 * MB },
  over: { label: 'Over the plan’s file limit', test: (n) => Boolean(state.plan?.maxUploadBytes) && n > state.plan.maxUploadBytes },
};
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); // "Model 2" before "Model 10"
const SORTS = {
  newest: ['Newest first', (a, b) => String(b.createdAt).localeCompare(String(a.createdAt))],
  oldest: ['Oldest first', (a, b) => String(a.createdAt).localeCompare(String(b.createdAt))],
  largest: ['Largest first', (a, b) => formatSize(b) - formatSize(a)],
  smallest: ['Smallest first', (a, b) => formatSize(a) - formatSize(b)],
  name: ['Name, A to Z', (a, b) => byName.compare(a.name, b.name)],
  'name-desc': ['Name, Z to A', (a, b) => byName.compare(b.name, a.name)],
  'most-faces': ['Most faces', (a, b) => (b.faceCount ?? 0) - (a.faceCount ?? 0)],
  'fewest-faces': ['Fewest faces', (a, b) => (a.faceCount ?? 0) - (b.faceCount ?? 0)],
};
const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Explains a limit, with what to do and an upgrade link: the same block for every plan refusal. */
function explainedEl(explained, fallback) {
  if (!explained) return h('p', { text: fallback });
  return h(
    'div',
    { class: 'explained' },
    h('p', { class: 'title', text: explained.title }),
    h('p', { text: `${explained.detail} ${explained.action}` }),
    explained.upgrade ? h('a', { href: explained.upgrade.url, target: '_blank', rel: 'noreferrer', text: `Compare plans: ${explained.upgrade.name} and up` }) : null,
  );
}

// ---- accounts in the bar ------------------------------------------------------------------------

function renderAccounts() {
  accountsEl.replaceChildren();
  const s = state.session;
  // Icon + label; below 640 px only the icon shows (the label stays for screen readers and tooltips).
  const help = h(
    'button',
    { class: 'btn btn-text bar-action', type: 'button', title: 'Help (?)', 'aria-label': 'Help', onclick: () => openHelp() },
    svg(ICON_HELP),
    h('span', { class: 'bar-label', text: 'Help' }),
  );
  if (location.pathname.startsWith('/help')) {
    accountsEl.append(h('a', { class: 'btn btn-text bar-action', href: '/', title: 'Back to the app', 'aria-label': 'Back to the app' }, svg(ICON_MOVE), h('span', { class: 'bar-label', text: 'Back to the app' })));
    return;
  }
  if (!s?.pair) {
    // The first run has the steps; Accounts shows once there is an account to manage.
    accountsEl.append(...(s?.accounts?.length ? [accountsButton(() => openAccounts())] : []), help);
    return;
  }
  const tab = (view, label, icon) =>
    h(
      'button',
      { class: 'tab', type: 'button', 'aria-pressed': String(state.view === view), title: label, 'data-view': view, onclick: () => switchView(view) },
      svg(icon),
      h('span', { class: 'tab-label', text: label }),
    );
  els.tabs = h('nav', { class: 'tabs', 'aria-label': 'View' }, tab('move', isTransfer() ? 'Copy' : 'Move', ICON_MOVE), s.library ? tab('library', libraryTabLabel(s.library), ICON_LIBRARY) : null);
  // The Library tab follows the lepoly account: gone with it (back to Copy), or showing the new one.
  if (state.view === 'library') {
    if (!s.library) queueMicrotask(() => switchView('move'));
    else if (s.library.account !== state.libraryAccount) queueMicrotask(() => switchView('library', true));
  }
  // The route: one switcher per side, the swap between them, then Accounts and Help.
  const manage = accountsButton(() => openAccounts());
  // Holds the switchers' place until they are built, so the bar doesn't jump.
  const place = h('span', { class: 'sk sk-wait acct-route-wait', 'aria-hidden': 'true' });
  accountsEl.append(els.tabs, place, manage, help);
  const drawn = (els.routeDrawn = {});
  routeSwitchers({
    session: s,
    onPick: (side, id) => switchAccount(side, id),
    onRoute: (from, to) => switchRoute(from, to),
    onSwap: () => switchRoute(null, null, true),
    onAdd: () => openAccounts({ add: true }),
    onManage: () => openAccounts(),
  })
    .then((route) => {
      if (els.routeDrawn !== drawn || !manage.isConnected) return;
      place.replaceWith(route);
      // After a switch from the keyboard, focus goes back to the switcher it started from.
      if (state.focusSwitcher) route.querySelectorAll('.acct-switch, .acct-swap')[{ source: 0, swap: 1, destination: 2 }[state.focusSwitcher]]?.focus();
      state.focusSwitcher = null;
    })
    .catch(() => place.remove());
}

/** The Accounts panel, over the page. Changes to the side accounts reload the catalog. */
function openAccounts(start = {}) {
  openAccountsPanel(
    {
      session: state.session,
      onSession: (session) => {
        const kept = keptNow();
        state.session = session;
        renderAccounts();
        if (kept && state.view === 'move' && (kept.source !== sideKey('source') || kept.destination !== sideKey('destination'))) returnToCatalog(session, kept);
      },
      onDisconnect: async (button) => {
        try {
          await withPending(button, 'Disconnecting…', () => api('/api/disconnect', {}));
          location.href = '/';
        } catch (error) {
          alertInline(error.message);
        }
      },
    },
    start,
  ).catch((error) => alertInline(error.message));
}

/** Uses another account as one side, straight away; a running copy is paused first, after asking. */
async function switchAccount(side, id) {
  if (!(await readyToLeave('switch'))) return;
  state.focusSwitcher = side;
  const kept = keptNow();
  try {
    const result = await whileSwitching(() => api('/api/accounts/use', { account: id, side }));
    return settleSwitch(result, kept);
  } catch (error) {
    alertInline(error.message);
  }
}

/** Uses two accounts at once (a recent route), or swaps the two sides. */
async function switchRoute(from, to, swap = false) {
  if (!(await readyToLeave('switch'))) return;
  state.focusSwitcher = swap ? 'swap' : 'source';
  const kept = keptNow();
  try {
    const result = await whileSwitching(() => (swap ? api('/api/accounts/swap', {}) : api('/api/accounts/route', { source: from, destination: to })));
    return settleSwitch(result, kept);
  } catch (error) {
    alertInline(error.message);
  }
}

const whileSwitching = (work) => whileBusy(accountsEl.querySelector('.acct-route'), 'Switching accounts…', work);

function settleSwitch(result, kept) {
  if (result.ok) return returnToCatalog(result.session, kept);
  // Refused: nothing changed, but the account may now show its key isn't working.
  if (result.session) {
    state.session = result.session;
    renderAccounts();
  }
  const bad = state.session.accounts?.find((a) => a.id === result.account);
  const message = result.error ?? Object.values(result.errors ?? {})[0] ?? 'That account didn’t connect.';
  const note = h(
    'div',
    { class: 'error-text switch-error', role: 'alert' },
    h('span', { text: message }),
    ' ',
    bad && bad.origin !== 'env' ? h('button', { class: 'btn btn-text', type: 'button', text: 'Update key', onclick: () => (note.remove(), openAccounts({ edit: bad.id })) }) : null,
    h('button', { class: 'btn btn-text', type: 'button', text: 'Dismiss', onclick: () => note.remove() }),
  );
  document.querySelector('.switch-error')?.remove();
  app.prepend(note);
}

function resetCatalog() {
  events?.close();
  Object.assign(state, { models: null, modelsError: null, libraries: null, collectionsCount: null, plan: null, preflight: [], run: null, have: 'all', filter: 'all', query: '', page: 1, creatingLibrary: false, onlySet: null });
  state.items.clear();
  state.selected.clear();
  const formats = state.session?.source?.capabilities?.formats?.out ?? [];
  state.options = { libraryId: state.session?.destination?.options?.libraryId ?? null, format: isTransfer() ? formats[0] ?? null : 'glb', keepFiles: true, includeTags: true, mapCollections: true, quality: 'full', publish: false, private: false };
  els.totalRelay = null;
}

// ---- going back to an earlier step ---------------------------------------------------------------

/** A side as one string: the same platform, folder and account give the same key. */
const sideKey = (side) => {
  const s = state.session?.[side];
  return s ? JSON.stringify([s.provider, s.scope ?? null, s.account?.id ?? s.account?.name ?? null]) : null;
};

/** Waits until the run has stopped moving (a pause lets the models in flight land first). */
async function untilSettled(limitMs = 120000) {
  const started = Date.now();
  for (;;) {
    const snapshot = await api(isTransfer() ? '/api/transfer' : '/api/migration');
    const status = snapshot?.run?.status;
    if (!['running', 'pausing', 'organizing'].includes(status)) return snapshot;
    if (Date.now() - started > limitMs) throw new Error('Still waiting for the models on their way to land. Try again in a moment.');
    await new Promise((r) => setTimeout(r, 600));
  }
}

/**
 * Back to the setup at `start` ('route', 'connect', 'check', or 'from' / 'to' from the header menu).
 * Changing a platform needs the copy paused (the program refuses while it moves), so a running copy
 * is paused first, after asking: the models on their way land, nothing is half-sent, and Resume picks
 * up later. A paused copy stays paused; picking another platform sets it aside. What landed stays.
 */
async function goBack(start, how = 'push') {
  if (!(await readyToLeave('back'))) return false;
  renderOnboarding(start, how);
  return true;
}

// Browser Back from the catalog to a setup step (#check, #destination…) opens that step, as the step
// bar's buttons do. A copy that won't be paused keeps the catalog, and its history entry.
window.addEventListener('popstate', async (event) => {
  if (location.pathname.startsWith('/help') || state.view === 'setup' || !state.session) return;
  const step = event.state?.setup ?? screenFromHash(location.hash);
  if (!step) return;
  if (!(await goBack(step, 'replace'))) history.pushState({ view: 'catalog' }, '', `${location.pathname}${location.search}`);
});

/**
 * Before going back, or switching an account: a running copy is paused first (after asking), and a
 * paused one is confirmed. Resolves with whether to go on. The same rules as the server's: it refuses
 * to change a side while models move.
 */
async function readyToLeave(why) {
  const status = state.run?.status;
  const moving = ['running', 'pausing', 'organizing'].includes(status) || (status === 'blocked' && state.run?.blocked?.autoResumeAt);
  const word = isTransfer() ? 'copy' : 'move';
  const going = why === 'switch' ? 'switch accounts' : 'go back';
  if (moving) {
    const ok = await confirmDialog({
      title: `Pause the ${word} to ${going}?`,
      body: h(
        'div',
        {},
        h('p', { text: `The ${word} is running. ${why === 'switch' ? 'Switching' : 'Going back'} pauses it: the models on their way land first, nothing is left half-sent, and everything that arrived stays.` }),
        h('p', { text: 'If you keep the same platforms, Resume carries on from where it stopped. If you change one, the next copy skips the models that already arrived.' }),
      ),
      action: why === 'switch' ? 'Pause and switch' : 'Pause and go back',
      cancel: `Keep ${word === 'copy' ? 'copying' : 'moving'}`,
      tone: 'primary',
      pending: 'Pausing…',
      work: async () => {
        await api('/api/transfer/pause', {});
        const snapshot = await untilSettled();
        if (snapshot) applySnapshot(snapshot);
      },
    });
    return ok;
  }
  if (status === 'paused' || status === 'blocked') {
    return confirmDialog({
      title: `Leave the paused ${word}?`,
      body: h('p', { text: why === 'switch' ? 'Switching an account sets it aside: what already arrived stays, and the next copy skips those models.' : 'It stays paused while you look. If you change where models come from or go, it is set aside: what already arrived stays, and the next copy skips those models.' }),
      action: why === 'switch' ? 'Switch' : 'Go back',
      cancel: 'Stay here',
      tone: 'primary',
    });
  }
  return true;
}

/** "Choose other models": a finished or paused run makes way for a new selection. */
async function chooseOtherModels(button) {
  try {
    const models = await withPending(button, 'Reading models…', async () => {
      await api('/api/transfer/reset', {});
      return fetchModels();
    });
    state.run = null;
    state.items.clear();
    state.page = 1;
    state.models = models;
    state.options.temporarilyDownloadable = false; // asked again for every copy, never remembered
    state.selected = new Set(state.models.filter((m) => m.available && !m.migrated && !matchOf(m)).map((m) => m.uid));
    buildCards();
    renderAll();
    startFound(true); // what just arrived is there now
  } catch (error) {
    alertInline(error.message);
  }
}

/** What the catalog has, to keep whatever is still valid after a side changes. */
const keptNow = () => (state.models ? { source: sideKey('source'), destination: sideKey('destination'), selected: new Set(state.selected), options: { ...state.options } } : null);

/** Back to the catalog with a new session: the picks hold while the source is the same; the copy settings while the destination is. */
function returnToCatalog(session, kept) {
  state.session = session;
  state.view = 'move';
  resetCatalog();
  if (kept) {
    const sameSource = kept.source === sideKey('source');
    const sameDestination = kept.destination === sideKey('destination');
    if (sameSource) state.keepSelection = kept.selected;
    if (sameDestination) Object.assign(state.options, kept.options);
    const notes = [!sameSource ? 'The source changed, so the selection started again.' : null, !sameDestination ? 'The destination changed, so its copy settings started again.' : null].filter(Boolean);
    state.backNote = notes.length ? notes.join(' ') : null;
  }
  renderAccounts();
  enterCatalog();
}

/** The first run, or changing a side: web/onboarding.js, then back to the catalog. */
function renderOnboarding(start, how = 'push') {
  // What the catalog had, to keep whatever is still valid when it comes back.
  const kept = keptNow();
  events?.close();
  // Not 'move': the Copy tab then leads back to the catalog instead of doing nothing.
  state.view = 'setup';
  for (const button of els.tabs?.children ?? []) button.setAttribute('aria-pressed', 'false');
  const open = () => startOnboarding(app, {
    session: state.session,
    start,
    history: how,
    onSession: (session) => {
      state.session = session;
      renderAccounts();
    },
    onDone: (session) => {
      state.fromOnboarding = true;
      returnToCatalog(session, kept);
    },
  });
  loadInto(app, {
    status: 'Loading the setup…',
    placeholder: pageSkeleton,
    load: providers,
    render: () => state.view === 'setup' && open().catch((error) => app.replaceChildren(h('p', { class: 'error-text', text: `The setup didn’t load: ${error.message}` }))),
    failed: (error) => `The setup didn’t load: ${error.message}`,
  });
}

async function switchView(view, again = false) {
  if (state.view === view && !again) return;
  if (view === 'library' && !state.session?.library) view = 'move';
  state.view = view;
  for (const button of els.tabs?.children ?? []) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  if (view === 'move') {
    resetCatalog();
    return enterCatalog();
  }
  events?.close();
  state.libraryAccount = state.session.library.account;
  return loadInto(app, {
    status: 'Opening your lepoly library…',
    placeholder: librarySkeleton,
    load: () => import('/library.js'),
    render: ({ mountLibrary }) => state.view === 'library' && mountLibrary(app, { session: state.session, pricingUrl: state.session.pricingUrl, plan: state.plan }),
    failed: (error) => `The library view didn’t load: ${error.message}`,
    retry: () => location.reload(), // a browser remembers a module that failed to load
  });
}

function alertInline(message, role = 'alert') {
  if (document.querySelector('.no-session')) return;
  const slip = document.querySelector('.slip');
  const note = role === 'alert' ? h('p', { class: 'error-text', role }, message, ' ', helpButton('troubleshooting', 'what this error means')) : h('p', { class: 'hint', role, text: message });
  (slip ?? app).prepend(note);
  setTimeout(() => note.remove(), 6000);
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

let catalogTicket = 0; // a second try, or another account, outdates the read under way

async function enterCatalog() {
  const ticket = ++catalogTicket;
  state.slow = false;
  state.modelsError = null;
  noteRoute(state.session);
  buildCatalog();
  const slow = setTimeout(() => {
    if (ticket !== catalogTicket || state.models || !els.h1?.isConnected) return;
    state.slow = true;
    renderHead();
  }, 15000);
  connectEvents();
  try {
    const toLepoly = destIs('lepoly');
    const [models, libraries, snapshot, plan] = await Promise.all([
      fetchModels(),
      toLepoly ? (isTransfer() ? api('/api/destination/libraries') : api('/api/libraries')) : null,
      api(isTransfer() ? '/api/transfer' : '/api/migration'),
      toLepoly ? api('/api/plan').catch(() => null) : null,
    ]);
    if (ticket !== catalogTicket) return;
    state.models = models;
    state.plan = plan;
    state.libraries = libraries;
    if (state.options.libraryId && libraries && !libraries.some((l) => l.id === state.options.libraryId)) state.options.libraryId = null;
    state.options.libraryId ??= libraries?.[0]?.id ?? null;
    if (snapshot) applySnapshot(snapshot);
    // Back from an earlier step with the same source: the same picks, where those models still can go.
    const keep = state.keepSelection;
    state.keepSelection = null;
    for (const model of models) if (model.available && !model.migrated && (!keep || keep.has(model.uid))) state.selected.add(model.uid);
  } catch (error) {
    if (ticket !== catalogTicket) return;
    state.modelsError = error.message;
  } finally {
    clearTimeout(slow);
  }
  buildCards();
  renderAll();
  refreshPreflight();
  startFound(false, true);
  (isTransfer() ? api('/api/source/collections').then((list) => ({ count: list.length })) : api('/api/collections'))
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
  els.found = h('p', { class: 'found-line', role: 'status', hidden: true });
  els.total = h('div', { class: 'total', hidden: true });
  els.notice = h('div', { class: 'notice', role: 'status', hidden: true });
  els.toolbar = h('div', { class: 'toolbar' });
  els.grid = h('div', { class: 'grid' });
  buildTable();
  // Paging moves focus here, so a screen reader starts the new page at its top.
  els.resultsHeading = h('h2', { class: 'visually-hidden', id: 'results-heading', tabindex: '-1', text: 'Models' });
  els.pageLive = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  els.results = h('section', { class: 'results', 'aria-labelledby': 'results-heading' }, els.resultsHeading, els.pageLive, els.grid, els.table);
  els.pages = pager({ pageSize: state.pageSize, onPage: goToPage, onPageSize: setPageSize });
  els.pager = els.pages.el;
  els.empty = h('p', { class: 'empty', hidden: true });
  els.slip = h('aside', { class: 'slip', 'aria-label': 'Move settings', hidden: true });
  els.slipKey = null;
  els.stepper = h('div', { class: 'catalog-steps', hidden: !state.fromOnboarding });
  els.stepAt = null;
  els.backNote = h(
    'p',
    { class: 'back-note', role: 'status', hidden: !state.backNote },
    h('span', { text: state.backNote ?? '' }),
    h('button', { class: 'btn btn-text', type: 'button', text: 'OK', 'aria-label': 'Dismiss this note', onclick: () => ((els.backNote.hidden = true), (state.backNote = null)) }),
  );
  app.replaceChildren(
    h('div', { class: 'catalog' }, h('div', {}, els.stepper, h('div', { class: 'head' }, els.h1, els.sub, els.found, els.backNote, els.total, els.notice), els.toolbar, els.results, els.empty, els.pager), els.slip),
  );
  els.toolbarKey = null;
  els.toolbar.replaceChildren(toolbarSkeleton());
  els.slip.replaceChildren(slipSkeleton());
  els.slip.hidden = false;
  els.results.setAttribute('aria-busy', 'true');
  renderHead();
  buildCards(); // placeholders until the catalog arrives
}

function renderAll() {
  if (!state.models) {
    // The read failed: nothing to filter or set up, and no placeholders left behind.
    renderHead();
    els.toolbar.replaceChildren();
    els.slip.hidden = true;
    buildCards();
    return;
  }
  els.results.removeAttribute('aria-busy');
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
  if (state.fromOnboarding) {
    // Done steps lead back; Pick and copy, once the copy has finished, is "Choose other models".
    const at = m === 'done' ? 'verify' : 'pick';
    if (els.stepAt !== at) {
      els.stepAt = at;
      const go = {
        route: () => goBack('route'),
        connect: () => goBack('connect'),
        check: () => goBack('check'),
        pick: (event) => chooseOtherModels(event.currentTarget),
      };
      els.stepper.replaceChildren(stepper(at, go));
    }
  }
  els.total.hidden = m === 'select';
  els.notice.hidden = true;
  renderFound();

  if (!state.models) {
    if (state.modelsError) {
      els.h1.textContent = `Couldn’t read your models on ${src()}`;
      els.results.removeAttribute('aria-busy');
      els.sub.replaceChildren(state.modelsError, ' ', h('button', { class: 'btn btn-text', type: 'button', text: 'Try again', onclick: () => enterCatalog() }), ' · ', helpLink('troubleshooting', 'Troubleshooting'));
      return;
    }
    els.h1.replaceChildren(bone('sk-title sk-h1 sk-wait'));
    els.sub.replaceChildren(statusLine(`Reading your models on ${src()}…`, { retry: state.slow ? () => enterCatalog() : null }));
    return;
  }

  if (m === 'select') {
    const models = state.models;
    if (!models.length) {
      els.h1.textContent = isTransfer() ? 'No models to copy' : 'No models to move';
      els.sub.textContent = isTransfer() ? `Found no models on ${sideLabel('source')}.` : `${state.session.sketchfab.username} has no models on Sketchfab yet.`;
      return;
    }
    const size = models.reduce((sum, model) => sum + formatSize(model), 0);
    els.h1.textContent = size > 0 ? `${plural(models.length, 'model')}, ${bytes(size)}` : plural(models.length, 'model');
    const migrated = models.filter((model) => model.migrated).length;
    const missing = models.filter((model) => !pickable(model)).length;
    const where = isTransfer() ? `On ${sideLabel('source')}.` : `On ${state.session.sketchfab.username}’s Sketchfab.`;
    const parts = [migrated || models.some(matchOf) ? `${where} Everything not yet copied is selected; uncheck what should stay behind.` : `${where} Everything is selected; uncheck what should stay behind.`];
    if (migrated) parts.push(migrated === 1 ? `1 is already in ${dst()} and starts unchecked.` : `${migrated} are already in ${dst()} and start unchecked.`);
    if (missing) parts.push(missing === 1 ? `1 has no file ${src()} will let you download.` : `${missing} have no file ${src()} will let you download.`);
    els.sub.textContent = parts.join(' ');
    const stop = state.preflight.find((note) => note.level === 'stop');
    if (stop) {
      els.notice.hidden = false;
      els.notice.replaceChildren(
        h(
          'div',
          { class: 'explained' },
          h('p', { class: 'title', text: 'Your lepoly space is read-only' }),
          h('p', { text: stop.text }),
          h(
            'div',
            { class: 'notice-actions' },
            h('a', { class: 'btn', href: state.session.pricingUrl, target: '_blank', rel: 'noreferrer', text: 'Compare plans' }),
            migrated ? h('button', { class: 'btn', type: 'button', text: `Show the ${plural(migrated, 'model')} in lepoly`, onclick: () => ((state.have = 'moved'), setAll(false, true), refilter()) }) : null,
            h('button', { class: 'btn btn-text', type: 'button', text: 'Check again', onclick: (event) => checkPlanAgain(event.currentTarget) }),
          ),
        ),
      );
    }
    return;
  }

  const run = state.run;
  const c = run.counts;
  const landed = c.done + c.skipped;
  const libraryName = destIs('lepoly') ? state.libraries?.find((l) => l.id === (run.options?.libraryId ?? state.options.libraryId))?.name ?? 'your library' : sideLabel('destination');

  if (m === 'done' && c.failed === 0) {
    els.h1.textContent =
      run.task === 'upgrade'
        ? `Full quality is in for ${plural(landed, 'model')}`
        : landed === 1
          ? `1 model is in ${dst()}`
          : `${landed.toLocaleString()} models are in ${dst()}`;
    const kept = [`names`, `descriptions`, run.options?.includeTags && 'tags', run.collections?.made?.length && 'collections'].filter(Boolean);
    const switched = run.downloadWindow?.switched ?? 0;
    const unchanged = switched ? ` ${plural(switched, 'model')} on ${src()} ${switched === 1 ? 'was' : 'were'} made downloadable for a moment and switched back${run.downloadWindow.leftDownloadable ? `, ${run.downloadWindow.leftDownloadable} of them not yet` : ''}; nothing else was changed.` : ` Nothing on ${src()} was changed.`;
    els.sub.textContent = `In ${libraryName}, with their ${kept.slice(0, -1).join(', ')} and ${kept.at(-1)}.${!isTransfer() && run.options?.keepFiles ? ' A copy of every file is on this computer.' : ''}${unchanged} Verify checks that everything is there.`;
  } else {
    els.h1.replaceChildren(h('span', { class: 'num', text: landed.toLocaleString() }), h('span', { class: 'of', text: ` of ${run.total.toLocaleString()} ${isTransfer() ? 'copied' : 'moved'}` }));
    if (m === 'done') els.sub.textContent = `${plural(c.failed, 'model', 'models')} didn’t make it. Each card says where it stopped and why; Retry failed only sends just those again.`;
    else if (run.status === 'running') els.sub.textContent = `${bytes(run.uploadedBytes)} of ${bytes(run.totalBytes)} uploaded${eta()}. You can close this tab: the ${isTransfer() ? 'copy' : 'move'} continues while the terminal window stays open.`;
    else if (run.status === 'pausing') els.sub.textContent = 'Pausing once the models in flight land.';
    else if (run.status === 'paused') els.sub.textContent = 'Paused. Nothing is half-sent; Resume picks up with the next model.';
    else if (run.status === 'organizing') els.sub.textContent = `Recreating your collections in ${dst()}.`;
    else if (run.status === 'blocked') els.sub.textContent = `Stopped before the next model. Everything that landed is safe in ${dst()}, and nothing that waits is lost.`;
  }

  if (run.blocked) {
    els.notice.hidden = false;
    const blocked = run.blocked;
    els.notice.replaceChildren(
      h(
        'div',
        {},
        explainedEl(blocked.explained, `${blocked.service ?? cap(dst())} stopped new uploads: ${blocked.message}`),
        blocked.autoResumeAt && run.status === 'blocked' ? h('p', { class: 'meta', text: `Trying again by itself at ${timeOf(blocked.autoResumeAt)}.` }) : null,
        h('p', { class: 'code mono', text: blocked.code }),
      ),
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
  els.totalRelay.setAttribute('aria-label', `${landed} of ${run.total} models in ${dst()}`);
  els.legend.replaceChildren(
    h('span', {}, 'Downloaded ', h('b', { class: 'num', text: bytes(run.downloadedBytes) })),
    h('span', {}, destIs('local') ? 'Written ' : 'Uploaded ', h('b', { class: 'num', text: bytes(run.uploadedBytes) })),
    h('span', {}, `Ready in ${dst()} `, h('b', { class: 'num', text: landed.toLocaleString() })),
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
        refilter();
      },
      onkeydown: (event) => {
        if (event.key === 'Escape') {
          event.target.value = '';
          state.query = '';
          refilter();
        }
      },
    });
    els.search = search;
    const searchWrap = h('div', { class: 'search' }, svg(ICON_SEARCH), search, h('kbd', { text: '/' }));
    els.layoutToggle = layoutToggle({ value: state.layout, onChange: setLayout });
    els.miniPager = miniPager({ onPage: goToPage });
    if (key === 'select') {
      els.sel = selectionControls({ onSelectAll: () => setAll(true), onSelectPage: () => selectPage(true), onSelectNone: () => setAll(false, true), onShowHidden: clearFilters, onShowSelected: showSelected });
      els.haveChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
      const sizeSelect = dropdown({
        label: 'File size',
        size: 'small',
        value: state.size,
        options: Object.entries(SIZE_BUCKETS).map(([id, bucket]) => ({ value: id, label: bucket.label, hidden: id === 'over' })),
        onChange: (value) => ((state.size = value), refilter()),
      });
      els.sizeSelect = sizeSelect;
      els.sortSelect = dropdown({
        label: 'Sort',
        size: 'small',
        value: state.sort,
        options: Object.entries(SORTS).map(([id, [label]]) => ({ value: id, label })),
        onChange: (value) => setSort(value),
      });
      els.toolbar.replaceChildren(
        h('div', { class: 'toolbar-row' }, searchWrap, els.haveChips, sizeSelect, els.sortSelect, h('span', { class: 'spacer' }), els.layoutToggle),
        h(
          'div',
          { class: 'toolbar-row' },
          els.sel.selectShown,
          els.sel.selectPage,
          els.sel.selectNone, // none means none, filtered out or not
          els.sel.hint,
          h('span', { class: 'spacer' }),
          els.miniPager,
          els.sel.summary,
        ),
      );
    } else {
      els.sortSelect = null;
      els.chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
      els.toolbar.replaceChildren(h('div', { class: 'toolbar-row' }, searchWrap, els.chips, h('span', { class: 'spacer' }), els.miniPager, els.layoutToggle));
    }
    els.pages.reset(); // the mini pager is new: draw it on the next applyFilter
  }
  if (key === 'select') {
    const { count } = selectionStats();
    // "Already in": what the records say, and copies found there that name this model; "Probably in": same name.
    const moved = (state.models ?? []).filter((model) => haveOf(model) === 'moved').length;
    const probable = (state.models ?? []).filter((model) => haveOf(model) === 'probable').length;
    const haves = [
      ['all', 'All', state.models?.length ?? 0],
      ['new', isTransfer() ? 'Not copied' : 'Not moved', (state.models?.length ?? 0) - moved - probable],
      ['moved', `Already in ${dst()}`, moved],
      ['probable', `Probably in ${dst()}`, probable],
    ];
    if (els.haveChips.children.length !== haves.length) {
      els.haveChips.replaceChildren(
        ...haves.map(([id, label]) => h('button', { class: 'chip', type: 'button', onclick: () => ((state.have = id), refilter()) }, label, h('span', { class: 'n' }))),
      );
    }
    haves.forEach(([id, , n], i) => {
      const chip = els.haveChips.children[i];
      chip.setAttribute('aria-pressed', String(state.have === id));
      chip.lastChild.textContent = n.toLocaleString();
      if (id === 'probable') chip.hidden = n === 0 && state.have !== id;
    });
    els.sizeSelect.setOption('over', state.plan?.maxUploadBytes ? { hidden: false, label: `Over ${bytes(state.plan.maxUploadBytes)} (plan limit)` } : { hidden: true, label: SIZE_BUCKETS.over.label });
    const all = shownModels();
    const shown = all.filter(pickable).length;
    // Where the selected ones are: this page, other pages, or hidden by the filters.
    const { hidden, otherPages } = selectionSpread(state.selected, all, pageSlice(all, state.page, state.pageSize).items);
    const filtered = Boolean(state.query || state.have !== 'all' || state.size !== 'any' || state.onlySet);
    // Select all / none act on everything the filters let through, on every page.
    els.sel.update({ count, shown, hidden, otherPages, onlySelected: Boolean(state.onlySet), filtered, manyPages: pageCount(all.length, state.pageSize) > 1 });
    return;
  }
  const c = state.run.counts;
  const chips = [
    ['all', 'All', state.run.total],
    ['moving', isTransfer() ? 'Copying' : 'Moving', c.downloading + c.uploading + c.processing],
    ['waiting', 'Waiting', c.queued],
    ['landed', `In ${dst()}`, c.done + c.skipped],
    ['failed', 'Failed', c.failed],
  ];
  if (state.filter !== 'all' && !chips.find(([id, , n]) => id === state.filter && n > 0)) {
    state.filter = 'all';
    state.page = 1;
  }
  const existing = els.chips.children;
  if (existing.length !== chips.length) {
    els.chips.replaceChildren(
      ...chips.map(([id, label]) =>
        h('button', { class: 'chip', type: 'button', 'data-id': id, onclick: () => ((state.filter = id), refilter()) }, label, h('span', { class: 'n' })),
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

/** "Show" next to "N hidden by filters": every model again, so the whole selection is in view. */
function clearFilters() {
  state.onlySet = null;
  state.query = '';
  state.have = 'all';
  state.size = 'any';
  if (els.search) els.search.value = '';
  els.sizeSelect?.setValue('any');
  refilter();
}

/** "Show selected": lists only the models selected now (unticking one keeps it listed until this is off). */
function showSelected(on) {
  state.onlySet = on && state.selected.size ? new Set(state.selected) : null;
  refilter();
}

/** A filter, the search or the sort changed: back to the first page of the new list. */
function refilter() {
  state.page = 1;
  renderToolbar();
  applyFilter();
}

function setSort(sort) {
  if (!SORTS[sort]) return;
  state.sort = sort;
  els.sortSelect?.setValue(sort);
  refilter();
}

function setAll(on, everything = false) {
  if (everything && !on) state.selected.clear();
  for (const model of everything ? [] : shownModels()) {
    if (!pickable(model)) continue;
    on ? state.selected.add(model.uid) : state.selected.delete(model.uid); // acts on what the filters let through, every page
  }
  afterSelection();
}

/** Selects (or unselects) just the models on the page in view. */
function selectPage(on) {
  for (const { model } of cards.values()) {
    if (!pickable(model)) continue;
    on ? state.selected.add(model.uid) : state.selected.delete(model.uid);
  }
  afterSelection();
}

/** After a pick: only the cards that changed are redrawn (all of the page's, by default; never other pages'). */
function afterSelection(uids = cards.keys()) {
  for (const uid of uids) updateCard(uid);
  updatePageCheckbox();
  renderToolbar();
  renderSlip();
  refreshPreflight();
}

const matches = (model) => !state.query || model.name.toLowerCase().includes(state.query.trim().toLowerCase());
/** Which "have" chip a model is under: moved (records, or an exact copy found there), probable, or new. */
const haveOf = (model) => (model.migrated || matchOf(model)?.kind === 'exact' ? 'moved' : matchOf(model) ? 'probable' : 'new');
const matchesSelect = (model) =>
  matches(model) &&
  (state.have === 'all' || state.have === haveOf(model)) &&
  SIZE_BUCKETS[state.size].test(formatSize(model));
function matchesRun(model) {
  const item = state.items.get(model.uid);
  if (!item || !matches(model)) return false;
  if (state.filter === 'moving') return ['downloading', 'uploading', 'processing'].includes(item.stage);
  if (state.filter === 'waiting') return item.stage === 'queued';
  if (state.filter === 'landed') return item.stage === 'done' || item.stage === 'skipped';
  if (state.filter === 'failed') return item.stage === 'failed';
  return true;
}

// The sorted catalog, kept until the models, the sort or the format (sizes depend on it) change.
let sorted = { models: null, key: '', list: [] };
function orderedModels() {
  const key = `${state.sort}|${state.options.format}`;
  if (sorted.models !== state.models || sorted.key !== key) sorted = { models: state.models, key, list: [...(state.models ?? [])].sort(SORTS[state.sort][1]) };
  return sorted.list;
}
/** Every model the filters let through, in order, across all pages. */
const shownModels = () => {
  const test = mode() === 'select' ? matchesSelect : matchesRun;
  // "Show selected" narrows the list to the ones picked when it was turned on (only while picking).
  return onlySelected(orderedModels().filter(test), mode() === 'select' ? state.onlySet : null);
};

let preflightTimer = 0;
/** Asks the server what the plan says about this selection; debounced while people click around. */
function refreshPreflight() {
  clearTimeout(preflightTimer);
  preflightTimer = setTimeout(async () => {
    if (mode() !== 'select' || !state.models || isTransfer()) return;
    try {
      const { plan, notes } = await api('/api/preflight', { uids: [...state.selected], format: state.options.format, quality: state.options.quality });
      state.plan = plan ?? state.plan;
      state.preflight = notes;
      renderHead();
      renderSlip();
      renderToolbar();
    } catch {}
  }, 250);
}

// ---- pages -------------------------------------------------------------------------------------
// Filters, search and sort apply to the whole catalog; then only the page in view gets cards (or
// rows). A page is redrawn when the models on it change, not when one of them is picked.

const rendered = { layout: '', uids: [] };
const sameIds = (a, b) => a.length === b.length && a.every((uid, i) => uid === b[i]);

function applyFilter() {
  if (!state.models) return;
  const list = shownModels();
  const slice = pageSlice(list, state.page, state.pageSize);
  state.page = slice.page;
  const uids = slice.items.map((model) => model.uid);
  if (rendered.layout !== state.layout || !sameIds(rendered.uids, uids)) {
    const started = performance.now();
    renderPage(slice.items);
    rendered.layout = state.layout;
    rendered.uids = uids;
    els.results.dataset.renderMs = (performance.now() - started).toFixed(1); // read by the paging checks
  }
  const pageChanged = !sameIds(state.pageOrder ?? [], uids);
  state.pageOrder = uids;
  // The count and the slip say how many of the selected aren't on this page: another page changes that.
  if (pageChanged && mode() === 'select') {
    renderToolbar();
    renderSlip();
  }
  els.table.classList.toggle('is-run', mode() !== 'select');
  updateSortHeaders();
  updatePageCheckbox();
  renderPager(slice);
  els.empty.hidden = list.length > 0 || !state.models?.length;
  els.empty.textContent = state.query ? `No model’s name contains “${state.query}”.` : mode() === 'select' ? 'No model matches these filters.' : 'Nothing here right now.';
}

function renderPage(models) {
  cards.clear();
  const list = state.layout === 'list';
  els.grid.classList.remove('is-loading-list');
  if (list) {
    els.grid.replaceChildren();
    els.tbody.replaceChildren(...models.map(rowEl));
  } else {
    els.tbody.replaceChildren();
    els.grid.replaceChildren(...models.map(cardEl));
  }
  els.grid.hidden = list || !models.length;
  els.table.hidden = !list || !models.length;
}

function goToPage(page) {
  const before = state.page;
  state.page = page;
  applyFilter();
  if (state.page === before) return;
  const total = shownModels().length;
  const pages = pageCount(total, state.pageSize);
  const start = (state.page - 1) * state.pageSize + 1;
  // To the top of the new page, just under the header and the toolbar that stay on screen.
  landOnPage({ live: els.pageLive, heading: els.resultsHeading, results: els.results, toolbar: els.toolbar, text: `Page ${state.page} of ${pages}. ${showingText({ start, end: start + state.pageOrder.length - 1, total })}.` });
}

function setLayout(layout) {
  if (state.layout === layout) return;
  state.layout = layout;
  writePref('mm.catalog.layout', layout);
  els.layoutToggle.set(layout);
  applyFilter(); // the same page, drawn the other way
}

function setPageSize(size) {
  state.pageSize = validPageSize(size);
  writePref('mm.catalog.pageSize', state.pageSize);
  state.page = 1;
  renderToolbar();
  applyFilter();
}

function renderPager(slice) {
  if (!els.pages.render(slice, state.pageSize, els.miniPager)) return; // unchanged: leave the buttons (and the focus on them) alone
  els.resultsHeading.textContent = slice.pages > 1 ? `Models, page ${slice.page} of ${slice.pages}` : 'Models';
}

// ---- the list's header -------------------------------------------------------------------------

function buildTable() {
  els.list = listTable({
    getSort: () => state.sort,
    onSort: setSort,
    onPageCheck: (on) => selectPage(on),
    columns: [
      { key: 'pick', cls: 'c-pick' },
      { key: 'thumb', cls: 'c-thumb', hiddenLabel: 'Preview' },
      { key: 'name', label: 'Name', cls: 'c-name', sortable: true },
      { key: 'size', label: 'Size', cls: 'c-size', sortable: true },
      { key: 'faces', label: 'Faces', cls: 'c-faces', sortable: true },
      { key: 'date', label: 'Added', cls: 'c-date', sortable: true },
      { key: 'status', label: 'Status', cls: 'c-status' },
      { key: 'actions', cls: 'c-actions', hiddenLabel: '3D' },
    ],
  });
  ({ table: els.table, tbody: els.tbody, pageCheck: els.pageCheck } = els.list);
}

const updateSortHeaders = () => els.list.updateSort(state.sort);

/** The header's checkbox: checked when the whole page is picked, a dash when some of it is. */
function updatePageCheckbox() {
  if (!els.list) return;
  let on = 0;
  let can = 0;
  for (const { model } of cards.values()) {
    if (!pickable(model)) continue;
    can++;
    if (state.selected.has(model.uid)) on++;
  }
  els.list.updatePageCheck({ on, can, enabled: mode() === 'select' });
}

// ---- cards and rows ----------------------------------------------------------------------------

// What a click on a card's or row's checkbox does: picks it, and with Shift everything on the page between.
const picks = picker({
  order: () => state.pageOrder,
  pickable: (uid) => Boolean(cards.get(uid) && pickable(cards.get(uid).model)),
  set: (uid, on) => (on ? state.selected.add(uid) : state.selected.delete(uid)),
  after: (changed) => afterSelection(changed),
});
const pickInput = (model) => picks.input(model.uid, `${isTransfer() ? 'Copy' : 'Move'} ${model.name}`);
const notePointer = picks.notePointer;

function view3dButtons(model) {
  // 3D: look at the model, or at both sides side by side once it has arrived (web/view3d.js).
  return (
    state.session.viewer && [
      thumbButton('view', `View ${model.name} in 3D`, (event) => open3d({ title: model.name, sources: viewSources(model, state.items.get(model.uid)) }, event)),
      thumbButton('compare', `Compare ${model.name} on ${src()} and in ${dst()}`, (event) => open3d({ title: model.name, sources: viewSources(model, state.items.get(model.uid)), compare: compareIds() }, event)),
    ]
  );
}

function cardEl(model) {
  const input = pickInput(model);
  input.classList.add('visually-hidden');
  const img = model.thumbnail ? h('img', { src: model.thumbnail, alt: '', loading: 'lazy', decoding: 'async', width: 480, height: 270 }) : null;
  const pick = h('span', { class: 'pick', 'aria-hidden': 'true' }, svg(ICON_CHECK));
  const name = h('span', { class: 'name', title: model.name, text: model.name });
  const meta = h('span', { class: 'meta' });
  const relay = relayEl();
  const status = h('span', { class: 'status' });
  const view3d = view3dButtons(model);
  const el = h('label', { class: 'card', 'data-uid': model.uid }, input, h('span', { class: 'thumb' }, img, pick, view3d && h('span', { class: 'v3d-thumb-actions' }, view3d)), h('span', { class: 'body' }, name, meta, relay, status));
  el.addEventListener('click', notePointer, true); // seen before the checkbox changes
  cards.set(model.uid, { kind: 'card', el, input, meta, relay, status, model, view3d });
  updateCard(model.uid);
  return el;
}

const dateOf = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
};

function rowEl(model) {
  const input = pickInput(model);
  const img = model.thumbnail ? h('img', { src: model.thumbnail, alt: '', loading: 'lazy', decoding: 'async', width: 64, height: 36 }) : null;
  const sub = h('span', { class: 'sub' });
  const cells = { size: h('td', { class: 'c-size num' }), faces: h('td', { class: 'c-faces num' }), date: h('td', { class: 'c-date', text: dateOf(model.createdAt) }) };
  const meta = h('span', { class: 'badges' });
  const relay = relayEl();
  const status = h('span', { class: 'status' });
  const view3d = view3dButtons(model);
  const el = h(
    'tr',
    { class: 'mrow', 'data-uid': model.uid },
    h('td', { class: 'c-pick' }, h('label', { class: 'pick-hit' }, input)),
    h('td', { class: 'c-thumb' }, h('span', { class: 'mthumb' }, img)),
    h('th', { scope: 'row', class: 'c-name' }, h('span', { class: 'name', title: model.name, text: model.name }), sub),
    cells.size,
    cells.faces,
    cells.date,
    h('td', { class: 'c-status' }, meta, relay, status),
    h('td', { class: 'c-actions' }, view3d && h('span', { class: 'row-actions' }, view3d)),
  );
  el.addEventListener('click', notePointer, true);
  // A click anywhere on the row (but its buttons and links) picks it, like a click on a card.
  el.addEventListener('click', (event) => {
    if (event.target.closest('button, a, input, label') || input.disabled) return;
    input.click();
  });
  el.addEventListener('mousedown', (event) => event.shiftKey && event.preventDefault()); // no text selection on Shift-click
  cards.set(model.uid, { kind: 'row', el, input, meta, relay, status, model, view3d, sub, cells });
  updateCard(model.uid);
  return el;
}

/** Throws the page away and draws it again: the models were read anew (or are still loading). */
function buildCards() {
  cards.clear();
  rendered.layout = '';
  rendered.uids = [];
  els.pages.reset();
  if (!state.models) {
    els.table.hidden = true;
    els.grid.hidden = Boolean(state.modelsError);
    els.grid.classList.toggle('is-loading-list', state.layout === 'list');
    els.grid.replaceChildren(...(state.modelsError ? [] : (state.layout === 'list' ? rowSkeletons : cardSkeletons)()));
    return;
  }
  applyFilter();
}

const STAGE_WORD = { download: 'Stopped downloading', upload: 'Stopped uploading', process: 'Couldn’t be processed' };
const FORMAT_LABEL = { glb: 'GLB', source: 'Original', original: 'Original', gltf: 'glTF', usdz: 'USDZ', 'as stored': 'As stored' };

function updateCard(uid) {
  const card = cards.get(uid);
  if (!card) return;
  const { el, input, meta, relay, status, model, view3d } = card;
  const m = mode();
  const item = state.items.get(uid);
  const selecting = m === 'select';
  if (view3d) {
    view3d[0].hidden = !viewSources(model, item).length;
    view3d[1].hidden = !canCompare(model, item);
  }

  const canPick = pickable(model);
  el.classList.toggle('selectable', selecting && canPick);
  el.classList.toggle('is-unavailable', selecting && !canPick);
  el.classList.toggle('is-picked', selecting && state.selected.has(uid));
  el.classList.toggle('is-failed', !selecting && item?.stage === 'failed');
  el.classList.toggle('is-left-open', Boolean(item?.leftDownloadable));
  input.disabled = !selecting || !canPick;
  input.checked = selecting && state.selected.has(uid);

  // Meta line: what it is. In the list, size and faces have their own columns (and, on a phone, a line
  // under the name), and the meta holds just the badges.
  const size = item?.sizeBytes ?? formatSize(model);
  const metaParts = [bytes(size)];
  if (model.faceCount) metaParts.push(`${compact(model.faceCount)} faces`);
  const row = card.kind === 'row';
  if (row) {
    card.cells.size.textContent = model.available ? bytes(size) : '—';
    card.cells.faces.textContent = model.faceCount ? compact(model.faceCount) : '—';
    card.sub.textContent = model.available ? metaParts.join(' · ') : '';
  }
  meta.replaceChildren(row ? '' : metaParts.join(' · '));
  const sep = () => (row ? null : ' · ');
  if (selecting && model.migrated) {
    const quality = model.migrated.quality === 'optimized' && !model.migrated.upgradedAt ? `In ${dst()}, optimized` : `In ${dst()}`;
    meta.prepend(h('span', { class: 'tag', text: quality }), sep());
  }
  if (selecting && state.plan?.maxUploadBytes && size > state.plan.maxUploadBytes && !model.migrated) {
    meta.append(sep(), h('span', { class: 'tag tag-warn', title: `The ${state.plan.name} plan takes files up to ${bytes(state.plan.maxUploadBytes)}.`, text: 'Over plan limit' }));
  }
  const match = selecting ? matchOf(model) : null;
  if (row && selecting && !model.migrated && !match && model.available) meta.prepend(h('span', { class: 'tag-quiet', text: isTransfer() ? 'Not copied' : 'Not moved' }));
  if (!model.available) {
    // With the Beta option on, what will happen to it instead of what can't.
    const switching = selecting && canPick;
    meta.replaceChildren(h('span', { class: switching ? 'tag tag-beta' : null, title: switching ? 'Made downloadable just before its own download, switched back right after.' : null, text: switching ? 'Downloadable for a moment' : `No download on ${src()}` }));
  }
  // Found on the destination by looking (web/found.js): which copy, and "Same model" / "Not the same".
  if (match) meta.append(matchBadge(model, match, { dst: dst(), onVerdict: verdictFor, row }));
  if (row) meta.hidden = !selecting;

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
  // Its download window (Beta): what is happening on Sketchfab right now says more than the stage.
  if (item.stage === 'downloading' && WINDOW_STATUS[item.window]) {
    status.replaceChildren(h('span', { class: 'window-status', text: WINDOW_STATUS[item.window] }));
    return;
  }
  if (item.leftDownloadable) {
    status.replaceChildren(h('span', { class: 'tag tag-warn', text: 'Still downloadable on Sketchfab' }), ' ', h('a', { href: item.leftDownloadable.editUrl, target: '_blank', rel: 'noreferrer', text: 'Switch it back' }));
    return;
  }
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
      status.replaceChildren(h('span', { text: `${cap(dst())} is processing` }), formatTag);
      break;
    case 'done':
    case 'skipped':
      if (item.optimized) {
        const saved = Math.round((1 - item.optimized.toBytes / item.optimized.fromBytes) * 100);
        formatTag?.replaceChildren(`Optimized −${saved}%`);
      }
      status.replaceChildren(
        /^https?:\/\//.test(item.viewerUrl ?? '')
          ? h('a', { href: item.viewerUrl, target: '_blank', rel: 'noreferrer', text: item.stage === 'skipped' ? `Already in ${dst()}` : `Open in ${dst()}` })
          : h('span', { text: item.stage === 'skipped' ? `Already in ${dst()}` : `In ${dst()}` }),
        formatTag,
      );
      break;
    case 'failed': {
      const explained = item.error?.explained;
      const why = explained ? `${explained.title}. ${explained.detail}` : `${STAGE_WORD[item.error?.stage] ?? 'Stopped'}: ${item.error?.message ?? 'unknown error'}`;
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
                withPending(event.currentTarget, 'Retrying…', () => api('/api/transfer/retry', { ids: [uid] })).catch((error) => alertInline(error.message));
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
  if (!state.models) return; // still the placeholder, or hidden after a failed read
  els.slip.hidden = false;
  const m = mode();
  const run = state.run;
  const key =
    m === 'select'
      ? `select:${state.creatingLibrary}:${state.collectionsCount}:${state.libraries?.length}:${state.plan?.tier}:${state.plan?.overPlan}:${state.session.optimizer}`
      : `${m}:${run.status}:${run.counts.failed > 0}:${Boolean(run.collections)}:${run.task}:${run.heldBack?.count ?? 0}`;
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

/** The lepoly library models go into: a dropdown, and a form to make a new one. */
function librarySection() {
  const libs = state.libraries ?? [];
  const librarySelect = dropdown({
    label: 'lepoly library',
    value: state.options.libraryId,
    text: 'Choose a library',
    options: [
      ...libs.map((library) => ({ value: library.id, label: library.name, hint: library.assetCount ? plural(library.assetCount, 'model') : 'Empty' })),
      { value: '__new', label: 'New library…', separator: libs.length > 0 },
    ],
    onChange: (value) => {
      if (value === '__new') {
        librarySelect.setValue(state.options.libraryId); // the face keeps showing the real choice
        state.creatingLibrary = true;
        renderSlip();
        els.newLibraryInput?.focus();
      } else {
        state.options.libraryId = value;
        renderSlip();
        startFound(); // what is already there depends on the library
      }
    },
  });

  let newLibrary = null;
  if (state.creatingLibrary || !libs.length) {
    els.newLibraryInput = h('input', { class: 'input', type: 'text', value: isTransfer() ? cap(SHORT[state.session.source.provider] ?? 'Imported').replace(/^The /, '') : 'Sketchfab', 'aria-label': 'New library name', maxlength: 100 });
    const create = h('button', { class: 'btn', type: 'submit', text: 'Create' });
    newLibrary = h(
      'form',
      {
        class: 'new-library',
        onsubmit: async (event) => {
          event.preventDefault();
          try {
            const library = await withPending(create, 'Creating…', async () => {
              const made = await api('/api/libraries', { name: els.newLibraryInput.value });
              state.libraries = await api(isTransfer() ? '/api/destination/libraries' : '/api/libraries');
              return made;
            });
            state.options.libraryId = library.id;
            state.creatingLibrary = false;
            renderSlip(true);
            startFound();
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

  return [librarySelect, newLibrary];
}

function buildSelectSlip() {
  if (isTransfer()) return buildTransferSlip();
  const [librarySelect, newLibrary] = librarySection();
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

  const optimizer = state.session.optimizer;
  const qualityOptions = [
    option({
      type: 'radio',
      name: 'quality',
      value: 'full',
      checked: state.options.quality === 'full',
      title: 'Full quality',
      detail: 'Every file exactly as Sketchfab has it.',
      onchange: () => setQuality('full'),
    }),
    option({
      type: 'radio',
      name: 'quality',
      value: 'optimized',
      checked: state.options.quality === 'optimized',
      title: 'Optimized now, full quality later',
      badge: 'Fits more',
      detail: optimizer
        ? 'A lighter GLB: textures up to 2048 px, meshes simplified within 0.05% of their shape, seams kept. The full-quality files stay on this computer; send them as a new version whenever your plan has room.'
        : 'Needs the optional optimizer. In the app folder, run npm install, then restart.',
      onchange: () => setQuality('optimized'),
    }),
  ];
  if (!optimizer) qualityOptions[1].querySelector('input').disabled = true;

  const collectionsDetail =
    state.collectionsCount === null ? 'Counting your collections…' : `${plural(state.collectionsCount, 'collection')} on Sketchfab, recreated in the library.`;
  const also = [
    option({
      type: 'checkbox',
      checked: state.options.keepFiles,
      title: 'Keep a copy on this computer',
      detail: h('span', { class: 'mono', text: state.session.outDir ?? './modelmover-export' }),
      onchange: (event) => (state.options.keepFiles = event.target.checked),
    }),
    option({
      type: 'checkbox',
      checked: state.options.includeTags,
      title: 'Add tags to descriptions',
      detail: 'lepoly has no tag field; its search reads descriptions.',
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

  els.planStrip = h('div', { class: 'plan-strip' });
  els.notes = h('div', { class: 'notes', 'aria-live': 'polite' });
  els.manage = h('div', { class: 'manage' });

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
  els.formatSection = h('section', { class: 'collapsible', role: 'radiogroup', 'aria-label': 'Format' }, h('p', { class: 'label-caps', text: 'Format' }), h('div', { class: 'options' }, formatOptions));
  els.slip.replaceChildren(
    els.planStrip,
    h('section', { class: 'collapsible' }, h('p', { class: 'label-caps', text: 'Destination' }), librarySelect, newLibrary),
    h('section', { class: 'collapsible', role: 'radiogroup', 'aria-label': 'Quality' }, h('p', { class: 'label-caps', text: 'Quality' }), h('div', { class: 'options' }, qualityOptions)),
    els.formatSection,
    h('section', { class: 'collapsible' }, h('p', { class: 'label-caps', text: 'Also' }), h('div', { class: 'options' }, also)),
    ...[windowOption()].filter(Boolean),
    h('div', { class: 'slip-run' }, els.notes, h('div', { class: 'summary' }, els.summaryCount, els.summarySize), h('div', { style: { 'margin-top': '12px' } }, els.go), els.reason, copyNote(), els.moreToggle),
    els.manage,
  );
}

/** Said next to every Move and Copy button: the source is never touched, unless the Beta option says otherwise. */
const FAQ_NOTHING_DELETED = 'does-it-delete-anything-from-the-source';
const copyNote = () => {
  const el = h('p', { class: 'copy-note' });
  els.copyNote = el;
  updateCopyNote();
  return el;
};
function updateCopyNote() {
  const el = els.copyNote;
  if (!el) return;
  const n = switchingCount();
  if (state.options.temporarilyDownloadable && n) {
    el.replaceChildren(`Nothing on ${src()} is deleted or unpublished. ${plural(n, 'model')} will be made downloadable for a moment each, then switched back. `, helpLink('faq', 'How?', FAQ_SWITCH));
  } else {
    el.replaceChildren(`A copy, not a move: nothing on ${src()} is deleted, changed or unpublished${fromSketchfab() && hasSwitchable() ? ', unless you turn on “Make them downloadable just for this copy”' : ''}. `, helpLink('faq', 'Why?', FAQ_NOTHING_DELETED));
  }
}

// ---- "Make them downloadable just for this copy, then switch back" (Beta) ----------------------

const FAQ_SWITCH = 'can-it-copy-models-sketchfab-wont-let-me-download';
const WINDOW_STATUS = {
  waiting: 'Waiting to open its download',
  checking: 'Checking it can be switched',
  opening: 'Opening download…',
  preparing: 'Sketchfab is preparing the file…',
  downloading: null,
  closing: 'Switching back…',
};
const hasSwitchable = () => (state.models ?? []).some((m) => !m.available && m.switchable && !m.migrated);
/** Selected models that would be made downloadable for a moment. */
const switchingModels = () => (state.models ?? []).filter((m) => state.selected.has(m.uid) && !m.available && m.switchable && !m.migrated);
const switchingCount = () => switchingModels().length;

/** Asks the source for its models again (after downloads were turned on there), and redraws. */
async function recheckSource(button) {
  try {
    const fresh = await withPending(button, 'Checking…', () => (isTransfer() ? api('/api/source/models?refresh=1').then((list) => list.map(asCatalogModel)) : api('/api/models?refresh=1')));
    state.models = fresh;
    buildCards();
    renderAll();
    renderSlip(true);
    refreshPreflight();
  } catch (error) {
    alertInline(`Couldn’t check Sketchfab again: ${error.message}`);
  }
}

/** Why some models with no download can't be switched, and what to do about it. */
function noSwitchNote(others) {
  const text = noSwitchText(state.models, { others });
  if (!text) return null;
  return h(
    'p',
    { class: 'hint window-note' },
    text,
    ' ',
    h('button', { class: 'btn btn-text', type: 'button', text: 'Re-check Sketchfab', onclick: (event) => recheckSource(event.currentTarget) }),
    ' · ',
    helpLink('faq', 'Why', FAQ_SWITCH),
  );
}

/**
 * The option, shown when the source is Sketchfab and some models have no download. When none of
 * them can be switched, the section stays, to say why, so the option never just isn't there.
 */
function windowOption() {
  if (!fromSketchfab()) return null;
  if (!hasSwitchable()) {
    const note = noSwitchNote(false);
    return note ? h('section', { class: 'collapsible window-option' }, h('p', { class: 'label-caps', text: OPTION_HEADING }), note) : null;
  }
  const count = (state.models ?? []).filter((m) => !m.available && m.switchable && !m.migrated).length;
  return h(
    'section',
    { class: 'collapsible window-option' },
    h('p', { class: 'label-caps', text: OPTION_HEADING }),
    h(
      'div',
      { class: 'options' },
      option({
        type: 'checkbox',
        checked: Boolean(state.options.temporarilyDownloadable),
        title: OPTION_TITLE,
        badge: OPTION_BADGE,
        detail: [...runs(optionDetail(count)), helpLink('faq', 'More', FAQ_SWITCH)],
        onchange: (event) => setTemporarilyDownloadable(event.target.checked),
      }),
      disclosurePanel({ open: !state.options.temporarilyDownloadable }),
    ),
    noSwitchNote(true),
  );
}

/** The fallback when the session doesn't carry it: the same words as src/download-window.js DISCLOSURE. */
const DISCLOSURE_FALLBACK = [
  'What this changes on your Sketchfab account, for each selected model with downloads off:',
  '- Download: No → Free, then back to No. Only that setting, and only while that model’s own file downloads.',
  '- License: a model with no license is lent CC BY-NC-ND (Attribution-NonCommercial-NoDerivs) for that moment, then set back to none. Anyone who downloads it in that moment keeps that license.',
  '- Credits: each switch back uses one monthly view-only credit. Only as many models as you have credits are switched.',
  '- Visibility: never changed. Private, password-protected, draft and Store models are never touched and stay “No download”.',
  '- How long: one model at a time, usually a few seconds each.',
  '- Who could download it meanwhile: anyone signed in to Sketchfab who can see the model.',
  '- Pro plans and up: the app tries the normal download first and switches nothing when it works.',
];

/** "What this changes on your Sketchfab account", in full: under the option, and in the confirmation. */
function disclosurePanel({ open = false } = {}) {
  const [title, ...items] = state.session?.downloadWindow?.disclosure ?? DISCLOSURE_FALLBACK;
  return h(
    'details',
    { class: 'window-disclosure', ...(open ? { open: true } : {}) },
    h('summary', { text: 'What this changes on your Sketchfab account' }),
    h('p', { text: title.replace(/^What this changes on your Sketchfab account, f/, 'F') }),
    h(
      'ul',
      {},
      items.map((line) => {
        const text = line.replace(/^- /, '');
        const [head, ...rest] = text.split(': ');
        return h('li', {}, h('b', { text: `${head}: ` }), rest.join(': '));
      }),
    ),
    h('p', { class: 'hint' }, 'If anything goes wrong, each message says what state the model is in and how to fix it yourself. ', helpLink('troubleshooting', 'Doing it yourself', FIX_ANCHOR)),
  );
}
const FIX_ANCHOR = 'sketchfab-doing-it-yourself';

function setTemporarilyDownloadable(on) {
  state.options.temporarilyDownloadable = on;
  // Off again: the models it made pickable leave the selection.
  if (!on) for (const m of state.models ?? []) if (!m.available) state.selected.delete(m.uid);
  for (const uid of cards.keys()) updateCard(uid);
  renderHead();
  renderToolbar();
  renderSlip();
}

/** Runs of text ({ text, bold }) from ./window-note.js, as elements. */
const runs = (list) => list.map((r) => (r.bold ? h('b', { text: r.text }) : r.text));

/** Before a copy that switches models: what will happen, with the count, and a clear choice. */
function confirmSwitching() {
  const models = switchingModels();
  if (!state.options.temporarilyDownloadable || !models.length) return Promise.resolve(true);
  // Credits and licenses, read as it opens: what it may cost, what can't be switched, what is lent.
  const numbers = h('div', { class: 'window-numbers', role: 'status', 'aria-live': 'polite' }, h('p', {}, spinner(), ' Reading this account’s view-only credits…'));
  api('/api/download-window/plan', { models: models.map((m) => ({ name: m.name, license: m.license ?? null })) })
    .then((plan) => numbers.replaceChildren(...plan.lines.map((line, i) => h('p', { class: i === 0 ? 'window-credits' : /no license/.test(line) ? 'window-unlicensed' : 'window-leftout' }, line))))
    .catch((error) => numbers.replaceChildren(h('p', { class: 'window-credits', text: `Couldn’t read this account’s view-only credits (${error.message}). Switching back uses up to ${plural(models.length, 'credit')}; each model is switched only if Sketchfab then says one is left.` })));
  return confirmDialog({
    title: confirmTitle(models.length),
    tone: 'primary',
    action: confirmAction(models.length),
    body: h(
      'div',
      { class: 'window-confirm' },
      ...CONFIRM_BODY.map((paragraph) => h('p', {}, ...runs(paragraph))),
      h('ul', { class: 'confirm-list' }, models.slice(0, 6).map((m) => h('li', { text: m.name })), models.length > 6 ? h('li', { text: `and ${models.length - 6} more` }) : null),
      numbers,
      disclosurePanel(),
      h('p', { class: 'hint' }, CONFIRM_NOTE, helpLink('faq', 'How it works', FAQ_SWITCH)),
    ),
  });
}

/** The models an earlier copy left downloadable (a crash, a refused switch back): said on every page. */
function renderWindowBanner(win = state.session?.downloadWindow) {
  let banner = document.getElementById('window-banner');
  const pending = win?.pending ?? [];
  const recovered = win?.lastRecovery;
  const showRecovered = recovered?.auto && recovered.restored?.length && !pending.length && !state.recoveryDismissed;
  if (!pending.length && !showRecovered) return banner?.remove();
  if (!banner) {
    banner = h('div', { id: 'window-banner', class: 'window-banner', role: 'alert' });
    document.body.prepend(banner);
  }
  if (!pending.length) {
    banner.className = 'window-banner is-ok';
    banner.setAttribute('role', 'status');
    banner.replaceChildren(
      h('p', {}, h('b', { text: `Switched back ${plural(recovered.restored.length, 'Sketchfab model')}` }), ` that an earlier copy had left downloadable: ${recovered.restored.map((r) => r.name).join(', ')}. They are not downloadable again.`),
      h('button', { class: 'btn btn-text', type: 'button', text: 'OK', onclick: () => ((state.recoveryDismissed = true), banner.remove()) }),
    );
    return;
  }
  banner.className = 'window-banner';
  banner.setAttribute('role', 'alert');
  const failedWhy = new Map((recovered?.failed ?? []).map((f) => [f.uid, f.error]));
  const button = h('button', {
    class: 'btn btn-primary',
    type: 'button',
    text: win.restoring ? 'Switching back…' : 'Switch them back now',
    disabled: Boolean(win.restoring),
    onclick: async (event) => {
      try {
        const result = await withPending(event.currentTarget, 'Switching back…', () => api('/api/download-window/restore', {}));
        state.session.downloadWindow = result.state;
        renderWindowBanner(result.state);
        refreshRunWindow();
      } catch (error) {
        alertInline(error.message);
      }
    },
  });
  banner.replaceChildren(
    h('p', {}, h('b', { text: `${plural(pending.length, 'Sketchfab model is', 'Sketchfab models are')} still downloadable.` }), ` Model Mover made ${pending.length === 1 ? 'it' : 'them'} downloadable for a copy and couldn’t switch ${pending.length === 1 ? 'it' : 'them'} back yet. Anyone who can see ${pending.length === 1 ? 'it' : 'them'} can download ${pending.length === 1 ? 'it' : 'them'} until then.`),
    h('ul', {}, pending.slice(0, 8).map((e) => h('li', {}, h('a', { href: e.editUrl, target: '_blank', rel: 'noreferrer', text: e.name }), failedWhy.get(e.uid) || e.lastError ? h('span', { class: 'meta', text: ` · ${failedWhy.get(e.uid) ?? e.lastError}` }) : null, e.steps ? h('div', { class: 'steps', text: e.steps }) : null))),
    h('div', { class: 'notice-actions' }, button, helpLink('troubleshooting', 'Doing it yourself', FIX_ANCHOR)),
  );
}

const FORMAT_INFO = {
  glb: ['GLB', 'One file, textures inside.', 'Recommended'],
  source: ['Original upload', 'Exactly the file you gave Sketchfab.'],
  gltf: ['glTF', 'Separate textures, in one zip.'],
  usdz: ['USDZ', 'For Apple’s AR Quick Look, when Sketchfab made one.'],
  original: ['Original', 'The file as it was uploaded; a GLB export when there is none.', 'Recommended'],
};

/** The settings for any pair but Sketchfab → lepoly. */
function buildTransferSlip() {
  const s = state.session;
  const formats = (s.source.capabilities?.formats?.out ?? []).filter((f) => FORMAT_INFO[f]);
  els.formatSizes = {};
  const formatOptions = formats.map((value, i) => {
    const [title, detail] = FORMAT_INFO[value];
    const badge = i === 0 ? 'Recommended' : undefined;
    return option({ type: 'radio', name: 'format', value, checked: state.options.format === value, title, badge, detail, onchange: () => ((state.options.format = value), renderSlip()) });
  });
  els.formatSection = h('section', { class: 'collapsible', role: 'radiogroup', 'aria-label': 'Format', hidden: formats.length < 2 }, h('p', { class: 'label-caps', text: 'Format' }), h('div', { class: 'options' }, formatOptions));

  let destination;
  if (destIs('lepoly')) destination = librarySection();
  else destination = [h('p', { class: 'dest-line' }, h('b', { text: s.destination.name }), h('span', { class: 'mono', text: s.destination.scope ?? '' }))];
  const change = h('button', { class: 'btn btn-text', type: 'button', text: 'Change destination', onclick: () => renderOnboarding('to') });

  const also = [
    destIs('lepoly')
      ? option({ type: 'checkbox', checked: state.options.includeTags, title: 'Add tags to descriptions', detail: 'lepoly has no tag field; its search reads descriptions.', onchange: (event) => (state.options.includeTags = event.target.checked) })
      : null,
    state.collectionsCount !== 0
      ? option({
          type: 'checkbox',
          checked: state.options.mapCollections,
          title: 'Recreate my collections',
          detail: state.collectionsCount === null ? 'Counting your collections…' : `${plural(state.collectionsCount, 'collection')} on ${src()}, recreated ${destIs('lepoly') || destIs('sketchfab') ? `in ${dst()}` : 'in collections.json'}.`,
          onchange: (event) => (state.options.mapCollections = event.target.checked),
        })
      : null,
    destIs('sketchfab')
      ? option({ type: 'checkbox', checked: state.options.publish, title: 'Publish once processed', detail: 'Off: models arrive as drafts, for you to publish.', onchange: (event) => (state.options.publish = event.target.checked) })
      : null,
    destIs('sketchfab')
      ? option({ type: 'checkbox', checked: state.options.private, title: 'Private', detail: 'Needs Sketchfab Pro or higher; otherwise a draft.', onchange: (event) => (state.options.private = event.target.checked) })
      : null,
  ].filter(Boolean);

  els.planStrip = h('div', { class: 'plan-strip' });
  els.notes = h('div', { class: 'notes', 'aria-live': 'polite' });
  els.manage = h('div', { class: 'manage', hidden: true });
  els.summaryCount = h('span', { class: 'num' });
  els.summarySize = h('b', { class: 'num' });
  els.go = h('button', { class: 'btn btn-primary btn-wide', type: 'button', onclick: startRun });
  els.reason = h('p', { class: 'reason', hidden: true });
  els.practice = h('button', { class: 'btn btn-text', type: 'button', text: 'Try a practice run', onclick: (event) => practiceRun(event.currentTarget) });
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
  // replaceChildren() would print a null child as the text "null", so leave empty ones out.
  els.slip.replaceChildren(...[
    els.planStrip,
    h('section', { class: 'collapsible' }, h('p', { class: 'label-caps', text: 'Destination' }), destination, change),
    els.formatSection,
    also.length ? h('section', { class: 'collapsible' }, h('p', { class: 'label-caps', text: 'Also' }), h('div', { class: 'options' }, also)) : null,
    windowOption(),
    h('div', { class: 'slip-run' }, els.notes, h('div', { class: 'summary' }, els.summaryCount, els.summarySize), h('div', { class: 'go-row' }, els.go), els.reason, copyNote(), h('p', { class: 'practice-line' }, els.practice, ' · nothing is uploaded'), els.moreToggle),
    els.manage,
  ].filter(Boolean));
}

/** What would happen to the selection, without moving anything. */
async function practiceRun(button) {
  const ids = (state.models ?? []).filter((m) => state.selected.has(m.uid) && !m.migrated).map((m) => m.uid);
  try {
    const report = await withPending(button, 'Running…', () => api('/api/transfer/dry-run', { ids, options: transferOptions() }));
    const refused = report.models.filter((r) => r.action === 'fail');
    const warned = report.models.filter((r) => r.warnings?.length);
    els.notes.replaceChildren(
      h(
        'div',
        { class: `note note-${refused.length ? 'warn' : 'info'}` },
        h('p', {}, h('b', { text: 'Practice run. ' }), `${plural(report.totals.transfer, 'model')} would be copied (${bytes(report.totals.bytes)}), ${report.totals.skip} skipped, ${report.totals.fail} refused. Nothing was downloaded, uploaded or changed.`),
        report.totals.temporary ? h('p', { text: `${plural(report.totals.temporary, 'model')} would be made downloadable on Sketchfab for a moment each, then switched back.` }) : null,
        refused.length ? h('ul', {}, refused.slice(0, 5).map((r) => h('li', { text: `${r.name}: ${r.reason}` }))) : null,
        warned.length ? h('p', { class: 'hint', text: warned[0].warnings[0].text }) : null,
      ),
    );
  } catch (error) {
    alertInline(error.message);
  }
}

const transferOptions = () => ({
  format: state.options.format ?? undefined,
  includeTags: state.options.includeTags,
  mapCollections: state.options.mapCollections,
  ...(destIs('sketchfab') ? { publish: Boolean(state.options.publish), private: Boolean(state.options.private) } : {}),
  ...(destIs('lepoly') ? { libraryId: state.options.libraryId } : {}),
  ...(fromSketchfab() && state.options.temporarilyDownloadable ? { temporarilyDownloadable: true } : {}),
});

function setQuality(quality) {
  state.options.quality = quality;
  if (quality === 'optimized') state.options.format = 'glb';
  for (const uid of cards.keys()) updateCard(uid);
  renderSlip(true);
  refreshPreflight();
}

function renderPlanStrip() {
  const plan = state.plan;
  if (!plan) {
    els.planStrip.replaceChildren();
    return;
  }
  const limits = [
    plan.storageBytes && `${bytes(plan.storageBytes)} storage`,
    plan.maxUploadBytes && `${bytes(plan.maxUploadBytes)} per file`,
    plan.modelsPerDay && `${plan.modelsPerDay} models a day`,
  ].filter(Boolean);
  els.planStrip.replaceChildren(
    h('p', {}, h('b', { text: `lepoly ${plan.name} plan` }), limits.length ? ` · ${limits.join(' · ')}` : ''),
    h('a', { href: state.session.pricingUrl, target: '_blank', rel: 'noreferrer', text: 'Compare plans' }),
  );
}

async function checkPlanAgain(button) {
  try {
    state.plan = await withPending(button, 'Checking…', () => api('/api/plan?refresh=1'));
    renderSlip(true);
    refreshPreflight();
    if (state.run?.status === 'blocked' && !state.plan?.overPlan) await api('/api/transfer/resume', {});
  } catch (error) {
    alertInline(error.message);
  }
}

function renderManage() {
  const pickedMoved = (state.models ?? []).filter((model) => state.selected.has(model.uid) && model.migrated);
  const waiting = (state.models ?? []).filter((model) => model.migrated?.heldBack && !model.migrated.upgradedAt);
  const parts = [];
  if (waiting.length) {
    const size = waiting.reduce((sum, model) => sum + (model.migrated.heldBack.sizeBytes ?? 0), 0);
    parts.push(
      h(
        'div',
        { class: 'manage-row' },
        h('p', {}, h('b', { text: `Full quality waits for ${plural(waiting.length, 'model')}` }), ` · ${bytes(size)} on this computer. It goes up as a new version of each asset; the optimized one stays in its history.`),
        h('button', { class: 'btn', type: 'button', text: 'Send full quality', onclick: (event) => sendFullQuality(event.currentTarget) }),
      ),
    );
  }
  if (pickedMoved.length) {
    parts.push(
      h(
        'div',
        { class: 'manage-row' },
        h('p', { text: `${plural(pickedMoved.length, 'selected model is', 'selected models are')} already in lepoly.` }),
        h('button', { class: 'btn btn-danger-text', type: 'button', text: `Remove ${plural(pickedMoved.length, 'model')} from lepoly`, onclick: (event) => removeFromLepoly(pickedMoved, event.currentTarget) }),
      ),
    );
  }
  els.manage.replaceChildren(...parts);
  els.manage.hidden = !parts.length;
}

async function sendFullQuality(button) {
  try {
    const snapshot = await withPending(button, 'Starting…', () => api('/api/migration/upgrade', {}));
    state.filter = 'all';
    state.page = 1;
    applySnapshot(snapshot);
    for (const uid of cards.keys()) updateCard(uid);
    renderAll();
    window.scrollTo({ top: 0 });
  } catch (error) {
    alertInline(error.message);
  }
}

async function removeFromLepoly(models, button) {
  const names = models.slice(0, 5).map((model) => model.name);
  const ok = await confirmDialog({
    title: `Remove ${plural(models.length, 'model')} from lepoly?`,
    body: h(
      'div',
      {},
      h('p', { text: 'Their lepoly assets are deleted, with every version, and leave their collections. This can’t be undone. Sketchfab and the copies on this computer are not touched, so you can move them again.' }),
      h('ul', { class: 'confirm-list' }, names.map((name) => h('li', { text: name })), models.length > 5 ? h('li', { text: `and ${models.length - 5} more` }) : null),
    ),
    action: `Remove ${plural(models.length, 'model')}`,
  });
  if (!ok) return;
  try {
    const { removed, failed, fresh } = await withPending(button, `Removing ${plural(models.length, 'model')}…`, async () => {
      const done = await api('/api/migration/remove', { uids: models.map((model) => model.uid), confirm: true });
      return { ...done, fresh: await api('/api/models') };
    });
    state.models = fresh;
    for (const uid of removed) state.selected.delete(uid);
    buildCards();
    renderAll();
    state.plan = await api('/api/plan?refresh=1').catch(() => state.plan);
    renderSlip(true);
    refreshPreflight();
    if (failed.length) alertInline(`${plural(failed.length, 'model')} couldn’t be removed: ${failed[0].message}`);
  } catch (error) {
    alertInline(error.message);
  }
}

function updateSelectSlip() {
  const { count: picked } = selectionStats();
  const toMove = (state.models ?? []).filter((model) => state.selected.has(model.uid) && !model.migrated);
  const count = toMove.length;
  const size = toMove.reduce((sum, model) => sum + formatSize(model), 0);
  renderPlanStrip();
  if (!isTransfer()) renderManage();
  els.formatSection.classList.toggle('is-disabled', state.options.quality === 'optimized');
  for (const input of els.formatSection.querySelectorAll('input')) input.disabled = state.options.quality === 'optimized';
  const stop = state.preflight.find((note) => note.level === 'stop');
  els.notes.replaceChildren(
    ...state.preflight.filter((note) => note.level !== 'stop').map((note) =>
      h(
        'div',
        { class: `note note-${note.level}` },
        h('p', { text: note.text }),
        note.level === 'stop' ? h('button', { class: 'btn btn-text', type: 'button', text: 'Check again', onclick: (event) => checkPlanAgain(event.currentTarget) }) : null,
      ),
    ),
  );
  for (const [format, el] of Object.entries(els.formatSizes ?? {})) {
    const total = (state.models ?? []).filter((m) => state.selected.has(m.uid)).reduce((sum, m) => sum + formatSize(m, format), 0);
    el.textContent = count && total > 0 ? bytes(total) : count ? 'size known once read' : '';
  }
  // Selected ones not on the page in view are said, so the count never looks wrong next to the page.
  const away = mode() === 'select' && state.models ? notOnPageText(selectionSpread(state.selected, [], (state.pageOrder ?? []).map((uid) => ({ uid })))) : '';
  els.summaryCount.textContent = `${plural(count, 'model')} to ${isTransfer() ? 'copy' : 'move'}${away ? ` ${away}` : ''}`;
  updateCopyNote();
  els.summarySize.textContent = state.options.quality === 'optimized' ? `${bytes(size)} before optimizing` : bytes(size);
  els.go.textContent = isTransfer() ? (count ? `Copy ${plural(count, 'model')} to ${dst()}` : `Copy to ${dst()}`) : count ? `Move ${plural(count, 'model')} to lepoly` : 'Move to lepoly';
  const reason = !state.models?.length
    ? `There’s nothing to ${isTransfer() ? 'copy' : 'move'}.`
    : !count
      ? picked
        ? `The selected models are already in ${dst()}.`
        : 'Select at least one model.'
      : destIs('lepoly') && !state.options.libraryId
        ? 'Choose or create a lepoly library.'
        : stop
          ? 'lepoly won’t accept new models until the space has room.'
          : '';
  els.go.disabled = Boolean(reason) || state.pending;
  els.reason.hidden = !reason;
  els.reason.textContent = reason;
}

async function startRun(event) {
  const uids = [...state.selected];
  const button = event.currentTarget; // gone from the event once the confirmation has been awaited
  if (!(await confirmSwitching())) return;
  state.pending = true;
  try {
    const uidsToMove = uids.filter((uid) => !state.models.find((model) => model.uid === uid)?.migrated);
    const snapshot = await withPending(button, 'Starting…', () =>
      isTransfer() ? api('/api/transfer', { ids: uidsToMove, options: transferOptions() }) : api('/api/migration', { ...state.options, temporarilyDownloadable: Boolean(state.options.temporarilyDownloadable), uids: uidsToMove }),
    );
    state.filter = 'all';
    state.page = 1;
    applySnapshot(snapshot);
    for (const uid of cards.keys()) updateCard(uid);
    renderAll();
    window.scrollTo({ top: 0 });
  } catch (error) {
    alertInline(error.explained ? `${error.explained.title}. ${error.explained.detail}` : error.message);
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
  if (run.status === 'running') actions.push(control('Pause', '/api/transfer/pause'));
  if (run.status === 'paused' || run.status === 'blocked') actions.push(control('Resume', '/api/transfer/resume', true));
  if (run.status === 'blocked') {
    if (run.blocked?.explained?.upgrade) actions.push(h('a', { class: 'btn', href: run.blocked.explained.upgrade.url, target: '_blank', rel: 'noreferrer', text: `Compare plans` }));
    actions.push(control('Pause', '/api/transfer/pause'));
  }
  // Stop abandons the models in flight (they go back to waiting); the move's pause lets them land.
  if (isTransfer() && ['running', 'pausing', 'blocked'].includes(run.status)) actions.push(control('Stop', '/api/transfer/stop'));
  if ((run.status === 'done' || run.status === 'paused') && run.heldBack?.count) {
    actions.push(
      h('button', {
        class: 'btn',
        type: 'button',
        text: `Send full quality for ${plural(run.heldBack.count, 'model')}`,
        title: `${bytes(run.heldBack.bytes)} waiting on this computer`,
        onclick: (event) => sendFullQuality(event.currentTarget),
      }),
    );
  }
  if (run.status === 'done' && destIs('lepoly')) {
    actions.push(h('a', { class: 'btn btn-primary btn-wide', href: lepolyHome(), target: '_blank', rel: 'noreferrer', text: 'Open lepoly' }));
  }
  els.retry = h('button', {
    class: 'btn',
    type: 'button',
    hidden: !run.counts.failed,
    onclick: (event) => withPending(event.currentTarget, 'Retrying…', () => api('/api/transfer/retry', {})).catch((error) => alertInline(error.message)),
  });
  actions.push(els.retry);
  if (run.status === 'done' || run.status === 'paused' || run.status === 'blocked') {
    actions.push(
      h('button', {
        class: 'btn btn-text',
        type: 'button',
        text: 'Choose other models',
        onclick: (event) => chooseOtherModels(event.currentTarget),
      }),
    );
  }

  const collections = run.collections?.made?.length
    ? h('p', { class: 'where', text: `Collections: ${run.collections.made.map((c) => { const n = c.assets ?? c.models; return Number.isFinite(n) ? `${c.name} (${n})` : c.name; }).join(', ')}` })
    : run.collections?.error
      ? h('p', { class: 'where', text: `Collections weren’t recreated: ${run.collections.error}` })
      : null;

  els.slip.classList.remove('is-open');
  const where = isTransfer()
    ? h('p', { class: 'where' }, 'Record of what went where: ', h('span', { class: 'mono', text: `${run.outDir}/transfers.json` }), '. ', h('a', { href: '/api/transfer/records.csv', download: 'modelmover-transfers.csv', text: 'Download as CSV' }))
    : h(
        'p',
        { class: 'where' },
        run.options?.keepFiles ? ['Files and manifest: ', h('span', { class: 'mono', text: run.outDir }), '. '] : ['Manifest: ', h('span', { class: 'mono', text: run.outDir }), '. '],
        h('a', { href: '/api/manifest.csv', download: 'modelmover-manifest.csv', text: 'Download as CSV' }),
      );
  els.windowLine = h('div', { class: 'window-line', 'aria-live': 'polite', hidden: !run.downloadWindow });
  els.slip.replaceChildren(
    h('div', { class: 'statline', role: 'status' }, els.statDot, els.statText),
    h('div', { class: 'actions' }, actions),
    els.windowLine,
    ...(collections ? [collections] : []),
    ...(run.status === 'done' ? [verifySection()] : []),
    where,
    h('p', { class: 'copy-note' }, run.options?.temporarilyDownloadable ? `Nothing on ${src()} is deleted or unpublished. Models with no download are made downloadable for a moment each, then switched back.` : `Nothing on ${src()} is deleted, changed or unpublished.`),
  );
}

/** The run's download windows: how many switched back, any left downloadable, how long each was open. */
function updateWindowLine() {
  const w = state.run?.downloadWindow;
  const el = els.windowLine;
  if (!el) return;
  el.hidden = !w;
  if (!w) return;
  const parts = [];
  if (w.open) parts.push(h('p', { class: 'window-open' }, h('b', { text: 'Downloadable now: ' }), `${w.open.name}, until its download ends.`));
  const timing = w.longestMs !== null ? ` Each was downloadable for ${seconds(w.averageMs)} on average, ${seconds(w.longestMs)} at most.` : '';
  parts.push(h('p', { class: w.leftDownloadable ? 'verify-warn' : 'window-ok' }, h('b', { text: `${w.restored} switched back, ${w.leftDownloadable} left downloadable.` }), timing));
  if (w.leftDownloadable) {
    parts.push(
      h('ul', { class: 'verify-list' }, w.unrestored.map((u) => h('li', {}, h('a', { href: u.editUrl, target: '_blank', rel: 'noreferrer', text: u.name }), ` · ${u.error ?? 'Sketchfab refused'}`, u.steps ? h('div', { class: 'steps', text: u.steps }) : null))),
      h('button', {
        class: 'btn btn-primary',
        type: 'button',
        text: 'Switch them back now',
        onclick: (event) =>
          withPending(event.currentTarget, 'Switching back…', () => api('/api/download-window/restore', {}))
            .then((r) => {
              if (state.session) state.session.downloadWindow = r.state;
              renderWindowBanner(r.state);
              refreshRunWindow();
            })
            .catch((error) => alertInline(error.message)),
      }),
    );
  }
  if (w.changes?.length) parts.push(changesList(w));
  el.replaceChildren(...parts);
}

/** "Changes made to Sketchfab": each model, what was changed, and when it was switched back. */
function changesList(w) {
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString() : '');
  return h(
    'section',
    { class: 'window-changes' },
    h('p', { class: 'label-caps', text: 'Changes made to Sketchfab' }),
    h(
      'ul',
      {},
      w.changes.map((c) =>
        h(
          'li',
          { class: c.now === 'Still downloadable' ? 'is-left' : null },
          h('a', { href: c.link, target: '_blank', rel: 'noreferrer', text: c.model }),
          h('div', { class: 'meta', text: `Download ${c.download}. License ${c.license}.` }),
          h('div', { class: 'meta', text: c.switchedBack ? `Switched on ${time(c.switchedOn)}, back ${time(c.switchedBack)}${c.downloadableSeconds !== null ? ` (${c.downloadableSeconds} s)` : ''}.` : `Now: ${c.now}.` }),
          c.whatToDo ? h('div', { class: 'steps', text: c.whatToDo }) : null,
        ),
      ),
    ),
    h('p', { class: 'hint' }, 'Kept in ', h('span', { class: 'mono', text: w.record ?? 'sketchfab-changes.csv' }), '. ', h('a', { href: '/api/download-window/changes.csv', download: 'sketchfab-changes.csv', text: 'Download as CSV' })),
  );
}

/** After a switch back on request: the run's own count, read again. */
async function refreshRunWindow() {
  if (!state.run) return;
  const snapshot = await api(isTransfer() ? '/api/transfer' : '/api/migration').catch(() => null);
  if (snapshot?.run?.downloadWindow && state.run) {
    state.run.downloadWindow = snapshot.run.downloadWindow;
    updateWindowLine();
    renderHead();
  }
}

/** "4.2 s", "1 min 5 s". */
function seconds(ms) {
  if (!Number.isFinite(ms)) return 'a moment';
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** Verify: counts match, failures listed with "retry failed only", a sample in 3D. Reads only. */
function verifySection() {
  const out = h('div', { class: 'verify-out', 'aria-live': 'polite' });
  const button = h('button', {
    class: 'btn',
    type: 'button',
    text: 'Verify',
    onclick: async () => {
      try {
        const v = await withPending(button, 'Checking…', () => api('/api/transfer/verify', {}));
        out.replaceChildren(...verifyResult(v));
      } catch (error) {
        out.replaceChildren(h('p', { class: 'error-text', text: error.message }));
      }
    },
  });
  return h('section', { class: 'verify' }, h('p', { class: 'label-caps', text: 'Verify' }), h('p', { class: 'hint', text: `Checks that every model that landed is still in ${dst()}. It only reads.` }), button, out);
}

function verifyResult(v) {
  const match = v.landed + v.failed.length === v.total && !v.missing.length && !v.unchecked.length;
  const rows = [
    ['Selected', v.total],
    [`In ${dst()}`, v.landed],
    ['Checked there now', v.present],
    ['Failed', v.failed.length],
  ];
  const out = [
    h('p', { class: match && !v.failed.length ? 'verify-ok' : 'verify-warn', text: match && !v.failed.length ? `Counts match: all ${plural(v.total, 'model')} are in ${dst()}.` : v.missing.length ? `${plural(v.missing.length, 'model')} that landed ${v.missing.length === 1 ? 'is' : 'are'} no longer in ${dst()}.` : v.failed.length ? `${plural(v.failed.length, 'model')} didn’t make it.` : 'Some models couldn’t be checked.' }),
    h('dl', { class: 'verify-counts' }, rows.map(([k, n]) => [h('dt', { text: k }), h('dd', { class: 'num', text: n.toLocaleString() })])),
  ];
  const listed = [...v.missing.map((m) => ({ ...m, why: 'missing now' })), ...v.failed.map((f) => ({ ...f, why: f.message ?? f.code ?? 'failed' }))];
  if (listed.length) out.push(h('ul', { class: 'verify-list' }, listed.slice(0, 8).map((m) => h('li', {}, h('b', { text: m.name }), ` · ${m.why}`)), listed.length > 8 ? h('li', { text: `and ${listed.length - 8} more` }) : null));
  if (v.failed.length) {
    out.push(
      h('button', {
        class: 'btn btn-primary',
        type: 'button',
        text: `Retry failed only (${v.failed.length})`,
        onclick: (event) => withPending(event.currentTarget, 'Retrying…', () => api('/api/transfer/retry', {})).catch((error) => alertInline(error.message)),
      }),
    );
  }
  if (v.failed.length || v.missing.length) out.push(h('p', { class: 'hint' }, helpLink('troubleshooting', 'What the failures mean', 'failed-items')));
  const sample = state.session.viewer && (state.models ?? []).find((m) => {
    const item = state.items.get(m.uid);
    return item && (item.stage === 'done' || item.stage === 'skipped') && viewSources(m, item).length;
  });
  if (sample) {
    const item = state.items.get(sample.uid);
    const sources = viewSources(sample, item);
    out.push(
      h('button', {
        class: 'btn btn-text',
        type: 'button',
        text: `Open a sample in 3D: ${sample.name}`,
        onclick: (event) => open3d({ title: sample.name, sources, compare: sources.length > 1 ? compareIds() : undefined }, event),
      }),
    );
  }
  return out;
}

function updateRunSlip() {
  const run = state.run;
  const c = run.counts;
  const inFlight = c.downloading + c.uploading + c.processing;
  const text = {
    running: run.cooldown && !inFlight ? `${run.cooldown.service} asked to slow down · carrying on at ${timeOf(run.cooldown.until)}` : `${isTransfer() ? 'Copying' : 'Moving'}${inFlight ? ` ${plural(inFlight, 'model')}` : ''}`,
    pausing: 'Pausing',
    paused: 'Paused',
    blocked: run.blocked?.autoResumeAt ? `Waiting for ${dst()} until ${timeOf(run.blocked.autoResumeAt)}` : `Stopped by ${dst()}`,
    organizing: 'Sorting into collections',
    done: c.failed ? 'Finished, with failures' : 'Finished',
  }[run.status];
  els.statText.textContent = text ?? run.status;
  els.statDot.className = `dot ${run.status === 'running' || run.status === 'organizing' ? 'is-live' : run.status === 'blocked' || (run.status === 'done' && c.failed) ? 'is-bad' : run.status === 'done' ? 'is-done' : ''}`;
  els.retry.hidden = !c.failed;
  els.retry.textContent = `Retry failed only (${c.failed.toLocaleString()})`;
  updateWindowLine();
  if (run.status === 'done' && c.failed) els.retry.className = 'btn btn-primary btn-wide';
}

// ---- live updates ------------------------------------------------------------------------------

function applySnapshot(snapshot) {
  state.run = snapshot?.run ?? null;
  state.items = new Map((snapshot?.items ?? []).map((item) => [item.uid, item]));
  // A run's settings carry over to the next selection, but not switching models: that is asked each time.
  if (state.run?.options) Object.assign(state.options, { ...state.run.options, temporarilyDownloadable: false });
}

let events;
// Without a session, the live updates would only knock on a closed door.
window.addEventListener('modelmover:no-session', () => events?.close());
// ---- already on the destination (web/found.js) --------------------------------------------------

/** Looks at the destination for copies of the catalog's models (fresh for ten minutes; refresh looks again). */
function startFound(refresh = false, entering = false) {
  if (entering) {
    found.matches = {};
    found.status = 'idle';
    state.foundApplied = false;
  }
  if (mode() !== 'select' || !state.models?.length) return renderFound();
  const libraryId = destIs('lepoly') ? state.options.libraryId : null;
  if (destIs('lepoly') && !libraryId) return renderFound();
  checkDestination({ libraryId, refresh });
}

function renderFound() {
  if (!els.found) return;
  const counts = { exact: 0, probable: 0 };
  for (const model of state.models ?? []) if (matchOf(model)) counts[matchOf(model).kind]++;
  const line = mode() === 'select' && state.models?.length ? foundLine(dst(), { onRecheck: () => startFound(true), counts }) : null;
  els.found.hidden = !line;
  if (line) els.found.replaceChildren(...line);
}

watchFound((what) => {
  // Found models start unchecked, like those the records know; only once, so a re-check keeps the user's picks.
  if (what === 'done' && !state.foundApplied && mode() === 'select') {
    state.foundApplied = true;
    for (const model of state.models ?? []) if (matchOf(model)) state.selected.delete(model.uid);
  }
  if (what === 'progress' || !state.models || !els.found?.isConnected) return renderFound();
  renderHead();
  for (const uid of cards.keys()) updateCard(uid);
  renderToolbar();
  renderSlip();
  applyFilter();
});

/** "Same model" (record it as copied) or "Not the same" (never offer that copy for it again). */
async function verdictFor(model, verdict, match, button) {
  try {
    const result = await withPending(button, 'One moment…', () => setVerdict(model, verdict, match, destIs('lepoly') ? state.options.libraryId : null));
    if (result.migrated) model.migrated = result.migrated;
    if (verdict === 'copied') state.selected.delete(model.uid);
    updateCard(model.uid);
    renderHead();
    renderToolbar();
    renderSlip();
  } catch (error) {
    alertInline(error.message);
  }
}

function connectEvents() {
  if (document.querySelector('.no-session')) return;
  events?.close();
  events = new EventSource('/api/events');
  // The stream drops when the app stops or restarts. EventSource retries on its own, but a restarted app
  // has a new session secret, so check once whether this page's session still works and say so if not.
  events.addEventListener('error', async () => {
    if (events?.readyState === EventSource.OPEN) return;
    try {
      const response = await fetch('/api/session', { cache: 'no-store' });
      if (response.status === 401) showNoSession();
    } catch {
      // The app isn't answering yet; EventSource keeps retrying.
    }
  });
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
  events.addEventListener('download-window', (event) => {
    if (!state.session) return;
    state.session.downloadWindow = JSON.parse(event.data);
    renderWindowBanner();
  });
  events.addEventListener('destination-check', (event) => onCheckEvent(JSON.parse(event.data)));
  events.addEventListener('run', (event) => {
    const before = mode();
    state.run = JSON.parse(event.data);
    if (mode() !== before) for (const uid of cards.keys()) updateCard(uid);
    scheduleRender();
  });
}

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && state.view !== 'library' && !typing(event) && !document.querySelector('dialog[open]') && els.search?.isConnected) {
    event.preventDefault();
    els.search.focus();
  }
});

// ---- boot --------------------------------------------------------------------------------------

(async function boot() {
  if (location.pathname.startsWith('/help')) {
    renderAccounts();
    return mountHelpPage(app, location.pathname.split('/')[2] ?? null);
  }
  // The desktop app's setup page.
  if (location.pathname.startsWith('/welcome')) {
    renderAccounts();
    return mountWelcome(app);
  }
  // NO_SESSION: ui.js already says to open the terminal's link, and loadInto leaves that alone.
  await loadInto(app, {
    status: 'Starting Model Mover…',
    load: () => api('/api/session'),
    render: (session) => {
      state.session = session;
      start();
    },
    failed: (error) => `The app isn’t answering. Is the terminal window still running? (${error.message})`,
    slowAfter: 8000,
  });
})();

async function start() {
  resetCatalog();
  renderAccounts();
  renderWindowBanner();
  const s = state.session;
  // With both sides connected (from the environment, say), straight to the models; else the setup.
  if (s.pair) {
    // A reload on a setup step (#check) once both sides are connected: the catalog, at its own address.
    if (location.hash) history.replaceState({ view: 'catalog' }, '', `${location.pathname}${location.search}`);
    return enterCatalog();
  }
  // Accounts already here (saved, or from the environment): the last route used, without the steps.
  const last = !s.source && !s.destination ? lastRoute(s) : null;
  if (last) {
    const names = s.accounts.filter((a) => a.id === last.from || a.id === last.to).map(nameOf);
    app.replaceChildren(h('p', { class: 'boot-note wait-line', role: 'status' }, spinner(), `Connecting ${names.join(' and ')}…`));
    const result = await api('/api/accounts/route', { source: last.from, destination: last.to }).catch(() => null);
    if (result?.ok) {
      state.session = result.session;
      renderAccounts();
      return enterCatalog();
    }
    if (result?.session) state.session = result.session;
    renderAccounts();
  }
  // A reload on a setup step opens that step again (it checks what it needs); else the first one missing.
  renderOnboarding(screenFromHash(location.hash) ?? (s.source ? (s.destination ? 'check' : 'to') : 'from'), 'replace');
}
