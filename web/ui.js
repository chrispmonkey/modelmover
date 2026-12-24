// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Small pieces the app's views share: building elements, icons, numbers and talking to the local API.

export function h(tag, props = {}, ...children) {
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

export const svg = (markup) => {
  const template = document.createElement('template');
  template.innerHTML = markup.trim();
  return template.content.firstChild;
};
export const ICON_CHECK = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 7.4 5.7 10 11 4.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ICON_MOVE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 5h9m0 0L8.5 2.5M11 5 8.5 7.5M14 11H5m0 0 2.5-2.5M5 11l2.5 2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ICON_LIBRARY = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="9" y="9" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/></svg>';
export const ICON_DISCONNECT = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 11 13.5 8l-3-3M13.5 8H6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ICON_SEARCH = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.75" stroke="currentColor" stroke-width="1.5"/><path d="m10.5 10.5 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

export function bytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  // Binary units, as lepoly's plans count them (its "500 MB" is 500 × 1024² bytes).
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const compact = (n) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/**
 * The Library tab's name: "lepoly library" with one lepoly account, else whose library it is
 * ("Library · Chris Price"), so two lepoly accounts can't be confused.
 */
export function libraryTabLabel(library) {
  return library?.several && library.label ? `Library · ${library.label}` : 'lepoly library';
}

/**
 * The app stopped knowing this browser: it was restarted (a new link each start), or the page was
 * opened without the terminal's link. Says so in the page, once, instead of failing quietly.
 */
export function showNoSession(message = 'Open Model Mover from the link in your terminal.') {
  if (typeof document === 'undefined' || document.querySelector('.no-session')) return;
  window.dispatchEvent(new CustomEvent('modelmover:no-session'));
  document.getElementById('accounts')?.replaceChildren();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const app = document.getElementById('app') ?? document.body;
  app.replaceChildren(
    h(
      'div',
      { class: 'connect no-session', role: 'alert' },
      h(
        'div',
        {},
        h('h1', { text: message }),
        h('p', { class: 'lede', text: 'Model Mover only answers the browser that opened the link it printed when it started. It makes a new link each time it starts, so after a restart this tab, or a bookmark, stops working.' }),
        h('p', { class: 'lede', text: 'Find the terminal window where Model Mover runs and open its link, or start it again with modelmover.' }),
      ),
    ),
  );
}

export async function api(path, body) {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(path, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.error?.code === 'NO_SESSION') showNoSession(data.error.message);
    const error = new Error(data?.error?.message ?? `Request failed (${res.status}).`);
    error.code = data?.error?.code;
    error.explained = data?.error?.explained ?? null;
    error.status = res.status;
    throw error;
  }
  return data;
}

let liveRegion = null;
/** Says `text` to screen readers, politely, once. */
export function announce(text) {
  if (!liveRegion?.isConnected) document.body.append((liveRegion = h('p', { class: 'visually-hidden', role: 'status' })));
  liveRegion.textContent = '';
  setTimeout(() => (liveRegion.textContent = text), 30);
}

/**
 * A button while it works: off and aria-busy at once; a spinner and `label` only if the wait passes
 * 300 ms, then for at least 500 ms.
 */
