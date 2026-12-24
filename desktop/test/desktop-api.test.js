// /api/desktop on the engine, and what the app looks at before anyone has said yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { isProtected, startEngine } from '../lib/engine.js';

test('which folders macOS asks about', () => {
  assert.ok(isProtected(join(homedir(), 'Downloads', 'modelmover-export')));
  assert.ok(isProtected(join(homedir(), 'Documents', 'sketchfab-export')));
  assert.equal(isProtected(join(homedir(), 'modelmover-export')), false);
  assert.equal(isProtected(join(homedir(), 'Downloads-old', 'x')), false);
});

const start = async (desktop) => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-desk-'));
  return startEngine({ packaged: false, env: { MODELMOVER_STATE_DIR: dir, MODELMOVER_OUT: join(dir, 'out'), MODELMOVER_NO_KEYCHAIN: '1' }, keychain: false, legacy: false, desktop });
};
const call = (engine, { cookie = true, body, headers = {} } = {}) =>
  fetch(`${engine.origin}/api/desktop`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(cookie ? { cookie: `mm_session_${engine.port}=${engine.secret}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const stop = (engine) => (engine.server.closeAllConnections(), engine.server.close());

test('/api/desktop: behind the session, this origin only, known actions only', async () => {
  const ran = [];
  const engine = await start({ state: () => ({ platform: 'darwin' }), act: async (name) => (name === 'done' ? (ran.push(name), { ok: true }) : null) });
  try {
    assert.equal((await call(engine, { cookie: false })).status, 401);
    assert.deepEqual(await (await call(engine)).json(), { platform: 'darwin' });
    assert.equal((await call(engine, { body: { action: 'done' }, headers: { origin: 'https://example.com' } })).status, 403);
    assert.equal((await call(engine, { body: { action: 'format-disk' } })).status, 400);
    assert.deepEqual(ran, []);
    assert.equal((await call(engine, { body: { action: 'done' } })).status, 200);
    assert.deepEqual(ran, ['done']);
    assert.equal((await fetch(`${engine.origin}/welcome`, { headers: { cookie: `mm_session_${engine.port}=${engine.secret}` } })).status, 200);
  } finally {
    stop(engine);
  }
});

test('without the desktop app there is no such route', async () => {
  const engine = await start(null);
  try {
    assert.equal((await call(engine)).status, 404);
  } finally {
    stop(engine);
  }
});
