// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Accounts in the header: a switcher for each side (From and To), the swap between them, and the
// Accounts panel, where accounts are added, renamed, given a new key, remembered or forgotten.
//
// The page never holds a key. It sees each account's name, who it is on the platform, whether its key
// works, and where the key is kept (GET /api/session → accounts); everything else goes through
// /api/accounts/*. Recent routes are kept in this browser as pairs of account ids, nothing more.
//
// The switcher follows the WAI-ARIA combobox pattern: the search box is the combobox, the accounts
// a listbox. ↓/↑ move, typing filters, Enter picks, Escape closes and returns focus to the switcher.
// Below 640 px the list is a sheet from the bottom of the screen.

import { h, svg, api, withPending, confirmDialog, slidePanel, plural, ICON_CHECK, ICON_SEARCH } from '/ui.js';
import { GROUPS, mark, providers, forgetAllSaved } from '/onboarding.js';
import { helpLink } from '/help.js';
import { phoneRemoteCard } from '/remote.js';

const CHEVRON = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_SWAP = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 5.5h10m0 0L10 3m2.5 2.5L10 8M13.5 10.5h-10m0 0L6 8m-2.5 2.5L6 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_GEAR = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.9 1.8h2.2l.4 1.8 1.2.7 1.8-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.8-.6-1.2.7-.4 1.8H6.9l-.4-1.8-1.2-.7-1.8.6-1.1-1.9 1.4-1.2V7.3L2.4 6.1l1.1-1.9 1.8.6 1.2-.7.4-1.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.3"/></svg>';
const ICON_PLUS = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

const SIDE_WORDS = { source: { short: 'From', verb: 'come from', other: 'destination' }, destination: { short: 'To', verb: 'go', other: 'source' } };

// ---- small helpers ---------------------------------------------------------------------------------

export const nameOf = (a) => a?.label ?? a?.name ?? '';
const initials = (text) =>
  String(text)
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?';
const sideOf = (session, side) => session?.accounts?.find((a) => a.connected.includes(side)) ?? null;
// Where an environment account's keys come from, said once: "From environment (S3_ACCESS_KEY_ID, …)".
const fromEnv = (a) => `From environment${a.envVars?.length ? ` (${a.envVars.join(', ')})` : ''}`;
const sub = (a) => [a.origin === 'env' ? fromEnv(a) : a.who !== nameOf(a) ? a.who : null, Number.isFinite(a.models) ? plural(a.models, 'model') : null].filter(Boolean).join(' · ');
/** An environment variable's name as code, which can wrap after its underscores (CGTRADER_ACCESS_TOKEN). */
const varName = (name) => h('code', { class: 'env-var' }, String(name).split('_').flatMap((part, i, all) => (i < all.length - 1 ? [`${part}_`, h('wbr')] : [part])));
/** Names joined with commas, each as code. */
const varNames = (names) => names.flatMap((name, i) => (i ? [', ', varName(name)] : [varName(name)]));
const keychainShort = (where) => (/Keychain/.test(where ?? '') ? 'Keychain' : /Credential Manager/.test(where ?? '') ? 'Credential Manager' : 'the system keyring');

function pill(a) {
  if (a.origin === 'env') return h('span', { class: 'pill pill-env', text: 'Env' });
  if (a.status === 'bad') return h('span', { class: 'pill pill-bad', text: 'Key not working', title: a.problem ?? '' });
  if (a.status === 'ready') return h('span', { class: 'pill pill-ready', text: 'Ready' });
  return null;
}

/** Whether an account can be this side, given the other side; with the reason when it can't. */
function fitFor(a, side, session, pairs) {
  const other = sideOf(session, SIDE_WORDS[side].other);
  if (other?.id === a.id) return { ok: false, why: side === 'source' ? 'It’s where models go' : 'It’s where models come from' };
  if (!other) return { ok: true };
  const [from, to] = side === 'source' ? [a.provider, other.provider] : [other.provider, a.provider];
  if (!pairs.some((p) => p.from === from && p.to === to)) return { ok: false, why: side === 'source' ? `Can’t copy to ${other.name}` : `Can’t copy from ${other.name}` };
  return { ok: true };
}

