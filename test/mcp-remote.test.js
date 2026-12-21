// The MCP server's phone remote tools: list_phone_remotes (names and dates, never a token) and
// revoke_phone_remote (only takes access away). Pairing and turning the remote on are not tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpServer, TOOLS } from '../src/mcp.js';
import { RemoteStore } from '../src/remote.js';
import { checked } from './json-schema.js';

function server(options) {
  const waiting = new Map();
  const s = createMcpServer({ env: {}, outDir: '/tmp/never-written', log: () => {}, send: (m) => waiting.get(m.id)?.(m), loadKeys: async () => ({ env: {}, sources: {}, accounts: {}, choices: {}, errors: {} }), ...options });
  let next = 0;
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      s.handle({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
  return { call: async (name, args = {}) => checked(name, (await request('tools/call', { name, arguments: args })).result) };
}

test('list_phone_remotes and revoke_phone_remote work on the remote folder; no tool pairs or turns it on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-mcp-remote-'));
  try {
    const store = new RemoteStore(dir);
    const hash = 'ab'.repeat(32);
    store.changeDevices(() => [
      { id: 'A'.repeat(22), name: 'Chris’s iPhone', platform: 'ios', tokenHash: hash, pairedAt: '2026-12-21T10:00:00.000Z', lastSeenAt: null, envelope: { d2p: 'secret-envelope-key' } },
      { id: 'B'.repeat(22), name: 'Tablet', platform: 'android', tokenHash: hash, pairedAt: '2026-12-21T11:00:00.000Z', lastSeenAt: null },
    ]);
    const s = server({ remoteDir: dir });
    let r = await s.call('list_phone_remotes');
    assert.deepEqual([r.data.enabled, r.data.listening, r.data.devices.map((d) => d.name)], [false, false, ['Chris’s iPhone', 'Tablet']]);
    const text = JSON.stringify(r);
    assert.equal(text.includes(hash), false, 'no token hash');
    assert.equal(text.includes('secret-envelope-key'), false, 'no envelope key');

    r = await s.call('revoke_phone_remote', { device: 'tablet' });
    assert.deepEqual(r.data.revoked, { id: 'B'.repeat(22), name: 'Tablet' });
    assert.deepEqual(store.devices().map((d) => d.name), ['Chris’s iPhone']);
    assert.ok(store.auditLines().some((l) => l.event === 'revoked' && l.by === 'mcp' && l.name === 'Tablet'));
    r = await s.call('revoke_phone_remote', { device: 'nobody' });
    assert.equal(r.isError, true);
    assert.match(r.data.error ?? JSON.stringify(r.data), /No paired phone has the id or name "nobody"/);

    const annotations = Object.fromEntries(TOOLS.map((t) => [t.name, t.annotations]));
    assert.equal(annotations.list_phone_remotes.readOnlyHint, true);
    assert.equal(annotations.revoke_phone_remote.destructiveHint, true);
    assert.equal(TOOLS.some((t) => /pair|enable|remote_on|turn_on/.test(t.name) && t.name !== 'list_phone_remotes'), false, 'nothing pairs or turns it on');

    // A server without a remote folder says so.
    r = await server().call('list_phone_remotes');
    assert.equal(r.isError, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
