// The setup page's side of the app: nothing happens until asked, choices are kept, and only the
// actions that exist can be run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSetup, SETTINGS } from '../lib/setup.js';

const make = async (over = {}) => {
  const file = over.file ?? join(await mkdtemp(join(tmpdir(), 'mm-setup-')), 'sub', 'setup.json');
  const calls = [];
  const setup = createSetup({
    file,
    platform: 'darwin',
    home: '/home/x',
    includeProtected: () => calls.push('include'),
    notify: async () => (calls.push('notify'), 'sent'),
    openSettings: async (url) => calls.push(url),
    list: async (dir) => {
      calls.push(dir);
      if (dir.endsWith('Desktop')) throw Object.assign(new Error('no'), { code: 'EPERM' });
      if (dir.endsWith('Documents')) throw Object.assign(new Error('none'), { code: 'ENOENT' });
      return [];
    },
    ...over,
  });
  await setup.load();
  return { setup, calls, file };
};

test('a first run: not welcomed, and nothing has been touched', async () => {
  const { setup, calls } = await make();
  assert.equal(setup.seen(), false);
  assert.deepEqual(setup.state(), { platform: 'darwin', welcomed: false, oldRecords: false, folders: null });
  assert.deepEqual(calls, []);
});

test('done is remembered; it turns nothing else on', async () => {
  const { setup, calls, file } = await make();
  await setup.act('done');
  const again = await make({ file });
  assert.equal(again.setup.seen(), true);
  assert.equal(again.setup.state().oldRecords, false);
  assert.deepEqual([...calls, ...again.calls], []);
});

test('the protected folders are listed only when asked, and the answers are reported', async () => {
  const { setup, calls, file } = await make();
  const after = await setup.act('old-records');
  assert.deepEqual(after.folders, [{ name: 'Downloads', access: 'allowed' }, { name: 'Desktop', access: 'refused' }, { name: 'Documents', access: 'missing' }]);
  assert.ok(calls.includes('include'));
  assert.equal((await make({ file })).setup.state().oldRecords, true);
});

test('a notification is sent only by its action', async () => {
  const { setup, calls } = await make();
  assert.equal((await setup.act('notify')).notification, 'sent');
  assert.deepEqual(calls, ['notify']);
});

test('settings pages are fixed addresses; unknown actions and other platforms get none', async () => {
  const mac = await make();
  await mac.setup.act('notification-settings');
  assert.deepEqual(mac.calls, [SETTINGS.darwin['notification-settings']]);
  for (const name of ['nope', '__proto__', 'toString', undefined, 'x-apple.systempreferences:']) assert.equal(await mac.setup.act(name), null, String(name));
  const linux = await make({ platform: 'linux' });
  for (const name of ['old-records', 'folder-settings', 'notification-settings']) assert.equal(await linux.setup.act(name), null, name);
  assert.deepEqual(linux.calls, []);
});