// ---- recent routes (this browser only, ids only) ---------------------------------------------------

const RECENT_KEY = 'modelmover.recentRoutes';
function recentRoutes() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((r) => typeof r?.from === 'string' && typeof r?.to === 'string') : [];
  } catch {
    return [];
  }
}
/** Notes the route now connected, newest first, five at most. */
export function noteRoute(session) {
  const from = sideOf(session, 'source');
  const to = sideOf(session, 'destination');
  if (!from || !to) return;
  const list = [{ from: from.id, to: to.id }, ...recentRoutes().filter((r) => !(r.from === from.id && r.to === to.id))].slice(0, 5);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {}
}
/** The last route whose two accounts are still here, to start from after a restart. */
export function lastRoute(session) {
  const ids = new Set(session?.accounts?.map((a) => a.id));
  return recentRoutes().find((r) => ids.has(r.from) && ids.has(r.to)) ?? null;
}

// ---- the switchers in the header -------------------------------------------------------------------

/**
 * The header's route: [From ▾] ⇄ [To ▾] [Accounts]. `ctx`: { session, onPick(side, accountId),
 * onRoute(fromId, toId), onSwap(), onAdd(), onManage() }. Resolves with the elements to place.
 */
export async function routeSwitchers(ctx) {
  const { pairs } = await providers();
  const { session } = ctx;
  const from = sideOf(session, 'source');
  const to = sideOf(session, 'destination');
  const canSwap = Boolean(from && to && from.canDestination && to.canSource && pairs.some((p) => p.from === to.provider && p.to === from.provider));
  const swap = h(
    'button',
    {
      class: 'acct-swap',
      type: 'button',
      'aria-label': canSwap ? `Swap: copy from ${nameOf(to)} to ${nameOf(from)}` : 'Swap source and destination',
      title: canSwap ? 'Swap source and destination' : from && to ? `Can’t swap: models can’t go from ${to.name} to ${from.name}` : 'Connect both sides to swap them',
      disabled: !canSwap,
      onclick: () => ctx.onSwap(),
    },
    svg(ICON_SWAP),
  );
  return h('div', { class: 'acct-route' }, switcher('source', ctx, pairs), swap, switcher('destination', ctx, pairs));
}

/** The Accounts button, beside Help. */
export const accountsButton = (onclick) =>
  h('button', { class: 'btn btn-text bar-action', type: 'button', title: 'Accounts', 'aria-label': 'Accounts', onclick }, svg(ICON_GEAR), h('span', { class: 'bar-label', text: 'Accounts' }));

let openPop = null; // one at a time

