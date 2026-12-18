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
  // Binary units, as Lepoly's plans count them (its "500 MB" is 500 × 1024² bytes).
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const compact = (n) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export async function api(path, body) {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(path, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(data?.error?.message ?? `Request failed (${res.status}).`);
    error.code = data?.error?.code;
    error.explained = data?.error?.explained ?? null;
    error.status = res.status;
    throw error;
  }
  return data;
}

/** Shows a pending state only if the wait passes 300ms, then holds it at least 500ms. */
export async function withPending(button, label, work) {
  const original = [...button.childNodes]; // icons and labels, not only text
  button.disabled = true;
  let shownAt = 0;
  const timer = setTimeout(() => {
    const words = button.querySelector('.tab-label, .bar-label');
    if (words) words.textContent = label;
    else button.textContent = label;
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
    }
  }
}

/** A modal confirmation for anything that can't be undone. Resolves true only on the named action. */
export function confirmDialog({ title, body, action }) {
  return new Promise((resolve) => {
    const cancel = h('button', { class: 'btn', type: 'button', text: 'Cancel', autofocus: true, onclick: () => dialog.close('cancel') });
    const dialog = h(
      'dialog',
      { class: 'confirm', 'aria-labelledby': 'confirm-title' },
      h('h2', { id: 'confirm-title', text: title }),
      body,
      h('div', { class: 'confirm-actions' }, cancel, h('button', { class: 'btn btn-danger', type: 'button', text: action, onclick: () => dialog.close('ok') })),
    );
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
