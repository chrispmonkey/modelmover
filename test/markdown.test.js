import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { renderMarkdown, renderInline, safeHref, slugify, plainText } from '../web/markdown.js';
import { ARTICLES, helpArticle, helpIndex } from '../src/help.js';

const html = (md) => renderMarkdown(md).html;

test('markdown: raw HTML is shown as text, never as markup', () => {
  assert.equal(html('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  assert.equal(html('<img src=x onerror="alert(1)">'), '<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>');
  assert.equal(html('# <b>Title</b>'), '<h1 id="b-title-b">&lt;b&gt;Title&lt;/b&gt;</h1>');
  assert.equal(html('| <i>a</i> |\n| --- |\n| <u>b</u> |').includes('<i>'), false);
  assert.equal(html('```\n</code><script>x</script>\n```'), '<pre><code>&lt;/code&gt;&lt;script&gt;x&lt;/script&gt;</code></pre>');
  assert.equal(html('> <a href="x">q</a>'), '<blockquote><p>&lt;a href=&quot;x&quot;&gt;q&lt;/a&gt;</p></blockquote>');
});

test('markdown: only safe links become links', () => {
  assert.equal(renderInline('[x](javascript:alert(1))'), 'x');
  assert.equal(renderInline('[x](JAVASCRIPT:alert(1))'), 'x');
  assert.equal(renderInline('[x](data:text/html;base64,PHNjcmlwdD4=)'), 'x');
  assert.equal(renderInline('[x](vbscript:msgbox)'), 'x');
  assert.equal(renderInline('[x](//evil.example)'), 'x');
  assert.equal(renderInline('[x]("onmouseover="alert(1))'), 'x');
  assert.equal(renderInline('[Sketchfab](https://sketchfab.com/settings/password)'), '<a href="https://sketchfab.com/settings/password" target="_blank" rel="noreferrer noopener">Sketchfab</a>');
  assert.equal(renderInline('[limits](#limits)'), '<a href="#limits">limits</a>');
  assert.equal(renderInline('[help](/help/connect-s3)'), '<a href="/help/connect-s3">help</a>');
  assert.equal(renderInline('[help](/help/connect-s3#cloudflare-r2)'), '<a href="/help/connect-s3#cloudflare-r2">help</a>');
  assert.equal(renderInline('[x](/api/session)'), 'x');
  assert.equal(safeHref('https://a.example/"x'), null);
  assert.equal(safeHref('mailto:a@example.com').href, 'mailto:a@example.com');
});

test('markdown: no style attributes or event handlers anywhere (the page CSP forbids inline styles)', async () => {
  const files = [...(await readdir('docs/help')).map((f) => `docs/help/${f}`), 'docs/platforms.md', 'README.md'];
  for (const file of files) {
    const out = html(await readFile(file, 'utf8'));
    assert.doesNotMatch(out, /\sstyle=|\son[a-z]+=|<script|<iframe|javascript:/i, file);
  }
});

test('markdown: inline formatting', () => {
  assert.equal(renderInline('**bold** and *italic* and `co*de*`'), '<strong>bold</strong> and <em>italic</em> and <code>co*de*</code>');
  assert.equal(renderInline('2 * 3 * 4'), '2 * 3 * 4');
  assert.equal(renderInline('``a ` b``'), '<code>a ` b</code>');
  assert.equal(renderInline('[`--from`](#cli) flag'), '<a href="#cli"><code>--from</code></a> flag');
  assert.equal(renderInline('unclosed `tick'), 'unclosed `tick');
  assert.equal(renderInline('a [bracket] here'), 'a [bracket] here');
  assert.equal(renderInline('Tom & Jerry'), 'Tom &amp; Jerry');
});

test('markdown: headings get unique ids and are listed', () => {
  const { html: out, headings } = renderMarkdown('# Help\n## Cloudflare R2\n## Cloudflare R2\n### `--to` flag');
  assert.deepEqual(headings.map((h) => h.id), ['help', 'cloudflare-r2', 'cloudflare-r2-2', 'to-flag']);
  assert.deepEqual(headings.map((h) => h.level), [1, 2, 2, 3]);
  assert.match(out, /<h3 id="to-flag"><code>--to<\/code> flag<\/h3>/);
  assert.equal(slugify('Où: ça va?'), 'ou-ca-va');
});

test('markdown: paragraphs, lists, nested lists and code inside list items', () => {
  assert.equal(html('one\ntwo\n\nthree'), '<p>one two</p><p>three</p>');
  assert.equal(html('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(html('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
  assert.equal(html('- a\n  - a1\n  - a2\n- b'), '<ul><li>a<ul><li>a1</li><li>a2</li></ul></li><li>b</li></ul>');
  assert.equal(html('1. Do this:\n\n   ```json\n   {"a": 1}\n   ```\n2. Then that'), '<ol><li><p>Do this:</p><pre><code class="lang-json">{&quot;a&quot;: 1}</code></pre></li><li>Then that</li></ol>');
  assert.equal(html('- long item\n  continues here'), '<ul><li>long item continues here</li></ul>');
  assert.equal(html('text\n- list'), '<p>text</p><ul><li>list</li></ul>');
});

test('markdown: tables, with escaped pipes and code', () => {
  const out = html('| Field | How |\n| --- | :--: |\n| `a|b` | x \\| y |\n| only one |');
  assert.equal(out, '<div class="md-table"><table><thead><tr><th>Field</th><th>How</th></tr></thead><tbody><tr><td><code>a|b</code></td><td>x | y</td></tr><tr><td>only one</td><td></td></tr></tbody></table></div>');
});

test('markdown: quotes, rules and odd input', () => {
  assert.equal(html('> quoted\n> more'), '<blockquote><p>quoted more</p></blockquote>');
  assert.equal(html('---'), '<hr>');
  assert.equal(html(''), '');
  assert.equal(html(null), '');
  assert.equal(html('\r\n\r\nx\r\n'), '<p>x</p>');
  assert.equal(html('```\nnever closed'), '<pre><code>never closed</code></pre>');
  assert.equal(plainText('# T\n**b** [l](https://x) `c`'), 'T b l c');
});

test('help: every article exists, has a title and renders', async () => {
  const slugs = ARTICLES.map((a) => a.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const slug of slugs) {
    const article = await helpArticle(slug);
    assert.ok(article.title && article.title !== slug, slug);
    const { headings } = renderMarkdown(article.markdown);
    assert.equal(headings[0]?.level, 1, slug);
  }
  assert.equal((await helpArticle('what-moves')).title, 'What moves between each pair');
  assert.equal(await helpArticle('../package.json'), null);
  const index = await helpIndex();
  assert.equal(index.length, ARTICLES.length);
  assert.ok(index.every((a) => typeof a.summary === 'string' && !('markdown' in a)));
});

test('help: links between articles point at articles that exist', async () => {
  const slugs = new Set(ARTICLES.map((a) => a.slug));
  for (const { slug } of ARTICLES) {
    const { markdown } = await helpArticle(slug);
    for (const [, target] of markdown.matchAll(/\]\(\/help\/([a-z0-9-]+)/g)) assert.ok(slugs.has(target), `${slug} links to /help/${target}`);
  }
});

test('help: links to a section of an article point at a heading it has', async () => {
  const headings = new Map();
  for (const { slug } of ARTICLES) {
    const { markdown } = await helpArticle(slug);
    headings.set(slug, new Set([...markdown.matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, text]) => slugify(text.replace(/[`*]/g, '')))));
  }
  for (const { slug } of ARTICLES) {
    const { markdown } = await helpArticle(slug);
    for (const [, target, anchor] of markdown.matchAll(/\]\(\/help\/([a-z0-9-]+)#([a-z0-9-]+)\)/g)) assert.ok(headings.get(target)?.has(anchor), `${slug} links to /help/${target}#${anchor}`);
  }
});

test('help: the security questions and the fixes table can be found', async () => {
  const index = await helpIndex({ full: true });
  const security = index.find((a) => a.slug === 'security-faq');
  assert.equal(security.title, 'Security questions');
  for (const word of ['keychain', 'token', 'bookmark', 'MODELMOVER_TOKEN', 'forget-all']) assert.ok(security.markdown.includes(word), word);
  const fixes = index.find((a) => a.slug === 'troubleshooting').markdown;
  for (const symptom of ['Open Model Mover from the link in your terminal', 'Key not working', 'No such route', 'A copy is using this account']) assert.ok(fixes.includes(symptom), symptom);
  assert.match(index.find((a) => a.slug === 'faq').markdown, /\/help\/security-faq/);
});
