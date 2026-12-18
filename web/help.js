// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The in-app help: articles from docs/help (served by /api/help), rendered by web/markdown.js, which
// escapes everything. A full page at /help and /help/<article>, and a panel that opens over the app
// from any "?" button or with the ? key, both searchable.

import { renderMarkdown, plainText } from '/markdown.js';
import { h, api, ICON_HELP, svg, typing } from '/ui.js';

let index = null; // [{ slug, title, group, summary, markdown, text }]
async function articles() {
  index ??= api('/api/help?full').then((list) => list.map((a) => ({ ...a, text: plainText(a.markdown).toLowerCase() })));
  return index;
}

/** Articles whose title or text hold every word of the query, best first, with a snippet. */
export function search(list, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return list
    .map((a) => {
      const title = a.title.toLowerCase();
      if (!words.every((w) => title.includes(w) || a.text.includes(w))) return null;
      const score = words.reduce((s, w) => s + (title.includes(w) ? 10 : 0) + Math.min(5, a.text.split(w).length - 1), 0);
      const at = a.text.indexOf(words[0]);
      const plain = plainText(a.markdown);
      const snippet = at < 0 ? a.summary : `${at > 40 ? '…' : ''}${plain.slice(Math.max(0, at - 40), at + 120).trim()}…`;
      return { ...a, score, snippet };
    })
    .filter(Boolean)
    .sort((x, y) => y.score - x.score);
}

function articleEl(article, { onLink }) {
  const { html } = renderMarkdown(article.markdown);
  const body = h('article', { class: 'md' });
  // Safe: renderMarkdown escapes every piece of text and writes only a fixed set of tags and links.
  body.innerHTML = html;
  body.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (!link) return;
    const href = link.getAttribute('href') ?? '';
    const page = /^\/help\/([a-z0-9-]+)(?:#([\w-]+))?$/.exec(href);
    if (page) {
      event.preventDefault();
      onLink(page[1], page[2]);
    } else if (href.startsWith('#')) {
      event.preventDefault();
      body.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView({ block: 'start' });
    }
  });
  return body;
}

function searchBox(onQuery, onEnter) {
  const input = h('input', {
    class: 'input',
    type: 'search',
    placeholder: 'Search help',
    'aria-label': 'Search help',
    oninput: () => onQuery(input.value),
    onkeydown: (event) => {
      if (event.key === 'Enter') onEnter();
    },
  });
  return input;
}

function resultsEl(results, query, open) {
  if (!results.length) return h('p', { class: 'help-empty', text: `Nothing in the help mentions “${query}”. Try fewer or other words.` });
  return h(
    'ul',
    { class: 'help-results', 'aria-label': 'Search results' },
    results.map((r) => h('li', {}, h('a', { href: `/help/${r.slug}`, onclick: (event) => (event.preventDefault(), open(r.slug)) }, h('b', { text: r.title }), h('span', { text: r.snippet })))),
  );
}

function navEl(list, current, open) {
  const groups = new Map();
  for (const a of list) groups.set(a.group, [...(groups.get(a.group) ?? []), a]);
  return h(
    'nav',
    { class: 'help-nav', 'aria-label': 'Help articles' },
    [...groups].map(([group, items]) =>
      h(
        'div',
        {},
        h('p', { class: 'label-caps', text: group }),
        h('ul', {}, items.map((a) => h('li', {}, h('a', { href: `/help/${a.slug}`, 'aria-current': a.slug === current ? 'page' : null, onclick: (event) => (event.preventDefault(), open(a.slug)), text: a.title })))),
      ),
    ),
  );
}

