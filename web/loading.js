// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Waiting, in one place: placeholders shaped like what is coming, and a region that loads, says so,
// offers to try again when it takes long or fails, and never stays a placeholder for good. Busy
// buttons are withPending() in ui.js. Placeholders are in the page at once, so nothing shifts, but
// show only after 300 ms (app.css .sk-wait), so a quick answer never flashes them.

import { h, announce } from '/ui.js';

const REVEAL = 300; // as .sk-wait in app.css
const HOLD = 500; // once shown, long enough to be seen
const SLOW = 15000; // then: "taking longer than usual", with a way to start again

const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
export const spinner = () => h('span', { class: 'spin', 'aria-hidden': 'true' });
/** One grey shape. `size` is a CSS class: sk-title, sk-line, sk-short, sk-block, sk-button. */
export const bone = (size = 'sk-line') => h('span', { class: `sk ${size}`, 'aria-hidden': 'true' });
const wait = (...children) => h('div', { class: 'sk-wait sk-stack', 'aria-hidden': 'true' }, ...children);

/** "Reading…" with a spinner; `retry` adds Try again (for the wait that has gone on too long). */
export function statusLine(text, { retry } = {}) {
  return h(
    'p',
    { class: 'wait-line sk-wait', role: 'status' },
    spinner(),
    h('span', { text: retry ? `${text} This is taking longer than usual.` : text }),
    retry ? h('button', { class: 'btn btn-text', type: 'button', text: 'Try again', onclick: retry }) : null,
  );
}

/** A count with a known end: what it is doing, and how far it has got. */
export function progressLine(text, done, total) {
  return h('div', { class: 'progress-line', role: 'status' }, h('p', { text }), total ? h('progress', { value: Math.min(done, total), max: total, 'aria-label': text }) : null);
}

export function errorBlock(message, retry, extra) {
  return h(
    'div',
    { class: 'load-error', role: 'alert' },
    typeof message === 'string' ? h('p', { class: 'error-text', text: message }) : message,
    retry ? h('button', { class: 'btn', type: 'button', text: 'Try again', onclick: retry }) : null,
    extra ?? null,
  );
}

/**
 * Fills `region` with what `load()` answers. Until then: aria-busy, a status line and `placeholder()`.
 * A failure shows `failed(error)` (words, or an element) with Try again. If something else takes over the region
 * meanwhile, the late answer is dropped. Resolves once it has rendered, failed or been dropped.
 */
export function loadInto(region, { status, placeholder, load, render, failed = (error) => error.message, extra, retry, slowAfter = SLOW }) {
  return new Promise((resolve) => {
    const again = retry ?? (() => loadInto(region, { status, placeholder, load, render, failed, extra, slowAfter }).then(resolve));
    const started = performance.now();
    let line = statusLine(status);
    const shapes = placeholder?.() ?? null;
    region.setAttribute('aria-busy', 'true');
    region.replaceChildren(...[line, shapes].filter(Boolean));
    const slow = setTimeout(() => {
      if (line.parentNode !== region) return;
      const next = statusLine(status, { retry: again });
      next.classList.remove('sk-wait');
      line.replaceWith(next);
      line = next;
    }, slowAfter);
    const settle = async (show) => {
      clearTimeout(slow);
      const shown = performance.now() - started - REVEAL;
      if (shown > 0 && shown < HOLD) await new Promise((r) => setTimeout(r, HOLD - shown));
      // Replaced by another screen, or by a second try: this answer is no longer wanted.
      if (line.parentNode !== region) return resolve();
      region.removeAttribute('aria-busy');
      region.replaceChildren();
      show();
      resolve();
    };
    Promise.resolve()
      .then(load)
      .then(
        (data) =>
          settle(() => {
            try {
              render(data);
              if (performance.now() - started > REVEAL) announce('Loaded.');
            } catch (error) {
              region.replaceChildren(errorBlock(failed(error), again, extra?.()));
            }
          }),
        (error) => settle(() => error.code !== 'NO_SESSION' && region.replaceChildren(errorBlock(failed(error), again, extra?.()))),
      );
  });
}

// ---- shapes ------------------------------------------------------------------------------------

/** Catalog cards: the thumbnail, the name, the line under it. */
export const cardSkeletons = (n = 8) =>
  times(n, () => h('div', { class: 'card sk-card sk-wait', 'aria-hidden': 'true' }, h('span', { class: 'thumb' }, bone('sk-fill')), h('span', { class: 'body' }, bone('sk-line'), bone('sk-short'))));

/** The same, as list rows. */
export const rowSkeletons = (n = 8) => times(n, () => h('div', { class: 'sk-row sk-wait', 'aria-hidden': 'true' }, bone('sk-thumb'), bone('sk-line'), bone('sk-short')));

export const toolbarSkeleton = () => wait(h('div', { class: 'toolbar-row' }, bone('sk-search'), bone('sk-chip'), bone('sk-chip'), bone('sk-chip')), h('div', { class: 'toolbar-row' }, bone('sk-short')));

/** The settings panel beside the catalog: destination, options, the button. */
export const slipSkeleton = () => wait(...times(3, () => h('div', { class: 'sk-stack' }, bone('sk-short'), bone('sk-block'))), bone('sk-short'), bone('sk-button'));

const tableSkeleton = (rows, columns) =>
  h('div', { class: 'md-table' }, h('table', {}, h('tbody', {}, times(rows, () => h('tr', {}, times(columns, () => h('td', {}, bone('sk-line'))))))));

/** The check before anything moves: four tallies, the limits, what moves. */
export const checkSkeleton = () =>
  wait(
    h('div', { class: 'tally-row' }, times(4, () => h('div', { class: 'stat' }, bone('sk-title'), bone('sk-short'), bone('sk-short')))),
    h('div', {}, h('h2', {}, bone('sk-short')), tableSkeleton(2, 3)),
    h('div', {}, h('h2', {}, bone('sk-short')), tableSkeleton(6, 3)),
  );

export const practiceSkeleton = () => wait(h('h2', {}, bone('sk-short')), tableSkeleton(5, 4));

/** A page whose screen isn't known yet: a heading, a line, and a few blocks. */
export const pageSkeleton = () => h('div', { class: 'sk-page' }, wait(bone('sk-title'), bone('sk-line'), bone('sk-block'), bone('sk-block')));

export const librarySkeleton = () =>
  h('div', { class: 'lib' }, h('div', { class: 'lib-side' }, sideSkeleton(), sideSkeleton()), h('div', { class: 'lib-main' }, wait(bone('sk-title'), bone('sk-short')), h('div', { class: 'grid lib-grid' }, cardSkeletons())));

/** Names in the library's side column. */
export const sideSkeleton = (n = 3) => wait(...times(n, () => bone('sk-chip-wide')));

/** One model: the facts, name, description, versions. */
export const drawerSkeleton = () => wait(bone('sk-line'), bone('sk-short'), bone('sk-button'), bone('sk-short'), bone('sk-block'), bone('sk-short'), bone('sk-block'), bone('sk-block'));

export const helpSkeleton = () => wait(...times(3, () => h('div', { class: 'sk-stack' }, bone('sk-short'), bone('sk-line'), bone('sk-line'), bone('sk-line'))));

export const remoteSkeleton = () => wait(bone('sk-line'), bone('sk-line'), bone('sk-button'));
