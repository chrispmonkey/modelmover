// The OS keychain (src/keychain.js) against fake system tools: saving and reading back on each
// platform, secrets never in a command's arguments, a missing tool, a tool that never answers, odd
// characters, several accounts per platform, renaming, forgetting, and the environment winning. One real round trip on macOS,
// only with MODELMOVER_TEST_KEYCHAIN=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeychain, keychainDisabled, parseSecurityPassword, withSavedKeys } from '../src/keychain.js';
import { fakeKeychainSpawn } from './fakes.js';

const SERVICE = 'Model Mover Test';
const ODD = [
  'plain-secret-value',
  'with "double" and \'single\' quotes',
  'two\nlines',
  'trailing backslash \\',
  'unicode é ü 漢字 🔑',
  '$(rm -rf ~) `whoami` ; | & > <',
  'deadbeef', // looks like hex: must come back as text
  '  spaces inside  and tabs\there  ',
];

for (const platform of ['darwin', 'linux', 'win32']) {
  test(`${platform}: save, list, load and forget; secrets never in argv`, async () => {
    const fake = fakeKeychainSpawn(platform);
    const env = { PATH: '/usr/bin', HOME: '/home/test', LEPOLY_API_KEY: 'lp_from-the-env-file', SystemRoot: 'C:\\Windows' };
    const kc = createKeychain({ platform, spawn: fake.spawn, service: SERVICE, env, timeoutMs: 2000 });
    assert.equal(await kc.available(), true);

    let id;
    for (const [i, secret] of ODD.entries()) {
      const saved = await kc.save({ id, provider: 's3', label: 'Work bucket', who: 'AKID', credentials: { accessKeyId: `AKID${i}`, secretAccessKey: secret, bucket: 'models', region: 'auto' }, plain: ['accessKeyId', 'bucket', 'region'] });
      assert.equal(saved.ok, true, saved.error);
      assert.match(saved.id, /^acct-[0-9a-f]{12}$/);
      id ??= saved.id;
      assert.equal(saved.id, id, 'saving again under the same id updates the account');
      const back = await kc.load(id);
      assert.equal(back.ok, true);
      assert.deepEqual(back.account.credentials, { secretAccessKey: secret, accessKeyId: `AKID${i}`, bucket: 'models', region: 'auto' }, JSON.stringify(secret));
      assert.deepEqual([back.account.provider, back.account.label, back.account.who], ['s3', 'Work bucket', 'AKID']);
    }
    // A second account on the same platform.
    const second = await kc.save({ provider: 's3', label: 'Archive', credentials: { accessKeyId: 'AKIDTWO', secretAccessKey: 'second-secret' }, plain: ['accessKeyId'] });
    assert.notEqual(second.id, id);
    assert.equal((await kc.rename(id, 'Work, renamed')).ok, true);

    const list = await kc.list();
    assert.equal(list.ok, true);
    assert.deepEqual(list.accounts.map((a) => [a.provider, a.label]).sort(), [['s3', 'Archive'], ['s3', 'Work, renamed']]);
    assert.match(list.accounts[0].savedAt, /^\d{4}-\d\d-\d\dT/);
    assert.equal(JSON.stringify(list).includes('secret'), false, 'a listing carries ids, names and dates only');
    assert.equal((await kc.loadAll()).accounts.length, 2);

    // One item per secret field of each account, and an index (with the fields that aren't secret).
    const items = [...fake.store.keys()].map((k) => k.split('|')[1]).sort();
    assert.deepEqual(items, [`${id}:secretAccessKey`, `${second.id}:secretAccessKey`, 'index'].sort());
    assert.equal(fake.store.get(`${SERVICE}|index`).includes('second-secret'), false, 'no secret in the index');

    for (const call of fake.calls) {
      assert.equal(call.shell, false, 'never through a shell');
      const argv = call.args.join('\u0000');
      for (const secret of ODD) {
        assert.equal(argv.includes(secret), false, `${JSON.stringify(secret)} in argv of ${call.command}`);
        assert.equal(argv.includes(Buffer.from(secret).toString('hex')), false, 'not even as hex');
        assert.equal(argv.includes(Buffer.from(secret).toString('base64')), false, 'not even as base64');
      }
      assert.equal(call.env.LEPOLY_API_KEY, undefined, 'key-like variables are kept from the tool');
      assert.equal(call.env.PATH, '/usr/bin');
    }

    assert.equal((await kc.forget(id)).ok, true);
    assert.equal((await kc.load(id)).account, null);
    assert.deepEqual((await kc.list()).accounts.map((a) => a.id), [second.id]);
    assert.equal((await kc.forget(second.id)).ok, true);
    assert.deepEqual([...fake.store.keys()].map((k) => k.split('|')[1]), ['index']);
  });
}

