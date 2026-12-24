// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The first run: where models come from, where they go, connecting each side with a guide, and a
// check before anything moves (limits, what travels, a practice run that uploads nothing). Picking,
// copying and verifying happen in the catalog (web/app.js), which carries on the same steps.

import { h, api, withPending, bytes, plural, svg, confirmDialog, ICON_CHECK } from '/ui.js';
import { dropdown } from '/menu.js';
import { helpButton, helpLink } from '/help.js';
import { slugify } from '/markdown.js';
import { loadInto, checkSkeleton, practiceSkeleton } from '/loading.js';
import { screenFromHash, reachableSteps, sideReady, backOf, connectedAs, changeNote, keptNote, placeholderFor } from '/setup-steps.js';

export { screenFromHash };

export const STEPS = [
  ['route', 'Route'],
  ['connect', 'Connect'],
  ['check', 'Check'],
  ['pick', 'Pick and copy'],
  ['verify', 'Verify'],
];

// The names docs/platforms.md gives each platform in its pair headings (for links into it).
const DOC_NAMES = { sketchfab: 'Sketchfab', lepoly: 'lepoly', local: 'Local folder', s3: 'S3 / R2 / B2' };
export const pairAnchor = (from, to) => (from === to ? null : slugify(`${DOC_NAMES[from]} → ${DOC_NAMES[to]}`));

/**
 * The five steps, with the current one marked (aria-current="step"). A step is a button to it when `go`
 * has a function for it: the done ones lead back, and one ahead leads on once it can be reached (Check,
 * when both sides are connected). Steps that can't be reached yet are plain text, never links.
 */
export function stepper(current, go) {
  const at = STEPS.findIndex(([id]) => id === current);
  return h(
    'ol',
    { class: 'stepper', 'aria-label': 'Steps' },
    STEPS.map(([id, label], i) => {
      const state = i < at ? 'done' : i === at ? 'current' : 'next';
      const inner = [h('span', { class: 'step-n', 'aria-hidden': 'true' }, state === 'done' ? svg(ICON_CHECK) : String(i + 1)), h('span', { class: 'step-label', text: label })];
      const said = { done: 'done', current: 'current step', next: 'not yet' }[state];
      const to = state !== 'current' ? go?.[id] : null;
      return h(
        'li',
        { class: `step is-${state}${to && state === 'next' ? ' is-reachable' : ''}`, 'aria-current': state === 'current' ? 'step' : null },
        to
          ? h('button', { type: 'button', class: 'step-btn', onclick: to, 'aria-label': state === 'done' ? `Step ${i + 1}, ${label}, done. Go back to it` : `Step ${i + 1}, ${label}, ready. Go to it`, title: state === 'done' ? `Back to ${label}` : `On to ${label}` }, inner)
          : [...inner, h('span', { class: 'visually-hidden', text: `, ${said}` })],
      );
    }),
  );
}

/** Where saved keys live and which accounts are saved, from the session (names only, never values). */
const keychainOf = (session) => session?.keychain ?? { available: false, saved: [] };
/** The account a platform uses now (connected, or its default), from the session's list. */
const activeAccount = (session, provider) => session?.accounts?.find((a) => a.provider === provider && a.active) ?? null;
const accountName = (a) => (a.label && a.label !== a.name ? `${a.name} (${a.label})` : a.name);
const listNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Asks, then forgets every saved key. Resolves with the new session, or null when the user said no. */
export async function forgetAllSaved(session) {
  const kc = keychainOf(session);
  let next = null;
  const ok = await confirmDialog({
    title: 'Forget every saved key?',
    body: h('p', { text: `This removes the keys for ${listNames(kc.saved.map(accountName))} from ${kc.where ? kc.where.replace(/^in /, '') : 'the keychain'}. Platforms connected now keep working until you stop the program; next time you paste their keys again, or tick Remember.` }),
    action: 'Forget all',
    pending: 'Forgetting…',
    work: async () => {
      const result = await api('/api/accounts/forget-all', {});
      if (!result.ok) throw new Error(result.error);
      next = result.session;
    },
  });
  return ok ? next : null;
}

// How the Route step groups platforms, and the short line each tile shows (the full text is in the summary).
export const GROUPS = [
  ['Marketplaces', ['sketchfab', 'thingiverse', 'myminifactory', 'cgtrader', 'fab']],
  ['3D platforms', ['lepoly', 'unity', 'cesium', 'aps', 'echo3d', 'scenario', 'polycam']],
  ['Storage', ['local', 's3', 'gdrive', 'dropbox', 'huggingface']],
  ['AI generators', ['meshy', 'tripo', 'rodin']],
];
const SHORT = {
  sketchfab: 'Your models, drafts and private ones',
  thingiverse: 'Your things, unpublished ones too',
  myminifactory: 'Objects you designed',
  cgtrader: 'New drafts on your account',
  fab: 'Your Epic Games Launcher exports',
  lepoly: 'The libraries of a space',
  unity: 'A Unity Cloud project',
  cesium: 'Assets on your ion account',
  aps: 'A bucket your APS app owns',
  echo3d: 'An echo3D collection',
  scenario: 'The 3D assets of a project',
  polycam: 'Captures of a workspace',
  local: 'A folder or .zip on this computer',
  s3: 'AWS S3, R2, B2 or MinIO',
  gdrive: 'A folder in My Drive',
  dropbox: 'A folder in your Dropbox',
  huggingface: 'A dataset or model repo',
  meshy: 'Models you generated',
  tripo: 'Tasks your API key ran',
  rodin: 'Recent Rodin generations',
};
// One click fills both sides.
const POPULAR = [
  ['sketchfab', 'lepoly'],
  ['thingiverse', 'local'],
  ['meshy', 'lepoly'],
  ['dropbox', 's3'],
  ['sketchfab', 'gdrive'],
];
const MONO = { sketchfab: 'SF', thingiverse: 'TV', myminifactory: 'MM', cgtrader: 'CG', fab: 'FB', lepoly: 'LP', unity: 'UN', cesium: 'CI', aps: 'AD', echo3d: 'E3', scenario: 'SC', polycam: 'PC', local: 'LF', s3: 'S3', gdrive: 'GD', dropbox: 'DB', huggingface: 'HF', meshy: 'ME', tripo: 'TR', rodin: 'HR' };
// Platforms with a logo file in web/logos/ (see its README for sources); the rest show initials.
const LOGOS = new Set(['aps', 'cesium', 'dropbox', 'fab', 'gdrive', 'huggingface', 'lepoly', 'meshy', 'myminifactory', 'polycam', 'rodin', 'scenario', 'sketchfab', 'thingiverse', 'tripo', 'unity']);
export const mark = (p) =>
  LOGOS.has(p.id)
    ? h('span', { class: 'route-mono has-logo', 'aria-hidden': 'true' }, h('img', { src: `/logos/${p.id}.svg`, alt: '', width: 20, height: 20, loading: 'lazy', decoding: 'async' }))
    : h('span', { class: 'route-mono', 'aria-hidden': 'true', text: initials(p) });
