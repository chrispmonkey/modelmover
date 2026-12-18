// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A small markdown renderer for the help articles. Safe by construction: every piece of text is
// escaped, raw HTML is shown as text, and only links to http(s), mailto, this page's anchors and the
// help's own pages become links. No dependencies; runs in the browser and in Node (the tests).
//
//   renderMarkdown(text) → { html, headings: [{ level, text, id }] }
//
// Supports: # headings, paragraphs, **bold**, *italic*, `code`, [links](url), ``` code blocks,
// - and 1. lists (nested by indentation, with paragraphs and code inside), > quotes, | tables |, ---.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** An id for a heading: "Cloudflare R2" → "cloudflare-r2". */
export const slugify = (text) =>
  String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '') // "doesn't" → "doesnt", as links to it are written
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';

/** The href a link may have, or null when it may not be a link (javascript:, data:, anything odd). */
export function safeHref(raw) {
  const href = String(raw ?? '').trim();
  if (/^https?:\/\/[^\s"'<>]+$/i.test(href)) return { href, external: true };
  if (/^mailto:[^\s"'<>]+$/i.test(href)) return { href, external: true };
  if (/^#[\w-]+$/.test(href)) return { href, external: false };
  if (/^\/help(\/[a-z0-9-]+)?(#[\w-]+)?$/.test(href)) return { href, external: false };
  return null;
}

// ---- inline -----------------------------------------------------------------------------------------

function emphasis(escaped) {
  return escaped.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\*)/g, '$1<em>$2</em>');
}

/** Inline markdown to HTML: code spans first (taken literally), then links, then emphasis. */
export function renderInline(text) {
  let out = '';
  const source = String(text);
  let i = 0;
  while (i < source.length) {
    const tick = source.indexOf('`', i);
    const bracket = source.indexOf('[', i);
    const next = [tick, bracket].filter((n) => n >= 0).sort((a, b) => a - b)[0];
    if (next === undefined) {
      out += emphasis(escapeHtml(source.slice(i)));
      break;
    }
    out += emphasis(escapeHtml(source.slice(i, next)));
    if (next === tick) {
      const run = /^`+/.exec(source.slice(tick))[0];
      const end = source.indexOf(run, tick + run.length);
      if (end < 0) {
        out += escapeHtml(run);
        i = tick + run.length;
        continue;
      }
      out += `<code>${escapeHtml(source.slice(tick + run.length, end).trim())}</code>`;
      i = end + run.length;
      continue;
    }
    // [text](url): the text may hold code and emphasis; the url ends at the matching parenthesis.
    const link = /^\[((?:[^\[\]`]|`[^`]*`)*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/.exec(source.slice(bracket));
    if (!link) {
      out += '[';
      i = bracket + 1;
      continue;
    }
    const target = safeHref(link[2]);
    const label = renderInline(link[1]);
    if (target) {
      out += `<a href="${escapeHtml(target.href)}"${target.external ? ' target="_blank" rel="noreferrer noopener"' : ''}>${label}</a>`;
    } else {
      out += label;
    }
    i = bracket + link[0].length;
  }
  return out;
}

// ---- blocks ----------------------------------------------------------------------------------------

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const indentOf = (line) => /^\s*/.exec(line)[0].replace(/\t/g, '    ').length;
const isBlank = (line) => !line.trim();

function splitRow(line) {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells = [];
  let cell = '';
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (c === '`') {
      inCode = !inCode;
      cell += c;
    } else if (c === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else cell += c;
  }
  cells.push(cell.trim());
  return cells;
}

function startsBlock(line, next) {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || LIST_ITEM.test(line) || QUOTE.test(line) || (line.includes('|') && next !== undefined && TABLE_RULE.test(next));
}

function renderBlocks(lines, ctx) {
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, pad, marker, lang] = fence;
      const body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(marker[0].repeat(marker.length)) && lines[i].trim().replace(new RegExp(`^\\${marker[0]}+`), '') === '')) {
        body.push(lines[i].startsWith(pad) ? lines[i].slice(pad.length) : lines[i].trimStart());
        i++;
      }
      i++; // the closing fence
      html += `<pre><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ''}>${escapeHtml(body.join('\n'))}</code></pre>`;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2];
      let id = slugify(text.replace(/[`*]/g, ''));
      while (ctx.ids.has(id)) id = `${id}-${ctx.ids.size}`;
      ctx.ids.add(id);
      ctx.headings.push({ level, text: text.replace(/[`*]/g, ''), id });
      html += `<h${level} id="${escapeHtml(id)}">${renderInline(text)}</h${level}>`;
      i++;
      continue;
    }

    if (RULE.test(line)) {
      html += '<hr>';
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])[1]);
      html += `<blockquote>${renderBlocks(body, ctx)}</blockquote>`;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && !isBlank(lines[i])) rows.push(splitRow(lines[i++]));
      const cell = (tag, text) => `<${tag}>${renderInline(text)}</${tag}>`;
      const headHtml = head.some((c) => c) ? `<thead><tr>${head.map((c) => cell('th', c)).join('')}</tr></thead>` : '';
      html += `<div class="md-table"><table>${headHtml}<tbody>${rows.map((r) => `<tr>${head.map((_, n) => cell('td', r[n] ?? '')).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const base = indentOf(line);
      const ordered = /\d/.test(item[2]);
      const start = ordered ? parseInt(item[2], 10) : 1;
      const items = [];
      while (i < lines.length) {
        const current = LIST_ITEM.exec(lines[i]);
        if (!current || indentOf(lines[i]) !== base || /\d/.test(current[2]) !== ordered) break;
        const contentIndent = base + current[2].length + 1 + (/^(\s*)/.exec(current[3])[1].length);
        const body = [current[3]];
        i++;
        // The item goes on while lines are indented under it, or blank lines lead to such a line.
        while (i < lines.length) {
          if (isBlank(lines[i])) {
            let j = i;
            while (j < lines.length && isBlank(lines[j])) j++;
            if (j < lines.length && indentOf(lines[j]) > base) {
              for (; i < j; i++) body.push('');
              continue;
            }
            break;
          }
          if (indentOf(lines[i]) > base) {
            body.push(lines[i].slice(Math.min(indentOf(lines[i]), contentIndent)));
            i++;
            continue;
          }
          // A lazy continuation of the item's first paragraph.
          if (!startsBlock(lines[i], lines[i + 1]) && body.length && !isBlank(body.at(-1))) {
            body.push(lines[i].trim());
            i++;
            continue;
          }
          break;
        }
        const loose = body.some(isBlank);
        let inner = renderBlocks(body, ctx);
        if (!loose) inner = inner.replace(/^<p>([\s\S]*?)<\/p>/, '$1'); // tight lists: no paragraph around the text
        items.push(`<li>${inner}</li>`);
        while (i < lines.length && isBlank(lines[i])) {
          const j = lines.slice(i).findIndex((l) => !isBlank(l));
          const nextLine = j < 0 ? null : lines[i + j];
          const nextItem = nextLine && LIST_ITEM.exec(nextLine);
          if (nextItem && indentOf(nextLine) === base && /\d/.test(nextItem[2]) === ordered) i += j;
          else break;
        }
      }
      html += ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`;
      continue;
    }

    // A paragraph: until a blank line or another block.
    const text = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i], lines[i + 1])) text.push(lines[i++].trim());
    html += `<p>${renderInline(text.join(' '))}</p>`;
  }
  return html;
}

export function renderMarkdown(markdown) {
  const ctx = { headings: [], ids: new Set() };
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  return { html: renderBlocks(lines, ctx), headings: ctx.headings };
}

/** The text of a markdown document without its markup, for searching. */
export function plainText(markdown) {
  return String(markdown ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*`>|_]/g, ' ')
    .replace(/-{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