test('darwin: the secret goes to `security -i` on stdin, as hex', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  await kc.save({ provider: 'lepoly', credentials: { key: 'lp_abc"def' } });
  const write = fake.calls.find((c) => c.args[0] === '-i' && c.input.includes(':key'));
  assert.equal(write.command, '/usr/bin/security');
  assert.deepEqual(write.args, ['-i']);
  assert.ok(write.input.includes(Buffer.from('lp_abc"def').toString('hex')));
  assert.equal(write.input.includes('lp_abc'), false, 'the command line itself carries hex only');
});

test('win32: PowerShell gets the script as -EncodedCommand and the secret on stdin, base64', async () => {
  const fake = fakeKeychainSpawn('win32');
  const kc = createKeychain({ platform: 'win32', spawn: fake.spawn, service: SERVICE, env: { SystemRoot: 'D:\\Win' } });
  await kc.save({ provider: 'meshy', credentials: { apiKey: 'msy_é"x' } });
  const write = fake.calls.find((c) => c.input.includes('"set"') && c.input.includes(':apiKey'));
  assert.equal(write.command, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(write.args.at(-2), '-EncodedCommand');
  assert.match(Buffer.from(write.args.at(-1), 'base64').toString('utf16le'), /CredWrite/);
  assert.equal(JSON.parse(write.input).value, Buffer.from('msy_é"x', 'utf8').toString('base64'));
});

test('a missing tool: not available, nothing saved, plain words, no throw', async () => {
  const fake = fakeKeychainSpawn('linux', { behave: () => 'missing' });
  const kc = createKeychain({ platform: 'linux', spawn: fake.spawn, service: SERVICE, env: {} });
  assert.equal(await kc.available(), false);
  const saved = await kc.save({ provider: 'polycam', credentials: { token: 'poly_secret-value' } });
  assert.equal(saved.ok, false);
  assert.match(saved.error, /isn’t available/);
  assert.deepEqual(await kc.loadAll(), { ok: false, error: saved.error, accounts: [], errors: {} });
  assert.equal((await kc.list()).accounts.length, 0);
  assert.equal(fake.store.size, 0);
});

test('a missing tool after the probe: the error names it, without the secret', async () => {
  let probed = false;
  const fake = fakeKeychainSpawn('linux', { behave: (call) => (call.args[0] === 'store' ? 'missing' : (probed = true, null)) });
  const kc = createKeychain({ platform: 'linux', spawn: fake.spawn, service: SERVICE, env: {} });
  const saved = await kc.save({ provider: 'polycam', credentials: { token: 'poly_secret-value' } });
  assert.ok(probed);
  assert.equal(saved.ok, false);
  assert.match(saved.error, /secret-tool isn’t on this computer/);
  assert.equal(saved.error.includes('poly_secret'), false);
});

test('a tool that never answers: killed at the time limit, reported, no throw', async () => {
  const fake = fakeKeychainSpawn('darwin', { behave: (call) => (call.args[0] === 'find-generic-password' ? 'hang' : null) });
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {}, timeoutMs: 60 });
  const loaded = await kc.loadAll();
  assert.equal(loaded.ok, false);
  assert.match(loaded.error, /didn’t answer within 0 seconds|didn’t answer within/);
  assert.ok(fake.calls.some((c) => c.child.killed), 'the hung tool is killed');
  // And the queue moves on: the next call isn't stuck behind it.
  const fake2 = fakeKeychainSpawn('darwin', { behave: () => 'hang' });
  const slow = createKeychain({ platform: 'darwin', spawn: fake2.spawn, service: SERVICE, env: {}, timeoutMs: 40 });
  assert.equal(await slow.available(), false);
  assert.equal((await slow.save({ provider: 'lepoly', credentials: { key: 'lp_x' } })).ok, false);
});