function switcher(side, ctx, pairs) {
  const { session } = ctx;
  const words = SIDE_WORDS[side];
  const current = sideOf(session, side);
  const p = { id: current?.provider ?? side, name: current?.name ?? '' };
  const trigger = h(
    'button',
    {
      class: 'acct-switch',
      type: 'button',
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      'aria-label': `${words.short}: ${current ? [nameOf(current), current.name !== nameOf(current) ? current.name : null].filter(Boolean).join(', ') : 'not connected'}. Change`,
      title: current ? [nameOf(current), current.name !== nameOf(current) ? current.name : null, current.who && current.who !== nameOf(current) ? current.who : null, current.origin === 'env' ? fromEnv(current) : null].filter(Boolean).join(' · ') : '',
    },
    current ? mark(p) : null,
    h('span', { class: 'acct-switch-text' }, h('small', { text: words.short }), h('b', { text: current ? nameOf(current) : 'Choose…' })),
    svg(CHEVRON),
  );
  trigger.addEventListener('click', () => (trigger.getAttribute('aria-expanded') === 'true' ? openPop?.close() : open()));
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    }
  });

  function open() {
    openPop?.close(false);
    const listId = `acct-list-${side}`;
    const input = h('input', {
      class: 'acct-search',
      type: 'search',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': listId,
      'aria-autocomplete': 'list',
      'aria-label': 'Search accounts',
      placeholder: 'Search accounts',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const list = h('div', { class: 'acct-list', role: 'listbox', id: listId, 'aria-label': `Where models ${words.verb}` });
    const pop = h(
      'div',
      { class: 'acct-pop', role: 'dialog', 'aria-label': `Choose where models ${words.verb}` },
      h('label', { class: 'acct-search-wrap' }, svg(ICON_SEARCH), input),
      list,
    );
    const scrim = h('div', { class: 'acct-scrim', 'aria-hidden': 'true' });
    let options = []; // { el, run, disabled }
    let active = -1;

    const setActive = (i) => {
      options[active]?.el.classList.remove('is-active');
      active = i;
      const o = options[i];
      if (!o) return input.removeAttribute('aria-activedescendant');
      o.el.classList.add('is-active');
      input.setAttribute('aria-activedescendant', o.el.id);
      o.el.scrollIntoView({ block: 'nearest' });
    };
    const move = (step) => {
      const usable = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
      if (!usable.length) return;
      const at = usable.indexOf(active);
      setActive(usable[at < 0 ? (step > 0 ? 0 : usable.length - 1) : (at + step + usable.length) % usable.length]);
    };
    let n = 0;
    const option = (content, { run, disabled = false, selected = false, cls = '', label }) => {
      const el = h('div', { class: `acct-opt ${cls}`.trim(), role: 'option', id: `${listId}-${++n}`, 'aria-selected': String(selected), 'aria-disabled': disabled ? 'true' : null, 'aria-label': label ?? null }, ...content);
      const entry = { el, run, disabled };
      el.addEventListener('pointerdown', (event) => event.preventDefault()); // keep focus in the search box
      el.addEventListener('click', () => !disabled && run());
      el.addEventListener('pointermove', () => !disabled && options[active] !== entry && setActive(options.indexOf(entry)));
      options.push(entry);
      return el;
    };
    const group = (title, children, cls = '') => {
      if (!children.length) return null;
      const id = `${listId}-g${++n}`;
      return h('div', { class: `acct-group ${cls}`.trim(), role: 'group', 'aria-labelledby': id }, h('div', { class: /^[a-z]/.test(title) ? 'acct-group-title keep-case' : 'acct-group-title', id, text: title }), ...children);
    };

    function render() {
      const q = input.value.trim().toLowerCase();
      const matches = (...texts) => !q || texts.some((t) => String(t ?? '').toLowerCase().includes(q));
      options = [];
      active = -1;
      const all = (session.accounts ?? []).filter((a) => (side === 'source' ? a.canSource : a.canDestination));
      const byId = new Map(session.accounts.map((a) => [a.id, a]));
      // Recent routes: pairs of accounts still here, other than the one connected now.
      const recent = recentRoutes()
        .filter((r) => byId.has(r.from) && byId.has(r.to) && !(r.from === sideOf(session, 'source')?.id && r.to === sideOf(session, 'destination')?.id))
        .map((r) => [byId.get(r.from), byId.get(r.to)])
        .filter(([a, b]) => matches(nameOf(a), nameOf(b), a.name, b.name))
        .map(([a, b]) => option([h('span', { text: `${nameOf(a)} → ${nameOf(b)}` })], { cls: 'acct-chip', label: `Recent route: ${nameOf(a)} to ${nameOf(b)}`, run: () => close(true, () => ctx.onRoute(a.id, b.id)) }));
      // Accounts, grouped by platform.
      const order = GROUPS.flatMap(([, ids]) => ids);
      const platforms = [...new Set(all.map((a) => a.provider))].sort((x, y) => (order.indexOf(x) + 1 || 99) - (order.indexOf(y) + 1 || 99));
      const groups = platforms.map((id) => {
        const rows = all
          .filter((a) => a.provider === id && matches(nameOf(a), a.who, a.name))
          .map((a) => {
            const isCurrent = a.connected.includes(side);
            const fit = isCurrent ? { ok: true } : fitFor(a, side, session, pairs);
            const meta = [sub(a), fit.ok ? null : fit.why].filter(Boolean).join(' · ');
            return option([mark({ id: a.provider, name: a.name }), h('span', { class: 'acct-opt-text' }, h('b', { text: nameOf(a) }), meta ? h('span', { text: meta }) : null), isCurrent ? h('span', { class: 'acct-check', 'aria-hidden': 'true' }, svg(ICON_CHECK)) : pill(a)], {
              selected: isCurrent,
              disabled: !fit.ok,
              // The name once (an account named after its platform doesn't say the platform twice).
              label: [nameOf(a), a.name !== nameOf(a) ? a.name : null, a.who && a.who !== nameOf(a) ? a.who : null, a.status === 'bad' ? 'key not working' : a.origin === 'env' ? fromEnv(a) : a.status === 'ready' ? 'ready' : null, isCurrent ? 'in use' : null].filter(Boolean).join(', ') + (fit.ok ? '' : `. ${fit.why}`),
              run: () => close(true, () => !isCurrent && ctx.onPick(side, a.id)),
            });
          });
        return group(all.find((a) => a.provider === id).name, rows);
      });
      const actions = [
        option([svg(ICON_PLUS), h('span', { text: 'Add account…' })], { cls: 'acct-action', run: () => close(false, () => ctx.onAdd()) }),
        option([h('span', { text: 'Manage accounts…' })], { cls: 'acct-action', run: () => close(false, () => ctx.onManage()) }),
      ];
      const found = groups.filter(Boolean);
      list.replaceChildren(
        ...[
          group('Recent routes', recent, 'acct-recent'),
          ...found,
          found.length || recent.length ? null : h('p', { class: 'acct-empty', text: q ? `No account matches “${input.value.trim()}”.` : 'No account can be this side yet.' }),
          h('div', { class: 'acct-sep', role: 'separator' }),
          ...actions,
        ].filter(Boolean),
      );
      const selected = options.findIndex((o) => o.el.getAttribute('aria-selected') === 'true');
      // Searching: the first account that matches (a recent route only when no account does).
      const firstAccount = options.findIndex((o) => !o.disabled && !o.el.classList.contains('acct-chip') && !o.el.classList.contains('acct-action'));
      if (q) firstAccount >= 0 ? setActive(firstAccount) : move(1);
      else if (selected >= 0) setActive(selected);
    }

    function place() {
      const sheet = matchMedia('(max-width: 640px)').matches;
      pop.classList.toggle('is-sheet', sheet);
      scrim.hidden = !sheet;
      if (sheet) return pop.style.removeProperty('left');
      const r = trigger.getBoundingClientRect();
      pop.style.top = `${r.bottom + 6}px`;
      pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
    }
    function close(returnFocus = true, then) {
      if (!pop.isConnected) return;
      pop.remove();
      scrim.remove();
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      removeEventListener('resize', place);
      openPop = null;
      if (returnFocus) trigger.focus();
      then?.();
    }
    const outside = (event) => !pop.contains(event.target) && !trigger.contains(event.target) && close(false);

    input.addEventListener('input', render);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') (event.preventDefault(), move(1));
      else if (event.key === 'ArrowUp') (event.preventDefault(), move(-1));
      else if (event.key === 'Enter') {
        event.preventDefault();
        const o = options[active];
        if (o && !o.disabled) o.run();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (input.value) {
          input.value = '';
          render();
        } else close(true);
      } else if (event.key === 'Tab') close(false);
    });
    document.body.append(scrim, pop);
    trigger.setAttribute('aria-expanded', 'true');
    render();
    place();
    pop.classList.add('is-open');
    document.addEventListener('pointerdown', outside, true);
    addEventListener('resize', place);
    openPop = { close };
    input.focus();
  }
  return trigger;
}

