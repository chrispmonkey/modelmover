// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Marks whatever is scrolling with .is-scrolling, and takes it off a moment after it stops, so the
// thin scrollbars in app.css show while scrolling and fade away after. One passive listener for the page.
const timers = new WeakMap();

export function fadingScrollbars(root = document) {
  root.addEventListener(
    'scroll',
    (event) => {
      const el = event.target === document ? document.documentElement : event.target;
      if (!(el instanceof Element)) return;
      el.classList.add('is-scrolling');
      clearTimeout(timers.get(el));
      timers.set(el, setTimeout(() => el.classList.remove('is-scrolling'), 900));
    },
    { capture: true, passive: true },
  );
}