const initials = (p) => MONO[p.id] ?? p.name.slice(0, 2).toUpperCase();

let catalog = null; // { providers, pairs }
export async function providers() {
  catalog ??= await api('/api/providers');
  return catalog;
}

// The setup listening to browser Back and Forward (one at a time: a new setup replaces it).
let popHandler = null;

/**
 * Runs the onboarding in `root`.
 *   session   the server's session (which sides are connected, what is saved)
 *   start     'from' · 'to' · 'route' · 'connect' · 'source' · 'destination' · 'check'
 *   history   how its first screen enters the browser history: 'push' (a new entry, so Back returns
 *             to where it was opened from), or 'replace' (the first run, or opened by Back itself)
 *   onDone    called with the session once the check is passed
 *   onSession called whenever the session changes (to redraw the header)
 */
export async function startOnboarding(root, { session, start = 'from', history: how = 'push', onDone, onSession }) {
  const { providers: list } = await providers();
  const byId = Object.fromEntries(list.map((p) => [p.id, p]));
  const flow = {
    session,
    from: session.source?.provider ?? null,
    to: session.destination?.provider ?? null,
  };

  const setSession = (next) => {
    flow.session = next;
    onSession?.(next);
  };
  // A line for the next screen ("Saved in your Mac's Keychain"), shown once under the step bar.
  let flash = null;
  // What was typed on a connect screen and not sent yet, by side and platform: going Back and coming
  // again finds it there. In this page's memory only (never in the history, never stored), and dropped
  // once that side connects.
  const drafts = new Map();
  let leave = () => {}; // keeps the open connect screen's draft before another screen replaces it
  let at = null; // the step bar's step on screen
  let screen = null; // the screen on screen: route, source, destination, check

  /** Changing a side from the header asks for it again even when it's the same platform (another folder). */
  const redo = new Set(start === 'from' ? ['source'] : start === 'to' ? ['destination'] : []);
  const bothReady = () => sideReady(flow.session, 'source', flow.from, redo) && sideReady(flow.session, 'destination', flow.to, redo);

  // The step bar: the done steps lead back, Connect leads on once both platforms are picked, Check once
  // both sides are connected. Connect opens the source when both are connected (its page leads on to
  // the destination), else the side still to connect.
  const go = () => {
    const can = reachableSteps({ at, from: flow.from, to: flow.to, session: flow.session, redo });
    const all = { route: () => show('route'), connect: () => show('connect'), check: () => show('check') };
    return Object.fromEntries(Object.entries(all).filter(([id]) => can.has(id)));
  };

  // Each screen is an entry in the browser's history (#source, #destination…), so Back and Forward
  // walk the steps without reloading. The address keeps its path; the session's cookie is untouched.
  let nav = how;
  function record(to) {
    const entry = { setup: to };
    const url = `${location.pathname}${location.search}#${to}`;
    if (nav === 'replace') history.replaceState(entry, '', url);
    else if (nav === 'push' && history.state?.setup !== to) history.pushState(entry, '', url);
    nav = 'push';
  }
  if (popHandler) window.removeEventListener('popstate', popHandler);
  popHandler = (event) => {
    // Not on screen any more (the catalog took over): web/app.js answers Back from there.
    if (!root.querySelector(':scope > .onboard')) return;
    const to = event.state?.setup ?? screenFromHash(location.hash);
    if (to) {
      nav = 'replace';
      return show(to);
    }
    // The entry before the setup: the catalog, when there is one to go back to.
    if (bothReady()) return finish(false);
    nav = 'push';
    record(screen ?? 'route');
  };
  window.addEventListener('popstate', popHandler);

  /** Leaves the setup for the catalog (a new history entry, unless Forward brought us there). */
  function finish(push = true) {
    leave();
    window.removeEventListener('popstate', popHandler);
    popHandler = null;
    if (push) history.pushState({ view: 'catalog' }, '', `${location.pathname}${location.search}`);
    onDone(flow.session);
  }

  function frame(stepId, screenId, ...content) {
    at = stepId;
    screen = screenId;
    record(screenId);
    const note = flash ? h('p', { class: `flash${flash.bad ? ' is-bad' : ''}`, role: 'status', text: flash.text }) : null;
    flash = null;
    root.replaceChildren(h('div', { class: 'onboard' }, stepper(stepId, go()), note, ...content));
    root.querySelector('h1')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }

  /** The next side to connect (the one not connected, or connected to another platform), else the check. */
  function nextConnect() {
    if (!sideReady(flow.session, 'source', flow.from, redo)) return 'source';
    if (!sideReady(flow.session, 'destination', flow.to, redo)) return 'destination';
    return 'check';
  }

  function show(step) {
    leave();
    leave = () => {};
    if (step === 'connect') step = nextConnect() === 'check' ? 'source' : nextConnect();
    if (step === 'route' || step === 'from' || step === 'to') return pickRoute(step === 'to' ? 'to' : 'from');
    if (step === 'source') return connect('source');
    if (step === 'destination') return connect('destination');
    return check();
  }

  // ---- 1: the route (where from, where to) ----

  /** Whether `id` can receive models from the chosen source (Sketchfab into itself would only duplicate an account). */
  const canReceive = (id, from) => byId[id]?.capabilities.destination && !(id === 'sketchfab' && from === 'sketchfab');
  const isReady = (id) => Boolean(flow.session.saved?.includes(id));

  function pickRoute(focusSide) {
    const query = { from: '', to: '' };
    const cols = {};
    const counts = {};
    const lists = {};
    const summary = h('section', { class: 'route-summary', 'aria-live': 'polite' });

    const tile = (p, side) => {
      const chosen = flow[side] === p.id;
      return h(
        'button',
        {
          type: 'button',
          class: `route-tile${chosen ? ' is-chosen' : ''}`,
          'aria-pressed': String(chosen),
          'data-id': p.id,
          onclick: () => {
            flow[side] = p.id;
            if (side === 'from' && flow.to && !canReceive(flow.to, p.id)) flow.to = null;
            draw();
            if (side === 'from' && !flow.to) {
              // On a phone the To list is below all the sources: bring it into view.
              if (matchMedia('(max-width: 820px)').matches) cols.to.scrollIntoView({ behavior: 'smooth', block: 'start' });
              cols.to.querySelector('input')?.focus({ preventScroll: true });
            } else {
              // The redraw replaced the tile that had focus: give it to the new one.
              lists[side].querySelector(`[data-id="${CSS.escape(p.id)}"]`)?.focus({ preventScroll: true });
            }
          },
        },
        mark(p),
        h(
          'span',
          { class: 'route-tile-text' },
          h('span', { class: 'route-tile-name' }, h('b', { text: p.name }), isReady(p.id) ? h('em', { class: 'badge badge-ready', text: 'Ready', title: 'Its key is already set' }) : null),
          h('span', { class: 'route-tile-line', text: SHORT[p.id] ?? p.summary }),
        ),
      );
    };

    const column = (side) => {
      const search = h('input', {
        type: 'search',
        class: 'route-search',
        placeholder: 'Search platforms',
        'aria-label': side === 'from' ? 'Search where models come from' : 'Search where they go',
        oninput: (e) => {
          query[side] = e.target.value.trim().toLowerCase();
          drawList(side);
        },
      });
      counts[side] = h('span', { class: 'route-count' });
      lists[side] = h('div', { class: 'route-groups' });
      cols[side] = h('section', { class: 'route-col', 'aria-label': side === 'from' ? 'From' : 'To' }, h('h2', {}, side === 'from' ? 'From' : 'To', counts[side]), search, lists[side]);
      return cols[side];
    };

    function drawList(side) {
      const eligible = list.filter((p) => (side === 'from' ? p.capabilities.source : canReceive(p.id, flow.from)));
      const q = query[side];
      const match = (p) => !q || `${p.name} ${SHORT[p.id] ?? ''} ${p.summary}`.toLowerCase().includes(q);
      const known = new Set(GROUPS.flatMap(([, ids]) => ids));
      const groups = [...GROUPS, ['Other', list.filter((p) => !known.has(p.id)).map((p) => p.id)]]
        .map(([title, ids]) => [title, ids.map((id) => eligible.find((p) => p.id === id)).filter((p) => p && match(p))])
        .filter(([, ps]) => ps.length)
        .map(([title, ps]) => h('div', { class: 'route-group' }, h('h3', { text: title }), h('div', { class: 'route-tiles' }, ps.map((p) => tile(p, side)))));
      const left = list.filter((p) => !eligible.includes(p)).map((p) => p.name);
      counts[side].textContent = plural(eligible.length, 'platform');
      lists[side].replaceChildren(
        ...(groups.length ? groups : [h('p', { class: 'route-empty', text: `No platform matches “${q}”.` })]),
        left.length ? h('p', { class: 'hint route-left', text: `${side === 'from' ? 'Not a source' : 'Can’t receive these models'}: ${left.join(', ')}.` }) : null,
      );
    }

    function drawSummary() {
      const f = byId[flow.from];
      const t = flow.to && canReceive(flow.to, flow.from) ? byId[flow.to] : null;
      const next = h('button', { type: 'button', class: 'btn btn-primary', text: 'Continue', disabled: !(f && t), onclick: () => show(nextConnect()) });
      if (!(f && t)) {
        summary.replaceChildren(h('p', { class: 'route-summary-wait' }, f ? ['Copy from ', h('b', { text: f.name }), ' to… pick where the copies go.'] : 'Pick where your models are and where the copies go, or one of the popular routes.'), next);
        return;
      }
      const toPaste = [f, t].filter((p) => p.credentials?.some((c) => c.secret) && !isReady(p.id)).map((p) => p.name);
      // Going back and picking another platform drops what depended on the old one: say so first.
      const was = { from: flow.session.source?.provider, to: flow.session.destination?.provider };
      const changes = [
        was.from && was.from !== f.id ? `The source changes from ${byId[was.from]?.name ?? was.from} to ${f.name}: the models you picked are cleared, and you’ll connect ${f.name} next.` : null,
        was.to && was.to !== t.id ? `Copies will go to ${t.name} instead of ${byId[was.to]?.name ?? was.to}: the copy settings for ${byId[was.to]?.name ?? was.to} are cleared.` : null,
      ].filter(Boolean);
      next.textContent = changes.length ? 'Change the route' : 'Continue';
      summary.replaceChildren(
        h('div', { class: 'route-summary-pair' }, h('b', { text: `${f.name} → ${t.name}` }), h('span', { class: 'hint', text: toPaste.length ? `You’ll add the ${toPaste.join(' and ')} key${toPaste.length > 1 ? 's' : ''} next.` : 'Keys are set for both: nothing to paste.' })),
        h('div', {}, h('span', { class: 'route-k', text: 'What’s copied' }), h('span', { text: f.asSource })),
        h('div', {}, h('span', { class: 'route-k', text: 'What arrives' }), h('span', { text: t.asDestination })),
        // replaceChildren() writes a null as the text "null": leave it out instead.
        ...(changes.length ? [h('div', { class: 'route-change', role: 'note' }, changes.map((text) => h('p', { text })))] : []),
        next,
      );
    }

    function draw() {
      for (const side of ['from', 'to']) drawList(side);
      drawSummary();
      // Connect (and Check) in the step bar follow the platforms picked.
      root.querySelector('.onboard > .stepper')?.replaceWith(stepper(at, go()));
    }

    const popular = POPULAR.filter(([a, b]) => byId[a]?.capabilities.source && canReceive(b, a)).map(([a, b]) =>
      h(
        'button',
        {
          type: 'button',
          class: 'chip route-chip',
          onclick: () => {
            Object.assign(flow, { from: a, to: b });
            draw();
          },
        },
        isReady(a) && isReady(b) ? h('span', { class: 'dot-ready', title: 'Both keys are set' }) : null,
        `${byId[a].name} → ${byId[b].name}`,
      ),
    );

    frame(
      'route',
      'route',
      h('div', { class: 'onboard-head' }, h('h1', { tabindex: '-1', text: 'Where are your models going?' }), h('p', { class: 'lede', text: 'Pick where they are now and where the copies go. Nothing on the source is deleted, and nothing is changed unless you turn on a Beta option for it: this app copies, it never moves anything away.' })),
      h('div', { class: 'route-popular' }, h('span', { class: 'route-k', text: 'Popular' }), popular),
      h('div', { class: 'route-cols' }, column('from'), h('span', { class: 'route-arrow', 'aria-hidden': 'true', text: '→' }), column('to')),
      summary,
      h('p', { class: 'hint' }, 'Not sure what travels? ', helpLink('what-moves', 'See what moves between each pair'), '. New here? ', helpLink('getting-started', 'How it works, in five steps'), '.'),
      savedLine(),
    );
    draw();
    if (focusSide === 'to' && flow.from) cols.to.querySelector('input')?.focus({ preventScroll: true });
  }

  /** "Keys for X are saved in your Mac's Keychain · Forget all", when any are. */
  function savedLine() {
    const kc = keychainOf(flow.session);
    if (!kc.available || !kc.saved.length) return null;
    const line = h(
      'p',
      { class: 'hint saved-line' },
      `Keys saved on this computer (${kc.where}): ${listNames(kc.saved.map(accountName))}. `,
      h('button', {
        class: 'btn btn-text',
        type: 'button',
        text: 'Forget all saved keys',
        onclick: async () => {
          const next = await forgetAllSaved(flow.session);
          if (!next) return;
          setSession(next);
          flash = { text: 'Every saved key was removed from this computer.' };
          pickRoute('from');
        },
      }),
      ' · ',
      helpLink('keys', 'How saving works', 'remember-on-this-computer'),
    );
    return line;
  }

  // ---- 3: connect a side ----

  /**
   * The two sides of the route, side by side above each connect screen: where each stands (connected
   * as whom, or not yet), and a button to either, so you can go back to the first one and come again.
   */
  function sideNav(current) {
    const item = (side) => {
      const id = side === 'source' ? flow.from : flow.to;
      const p = byId[id];
      if (!p) return null;
      const ready = sideReady(flow.session, side, id, redo);
      const who = ready ? connectedAs(flow.session[side]) : null;
      const typed = Object.values(drafts.get(`${side}:${id}`)?.values ?? {}).some(Boolean);
      const status = ready ? (who ? `Connected as ${who}` : 'Connected') : typed ? 'Draft kept, not connected' : 'Not connected yet';
      const isHere = side === current;
      return h(
        'li',
        {},
        h(
          'button',
          {
            type: 'button',
            class: `side-tab${isHere ? ' is-current' : ''}${ready ? ' is-ready' : ''}`,
            'aria-current': isHere ? 'true' : null,
            'aria-label': `${side === 'source' ? 'From' : 'To'}: ${p.name}, ${status}${isHere ? ', on screen' : ''}`,
            onclick: () => (isHere ? null : show(side)),
          },
          mark(p),
          h(
            'span',
            { class: 'side-tab-text' },
            h('span', { class: 'side-tab-k', text: side === 'source' ? 'From' : 'To' }),
            h('b', { text: p.name }),
            h('span', { class: 'side-tab-state' }, ready ? svg(ICON_CHECK) : null, h('span', { text: status })),
          ),
        ),
      );
    };
    return h('nav', { class: 'side-nav', 'aria-label': 'The two sides to connect' }, h('ol', {}, item('source'), h('li', { class: 'side-arrow', 'aria-hidden': 'true', text: '→' }), item('destination')));
  }

  /** The Back button of a screen, at the foot of it. */
  function backButton(screenId) {
    const back = backOf(screenId, { from: byId[flow.from]?.name, to: byId[flow.to]?.name });
    if (!back) return null;
    return h('div', { class: 'wizard-nav' }, h('button', { class: 'btn btn-back', type: 'button', onclick: () => show(back.screen) }, h('span', { 'aria-hidden': 'true', text: '← ' }), back.label));
  }

  /** Where Continue leads from a side that's connected, and what it says. */
  function onwards(side) {
    const after = new Set(redo);
    after.delete(side);
    const next = side === 'source' && !sideReady(flow.session, 'destination', flow.to, after) ? 'destination' : 'check';
    return { next, label: next === 'destination' ? `Continue to ${byId[flow.to]?.name ?? 'the destination'}` : 'Continue to the check' };
  }

  function connect(side) {
    const id = side === 'source' ? flow.from : flow.to;
    const p = byId[id];
    if (!p) return show(side === 'source' ? 'from' : 'to');
    const here = flow.session[side]?.provider === id ? flow.session[side] : null; // this side, connected to it now
    const draftKey = `${side}:${id}`;
    const draft = drafts.get(draftKey) ?? null;
    // view: connected, with Continue · change: a new key for the same account · another: another
    // account's key · form: not connected yet.
    let mode = here ? (draft?.mode && draft.mode !== 'form' ? draft.mode : 'view') : 'form';
    const hasSecret = p.credentials.some((c) => c.secret);
    const kc = keychainOf(flow.session);
    const folderOnly = !hasSecret;

    // Keep what was typed when leaving this screen, for when it comes back.
    let fields = {};
    let initial = {}; // what the form showed when drawn (a folder already set, say): not a draft
    let variant = null;
    let rememberBox = null;
    leave = () => {
      const values = Object.fromEntries(p.credentials.map((c) => [c.name, fields[c.name]?.value ?? '']));
      const options = Object.fromEntries((p.options ?? []).filter((o) => fields[`option:${o.name}`]).map((o) => [o.name, fields[`option:${o.name}`].checked]));
      const typed = Object.entries(values).some(([name, v]) => v.trim() && v !== (initial[name] ?? ''));
      if (typed || mode === 'change' || mode === 'another') drafts.set(draftKey, { mode, values, options, variant: variant?.id ?? null, remember: Boolean(rememberBox?.checked) });
      else drafts.delete(draftKey);
    };

    const side_ = h('div', { class: 'connect-side' });
    let guideEl = null;
    const titleEl = h('h1', { tabindex: '-1' });
    const ledeEl = h('p', { class: 'lede' });

    function drawHead() {
      if (guideEl) guideEl.hidden = mode === 'view';
      titleEl.textContent = mode === 'view' ? `${p.name} is connected` : mode === 'change' ? (folderOnly ? `Choose another folder` : `Change the ${p.name} key`) : mode === 'another' ? `Use another ${p.name} account` : `Connect ${p.name}`;
      const sideWord = side === 'source' ? 'where models come from' : 'where they go';
      ledeEl.textContent = `${p.name} is ${sideWord}. ${side === 'source' ? p.asSource : p.asDestination}.`;
    }

    function drawSide(focus = false) {
      drawHead();
      side_.replaceChildren(mode === 'view' ? connectedView() : formView(), backButton(side));
      if (!focus) return;
      if (mode === 'view') side_.querySelector('.btn-primary')?.focus({ preventScroll: true });
      else (side_.querySelector('.connect-form .dd') ?? side_.querySelector('.connect-form input'))?.focus({ preventScroll: true });
    }

    /** Connected: who as, Continue, and Change key / Use another account. Never a blank form. */
    function connectedView() {
      fields = {};
      const who = connectedAs(here);
      const account = activeAccount(flow.session, id);
      const others = (flow.session.accounts ?? []).filter((a) => a.provider === id && !a.active);
      const { next, label } = onwards(side);
      const proceed = h('button', {
        class: 'btn btn-primary btn-wide',
        type: 'button',
        text: label,
        onclick: () => {
          redo.delete(side);
          drafts.delete(draftKey);
          show(flow.to ? next : 'to');
        },
      });
      const change = h('button', { class: 'btn', type: 'button', text: folderOnly ? 'Choose another folder' : 'Change key', onclick: () => { mode = 'change'; drawSide(true); } });
      const another = hasSecret ? h('button', { class: 'btn', type: 'button', text: others.length ? `Use another account (${others.length} saved)` : 'Use another account', onclick: () => { mode = 'another'; drawSide(true); } }) : null;
      return h(
        'section',
        { class: 'connected-card', 'aria-label': `${p.name}, connected` },
        h('p', { class: 'connected-head' }, svg(ICON_CHECK), h('span', {}, 'Connected', who ? [' as ', h('b', { text: who })] : null)),
        h('p', { class: 'hint' }, folderOnly ? 'The app reads and writes only inside this folder.' : account?.saved ? `The key is held by the program and saved ${kc.where ?? 'on this computer'}. This page never sees it.` : 'The key is held by the program, never by this page.'),
        proceed,
        h('div', { class: 'connected-actions' }, change, another),
      );
    }

    /** The form: to connect, to change the key, or to use another account. */
    function formView() {
      fields = {};
      initial = {};
      const changing = mode === 'change' || mode === 'another';
      const fresh = mode === 'another'; // another account: nothing of this one's is kept
      const held = fresh ? new Set() : new Set(flow.session.held?.[id] ?? []);
      const values = draft && draft.mode === mode ? draft.values : {};
      const errors = {};
      const general = h('p', { class: 'error-text', role: 'alert' });
      const keptEl = h('p', { class: 'kept-note', role: 'status' });
      const generalHelp = h('p', { class: 'hint', hidden: true }, 'Not sure what’s wrong? ', helpLink(p.guide.help, `Connecting ${p.name}`, 'if-it-doesnt-connect'));

      const variantNote = h('p', { class: 'hint' });
      let variantPicker = null;
      if (p.variants) {
        const pickVariant = (vid) => {
          variant = p.variants.find((v) => v.id === vid) ?? p.variants[0];
          if (!held.has('endpoint')) fields.endpoint.placeholder = variant.endpoint || 'Empty for AWS';
          if (!held.has('region')) fields.region.placeholder = variant.region || 'us-east-1';
          if (variant.id === 'r2' && !fields.region.value && !held.has('region')) fields.region.value = 'auto';
          if (variant.id === 'aws' && fields.endpoint.value.includes('r2.cloudflarestorage')) fields.endpoint.value = '';
          variantNote.replaceChildren(...[variant.note, ' ', variant.link ? h('a', { href: variant.link.href, target: '_blank', rel: 'noreferrer', text: variant.link.label }) : null].filter(Boolean));
        };
        const start = draft?.variant ?? 'aws';
        variantPicker = h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label', id: 'variant-label', text: 'Storage service' }),
          dropdown({ label: 'Storage service', value: start, options: p.variants.map((v) => ({ value: v.id, label: v.label })), onChange: pickVariant }),
          variantNote,
        );
        queueMicrotask(() => pickVariant(start));
      }

      const fieldEls = p.credentials.map((c) => {
        const inputId = `cred-${c.name}`;
        // A held value (pasted earlier, from the environment or saved) can be left empty. A folder is shown
        // as it is, since the page already knows it.
        const folder = here && !fresh && c.name === 'path' && (id === 'local' || id === 'fab') ? here.scope : null;
        const keep = held.has(c.name) && !folder;
        const input = h('input', {
          class: 'input',
          id: inputId,
          name: c.name,
          type: c.secret ? 'password' : 'text',
          autocomplete: 'off',
          spellcheck: 'false',
          autocapitalize: 'off',
          placeholder: placeholderFor(c, keep),
          value: values[c.name] ?? folder ?? '',
          'aria-describedby': `${inputId}-error`,
          onblur: () => validate(c, false),
          oninput: () => {
            if (input.getAttribute('aria-invalid')) validate(c, false);
          },
        });
        fields[c.name] = input;
        initial[c.name] = folder ?? '';
        errors[c.name] = h('p', { class: 'error-text', id: `${inputId}-error`, role: 'alert' });
        return h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-top' }, h('label', { for: inputId, text: c.label }), c.help ? helpButton(c.help, c.label) : null),
          input,
          errors[c.name],
        );
      });

      const optionEls = [];
      if (id === 'sketchfab' && side === 'destination') {
        for (const o of p.options) {
          const box = h('input', { type: 'checkbox', name: o.name, checked: Boolean(draft?.options?.[o.name] ?? here?.options?.[o.name]) });
          fields[`option:${o.name}`] = box;
          optionEls.push(h('label', { class: 'option' }, box, h('span', { class: 't', text: o.label }), h('span', { class: 'd', text: o.name === 'publish' ? 'Off: models arrive as drafts, for you to publish.' : 'Needs a Sketchfab Pro plan or higher.' })));
        }
      }

      function validate(c, required) {
        const value = fields[c.name].value.trim();
        let problem = '';
        if (!value && c.required && required && !held.has(c.name)) problem = `Fill in the ${c.label.toLowerCase().replace(/ \(.*\)$/, '')}.`;
        else if (value && c.pattern && !new RegExp(c.pattern).test(value)) problem = c.problem ?? 'This doesn’t look right.';
        errors[c.name].textContent = problem;
        if (problem) fields[c.name].setAttribute('aria-invalid', 'true');
        else fields[c.name].removeAttribute('aria-invalid');
        return !problem;
      }

      // Remember on this computer: offered when the OS keychain can be used and there is a key to keep.
      rememberBox = h('input', { type: 'checkbox', name: 'remember', 'aria-describedby': 'remember-where', checked: Boolean(draft?.remember) });
      const rememberEl = h('div', { class: 'remember' });
      const rememberStatus = h('p', { class: 'hint', role: 'status' });
      function drawRemember() {
        if (!kc.available || !hasSecret) return rememberEl.replaceChildren();
        const account = activeAccount(flow.session, id);
        if (account?.saved && !fresh) {
          const forget = h('button', {
            class: 'btn btn-text',
            type: 'button',
            text: 'Forget',
            'aria-label': `Forget the ${accountName(account)} key saved on this computer`,
            onclick: async () => {
              try {
                const result = await withPending(forget, 'Forgetting…', () => api('/api/accounts/forget', { account: account.id }));
                if (!result.ok) throw new Error(result.error);
                setSession(result.session);
                Object.assign(kc, keychainOf(result.session));
                drawRemember();
                rememberEl.querySelector('input')?.focus();
                rememberStatus.textContent = `Forgot the ${p.name} key on this computer.`;
              } catch (error) {
                rememberStatus.textContent = error.message;
              }
            },
          });
          return rememberEl.replaceChildren(
            h('p', { class: 'remember-saved' }, svg(ICON_CHECK), h('span', { text: account.label && account.label !== p.name ? `Saved on this computer as ${account.label}` : 'Saved on this computer' }), ' · ', forget),
            h('p', { class: 'hint', text: `In ${kc.where.replace(/^in /, '')}. A new key for this account replaces it.` }),
            // A key of another account, pasted here, is a new account: it is saved only if asked.
            h('label', { class: 'option' }, rememberBox, h('span', { class: 't', text: 'Also remember another account’s key pasted here' }), h('span', { class: 'd', id: 'remember-where', text: `Saved ${kc.where}, never in a file, once the connection works.` })),
          );
        }
        rememberEl.replaceChildren(
          h('label', { class: 'option' }, rememberBox, h('span', { class: 't', text: 'Remember on this computer' }), h('span', { class: 'd', id: 'remember-where' }, `Saved ${kc.where}, never in a file, once the connection works. `, helpLink('keys', 'How it works', 'remember-on-this-computer'))),
        );
      }
      drawRemember();

      // Other accounts of this platform the program holds: one click, nothing to paste.
      const others = fresh ? (flow.session.accounts ?? []).filter((a) => a.provider === id && !a.active) : [];
      const useStatus = h('p', { class: 'error-text', role: 'alert' });
      const otherEls = others.length
        ? h(
            'div',
            { class: 'other-accounts' },
            h('p', { class: 'field-label', text: 'Saved accounts' }),
            others.map((a) => {
              const use = h('button', {
                class: 'btn',
                type: 'button',
                text: `Use ${accountName(a)}`,
                onclick: async () => {
                  useStatus.textContent = '';
                  try {
                    const result = await withPending(use, 'Checking…', () => api('/api/accounts/use', { account: a.id, side }));
                    if (!result.ok) {
                      useStatus.textContent = `${Object.values(result.errors ?? {})[0] ?? result.error ?? 'That account didn’t connect.'} ${keptNote(p.name, here, { folder: folderOnly })}`;
                      return;
                    }
                    done(result);
                  } catch (error) {
                    useStatus.textContent = `${error.message} ${keptNote(p.name, here, { folder: folderOnly })}`;
                  }
                },
              });
              return use;
            }),
            useStatus,
            h('p', { class: 'hint', text: 'Or paste the other account’s key:' }),
          )
        : null;

      /** A connect that worked: on to the next side, or (after a change) back to this side's summary. */
      function done(result) {
        leave = () => {};
        drafts.delete(draftKey);
        if (result.remembered?.ok) flash = { text: `Connected. The ${p.name} key is saved ${kc.where}.` };
        else if (result.remembered) flash = { text: `Connected, but the ${p.name} key wasn’t saved: ${result.remembered.error}`, bad: true };
        const before = here;
        setSession(result.session);
        redo.delete(side);
        if (before) {
          // A change: say what it did, on the same screen, with Continue. The header shows the new account.
          flash = { text: [changeNote({ name: p.name, side, before, after: result.session[side] }), flash?.text].filter(Boolean).join(' '), bad: flash?.bad };
          mode = 'view';
          return connect(side);
        }
        show(flow.to ? nextConnect() : 'to');
      }

      const allHeld = p.credentials.filter((c) => c.required).every((c) => held.has(c.name));
      const submit = h('button', { class: 'btn btn-primary btn-wide', type: 'submit', text: mode === 'change' ? (folderOnly ? 'Use this folder' : 'Test and use this key') : mode === 'another' ? 'Test and use this account' : allHeld && hasSecret ? `Connect ${p.name} with the saved key` : `Connect ${p.name}` });
      const cancel = changing
        ? h('button', {
            class: 'btn',
            type: 'button',
            text: 'Cancel',
            onclick: () => {
              drafts.delete(draftKey);
              mode = 'view';
              drawSide(true);
            },
          })
        : null;
      const form = h(
        'form',
        {
          class: 'connect-form',
          novalidate: true,
          onsubmit: async (event) => {
            event.preventDefault();
            general.textContent = '';
            keptEl.textContent = '';
            generalHelp.hidden = true;
            const ok = p.credentials.map((c) => validate(c, true)).every(Boolean);
            if (!ok) return p.credentials.map((c) => fields[c.name]).find((input) => input.getAttribute('aria-invalid'))?.focus();
            const credentials = {};
            for (const c of p.credentials) if (fields[c.name].value.trim()) credentials[c.name] = fields[c.name].value.trim();
            const options = {};
            for (const o of p.options ?? []) if (fields[`option:${o.name}`]) options[o.name] = fields[`option:${o.name}`].checked;
            try {
              const remember = rememberBox.isConnected && rememberBox.checked;
              const result = await withPending(submit, 'Checking…', () => api('/api/connections', { side, provider: id, credentials, options, ...(remember ? { remember: true } : {}) }));
              if (!result.ok) {
                let first = null;
                for (const [name, text] of Object.entries(result.errors ?? {})) {
                  if (errors[name]) {
                    errors[name].textContent = text;
                    fields[name].setAttribute('aria-invalid', 'true');
                    first ??= fields[name];
                  } else general.textContent = text;
                }
                // The server keeps the side as it was when a new key fails: say so.
                if (here) keptEl.textContent = keptNote(p.name, here, { folder: folderOnly });
                generalHelp.hidden = false;
                (first ?? submit).focus();
                return;
              }
              // Secrets don't stay in the page once the program holds them.
              for (const c of p.credentials) if (c.secret) fields[c.name].value = '';
              done(result);
            } catch (error) {
              general.textContent = error.message;
              if (here) keptEl.textContent = keptNote(p.name, here, { folder: folderOnly });
              generalHelp.hidden = false;
            }
          },
        },
        changing && here
          ? h('p', { class: 'change-head' }, svg(ICON_CHECK), h('span', {}, 'Connected', connectedAs(here) ? [' as ', h('b', { text: connectedAs(here) })] : null, mode === 'another' ? '. That stays until the other account connects.' : `. That stays until the new ${folderOnly ? 'folder' : 'key'} works.`))
          : null,
        otherEls,
        variantPicker,
        fieldEls,
        optionEls.length ? h('div', { class: 'options' }, optionEls) : null,
        rememberEl,
        rememberStatus,
        general,
        keptEl,
        generalHelp,
        cancel ? h('div', { class: 'form-actions' }, submit, cancel) : submit,
        h('p', {
          class: 'privacy',
          text: !hasSecret
            ? 'Nothing to sign in to: the app reads and writes only inside this folder.'
            : kc.available
              ? 'Checked with the service, then held in the program’s memory. Never written to a file, never sent back to this page. Forgotten when you stop the program, unless you tick Remember.'
              : 'Checked with the service, then held in the program’s memory on this computer only. Never written to a file, never sent back to this page, forgotten when you stop the program.',
        }),
      );
      return form;
    }

    const steps = h(
      'ol',
      { class: 'guide' },
      p.guide.steps.map((s) => h('li', {}, s.text, s.link ? [' ', h('a', { href: s.link.href, target: '_blank', rel: 'noreferrer', text: s.link.label })] : null)),
    );
    // How to get a key: for the form; once connected it only pushes Continue down (it's back with Change key).
    guideEl = h('div', { class: 'connect-guide' }, steps, h('p', { class: 'scope' }, h('b', { text: 'What it needs. ' }), p.guide.scope));
    drawHead();
    drawSide(false);
    frame(
      'connect',
      side,
      sideNav(side),
      h(
        'div',
        { class: 'connect' },
        h(
          'div',
          {},
          h('p', { class: 'label-caps', text: side === 'source' ? `Step 2 of ${STEPS.length} · the source` : `Step 2 of ${STEPS.length} · the destination` }),
          titleEl,
          ledeEl,
          guideEl,
          h('p', { class: 'hint' }, helpLink(p.guide.help, `More about connecting ${p.name}`), ' · ', h('button', { class: 'btn btn-text', type: 'button', text: side === 'source' ? 'Pick another source' : 'Pick another destination', onclick: () => show(side === 'source' ? 'from' : 'to') })),
        ),
        side_,
      ),
    );
    // The connected summary has its h1 focused (frame); a form puts the cursor in its first field.
    if (mode !== 'view') (side_.querySelector('.connect-form .dd') ?? side_.querySelector('.connect-form input'))?.focus({ preventScroll: true });
  }

  // ---- 4: check ----

  function check() {
    const s = flow.session;
    // Both sides connected to the route picked, or the side still missing first (Forward, say, after the route changed).
    if (!bothReady()) return show(nextConnect());
    const from = byId[s.source.provider];
    const to = byId[s.destination.provider];
    const body = h('div', { class: 'check-body' });
    const next = h('button', { class: 'btn btn-primary btn-wide', type: 'button', text: 'Choose models', onclick: () => finish() });
    const practice = h('button', { class: 'btn', type: 'button', text: 'Try a practice run', disabled: true });
    const practiceOut = h('div', { class: 'practice', 'aria-live': 'polite' });
    frame(
      'check',
      'check',
      h(
        'div',
        { class: 'onboard-head' },
        h('h1', { tabindex: '-1', text: 'Before anything moves' }),
        h('p', { class: 'lede' }, `${from.name} → ${to.name}. A copy, not a move: nothing on ${from.name} is deleted, changed or unpublished${from.id === 'sketchfab' ? ', unless you turn on “Make them downloadable just for this copy”' : ''}. `, helpLink('limits-and-plans', 'About limits')),
      ),
      h('div', { class: 'check' }, body, h('aside', { class: 'check-side' }, practice, h('p', { class: 'hint', text: 'Lists what would be copied, skipped or refused, for every model. Nothing is downloaded or uploaded.' }), next)),
      practiceOut,
      backButton('check'),
    );

    const dryRun = () => api('/api/transfer/dry-run', {});
    loadInto(body, {
      status: `Reading what’s on ${from.name} and checking the limits on both sides…`,
      placeholder: checkSkeleton,
      load: dryRun,
      render: (report) => {
        body.replaceChildren(...checkReport(report, from, to).filter(Boolean));
        practice.disabled = false;
      },
      failed: (error) => `Couldn’t read ${from.name}: ${error.message}`,
      extra: () => h('p', { class: 'hint' }, helpLink('troubleshooting', 'Troubleshooting')),
    });
    practice.onclick = () =>
      withPending(practice, 'Running…', () =>
        loadInto(practiceOut, {
          status: 'Working out what would be copied…',
          placeholder: practiceSkeleton,
          load: dryRun,
          render: (report) => {
            practiceOut.replaceChildren(...practiceRun(report, from, to).filter(Boolean));
            practiceOut.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
          },
        }),
      );
  }

  function checkReport(report, from, to) {
    const t = report.totals;
    const limits = report.limits ?? {};
    const out = [];
    out.push(
      h(
        'div',
        { class: 'tally-row' },
        stat(t.models, 'found', `on ${from.name}`),
        stat(t.transfer, 'to copy', t.bytes > 0 ? bytes(t.bytes) : t.transfer ? 'size known once read' : 'nothing'),
        stat(t.skip, 'already there', `in ${to.name}`),
        stat(t.fail, 'can’t go', t.fail ? 'see the practice run' : 'none'),
      ),
    );
    const dest = limits.destination;
    const plan = dest?.plan;
    const planBits = plan
      ? [plan.storageBytes && `${bytes(plan.storageBytes)} storage`, plan.maxUploadBytes && `${bytes(plan.maxUploadBytes)} per file`, plan.modelsPerDay && `${plan.modelsPerDay} models a day`].filter(Boolean)
      : [];
    const limitRows = [
      [from.name, limits.source?.planName ? `${limits.source.planName} plan` : 'Reading only', 'Nothing is changed there.'],
      [
        to.name,
        plan?.name ? `${plan.name} plan` : dest?.maxFileBytes ? `Up to ${bytes(dest.maxFileBytes)} per file` : 'No plan limits',
        planBits.length ? planBits.join(' · ') : to.id === 's3' ? 'Objects up to 5 TiB.' : to.id === 'local' ? 'Only the disk’s free space.' : dest?.maxFileBytes ? `Files over ${bytes(dest.maxFileBytes)} are left out.` : 'The plan is checked as models go up.',
      ],
    ];
    out.push(
      h('section', {}, h('h2', { text: 'Limits' }), h('div', { class: 'md-table' }, h('table', {}, h('tbody', {}, limitRows.map(([who, what, more]) => h('tr', {}, h('th', { scope: 'row', text: who }), h('td', { text: what }), h('td', { text: more })))))),
        plan?.overPlan ? h('p', { class: 'error-text', text: `This ${to.name} space is over its plan and takes no new models until it has room.` }) : null),
    );
    const fields = Object.entries(report.fields ?? {});
    const HOW = { kept: 'kept', changed: 'adjusted', moved: 'moved', sidecar: 'in model.json', dropped: 'stays behind' };
    out.push(
      h(
        'section',
        {},
        h('h2', { text: 'What moves' }),
        h(
          'div',
          { class: 'md-table' },
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, h('th', { text: 'Field' }), h('th', { text: `Becomes, on ${to.name}` }), h('th', { text: 'How' }))),
            h(
              'tbody',
              {},
              fields.map(([field, f]) => {
                const how = Object.keys(HOW).filter((k) => f[k] > 0).map((k) => HOW[k]);
                return h('tr', {}, h('td', { text: field }), h('td', { text: f.to.join(', ') || '—' }), h('td', { text: how.join(', ') || 'none of these models has one' }));
              }),
            ),
          ),
        ),
        report.dropped?.length ? h('p', { class: 'hint', text: `Stays on ${from.name}: ${report.dropped.join(', ')}. ${to.name} has no place for ${report.dropped.length === 1 ? 'it' : 'them'}.` }) : null,
        h('p', { class: 'hint' }, helpLink('what-moves', `Everything about ${from.name} → ${to.name}`, pairAnchor(from.id, to.id))),
      ),
    );
    return out;
  }

  function stat(n, label, detail) {
    return h('div', { class: 'stat' }, h('b', { class: 'num', text: n.toLocaleString() }), h('span', { text: label }), h('small', { text: detail }));
  }

  function practiceRun(report, from, to) {
    const WORD = { transfer: 'Would copy', skip: 'Already there', fail: 'Can’t go' };
    const rows = [...report.models].sort((a, b) => ['fail', 'transfer', 'skip'].indexOf(a.action) - ['fail', 'transfer', 'skip'].indexOf(b.action));
    return [
      h('h2', { text: 'Practice run' }),
      h('p', { class: 'hint', text: `${plural(report.totals.transfer, 'model')} would be copied to ${to.name}, ${report.totals.skip} skipped, ${report.totals.fail} refused. Nothing was downloaded or uploaded.` }),
      h(
        'div',
        { class: 'md-table' },
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', { text: 'Model' }), h('th', { text: 'Size' }), h('th', { text: 'Result' }), h('th', { text: 'Why' }))),
          h(
            'tbody',
            {},
            rows.slice(0, 500).map((r) =>
              h(
                'tr',
                { class: `is-${r.action}` },
                h('td', { text: r.name }),
                h('td', { class: 'num', text: r.sizeBytes ? bytes(r.sizeBytes) : '—' }),
                h('td', { text: WORD[r.action] }),
                h('td', { text: [r.reason, ...(r.warnings ?? []).map((w) => w.text)].filter(Boolean).join(' ') || '' }),
              ),
            ),
          ),
        ),
      ),
      rows.length > 500 ? h('p', { class: 'hint', text: `And ${rows.length - 500} more.` }) : null,
    ];
  }

  show(start);
}
