// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A dropdown in the app's own look, in place of the browser's <select>.
//
//   dropdown({ label, value, options, onChange })                → picks a value (role=listbox)
//   dropdown({ label, text, mode: 'menu', options, onChange })    → runs an action (role=menu)
//
// options: [{ value, label, hint?, disabled?, hidden?, separator? }]; `separator` draws a rule above.
// The returned element has .value, .setValue(v), .setOption(value, patch) and .setDisabled(bool).
//
// Motion: opening with a pointer scales in from the trigger (200 ms, ease-out); opening with the
// keyboard is instant, and closing fades in 120 ms. Reduced motion turns all of it off.
// Keys: ↓/↑/Enter/Space open; ↓/↑ move, Home/End jump, a letter jumps to the next match,
// Enter/Space choose, Esc closes and returns focus, Tab closes and moves on.

const CHEVRON = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 7.4 5.7 10 11 4.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let uid = 0;
let openMenu = null; // only one at a time

const icon = (markup) => {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstChild;
};

export function dropdown({ label, value = null, text = null, options = [], onChange, mode = 'select', size = 'regular', disabled = false, className = '' }) {
  const id = `dd-${++uid}`;
  const isMenu = mode === 'menu';
  let items = options.map((o) => ({ ...o }));
  let watch = null;
  let current = value;

  const face = document.createElement('span');
  face.className = 'dd-face';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = `dd dd-${size} ${className}`.trim();
  trigger.setAttribute('aria-haspopup', isMenu ? 'menu' : 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', id);
  if (label) trigger.setAttribute('aria-label', label);
  trigger.disabled = disabled;
  trigger.append(face, icon(CHEVRON));

  const list = document.createElement('div');
  list.className = 'dd-list';
  list.id = id;
  list.setAttribute('role', isMenu ? 'menu' : 'listbox');
  if (label) list.setAttribute('aria-label', label);
  list.tabIndex = -1;
  list.hidden = true;

  function paintFace() {
    const chosen = items.find((o) => o.value === current);
    face.textContent = isMenu ? text : chosen?.label ?? text ?? '';
    // The trigger's accessible name says what it is and what it holds, like a <select>.
    if (label && !isMenu) trigger.setAttribute('aria-label', `${label}: ${face.textContent}`);
  }

  const rows = () => [...list.querySelectorAll('.dd-item:not([aria-disabled="true"])')];

  function build() {
    list.replaceChildren();
    for (const option of items) {
      if (option.hidden) continue;
      if (option.separator) list.append(Object.assign(document.createElement('div'), { className: 'dd-sep', role: 'separator' }));
      const row = document.createElement('div');
      row.className = 'dd-item';
      row.tabIndex = -1;
      row.dataset.value = String(option.value);
      row.setAttribute('role', isMenu ? 'menuitem' : 'option');
      if (!isMenu) row.setAttribute('aria-selected', String(option.value === current));
      if (option.disabled) row.setAttribute('aria-disabled', 'true');
      const mark = document.createElement('span');
      mark.className = 'dd-mark';
      if (!isMenu && option.value === current) mark.append(icon(CHECK));
      const words = document.createElement('span');
      words.className = 'dd-words';
      words.append(Object.assign(document.createElement('span'), { className: 'dd-label', textContent: option.label }));
      if (option.hint) words.append(Object.assign(document.createElement('span'), { className: 'dd-hint', textContent: option.hint }));
      if (isMenu) row.append(words);
      else row.append(mark, words);
      row.addEventListener('click', () => !option.disabled && choose(option));
      row.addEventListener('pointermove', () => row !== document.activeElement && !option.disabled && row.focus({ preventScroll: true }));
      list.append(row);
    }
  }

  function place() {
    const r = trigger.getBoundingClientRect();
    list.style.minWidth = `${Math.round(r.width)}px`;
    list.style.maxHeight = '';
    const gap = 6;
    const below = innerHeight - r.bottom - gap - 8;
    const above = r.top - gap - 8;
    const natural = Math.min(list.scrollHeight, 320);
    const up = natural > below && above > below;
    list.style.maxHeight = `${Math.max(120, Math.min(320, up ? above : below))}px`;
    const width = list.offsetWidth;
    const alignEnd = r.left + width > innerWidth - 8;
    const left = alignEnd ? Math.max(8, r.right - width) : r.left;
    list.style.left = `${Math.round(left)}px`;
    list.style.top = up ? '' : `${Math.round(r.bottom + gap)}px`;
    list.style.bottom = up ? `${Math.round(innerHeight - r.top + gap)}px` : '';
    list.style.transformOrigin = `${alignEnd ? 'right' : 'left'} ${up ? 'bottom' : 'top'}`;
  }

  function open({ focus = 'selected', instant = false } = {}) {
    if (trigger.disabled || !list.hidden) return;
    openMenu?.close({ returnFocus: false, instant: true });
    build();
    document.body.append(list);
    list.hidden = false;
    list.classList.remove('dd-leaving');
    list.classList.toggle('dd-instant', instant);
    place();
    trigger.setAttribute('aria-expanded', 'true');
    openMenu = api;
    const all = rows();
    const target =
      focus === 'last' ? all.at(-1) : focus === 'first' ? all[0] : all.find((row) => row.dataset.value === String(current)) ?? all[0];
    (target ?? list).focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
    addEventListener('pointerdown', outside, true);
    addEventListener('scroll', onScroll, true);
    addEventListener('resize', closeQuietly);
    // A re-render can take the trigger off the page while the list is open: close with it.
    watch = setInterval(() => !trigger.isConnected && closeQuietly(), 250);
  }

  function close({ returnFocus = true, instant = false } = {}) {
    if (list.hidden) return;
    trigger.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', outside, true);
    removeEventListener('scroll', onScroll, true);
    removeEventListener('resize', closeQuietly);
    clearInterval(watch);
    if (openMenu === api) openMenu = null;
    if (returnFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    const finish = () => {
      list.hidden = true;
      list.classList.remove('dd-leaving');
      list.remove();
    };
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
    list.classList.add('dd-leaving');
    list.inert = true;
    setTimeout(() => {
      list.inert = false;
      if (list.classList.contains('dd-leaving')) finish();
    }, 120);
  }

  const closeQuietly = () => close({ returnFocus: false, instant: true });
  const outside = (event) => !list.contains(event.target) && !trigger.contains(event.target) && close({ returnFocus: false });
  const onScroll = (event) => !list.contains(event.target) && closeQuietly();

  function choose(option) {
    close({ instant: true });
    if (!isMenu) {
      if (option.value === current) return;
      current = option.value;
      paintFace();
    }
    onChange?.(option.value, option);
  }

  trigger.addEventListener('click', (event) => {
    if (!list.hidden) return close();
    // A click from the keyboard (Enter/Space on a button) has no pointer position.
    open({ instant: event.detail === 0 });
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open({ focus: event.key === 'ArrowUp' && isMenu ? 'last' : isMenu ? 'first' : 'selected', instant: true });
    }
  });

  let typed = '';
  let typedAt = 0;
  list.addEventListener('keydown', (event) => {
    const all = rows();
    const at = all.indexOf(document.activeElement);
    const go = (i) => {
      const row = all[(i + all.length) % all.length];
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at < 0 ? -1 : at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(-1);
    else if (event.key === 'Enter' || event.key === ' ') {
      const option = items.find((o) => String(o.value) === document.activeElement?.dataset.value);
      if (option && !option.disabled) choose(option);
    } else if (event.key === 'Escape') {
      event.stopPropagation(); // close this menu, not the drawer or dialog behind it
      close();
    } else if (event.key === 'Tab') {
      close({ returnFocus: false, instant: true });
      trigger.focus({ preventScroll: true });
      return; // let Tab move on from the trigger
    } else if (event.key.length === 1 && /\S/.test(event.key)) {
      const now = Date.now();
      typed = now - typedAt > 700 ? event.key.toLowerCase() : typed + event.key.toLowerCase();
      typedAt = now;
      const labels = all.map((row) => row.querySelector('.dd-label').textContent.toLowerCase());
      const start = typed.length === 1 ? at + 1 : at;
      for (let k = 0; k < all.length; k++) {
        const i = (start + k) % all.length;
        if (labels[i].startsWith(typed)) return go(i), event.preventDefault();
      }
      return;
    } else return;
    event.preventDefault();
  });

  const api = { close };
  Object.defineProperty(trigger, 'value', { get: () => current });
  trigger.setValue = (v) => {
    current = v;
    paintFace();
    if (!list.hidden) build();
  };
  trigger.setOption = (value, patch) => {
    const option = items.find((o) => o.value === value);
    if (option) Object.assign(option, patch);
    paintFace();
    if (!list.hidden) build();
  };
  trigger.setOptions = (next) => {
    items = next.map((o) => ({ ...o }));
    paintFace();
    if (!list.hidden) build();
  };
  trigger.setDisabled = (flag) => {
    trigger.disabled = flag;
    if (flag) closeQuietly();
  };
  // If the trigger leaves the page (a re-render), take its list with it.
  trigger.closeMenu = closeQuietly;
  paintFace();
  return trigger;
}