// ---- the Accounts panel ----------------------------------------------------------------------------

/**
 * Opens the Accounts panel. `ctx`: { session, onSession(session), onDisconnect() }. `start`:
 * { add: true | providerId } to open on adding an account, or { edit: accountId } on one account.
 */
export async function openAccountsPanel(ctx, start = {}) {
  const { providers: list } = await providers();
  const byId = Object.fromEntries(list.map((p) => [p.id, p]));
  let session = ctx.session;
  const setSession = (next) => {
    if (!next) return;
    session = next;
    ctx.onSession(next);
  };
  let editing = start.edit ?? null; // an account id
  let adding = start.add ?? null; // true (pick a platform) or a platform id

  const status = h('p', { class: 'visually-hidden', role: 'status' });
  const say = (text) => {
    status.textContent = '';
    setTimeout(() => (status.textContent = text), 30);
  };
  const addBtn = h('button', { class: 'btn btn-secondary acct-add', type: 'button', onclick: () => ((adding = true), (editing = null), draw(), body.querySelector('.acct-adder input, .acct-adder button')?.focus()) }, svg(ICON_PLUS), 'Add account');
  const closeBtn = h('button', { class: 'btn btn-text', type: 'button', text: 'Close', onclick: () => dismiss() });
  const note = h('p', { class: 'acct-panel-note' });
  const body = h('div', { class: 'acct-panel-body' });
  // Phone remote sits under the accounts: one card, kept across redraws (it refreshes itself).
  const remote = phoneRemoteCard({ say });
  const { dismiss } = slidePanel({
    className: 'acct-panel',
    label: 'Accounts',
    children: [h('div', { class: 'acct-panel-head' }, h('h2', { text: 'Accounts' }), addBtn, closeBtn), note, body, status],
    onClose: () => remote.stop(),
  });

  function draw() {
    const kc = session.keychain ?? { available: false, saved: [] };
    note.textContent = kc.available ? `Keys are kept in memory, or ${kc.where} when “Remember” is on. Never in a file.` : 'Keys are kept in memory only, and forgotten when the program stops. Never in a file.';
    const accounts = session.accounts ?? [];
    const order = GROUPS.flatMap(([, ids]) => ids);
    const platforms = [...new Set(accounts.map((a) => a.provider))].sort((x, y) => (order.indexOf(x) + 1 || 99) - (order.indexOf(y) + 1 || 99));
    const cards = platforms.map((id) => {
      const p = byId[id] ?? { id, name: id, credentials: [] };
      const rows = accounts.filter((a) => a.provider === id).flatMap((a) => accountRow(a, p, kc));
      const adder = adding === id ? [adderForm(p, kc)] : [];
      return h(
        'section',
        { class: 'acct-card', 'aria-label': p.name },
        h('div', { class: 'acct-card-head' }, mark(p), h('h3', { text: p.name }), p.credentials.length ? h('button', { class: 'btn btn-text acct-add-another', type: 'button', onclick: () => ((adding = id), (editing = null), draw(), body.querySelector('.acct-adder input')?.focus()) }, svg(ICON_PLUS), 'Add another') : null),
        ...rows,
        ...adder,
      );
    });
    const top = [];
    if (adding === true) top.push(platformPicker());
    else if (adding && !platforms.includes(adding)) top.push(h('section', { class: 'acct-card' }, h('div', { class: 'acct-card-head' }, mark(byId[adding]), h('h3', { text: byId[adding].name })), adderForm(byId[adding], kc)));
    const foot = h(
      'div',
      { class: 'acct-panel-foot' },
      kc.saved?.length
        ? h('button', {
            class: 'btn btn-text',
            type: 'button',
            text: 'Forget all saved keys',
            onclick: async () => {
              const next = await forgetAllSaved(session);
              if (next) {
                setSession(next);
                draw();
                say('Every saved key was removed from this computer.');
              }
            },
          })
        : null,
      session.pair ? h('button', { class: 'btn btn-text', type: 'button', text: 'Disconnect both', onclick: (event) => ctx.onDisconnect(event.currentTarget) }) : null,
      h('span', { class: 'hint' }, helpLink('keys', 'How keys are kept', 'remember-on-this-computer')),
    );
    body.replaceChildren(...[...top, ...cards, accounts.length || adding ? null : h('p', { class: 'hint', text: 'No accounts yet. Add one, or connect a platform in the steps.' }), remote.el, foot].filter(Boolean));
  }

  function platformPicker() {
    const tiles = GROUPS.map(([title, ids]) => {
      const ps = ids.map((id) => byId[id]).filter(Boolean);
      return h('div', { class: 'acct-pick-group' }, h('h3', { text: title }), h('div', { class: 'acct-pick-tiles' }, ps.map((p) => h('button', { class: 'acct-pick', type: 'button', onclick: () => ((adding = p.id), draw(), body.querySelector('.acct-adder input')?.focus()) }, mark(p), h('span', { class: 'acct-pick-name', text: p.name })))));
    });
    return h('section', { class: 'acct-card acct-adder', 'aria-label': 'Add an account' }, h('div', { class: 'acct-card-head' }, h('h3', { text: 'Which platform?' }), h('button', { class: 'btn btn-text', type: 'button', text: 'Cancel', onclick: () => ((adding = null), draw(), addBtn.focus()) })), h('div', { class: 'acct-pick-body' }, ...tiles));
  }

  function accountRow(a, p, kc) {
    const where = a.origin === 'env' ? null : a.saved ? `Saved in ${keychainShort(kc.where)}` : 'This session only';
    const used = a.connected.length ? `used as ${a.connected.join(' and ')}` : null;
    const formId = `acct-edit-${a.id}`;
    const open = editing === a.id;
    const action =
      a.origin === 'env'
        ? h('button', { class: 'btn btn-text acct-edit', type: 'button', 'aria-expanded': String(open), 'aria-controls': formId, text: 'Details' })
        : a.status === 'bad'
          ? h('button', { class: 'btn btn-text acct-edit', type: 'button', 'aria-expanded': String(open), 'aria-controls': formId, text: 'Update key' })
          : h('button', { class: 'btn btn-text acct-edit', type: 'button', 'aria-expanded': String(open), 'aria-controls': formId, 'aria-label': `Edit ${nameOf(a)}` }, 'Edit', svg(CHEVRON));
    action.addEventListener('click', () => toggle(a.id));
    const row = h(
      'div',
      { class: `acct-row${open ? ' is-open' : ''}` },
      h('span', { class: 'acct-av', 'aria-hidden': 'true', text: initials(nameOf(a)) }),
      h(
        'span',
        { class: 'acct-row-text' },
        h('b', { text: nameOf(a) }),
        h(
          'span',
          { class: 'acct-row-meta' },
          // An environment account: where its keys are, with the variables as code that wraps whole.
          a.origin === 'env' ? ['From environment', a.envVars?.length ? [' (', varNames(a.envVars), ')'] : null, used ? ` · ${used}` : null] : [a.who && a.who !== nameOf(a) ? a.who : null, where, used].filter(Boolean).join(' · '),
        ),
        a.status === 'bad' && a.problem ? h('span', { class: 'acct-row-problem', text: a.problem }) : null,
      ),
      pill(a),
      action,
    );
    return open ? [row, a.origin === 'env' ? envDetails(a, formId) : editForm(a, p, kc, formId)] : [row];
  }

  function toggle(id) {
    editing = editing === id ? null : id;
    adding = null;
    draw();
    const form = editing && body.querySelector(`#acct-edit-${CSS.escape(editing)}`);
    if (form) form.querySelector('input')?.focus();
    else body.querySelector(`[aria-controls="acct-edit-${CSS.escape(id)}"]`)?.focus();
  }

  const envDetails = (a, formId) =>
    h(
      'div',
      { class: 'acct-form', id: formId },
      h('p', { class: 'hint' }, 'These keys come from ', a.envVars?.length ? [`the environment variable${a.envVars.length > 1 ? 's' : ''} `, varNames(a.envVars)] : 'the environment', '. They can’t be changed, saved or forgotten here. To remove them, unset ', a.envVars?.length > 1 ? 'those variables' : 'the variable', ' where it is set (your shell, or a .env file), then start Model Mover again.'),
    );

  /** Fields for a platform's keys. `held`: a key is already there, so a field left empty keeps it. */
  function credentialFields(p, held, prefix) {
    const fields = {};
    const errors = {};
    const els = (p.credentials ?? []).map((c) => {
      const id = `${prefix}-${c.name}`;
      const input = h('input', { class: 'input', id, name: c.name, type: c.secret ? 'password' : 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: held ? (c.secret ? '•••••••• Leave empty to keep it' : 'Leave empty to keep it') : c.placeholder ?? '', 'aria-describedby': `${id}-error` });
      fields[c.name] = input;
      errors[c.name] = h('p', { class: 'error-text', id: `${id}-error`, role: 'alert' });
      return h('div', { class: 'field' }, h('label', { for: id, text: c.label }), input, errors[c.name]);
    });
    const read = () => Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]).filter(([, v]) => v));
    const check = () => {
      let ok = true;
      for (const c of p.credentials ?? []) {
        const v = fields[c.name].value.trim();
        const problem = !v && c.required && !held ? `Fill in the ${c.label.toLowerCase().replace(/ \(.*\)$/, '')}.` : v && c.pattern && !new RegExp(c.pattern).test(v) ? c.problem ?? 'This doesn’t look right.' : '';
        errors[c.name].textContent = problem;
        if (problem) fields[c.name].setAttribute('aria-invalid', 'true');
        else fields[c.name].removeAttribute('aria-invalid');
        if (problem && ok) fields[c.name].focus();
        ok &&= !problem;
      }
      return ok;
    };
    const show = (map = {}) => {
      let first = null;
      for (const [k, msg] of Object.entries(map)) {
        if (!errors[k]) continue;
        errors[k].textContent = msg;
        fields[k].setAttribute('aria-invalid', 'true');
        first ??= fields[k];
      }
      first?.focus();
      return Object.fromEntries(Object.entries(map).filter(([k]) => !errors[k]));
    };
    return { els, read, check, show };
  }

  function rememberToggle(kc, p, on, prefix) {
    if (!kc.available || !(p.credentials ?? []).some((c) => c.secret)) return { el: null, value: () => null };
    const box = h('input', { type: 'checkbox', role: 'switch', id: `${prefix}-remember`, checked: on, 'aria-describedby': `${prefix}-remember-d` });
    box.checked = on;
    const el = h('label', { class: 'acct-toggle', for: `${prefix}-remember` }, box, h('span', { class: 'acct-switch-ui', 'aria-hidden': 'true' }), h('span', {}, h('span', { class: 't', text: 'Remember on this computer' }), h('span', { class: 'd', id: `${prefix}-remember-d`, text: `${kc.where.replace(/^in /, 'In ')}. Forget it any time.` })));
    return { el, value: () => box.checked };
  }

  function editForm(a, p, kc, formId) {
    const prefix = `e-${a.id}`;
    const nick = h('input', { class: 'input', id: `${prefix}-nick`, value: nameOf(a), autocomplete: 'off', maxlength: 80 });
    const creds = credentialFields(p, true, prefix);
    const remember = rememberToggle(kc, p, a.saved, prefix);
    const general = h('p', { class: 'error-text', role: 'alert' });
    const save = h('button', { class: 'btn btn-dark', type: 'submit', text: 'Test and save' });
    const forget = h('button', {
      class: 'btn btn-text acct-forget',
      type: 'button',
      text: 'Forget account',
      disabled: a.connected.length > 0 && !a.saved,
      title: a.connected.length > 0 && !a.saved ? `In use as the ${a.connected[0]}: switch to another account first` : '',
      onclick: async () => {
        const ok = await confirmDialog({
          title: `Forget ${nameOf(a)}?`,
          body: h('p', { text: a.saved ? `Its key is removed from ${kc.where.replace(/^in /, '')}.${a.connected.length ? ` It keeps working as the ${a.connected.join(' and ')} until the program stops.` : ''}` : 'It is removed from this session. Its key is not saved anywhere.' }),
          action: 'Forget account',
          pending: 'Forgetting…',
          work: async () => {
            const result = await api('/api/accounts/forget', { account: a.id });
            if (!result.ok) throw new Error(result.error);
            setSession(result.session);
          },
        });
        if (!ok) return;
        editing = null;
        draw();
        say(`Forgot ${nameOf(a)}.`);
        addBtn.focus();
      },
    });
    const form = h(
      'form',
      { class: 'acct-form', id: formId, novalidate: true, 'aria-label': `Edit ${nameOf(a)}` },
      h('div', { class: 'field' }, h('label', { for: `${prefix}-nick`, text: 'Nickname' }), nick),
      ...creds.els,
      remember.el,
      general,
      h('div', { class: 'acct-form-actions' }, forget, h('button', { class: 'btn btn-secondary', type: 'button', text: 'Cancel', onclick: () => toggle(a.id) }), save),
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      general.textContent = '';
      if (!creds.check()) return;
      const typed = creds.read();
      try {
        const result = await withPending(save, 'Testing…', async () => {
          // Nothing new typed: the keys as they are are tested first, then the rest is saved.
          if (!Object.keys(typed).length) {
            const tested = await api('/api/accounts/test', { account: a.id });
            setSession(tested.session);
            if (!tested.ok) return tested;
          }
          return api('/api/accounts/update', { account: a.id, label: nick.value.trim(), credentials: typed, ...(remember.value() === null ? {} : { remember: remember.value() }) });
        });
        if (result.session) setSession(result.session);
        if (!result.ok) {
          const rest = creds.show(result.errors);
          general.textContent = result.error ?? Object.values(rest)[0] ?? (result.errors && !Object.keys(rest).length ? '' : 'It didn’t work. Check the key and try again.');
          return;
        }
        editing = null;
        draw();
        say(`Saved ${nick.value.trim() || nameOf(a)}. Its key works.`);
        body.querySelector(`[aria-controls="${formId}"]`)?.focus();
      } catch (error) {
        general.textContent = error.message;
      }
    });
    return form;
  }

  function adderForm(p, kc) {
    const prefix = `add-${p.id}`;
    const nick = h('input', { class: 'input', id: `${prefix}-nick`, autocomplete: 'off', maxlength: 80, placeholder: 'Taken from the account if empty' });
    const creds = credentialFields(p, false, prefix);
    const remember = rememberToggle(kc, p, false, prefix);
    const general = h('p', { class: 'error-text', role: 'alert' });
    const save = h('button', { class: 'btn btn-dark', type: 'submit', text: 'Test and save' });
    const form = h(
      'form',
      { class: 'acct-form acct-adder', novalidate: true, 'aria-label': `Add a ${p.name} account` },
      h('p', { class: 'acct-form-title', text: `New ${p.name} account` }),
      h('div', { class: 'field' }, h('label', { for: `${prefix}-nick`, text: 'Nickname' }), nick),
      ...creds.els,
      remember.el,
      general,
      h('p', { class: 'hint' }, 'Where to find the key: ', helpLink(p.guide?.help ?? 'keys', `Connecting ${p.name}`)),
      h('div', { class: 'acct-form-actions' }, h('button', { class: 'btn btn-secondary', type: 'button', text: 'Cancel', onclick: () => ((adding = null), draw(), addBtn.focus()) }), save),
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      general.textContent = '';
      if (!creds.check()) return;
      try {
        const result = await withPending(save, 'Testing…', () => api('/api/accounts/add', { provider: p.id, label: nick.value.trim() || undefined, credentials: creds.read(), remember: remember.value() === true }));
        if (!result.ok) {
          const rest = creds.show(result.errors);
          general.textContent = result.error ?? Object.values(rest)[0] ?? '';
          return;
        }
        setSession(result.session);
        adding = null;
        draw();
        const made = result.session.accounts.find((x) => x.id === result.account);
        say(`Added ${nameOf(made) || p.name}. Its key works.${result.remembered && !result.remembered.ok ? ` ${result.remembered.error}` : ''}`);
        addBtn.focus();
      } catch (error) {
        general.textContent = error.message;
      }
    });
    return form;
  }

  draw();
  if (adding) body.querySelector('.acct-adder input, .acct-adder button')?.focus();
  else if (editing) body.querySelector(`#acct-edit-${CSS.escape(editing)} input`)?.focus();
  return { dismiss };
}
