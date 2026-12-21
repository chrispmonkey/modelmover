// The engine as the desktop app starts it (in plain Node.js: no Electron needed): 127.0.0.1, a fresh
// secret that only a Bearer/cookie holder can use, the per-user records folder, and no keychain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultOutDir, startEngine } from '../lib/engine.js';

test('defaultOutDir: MODELMOVER_OUT, else ~/modelmover-export', () => {
  assert.equal(defaultOutDir({}, '/home/me'), join('/home/me', 'modelmover-export'));
  assert.equal(defaultOutDir({ MODELMOVER_OUT: ' /x ' }, '/home/me'), '/x');
});

test('startEngine: listens on 127.0.0.1 with its own secret, records in the state folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-desktop-engine-'));
  const env = { MODELMOVER_STATE_DIR: join(dir, 'state'), MODELMOVER_OUT: join(dir, 'out'), MODELMOVER_NO_KEYCHAIN: '1', MODELMOVER_DESKTOP_PORT: '47424' };
  const engine = await startEngine({ packaged: false, env, keychain: false, legacy: false });
  try {
    assert.equal(engine.origin, `http://127.0.0.1:${engine.port}`);
    assert.ok(engine.port >= 47424 && engine.port < 47444);
    assert.equal(engine.server.address().address, '127.0.0.1');
    assert.equal(engine.keychain, null);
    assert.equal(engine.recordsDir, join(dir, 'state', 'records'));
    assert.match(engine.secret, /^[A-Za-z0-9_-]{43}$/);
    assert.equal((await fetch(`${engine.origin}/api/session`)).status, 401);
    assert.equal((await fetch(`${engine.origin}/api/session`, { headers: { authorization: `Bearer ${engine.secret}` } })).status, 200);
    assert.equal((await fetch(`${engine.origin}/api/session`, { headers: { cookie: `mm_session_${engine.port}=${engine.secret}` } })).status, 200);
    assert.equal(engine.app.busy(), false);
    assert.deepEqual(await engine.switchBackOpen({ log: () => {} }), []);
  } finally {
    engine.server.closeAllConnections?.();
    engine.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