export async function withPending(button, label, work) {
  if (!button) return work();
  const original = [...button.childNodes]; // icons and labels, not only text
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  let shownAt = 0;
  const timer = setTimeout(() => {
    const words = button.querySelector('.tab-label, .bar-label');
    if (words) words.textContent = label;
    else button.textContent = label;
    button.prepend(h('span', { class: 'spin', 'aria-hidden': 'true' }));
    announce(label);
    shownAt = performance.now();
  }, 300);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    if (shownAt) await new Promise((r) => setTimeout(r, Math.max(0, 500 - (performance.now() - shownAt))));
    if (button.isConnected) {
      button.replaceChildren(...original);
      if (button.querySelector('.bar-label')) button.querySelector('.bar-label').textContent = button.getAttribute('aria-label');
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

/** For what isn't a button (a switcher, a row of them): busy while `work` runs, said if it takes a moment. */
export async function whileBusy(el, label, work) {
  el?.setAttribute('aria-busy', 'true');
  const timer = setTimeout(() => announce(label), 300);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    el?.removeAttribute('aria-busy');
  }
}

/**
 * A modal confirmation, in the page (never window.confirm). Resolves true only on the named action.
 *   tone     'danger' (default) for what can't be undone, 'primary' for an ordinary choice
 *   cancel   the other button's words (default Cancel)
 *   work     optional: run when the action is chosen, with the button showing `pending`; the dialog
 *            stays open until it's done, and shows its error instead of closing if it fails
 */
export function confirmDialog({ title, body, action, cancel: cancelLabel = 'Cancel', tone = 'danger', work, pending = 'One moment…' }) {
  return new Promise((resolve) => {
    const cancel = h('button', { class: 'btn', type: 'button', text: cancelLabel, autofocus: true, onclick: () => dialog.close('cancel') });
    const problem = h('p', { class: 'error-text', role: 'alert' });
    const ok = h('button', {
      class: `btn ${tone === 'primary' ? 'btn-primary' : 'btn-danger'}`,
      type: 'button',
      text: action,
      onclick: async () => {
        if (!work) return dialog.close('ok');
        problem.textContent = '';
        cancel.disabled = true;
        working = true;
        try {
          await withPending(ok, pending, work);
          dialog.close('ok');
        } catch (error) {
          problem.textContent = error.message;
        } finally {
          cancel.disabled = false;
          working = false;
        }
      },
    });
    let working = false;
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'confirm-title' }, h('h2', { id: 'confirm-title', text: title }), body, problem, h('div', { class: 'confirm-actions' }, cancel, ok));
    // Escape can't walk away from work already under way.
    dialog.addEventListener('cancel', (event) => working && event.preventDefault());
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok');
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

export const ICON_HELP = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5"/><path d="M6.3 6.2a1.75 1.75 0 1 1 2.45 1.6c-.45.2-.75.6-.75 1.1v.35" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.3" r=".85" fill="currentColor"/></svg>';
export const ICON_ROUTE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="3.5" cy="8" r="1.75" stroke="currentColor" stroke-width="1.5"/><circle cx="12.5" cy="8" r="1.75" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 8h5m-1.75-1.75L10.5 8l-1.75 1.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Whether a key press belongs to a text field (so single-key shortcuts leave it alone). */
export const typing = (event) => {
  const el = event.target;
  return el?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el?.tagName);
};

/**
 * A panel that slides in from the right over the page (the help, the accounts). A modal <dialog>:
 * focus stays in it, Escape and the backdrop close it. It is only closed for real once the slide out
 * has finished (or a moment after, if no transition runs: reduced motion, a background tab).
 * Returns { dialog, dismiss }; `onClose` runs once it has gone.
 */
export function slidePanel({ className = '', label, children = [], onClose }) {
  const dialog = h('dialog', { class: `side-panel ${className}`.trim(), 'aria-label': label }, ...children);
  let closing = false;
  const dismiss = () => {
    if (closing || !dialog.open) return;
    closing = true;
    dialog.classList.remove('is-open');
    dialog.classList.add('is-closing');
    const done = () => dialog.open && dialog.close();
    dialog.addEventListener('transitionend', (event) => event.target === dialog && done(), { once: true });
    setTimeout(done, 320);
  };
  dialog.addEventListener('cancel', (event) => (event.preventDefault(), dismiss())); // Escape
  dialog.addEventListener('close', () => {
    dialog.remove();
    onClose?.();
  });
  dialog.addEventListener('click', (event) => event.target === dialog && dismiss()); // the backdrop
  document.body.append(dialog);
  dialog.showModal();
  void dialog.offsetWidth; // start from the off-screen position, so the slide in runs
  dialog.classList.add('is-open');
  return { dialog, dismiss };
}
