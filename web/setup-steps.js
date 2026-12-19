// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The setup's moving parts, with no DOM: which screen a step name opens, which steps of the step bar
// can be clicked, where Back leads, who a side is connected as, and what to say when a key changes.
// web/onboarding.js draws them; test/setup-steps.test.js checks them.

/** The setup's screens, in order. Each has a history entry (#route, #source, …) so browser Back walks them. */
export const SCREENS = ['route', 'source', 'destination', 'check'];

/** The screen a start or step name opens: 'from' and 'to' are the route, 'connect' is resolved later (null). */
export function screenFor(step) {
  if (step === 'from' || step === 'to' || step === 'route') return 'route';
  return SCREENS.includes(step) ? step : null;
}

/** The screen in an address's hash (#source), or null. */
export const screenFromHash = (hash) => (SCREENS.includes(String(hash ?? '').replace(/^#/, '')) ? String(hash).replace(/^#/, '') : null);

/** Whether `side` is connected to `provider` (the platform the route picked) and isn't being asked for again. */
export const sideReady = (session, side, provider, redo = new Set()) => Boolean(provider && session?.[side]?.provider === provider && !redo.has(side));

/**
 * The steps of the step bar that lead somewhere from `at`: every step before it, Connect once both
 * platforms are picked, and Check once both sides are connected. `at` itself never is (it's where you are).
 */
export function reachableSteps({ at, from, to, session, redo = new Set() }) {
  const order = ['route', 'connect', 'check'];
  const here = order.indexOf(at);
  const out = new Set();
  for (const id of order) {
    if (id === at) continue;
    const i = order.indexOf(id);
    if (here >= 0 && i < here) out.add(id);
    else if (id === 'connect' && from && to) out.add(id);
    else if (id === 'check' && sideReady(session, 'source', from, redo) && sideReady(session, 'destination', to, redo)) out.add(id);
  }
  return out;
}

/** Where a screen's Back button leads, and what it says. `names` are the platforms' names ({ from, to }). */
export function backOf(screen, names = {}) {
  if (screen === 'source') return { screen: 'route', label: 'Back to the route' };
  if (screen === 'destination') return { screen: 'source', label: names.from ? `Back to ${names.from}` : 'Back' };
  if (screen === 'check') return { screen: 'destination', label: names.to ? `Back to ${names.to}` : 'Back' };
  return null;
}

/** Who a connected side is, as the page can say it: the account's user name, else its name, else the folder or bucket. */
export const connectedAs = (side) => side?.account?.username || side?.account?.name || side?.scope || null;

/** The account a side uses, as a key that changes when the account does (not when the same key is tested again). */
const accountKey = (side) => (side ? JSON.stringify([side.provider, side.scope ?? null, side.account?.id ?? side.account?.username ?? side.account?.name ?? null]) : null);

/** What to say once a connected side took a new key: the same account, or another one (and what that clears). */
export function changeNote({ name, side, before, after }) {
  const was = connectedAs(before);
  const now = connectedAs(after);
  if (!before || accountKey(before) === accountKey(after)) return `${name} reconnected${now ? ` as ${now}` : ''}. The new key works.`;
  const lead = `Now connected to ${name}${now ? ` as ${now}` : ''}${was ? ` instead of ${was}` : ''}.`;
  return side === 'source' ? `${lead} Models are read from this account now, so anything picked from the other one is cleared.` : `${lead} Copies go to this account now.`;
}

/** What to say when a new key for a connected side was refused: the old connection is untouched. */
export const keptNote = (name, before, { folder = false } = {}) => `Nothing changed: ${name} is still connected${connectedAs(before) ? ` as ${connectedAs(before)}` : ''}${folder ? ', to the same folder' : ' with the key it had'}.`;

/** A field's placeholder: a value the program already holds is never asked for again. */
export function placeholderFor(field, held) {
  if (held) return field.secret ? '•••••••• Leave empty to keep it' : 'Leave empty to keep it';
  return field.placeholder ?? '';
}