test('a refusal is explained without the tool’s output', async () => {
  const fake = fakeKeychainSpawn('darwin', { behave: (call) => (call.args[0] === '-i' ? { code: 36, stderr: `echo ${call.input}` } : null) });
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  const saved = await kc.save({ provider: 'lepoly', credentials: { key: 'lp_should-not-leak' } });
  assert.equal(saved.ok, false);
  assert.match(saved.error, /locked/);
  assert.equal(saved.error.includes('lp_should'), false);
  assert.equal(saved.error.includes(Buffer.from('lp_should-not-leak').toString('hex')), false);
});

test('forgetAll removes every item; a re-save drops fields no longer given', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  const { id } = await kc.save({ provider: 'dropbox', credentials: { refreshToken: 'r-token-value', appKey: 'appkey', appSecret: 'appsecret' }, plain: ['appKey'] });
  await kc.save({ id, provider: 'dropbox', credentials: { accessToken: 'sl.access-token' }, plain: ['appKey'] });
  assert.deepEqual((await kc.load(id)).account.credentials, { accessToken: 'sl.access-token' });
  assert.deepEqual([...fake.store.keys()].map((k) => k.split('|')[1]).sort(), [`${id}:accessToken`, 'index']);
  await kc.save({ provider: 'lepoly', credentials: { key: 'lp_one' } });
  assert.equal((await kc.forgetAll()).ok, true);
  assert.equal(fake.store.size, 0);
});

test('only plain names reach the tools', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  assert.equal((await kc.save({ provider: '../etc" -A', credentials: { key: 'x' } })).ok, false);
  assert.equal((await kc.save({ id: 'acct-x" -A "', provider: 'lepoly', credentials: { key: 'x' } })).ok, false);
  assert.equal((await kc.save({ provider: 'lepoly', credentials: { 'key" -A "': 'x' } })).ok, false, 'no usable field');
  assert.throws(() => createKeychain({ platform: 'darwin', spawn: fake.spawn, service: 'Bad" -A' }));
  assert.equal(fake.calls.some((c) => /-A/.test(c.input)), false);
});

test('renaming takes only an account id: __proto__ and friends pollute nothing', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  await kc.save({ provider: 'lepoly', credentials: { key: 'lp_one' } });
  for (const id of ['__proto__', 'constructor', 'toString']) assert.equal((await kc.rename(id, 'Polluted')).ok, false, id);
  assert.equal({}.label, undefined);
  assert.equal(Object.label, undefined);
  delete Object.prototype.label;
  delete Object.label;
});

test('turned off: --no-keychain, MODELMOVER_NO_KEYCHAIN, or disabled', async () => {
  assert.equal(keychainDisabled({ MODELMOVER_NO_KEYCHAIN: '1' }), true);
  assert.equal(keychainDisabled({ MODELMOVER_NO_KEYCHAIN: 'true' }), true);
  assert.equal(keychainDisabled({}, ['node', 'modelmover', '--no-keychain']), true);
  assert.equal(keychainDisabled({ MODELMOVER_NO_KEYCHAIN: '0' }), false);
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, disabled: true });
  assert.equal(await kc.available(), false);
  assert.match((await kc.save({ provider: 'lepoly', credentials: { key: 'lp_x' } })).error, /turned off/);
  assert.equal(fake.calls.length, 0, 'not even a probe');
  const other = createKeychain({ platform: 'aix', spawn: fake.spawn });
  assert.equal(await other.available(), false);
});

test('parseSecurityPassword: quoted, hex, empty, absent', () => {
  assert.equal(parseSecurityPassword('password: "abc def"\n'), 'abc def');
  assert.equal(parseSecurityPassword('password: "deadbeef"'), 'deadbeef');
  assert.equal(parseSecurityPassword(`password: 0x${Buffer.from('a"b\nc').toString('hex').toUpperCase()}  "a"b\\012c"`), 'a"b\nc');
  assert.equal(parseSecurityPassword('password: '), '');
  assert.equal(parseSecurityPassword('nothing here'), null);
});

