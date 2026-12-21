// `modelmover remote …` (src/remote-cli.js) against a remote listening in this process, as a running
// app's would: on / off followed by the listener, pairing from the terminal's QR code, the list of
// phones, and revoking, which closes the phone's connections in the "app".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createRemote, RemoteStore } from '../src/remote.js';
import { runRemoteCommand } from '../src/remote-cli.js';
import { pairFrom, phoneEvents, phoneRequest } from './remote-phone.js';

let root;
let dir;
let remote;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'mm-remote-cli-'));
  dir = join(root, 'remote');
  remote = createRemote({ dir, hosts: ['127.0.0.1'], port: 0, name: 'CLI test' });
});

after(async () => {
  await remote.close();
  await rm(root, { recursive: true, force: true });
});

const run = async (action, extra = {}) => {
  const lines = [];
  const code = await runRemoteCommand({ action, dir, print: (l) => lines.push(l), waitMs: 3000, ...extra });
  return { code, text: lines.join('\n') };
};
const until = async (check, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await check()) return true;
  return false;
};

test('off at first; `remote on` turns the running app’s listener on, `remote off` turns it off', async () => {
  let r = await run('status');
  assert.match(r.text, /Phone remote is off\.\nNo phone is paired yet/);
  await assert.rejects(run('pair'), /Phone remote is off/);
  r = await run('on');
  assert.equal(r.code, 0);
  assert.match(r.text, /the running app listens at 127\.0\.0\.1:\d+/);
  assert.ok(remote.listening);
  r = await run('status');
  assert.match(r.text, /Phone remote is on\.\nThe running app listens at 127\.0\.0\.1:\d+ \(certificate ([0-9A-F]{2}:){7}[0-9A-F]{2}…\)/);
  r = await run('off');
  assert.match(r.text, /Phone remote is off\. Paired phones stay paired/);
  assert.equal(remote.listening, null);
  await assert.rejects(run('pair'), /Phone remote is off/);
  await run('on');
  assert.ok(remote.listening);
});

test('`remote pair` shows a QR code, the phone pairs with it, and the terminal says so', async () => {
  let uri;
  const pairing = run('pair', { onOffer: (u) => (uri = u) });
  assert.ok(await until(() => uri));
  const phone = await pairFrom(uri, { name: 'Terminal phone', platform: 'android' });
  assert.equal(phone.status, 201, phone.text);
  const r = await pairing;
  assert.equal(r.code, 0);
  assert.match(r.text, /\x1b\[47m\x1b\[30m[ ▀▄█]+\x1b\[0m/, 'a QR code drawn for the terminal');
  assert.match(r.text, /Scan this with the Model Mover app on your phone \(same Wi-Fi as this computer\)/);
  assert.match(r.text, /Paired with Terminal phone\./);
  assert.equal(r.text.includes(new URL(uri).searchParams.get('c')), false, 'the code is not printed as text');
  const audit = new RemoteStore(dir).auditLines();
  assert.ok(audit.some((l) => l.event === 'offer-created' && l.by === 'cli'));
  assert.ok(audit.some((l) => l.event === 'paired' && l.name === 'Terminal phone'));
});

test('`remote pair` cancelled with Ctrl+C: the code stops working', async () => {
  let uri;
  const controller = new AbortController();
  const pairing = run('pair', { onOffer: (u) => (uri = u), signal: controller.signal });
  assert.ok(await until(() => uri));
  controller.abort();
  const r = await pairing;
  assert.equal(r.code, 1);
  assert.match(r.text, /Cancelled: that code no longer works/);
  const phone = await pairFrom(uri);
  assert.deepEqual([phone.status, phone.data.error.code], [410, 'PAIRING_EXPIRED']);
});

test('`remote devices` lists the phones; `remote revoke` removes one and the app closes its connections', async () => {
  let r = await run('devices');
  assert.match(r.text, /^[A-Za-z0-9_-]{22} {2}Terminal phone {2}android · paired /m);
  const device = new RemoteStore(dir).devices()[0];
  // Pair a second phone to revoke, and follow its events.
  let uri;
  const pairing = run('pair', { onOffer: (u) => (uri = u) });
  await until(() => uri);
  const second = await pairFrom(uri, { name: 'Spare phone' });
  await pairing;
  const target = { host: '127.0.0.1', port: remote.listening.port, pin: remote.pin };
  const events = await phoneEvents({ ...target, token: second.token });
  await events.waitFor((e) => e.event === 'hello');

  await assert.rejects(run('revoke'), /Say which phone/);
  await assert.rejects(run('revoke', { target: 'nobody' }), /No paired phone has the id or name "nobody"/);
  r = await run('revoke', { target: 'spare phone' });
  assert.match(r.text, /Removed Spare phone\. It can’t reach this computer any more; its connections are closed\./);
  await events.waitFor((e) => e.event === 'revoked' && e.data.reason === 'revoked');
  assert.equal((await phoneRequest({ ...target, path: '/v1/status', token: second.token })).status, 401);
  r = await run('revoke', { target: device.id });
  assert.match(r.text, /Removed Terminal phone/);
  r = await run('devices');
  assert.match(r.text, /No phone is paired/);
});

test('the real command line: `modelmover remote status` reads MODELMOVER_STATE_DIR; unknown actions are usage errors', async () => {
  const bin = new URL('../bin/modelmover.js', import.meta.url).pathname;
  const env = { ...process.env, MODELMOVER_STATE_DIR: root, MODELMOVER_NO_KEYCHAIN: '1' };
  const { stdout } = await promisify(execFile)(process.execPath, [bin, 'remote', 'status'], { env, cwd: root });
  assert.match(stdout, /Phone remote is on\.\nThe running app listens at 127\.0\.0\.1:/);
  const failed = await promisify(execFile)(process.execPath, [bin, 'remote', 'sideways'], { env, cwd: root }).catch((error) => error);
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /Use remote status, remote on, remote off, remote pair, remote devices or remote revoke/);
});
