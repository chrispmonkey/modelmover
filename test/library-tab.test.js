// The Library tab follows the lepoly accounts held, not the pair: none with no lepoly account, the
// lepoly side's account when there is one, else the default one; named after it when there are several.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { libraryTabLabel } from '../web/ui.js';
import { AUTH, SESSION, startFakes } from './fakes.js';

let fakes;
let root;
let server;
let base;

before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-libtab-'));
  await mkdir(join(root, 'in'), { recursive: true });
  await writeFile(join(root, 'in', 'chair.glb'), Buffer.alloc(64, 1));
  const app = createApp({ sessionToken: SESSION, outDir: join(root, 'state'), env: {}, bases: { lepoly: `${fakes.base}/lp` } });
  let port;
  ({ server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000)));
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: { ...AUTH, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const library = async () => (await call('GET', '/api/session')).data.library;

test('the tab name: "lepoly library" with one lepoly account, whose library it is with several', () => {
  assert.equal(libraryTabLabel({ label: 'Space', several: false }), 'lepoly library');
  assert.equal(libraryTabLabel({ label: 'Studio North', several: true }), 'Library · Studio North');
  assert.equal(libraryTabLabel({ label: null, several: true }), 'lepoly library');
});

test('the Library tab follows the lepoly accounts held, whatever the pair', async () => {
  // Local folder → local folder, no lepoly account: no tab, and the lepoly routes refuse.
  for (const side of ['source', 'destination']) {
    const r = await call('POST', '/api/connections', { side, provider: 'local', credentials: { path: join(root, side === 'source' ? 'in' : 'out') } });
    assert.equal(r.data.ok, true, JSON.stringify(r.data));
  }
  assert.equal((await call('GET', '/api/session')).data.pair, 'transfer');
  assert.equal(await library(), null);
  assert.equal((await call('GET', '/api/lepoly/libraries')).status, 401);

  // A lepoly account held, though neither side is lepoly: the tab shows its library.
  const first = await call('POST', '/api/accounts/add', { provider: 'lepoly', credentials: { key: 'lp_fake-key-for-tests' } });
  assert.equal(first.data.ok, true, JSON.stringify(first.data));
  assert.deepEqual(await library(), { account: first.data.account, label: 'Space', several: false });
  const listed = await call('GET', '/api/lepoly/libraries');
  assert.equal(listed.status, 200);
  assert.equal(listed.data.data[0].id, 'L1');

  // A second lepoly account: the tab says whose library it shows.
  const second = await call('POST', '/api/accounts/add', { provider: 'lepoly', credentials: { key: 'lp_studio-key-for-tests' } });
  assert.equal(second.data.ok, true, JSON.stringify(second.data));
  assert.notEqual(second.data.account, first.data.account);
  assert.equal((await library()).several, true);

  // lepoly as the destination: the tab shows that account's library.
  const used = await call('POST', '/api/accounts/use', { account: second.data.account, side: 'destination' });
  assert.equal(used.data.ok, true, JSON.stringify(used.data));
  assert.deepEqual(await library(), { account: second.data.account, label: 'Studio', several: true });
  await call('POST', '/api/accounts/use', { account: first.data.account, side: 'destination' });
  assert.equal((await library()).label, 'Space');

  // Back to local → local, with both lepoly accounts forgotten: the tab goes.
  const local = await call('POST', '/api/connections', { side: 'destination', provider: 'local', credentials: { path: join(root, 'out') } });
  assert.equal(local.data.ok, true, JSON.stringify(local.data));
  for (const account of [first.data.account, second.data.account]) {
    const forgot = await call('POST', '/api/accounts/forget', { account });
    assert.notEqual(forgot.data.ok, false, JSON.stringify(forgot.data));
  }
  assert.equal(await library(), null);
});