test('the environment wins over saved keys; the newest saved account otherwise', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  await kc.save({ provider: 'lepoly', credentials: { key: 'lp_saved' } });
  await kc.save({ provider: 'sketchfab', label: 'Old', credentials: { token: 'sf-older-token' } });
  await new Promise((r) => setTimeout(r, 5));
  const newest = await kc.save({ provider: 'sketchfab', label: 'Studio', credentials: { token: 'sf-newest-token' } });
  await kc.save({ provider: 's3', credentials: { accessKeyId: 'AKIDSAVED', secretAccessKey: 's3-saved' }, plain: ['accessKeyId'] });
  const names = { lepoly: { key: ['LEPOLY_API_KEY'] }, sketchfab: { token: ['SKETCHFAB_API_TOKEN', 'SKETCHFAB_TOKEN'] }, s3: { accessKeyId: ['S3_ACCESS_KEY_ID'], secretAccessKey: ['S3_SECRET_ACCESS_KEY'] }, meshy: { apiKey: ['MESHY_API_KEY'] } };
  const env = { LEPOLY_API_KEY: 'lp_from-env', S3_ACCESS_KEY_ID: 'AKIDENV', MESHY_API_KEY: 'msy_env' };
  const { env: merged, sources, accounts } = await withSavedKeys(env, kc, names);
  assert.equal(merged.LEPOLY_API_KEY, 'lp_from-env');
  assert.equal(merged.S3_ACCESS_KEY_ID, 'AKIDENV');
  assert.equal(merged.S3_SECRET_ACCESS_KEY, undefined, 'a platform the environment sets takes nothing saved: accounts never mix');
  assert.equal(merged.SKETCHFAB_API_TOKEN, 'sf-newest-token');
  assert.deepEqual(sources, { lepoly: 'env', s3: 'env', meshy: 'env', sketchfab: 'keychain' });
  assert.deepEqual(accounts.sketchfab, { id: newest.id, label: 'Studio' });
  assert.equal(env.SKETCHFAB_API_TOKEN, undefined, 'the given environment is left as it was');
  const byOtherName = await withSavedKeys({ SKETCHFAB_TOKEN: 'sf-env-old-name' }, kc, names);
  assert.equal(byOtherName.env.SKETCHFAB_API_TOKEN, undefined, 'a token under its other name counts as set');
  assert.deepEqual((await withSavedKeys({}, null, names)).sources, {});
});

// A real round trip with the login keychain, under a test service name, cleaned up after.
test('macOS: a real round trip with /usr/bin/security', { skip: process.platform !== 'darwin' || process.env.MODELMOVER_TEST_KEYCHAIN !== '1' }, async () => {
  const kc = createKeychain({ service: 'Model Mover Test Round Trip', timeoutMs: 20000 });
  try {
    assert.equal(await kc.available(), true);
    const secret = 'dummy "not real" key\nline two é 🔑 \\ deadbeef';
    const s3 = await kc.save({ provider: 's3', label: 'Dummy', credentials: { accessKeyId: 'AKIDDUMMY', secretAccessKey: secret, bucket: 'dummy-bucket' }, plain: ['accessKeyId', 'bucket'] });
    assert.equal(s3.ok, true, s3.error);
    const lp = await kc.save({ provider: 'lepoly', credentials: { key: 'deadbeef' } });
    assert.equal(lp.ok, true, lp.error);
    assert.deepEqual((await kc.list()).accounts.map((a) => a.provider).sort(), ['lepoly', 's3']);
    assert.deepEqual((await kc.load(s3.id)).account.credentials, { secretAccessKey: secret, accessKeyId: 'AKIDDUMMY', bucket: 'dummy-bucket' });
    assert.equal((await kc.load(lp.id)).account.credentials.key, 'deadbeef');
    assert.equal((await kc.rename(s3.id, 'Renamed')).ok, true);
    assert.equal((await kc.forget(lp.id)).ok, true);
    assert.deepEqual((await kc.list()).accounts.map((a) => a.label), ['Renamed']);
  } finally {
    assert.equal((await kc.forgetAll()).ok, true);
    assert.deepEqual((await kc.list()).accounts, []);
  }
});
