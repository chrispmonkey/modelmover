import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecentRoutes, routeSummary } from '../src/recent-routes.js';

test('recent routes: newest first, no repeats, five at most, kept across restarts', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mm-recent-')), 'recent-routes.json');
  const r = new RecentRoutes(file);
  for (const [s, d] of [['a', 'b'], ['c', 'd'], ['a', 'b'], ['e', 'f'], ['g', 'h'], ['i', 'j'], ['k', 'l']]) r.note(s, d);
  assert.deepEqual(r.list(), [
    { source: 'k', destination: 'l' },
    { source: 'i', destination: 'j' },
    { source: 'g', destination: 'h' },
    { source: 'e', destination: 'f' },
    { source: 'a', destination: 'b' },
  ]);
  assert.deepEqual(new RecentRoutes(file).list(), r.list(), 'read back after a restart');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))[0], { source: 'k', destination: 'l' }, 'ids only');
});

test('recent routes: only routes whose accounts still exist, never the one in use; bad input ignored', () => {
  const r = new RecentRoutes(null);
  r.note('a', 'b');
  r.note('c', 'd');
  r.note('x', 'x');
  r.note('../etc', 'd');
  r.note(null, 'd');
  assert.deepEqual(r.list({ exists: (id) => id !== 'a', current: null }), [{ source: 'c', destination: 'd' }]);
  assert.deepEqual(r.list({ current: { source: 'c', destination: 'd' } }), [{ source: 'a', destination: 'b' }]);

  const file = join(mkdtempSync(join(tmpdir(), 'mm-recent-')), 'recent-routes.json');
  writeFileSync(file, '{not json');
  assert.deepEqual(new RecentRoutes(file).list(), []);
  writeFileSync(file, JSON.stringify([{ source: 'ok', destination: 'fine' }, { source: 'bad id!', destination: 'x' }, 'junk']));
  assert.deepEqual(new RecentRoutes(file).list(), [{ source: 'ok', destination: 'fine' }]);
});

test('the route summary: a copy, not a move; the Sketchfab option is named only for Sketchfab', () => {
  assert.equal(routeSummary('Local folder', 'local'), 'A copy, not a move: nothing on Local folder is deleted, changed or unpublished.');
  assert.match(routeSummary('Sketchfab', 'sketchfab'), /^A copy, not a move: nothing on Sketchfab is deleted, changed or unpublished, unless you turn on “Make them downloadable just for this copy”\.$/);
});