/** The full help page, for /help and /help/<slug>. */
export async function mountHelpPage(root, slug) {
  const list = await articles().catch(() => null);
  if (!list) {
    root.replaceChildren(h('div', { class: 'help-page' }, h('p', { class: 'error-text', text: 'The help didn’t load. Is the terminal window still running?' })));
    return;
  }
  const nav = h('div');
  const main = h('div', { class: 'help-main' });
  let current = list.some((a) => a.slug === slug) ? slug : 'getting-started';

  const show = (wanted, anchor, push = true) => {
    const to = list.some((a) => a.slug === wanted) ? wanted : 'getting-started';
    current = to;
    const article = list.find((a) => a.slug === to);
    if (push) history.pushState({ help: to }, '', `/help/${to}${anchor ? `#${anchor}` : ''}`);
    document.title = `${article.title} · Help · Model Mover`;
    nav.replaceChildren(navEl(list, to, show));
    main.replaceChildren(articleEl(article, { onLink: show }));
    if (anchor) main.querySelector(`[id="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: 'start' });
    else window.scrollTo({ top: 0 });
  };
  const query = (q) => {
    if (!q.trim()) return show(current, null, false);
    main.replaceChildren(resultsEl(search(list, q), q, show));
  };
  const input = searchBox(query, () => {
    const first = search(list, input.value)[0];
    if (first) show(first.slug);
  });
  root.replaceChildren(
    h(
      'div',
      { class: 'help-page' },
      h('aside', { class: 'help-side' }, h('h1', { text: 'Help' }), input, nav),
      main,
    ),
  );
  window.onpopstate = () => {
    // Back to /help itself shows its first article again, as on load.
    const m = /^\/help\/([a-z0-9-]+)/.exec(location.pathname);
    show(m ? m[1] : 'getting-started', location.hash.slice(1) || null, false);
  };
  show(current, location.hash.slice(1) || null, false);
}

/** Opens the help over the app, on an article (and a heading in it), or on the list when no slug. */
export async function openHelp(slug = null, anchor = null) {
  document.querySelector('dialog.help-panel')?.close();
  const content = h('div', { class: 'help-panel-body' });
  const full = h('a', { class: 'btn btn-text', href: '/help', target: '_blank', rel: 'noopener', text: 'Open in a new tab' });
  const close = h('button', { class: 'btn btn-text', type: 'button', text: 'Close', onclick: () => dismiss() });
  let list = [];
  const show = (to, at) => {
    const article = list.find((a) => a.slug === to);
    if (!article) return home();
    full.href = `/help/${to}${at ? `#${at}` : ''}`;
    content.replaceChildren(h('button', { class: 'btn btn-text help-back', type: 'button', text: 'All help articles', onclick: home }), articleEl(article, { onLink: show }));
    content.scrollTop = 0;
    if (at) content.querySelector(`[id="${CSS.escape(at)}"]`)?.scrollIntoView({ block: 'start' });
  };
  const home = () => {
    full.href = '/help';
    content.replaceChildren(navEl(list, null, show));
  };
  const input = searchBox(
    (q) => (q.trim() ? content.replaceChildren(resultsEl(search(list, q), q, show)) : home()),
    () => {
      const first = search(list, input.value)[0];
      if (first) show(first.slug);
    },
  );
  const dialog = h(
    'dialog',
    { class: 'help-panel', 'aria-label': 'Help' },
    h('div', { class: 'help-panel-head' }, h('h2', { text: 'Help' }), full, close),
    input,
    content,
  );
  // It slides in from the right and back out. The panel is only closed for real once the slide has
  // finished (or a moment after, if no transition runs: reduced motion, a background tab).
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
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (event) => event.target === dialog && dismiss()); // the backdrop
  document.body.append(dialog);
  dialog.showModal();
  void dialog.offsetWidth; // start from the off-screen position, so the slide in runs
  dialog.classList.add('is-open');
  content.replaceChildren(h('p', { class: 'hint', text: 'Loading…' }));
  try {
    list = await articles();
  } catch {
    content.replaceChildren(h('p', { class: 'error-text', text: 'The help didn’t load. Is the terminal window still running?' }));
    return;
  }
  if (slug) show(slug, anchor);
  else {
    home();
    input.focus();
  }
}

/** A small "?" that opens the article explaining what it sits beside. */
export function helpButton(slug, about, anchor = null) {
  return h('button', { class: 'help-q', type: 'button', title: `Help: ${about}`, 'aria-label': `Help: ${about}`, onclick: (event) => (event.preventDefault(), openHelp(slug, anchor)) }, svg(ICON_HELP));
}

/** A link in running text that opens an article in the panel. */
export function helpLink(slug, text, anchor = null) {
  return h('a', { href: `/help/${slug}${anchor ? `#${anchor}` : ''}`, class: 'help-link', onclick: (event) => (event.preventDefault(), openHelp(slug, anchor)), text });
}

// ? opens the help from anywhere, unless typing or something (the 3D viewer, a dialog) is on top: the
// viewer has its own ? for its shortcuts.
document.addEventListener('keydown', (event) => {
  if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey || typing(event)) return;
  if (document.querySelector('dialog[open], .vw-root, [aria-modal="true"]') || location.pathname.startsWith('/help')) return;
  event.preventDefault();
  openHelp();
});
