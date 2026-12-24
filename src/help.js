// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The in-app help: markdown articles in docs/help/ (and docs/platforms.md for what moves between each
// pair), served as text. The browser renders them with web/markdown.js, which escapes everything.

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');

/** The articles, in reading order. `file` is relative to docs/. */
export const ARTICLES = [
  { slug: 'getting-started', file: 'help/getting-started.md', group: 'Start here' },
  { slug: 'desktop-permissions', file: 'help/desktop-permissions.md', group: 'Start here' },
  { slug: 'connect-sketchfab', file: 'help/connect-sketchfab.md', group: 'Connecting' },
  { slug: 'connect-lepoly', file: 'help/connect-lepoly.md', group: 'Connecting' },
  { slug: 'connect-local', file: 'help/connect-local.md', group: 'Connecting' },
  { slug: 'connect-s3', file: 'help/connect-s3.md', group: 'Connecting' },
  { slug: 'connect-scenario', file: 'help/connect-scenario.md', group: 'Connecting' },
  { slug: 'connect-polycam', file: 'help/connect-polycam.md', group: 'Connecting' },
  { slug: 'connect-echo3d', file: 'help/connect-echo3d.md', group: 'Connecting' },
  { slug: 'connect-fab', file: 'help/connect-fab.md', group: 'Connecting' },
  { slug: 'connect-cgtrader', file: 'help/connect-cgtrader.md', group: 'Connecting' },
  { slug: 'connect-aps', file: 'help/connect-aps.md', group: 'Connecting' },
  { slug: 'connect-huggingface', file: 'help/connect-huggingface.md', group: 'Connecting' },
  { slug: 'connect-cesium', file: 'help/connect-cesium.md', group: 'Connecting' },
  { slug: 'connect-meshy', file: 'help/connect-meshy.md', group: 'Connecting' },
  { slug: 'connect-tripo', file: 'help/connect-tripo.md', group: 'Connecting' },
  { slug: 'connect-rodin', file: 'help/connect-rodin.md', group: 'Connecting' },
  { slug: 'connect-gdrive', file: 'help/connect-gdrive.md', group: 'Connecting' },
  { slug: 'connect-dropbox', file: 'help/connect-dropbox.md', group: 'Connecting' },
  { slug: 'connect-unity', file: 'help/connect-unity.md', group: 'Connecting' },
  { slug: 'connect-thingiverse', file: 'help/connect-thingiverse.md', group: 'Connecting' },
  { slug: 'connect-myminifactory', file: 'help/connect-myminifactory.md', group: 'Connecting' },
  { slug: 'keys', file: 'help/keys.md', group: 'Connecting', title: 'Keeping your keys' },
  { slug: 'mcp', file: 'help/mcp.md', group: 'Connecting', title: 'From an AI assistant (MCP)' },
  { slug: 'what-moves', file: 'platforms.md', group: 'Moving', title: 'What moves between each pair' },
  { slug: 'limits-and-plans', file: 'help/limits-and-plans.md', group: 'Moving' },
  { slug: 'optimized-full-quality', file: 'help/optimized-full-quality.md', group: 'Moving' },
  { slug: 'lepoly-library', file: 'help/lepoly-library.md', group: 'Using the app' },
  { slug: 'viewer', file: 'help/viewer.md', group: 'Using the app' },
  { slug: 'phone-remote', file: 'help/phone-remote.md', group: 'Using the app' },
  { slug: 'troubleshooting', file: 'help/troubleshooting.md', group: 'When something goes wrong' },
  { slug: 'privacy-security', file: 'help/privacy-security.md', group: 'When something goes wrong' },
  { slug: 'security-faq', file: 'help/security-faq.md', group: 'When something goes wrong' },
  { slug: 'faq', file: 'help/faq.md', group: 'When something goes wrong' },
  { slug: 'cli', file: 'help/cli.md', group: 'Reference' },
];

const cache = new Map();

/** One article: { slug, title, group, markdown }, or null for an unknown slug. */
export async function helpArticle(slug) {
  const entry = ARTICLES.find((a) => a.slug === slug);
  if (!entry) return null;
  if (!cache.has(slug)) {
    const markdown = await readFile(join(DOCS, entry.file), 'utf8');
    const title = entry.title ?? /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? slug;
    // docs/platforms.md has its own title; the help shows it under the article's.
    cache.set(slug, { slug, title, group: entry.group, markdown: entry.title ? markdown.replace(/^#\s+.+\n/, `# ${entry.title}\n`) : markdown });
  }
  return cache.get(slug);
}

/** Every article, with its text when `full` (for searching in the browser). */
export async function helpIndex({ full = false } = {}) {
  const articles = await Promise.all(ARTICLES.map((a) => helpArticle(a.slug)));
  return articles.map(({ slug, title, group, markdown }) => ({ slug, title, group, summary: summaryOf(markdown), ...(full ? { markdown } : {}) }));
}

/** The first paragraph, as plain text. */
function summaryOf(markdown) {
  const paragraph = markdown
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .find((block) => block && !/^(#|\||```|[-*>]|\d+\.)/.test(block));
  return (paragraph ?? '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 200);
}
