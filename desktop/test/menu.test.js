import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flatten, menuTemplate, REPO_URL } from '../lib/menu.js';

const calls = [];
const actions = new Proxy({}, { get: (_t, name) => (name === 'checkForUpdates' ? null : (...args) => calls.push([name, ...args])) });

test('macOS: the app menu with standard roles, About, and no Quit in File', () => {
  const items = flatten(menuTemplate({ platform: 'darwin', actions }));
  const roles = items.map((i) => i.role).filter(Boolean);
  for (const role of ['about', 'services', 'hide', 'hideOthers', 'unhide', 'quit', 'close', 'editMenu', 'windowMenu', 'help', 'togglefullscreen']) assert.ok(roles.includes(role), role);
  assert.equal(roles.includes('toggleDevTools'), false, 'no devtools in a release');
  assert.equal(items.some((i) => i.label === 'Check for Updates…'), false, 'no update item when updates are off');
});

test('Windows and Linux: Quit in File, About in Help', () => {
  for (const platform of ['win32', 'linux']) {
    const items = flatten(menuTemplate({ platform, actions }));
    assert.equal(items.some((i) => i.role === 'about'), false);
    const about = items.find((i) => i.label === 'About Model Mover');
    assert.ok(about, platform);
    about.click();
    assert.deepEqual(calls.at(-1), ['about']);
    assert.ok(items.some((i) => i.role === 'quit'));
  }
});

test('Open Export Folder, Help and the links call their actions', () => {
  const items = flatten(menuTemplate({ platform: 'darwin', actions, devTools: true }));
  const open = items.find((i) => i.label === 'Open Export Folder');
  assert.equal(open.accelerator, 'CmdOrCtrl+Shift+E');
  open.click();
  assert.deepEqual(calls.at(-1), ['openExportFolder']);
  items.find((i) => i.label === 'Model Mover Help').click();
  assert.deepEqual(calls.at(-1), ['showHelp']);
  items.find((i) => i.label === 'Permissions and Setup…').click();
  assert.deepEqual(calls.at(-1), ['showWelcome']);
  items.find((i) => i.label === 'Report a Problem').click();
  assert.deepEqual(calls.at(-1), ['openExternal', `${REPO_URL}/issues`]);
  assert.ok(items.some((i) => i.role === 'toggleDevTools'), 'devtools in development');
  const withUpdates = flatten(menuTemplate({ platform: 'darwin', actions: { ...Object.fromEntries(['openExportFolder', 'openRecordsFolder', 'showHelp', 'about', 'openExternal'].map((n) => [n, () => {}])), checkForUpdates: () => calls.push(['update']) } }));
  withUpdates.find((i) => i.label === 'Check for Updates…').click();
  assert.deepEqual(calls.at(-1), ['update']);
});
