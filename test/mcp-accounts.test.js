// The MCP server's saved accounts: list_accounts, choosing one per side, keys loaded in the
// background, a keychain that isn't there, and get_sketchfab_scene. Driven through createMcpServer
// with a fake keychain, so the keychain of the person running the tests is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMcpServer, inMcpWords } from '../src/mcp.js';
import { checked, schemaProblems } from './json-schema.js';

const SECRET_A = 'sf-secret-token-studio-aaaa';
const SECRET_B = 'sf-secret-token-home-bbbb';
const S3_SECRET = 's3-secret-access-key-cccc';

/** What withSavedKeys would return for two Sketchfab accounts and one S3 account (bucket saved too). */
function savedKeys(overrides = {}) {
  return {
    env: { SKETCHFAB_API_TOKEN: SECRET_A, S3_ACCESS_KEY_ID: 'AKIDSAVED', S3_SECRET_ACCESS_KEY: S3_SECRET },
    sources: { sketchfab: 'keychain', s3: 'keychain' },
    accounts: { sketchfab: { id: 'acct-aaaaaa', label: 'Studio' }, s3: { id: 'acct-cccccc', label: null } },
    choices: {
      sketchfab: [
        { id: 'acct-aaaaaa', label: 'Studio', savedAt: '2026-12-02T00:00:00Z', credentials: { token: SECRET_A } },
        { id: 'acct-bbbbbb', label: 'Home', savedAt: '2026-12-01T00:00:00Z', credentials: { token: SECRET_B } },
      ],
      s3: [{ id: 'acct-cccccc', label: null, savedAt: '2026-12-01T00:00:00Z', credentials: { accessKeyId: 'AKIDSAVED', secretAccessKey: S3_SECRET, bucket: 'saved-bucket' } }],
    },
    errors: {},
    ...overrides,
  };
}

/** A keychain that counts its reads. `secrets` holds the keys of accounts load() can read. */
const fakeKeychain = (accounts, { available = true, error, secrets = {} } = {}) => {
  const kc = {
    where: 'in a test keychain',
    reads: { list: 0, load: [] },
    accounts,
    available: async () => available,
    list: async () => {
      kc.reads.list++;
      return error ? { ok: false, accounts: [], error } : { ok: true, accounts: kc.accounts.map((a) => ({ ...a })) };
    },
    load: async (id) => {
      kc.reads.load.push(id);
      const a = kc.accounts.find((x) => x.id === id);
      return a && secrets[id] ? { ok: true, account: { ...a, credentials: secrets[id] } } : { ok: false, account: null, error: 'Part of a saved key is missing.' };
    },
  };
  return kc;
};
const LISTED = [
  { id: 'acct-aaaaaa', provider: 'sketchfab', label: 'Studio', who: 'ann', savedAt: '2026-12-02T00:00:00Z' },
  { id: 'acct-bbbbbb', provider: 'sketchfab', label: 'Home', who: 'ann2', savedAt: '2026-12-01T00:00:00Z' },
  { id: 'acct-cccccc', provider: 's3', label: null, who: null, savedAt: '2026-12-01T00:00:00Z' },
  { id: 'acct-dddddd', provider: 'lepoly', label: 'New', who: null, savedAt: '2026-12-03T00:00:00Z' }, // saved after start
];

function server(options) {
  const sent = [];
  const waiting = new Map();
  const s = createMcpServer({
    env: {},
    outDir: '/tmp/never-written',
    log: () => {},
    send: (message) => {
      sent.push(message);
      waiting.get(message.id)?.(message);
    },
    ...options,
  });
  let next = 0;
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      s.handle({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
  const call = async (name, args = {}) => checked(name, (await request('tools/call', { name, arguments: args })).result);
  return { request, call, sent, handle: (m) => s.handle(m), jobs: s.jobs };
}

test('the handshake does not wait for the keychain; tool calls do', async () => {
  let release;
  const loading = new Promise((resolve) => (release = resolve));
  const s = server({ loadKeys: () => loading, keychain: fakeKeychain(LISTED) });
  const init = await s.request('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.equal((await s.request('tools/list')).result.tools.length, 11);
  let answered = false;
  const pending = s.call('list_platforms').then((r) => ((answered = true), r));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(answered, false, 'a tool call waits for the saved keys');
  release(savedKeys());
  const platforms = (await pending).data.platforms;
  const sketchfab = platforms.find((p) => p.id === 'sketchfab');
  assert.equal(sketchfab.keysFrom, 'keychain');
  assert.equal(sketchfab.chooseAccount, true, 'several saved: the assistant is told to choose');
  assert.equal(platforms.find((p) => p.id === 'local').keysFrom, null, 'a folder needs no keys, so they come from nowhere');
  assert.equal(platforms.find((p) => p.id === 'local').keysSet, true);
});

test('list_accounts: names, platform, origin and status, never a key', async () => {
  const s = server({ env: { LEPOLY_API_KEY: 'lp_env-secret-value' }, loadKeys: async () => ({ ...savedKeys(), env: { ...savedKeys().env, LEPOLY_API_KEY: 'lp_env-secret-value' }, sources: { ...savedKeys().sources, lepoly: 'env' } }), keychain: fakeKeychain(LISTED) });
  const r = await s.call('list_accounts');
  const text = JSON.stringify(r);
  for (const secret of [SECRET_A, SECRET_B, S3_SECRET, 'lp_env-secret-value', 'saved-bucket']) assert.equal(text.includes(secret), false, secret);
  const byId = Object.fromEntries(r.data.accounts.map((a) => [a.id ?? `env:${a.platform}`, a]));
  assert.deepEqual([byId['acct-aaaaaa'].name, byId['acct-aaaaaa'].platform, byId['acct-aaaaaa'].origin, byId['acct-aaaaaa'].status, byId['acct-aaaaaa'].who], ['Studio', 'sketchfab', 'keychain', 'ready', 'ann']);
  assert.equal(byId['acct-aaaaaa'].usedWithoutNaming, false, 'one of two: it must be named');
  assert.equal(byId['acct-cccccc'].usedWithoutNaming, true);
  assert.equal(byId['acct-dddddd'].status, 'environment wins', 'the environment sets lepoly');
  assert.deepEqual(byId['env:lepoly'], { id: null, name: null, platform: 'lepoly', platformName: 'lepoly', who: null, origin: 'env', status: 'ready', variables: ['LEPOLY_API_KEY'], usedWithoutNaming: true });
  assert.equal(r.data.keychain.available, true);

  const only = await s.call('list_accounts', { platform: 's3' });
  assert.deepEqual(only.data.accounts.map((a) => a.id), ['acct-cccccc']);
  assert.equal((await s.call('list_accounts', { platform: 'ftp' })).isError, true);
});

test('list_accounts: an account saved after the start, an unreadable one', async () => {
  const s = server({ loadKeys: async () => savedKeys({ errors: { 'acct-bbbbbb': 'Part of a saved sketchfab key is missing.' } }), keychain: fakeKeychain(LISTED) });
  const byId = Object.fromEntries((await s.call('list_accounts')).data.accounts.map((a) => [a.id, a]));
  assert.equal(byId['acct-dddddd'].status, 'ready: its keys are read when a tool first uses it', 'saved after the start: usable without a restart');
  assert.equal(byId['acct-bbbbbb'].status, 'unreadable');
  assert.match(byId['acct-bbbbbb'].problem, /missing/);
});

test('no keychain, a locked one, or one that fails: a clear answer, never a crash', async () => {
  const off = server({ keychain: null });
  const r = await off.call('list_accounts');
  assert.equal(r.isError, undefined);
  assert.equal(r.data.keychain.on, false);

  const missing = server({ loadKeys: async () => savedKeys({ choices: {}, sources: {}, env: {} }), keychain: fakeKeychain([], { available: false }) });
  const m = (await missing.call('list_accounts')).data.keychain;
  assert.deepEqual([m.on, m.available], [true, false]);
  assert.match(m.error, /no keychain/);

  const locked = server({ loadKeys: async () => ({ env: {}, sources: {}, accounts: {}, choices: {}, errors: {}, error: 'The Keychain is locked.' }), keychain: fakeKeychain([], { error: 'The Keychain is locked.' }) });
  assert.match((await locked.call('list_accounts')).data.keychain.error, /locked/);

  const failing = server({ loadKeys: async () => Promise.reject(new Error('the tool crashed')), keychain: fakeKeychain([]) });
  const platforms = await failing.call('list_platforms');
  assert.equal(platforms.isError, undefined, 'the tools still work, with the environment\'s keys');
  assert.match((await failing.call('list_accounts')).data.keychain.error, /weren't read: the tool crashed/);
});

test('get_sketchfab_scene: picks the named account, converts to scene@1, hides the key', async () => {
  const used = [];
  const sketchfab = (token) => ({
    async viewerOptions(uid) {
      used.push(token);
      if (uid === 'f'.repeat(32)) throw Object.assign(new Error(`Not found (token ${token})`), { status: 404 });
      if (uid === 'e'.repeat(32)) throw Object.assign(new Error(`Sketchfab refused the token ${token}`), { code: 'UNAUTHORIZED', status: 401 });
      return { uid, camera: { fov: 45, position: [0, -2, 1], target: [0, 0, 0] }, background: { color: [0.2, 0.2, 0.2] } };
    },
  });
  const s = server({ loadKeys: async () => savedKeys(), keychain: fakeKeychain(LISTED), sketchfab });
  const uid = 'a'.repeat(32);

  const unnamed = await s.call('get_sketchfab_scene', { uid });
  assert.equal(unnamed.isError, true, 'two Sketchfab accounts are saved: one must be named');
  assert.match(unnamed.data.error, /settings\["source-account"\]/);
  assert.match(unnamed.data.error, /"Studio" \(acct-aaaaaa\), "Home" \(acct-bbbbbb\)/);
  assert.equal(unnamed.data.error.includes('--source-account'), false, 'in the server\'s words, not the command line\'s');

  const home = await s.call('get_sketchfab_scene', { uid: uid.toUpperCase(), settings: { 'source-account': 'home' } });
  assert.equal(home.isError, undefined, JSON.stringify(home));
  assert.equal(used.at(-1), SECRET_B, 'the account named (any case) is the one used');
  assert.equal(home.data.uid, uid);
  assert.equal(home.data.scene.format, 'modelmover/scene@1');
  assert.equal(home.data.scene.camera.fov, 45);

  await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'acct-aaaaaa' } });
  assert.equal(used.at(-1), SECRET_A, 'or by id');

  const none = await s.call('get_sketchfab_scene', { uid: 'f'.repeat(32), settings: { 'source-account': 'Studio' } });
  assert.deepEqual([none.isError, none.data.scene], [undefined, null]);

  const refused = await s.call('get_sketchfab_scene', { uid: 'e'.repeat(32), settings: { 'source-account': 'Studio' } });
  assert.equal(refused.isError, true);
  assert.equal(JSON.stringify(refused).includes(SECRET_A), false, 'a saved key is redacted from errors');
  assert.match(refused.data.error, /\[redacted\]/);

  assert.equal((await s.call('get_sketchfab_scene', { uid: 'not-a-uid', settings: { 'source-account': 'Studio' } })).isError, true);
  const wrong = await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'Nobody' } });
  assert.match(wrong.data.error, /No saved Sketchfab account has the name or id "Nobody"/);
  assert.equal((await s.call('get_sketchfab_scene', { uid, settings: { 'destination-account': 'Studio' } })).isError, true, 'only the source account applies');
});

test('get_sketchfab_scene without a Sketchfab key says which to set', async () => {
  const s = server({ keychain: null, sketchfab: () => assert.fail('no client without a key') });
  const r = await s.call('get_sketchfab_scene', { uid: 'a'.repeat(32) });
  assert.match(r.data.error, /SKETCHFAB_API_TOKEN in the MCP server's environment/);
});

test('a saved account per side on a copy: wrong platform, unknown name, the environment winning', async () => {
  const s = server({ env: { LEPOLY_API_KEY: 'lp_env-secret-value' }, loadKeys: async () => ({ ...savedKeys(), env: { ...savedKeys().env, LEPOLY_API_KEY: 'lp_env-secret-value' }, sources: { ...savedKeys().sources, lepoly: 'env' } }), keychain: fakeKeychain(LISTED) });
  const folder = { 'from-dir': '/tmp', 'to-dir': '/tmp/x' };
  const local = await s.call('plan_copy', { from: 'local', to: 'local', settings: { ...folder, 'source-account': 'Studio' } });
  assert.match(local.data.error, /Local folder needs no keys.*leave out settings\["source-account"\]/);
  const envWins = await s.call('plan_copy', { from: 'local', to: 'lepoly', settings: { 'from-dir': '/tmp', 'destination-account': 'New' } });
  assert.match(envWins.data.error, /come from the environment \(LEPOLY_API_KEY\)/);
  assert.equal(JSON.stringify(envWins).includes('lp_env-secret-value'), false);
  const unknown = await s.call('list_models', { platform: 'sketchfab', settings: { 'source-account': 'Office' } });
  assert.match(unknown.data.error, /No saved Sketchfab account has the name or id "Office"/);
});

test('command-line wording becomes the server\'s', () => {
  assert.equal(inMcpWords('Name the bucket with --s3-bucket <name>.'), 'Name the bucket with settings["s3-bucket"] <name>.');
  assert.equal(inMcpWords('Choose one with --destination-account <name|id>.'), 'Choose one with settings["destination-account"] <name|id>.');
  assert.equal(inMcpWords('Run with --help for details.'), 'Run with --help for details.', 'not a setting: left as it is');
  assert.match(inMcpWords('No S3 account is saved. See the saved ones with: modelmover keys list'), /list_accounts shows the saved ones$/);
  assert.match(inMcpWords('Set MESHY_API_KEY (or put it in a .env file).'), /^Set MESHY_API_KEY in the MCP server's environment/);
});

test('an account saved in the app after the start is found when named, with keychain reads kept rare', async () => {
  let clock = 1_000_000;
  const OFFICE = 'sf-secret-token-office-eeee';
  const kc = fakeKeychain([...LISTED, { id: 'acct-eeeeee', provider: 'sketchfab', label: 'Office', who: 'ann3', savedAt: '2026-12-05T00:00:00Z' }], { secrets: { 'acct-eeeeee': { token: OFFICE }, 'acct-dddddd': { key: 'lp_new-secret-value' } } });
  let loads = 0;
  const used = [];
  const sketchfab = (token) => ({
    async viewerOptions(uid) {
      used.push(token);
      if (uid === 'e'.repeat(32)) throw new Error(`refused ${token}`);
      return { camera: { fov: 50 } };
    },
  });
  const s = server({ loadKeys: async () => (loads++, savedKeys()), keychain: kc, sketchfab, now: () => clock });
  await s.request('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
  await s.request('tools/list');
  assert.deepEqual([loads, kc.reads.list], [0, 0], 'initialize and tools/list never touch the keychain');

  const uid = 'a'.repeat(32);
  const office = await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'office' } });
  assert.equal(office.isError, undefined, JSON.stringify(office));
  assert.equal(used.at(-1), OFFICE, 'its keys were read when named, no restart');
  assert.deepEqual([kc.reads.list, kc.reads.load], [1, ['acct-eeeeee']]);
  await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'Office' } });
  assert.deepEqual([kc.reads.list, kc.reads.load.length], [1, 1], 'read once, then kept');

  const refused = await s.call('get_sketchfab_scene', { uid: 'e'.repeat(32), settings: { 'source-account': 'Office' } });
  assert.equal(JSON.stringify(refused).includes(OFFICE), false, 'its key is redacted too');

  for (const name of ['Nobody', 'Nobody', 'Someone']) assert.equal((await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': name } })).isError, true);
  assert.equal(kc.reads.list, 1, 'unknown names within 10 s read nothing more');
  clock += 11_000;
  await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'Nobody' } });
  assert.equal(kc.reads.list, 2, 'after 10 s, one more read');

  // list_accounts uses the list already read; refresh reads it again, at most every 10 s.
  const listed = await s.call('list_accounts');
  assert.equal(kc.reads.list, 2);
  assert.equal(listed.data.accounts.find((a) => a.id === 'acct-eeeeee').status, 'ready');
  const tooSoon = await s.call('list_accounts', { refresh: true });
  assert.deepEqual([tooSoon.data.refreshed, kc.reads.list], [false, 2]);
  assert.match(tooSoon.data.keychain.note, /less than 10 seconds ago/);

  // Renamed and forgotten in the app: seen after a refresh.
  kc.accounts = kc.accounts.filter((a) => a.id !== 'acct-bbbbbb').map((a) => (a.id === 'acct-aaaaaa' ? { ...a, label: 'Main' } : a));
  clock += 11_000;
  const fresh = await s.call('list_accounts', { refresh: true });
  assert.deepEqual([fresh.data.refreshed, kc.reads.list], [true, 3]);
  assert.equal(fresh.data.accounts.some((a) => a.id === 'acct-bbbbbb'), false);
  await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'Main' } });
  assert.equal(used.at(-1), SECRET_A, 'the new name works');
  const gone = await s.call('get_sketchfab_scene', { uid, settings: { 'source-account': 'Home' } });
  assert.match(gone.data.error, /No saved Sketchfab account has the name or id "Home"/);
});

test('an unnamed platform with no keys finds the one account saved since; the environment still wins', async () => {
  const kc = fakeKeychain(LISTED, { secrets: { 'acct-dddddd': { key: 'lp_new-secret-value' }, 'acct-eeeeee': { token: 'x' } } });
  let seen = null;
  const prepare = async (pair, args, { env }) => {
    seen = env.LEPOLY_API_KEY;
    throw Object.assign(new Error('stopped here by the test'), { code: 'TEST' });
  };
  const s = server({ loadKeys: async () => savedKeys(), keychain: kc, prepare });
  const r = await s.call('plan_copy', { from: 'local', to: 'lepoly', settings: { 'from-dir': '/tmp' } });
  assert.match(r.data.error, /stopped here/);
  assert.equal(seen, 'lp_new-secret-value', 'lepoly, saved after the start, is used without a restart');
  assert.equal(JSON.stringify(r).includes('lp_new-secret-value'), false);

  const kc2 = fakeKeychain([...LISTED, { id: 'acct-eeeeee', provider: 'sketchfab', label: 'Office', savedAt: '2026-12-05T00:00:00Z' }], { secrets: { 'acct-eeeeee': { token: 'x' } } });
  const envWins = server({ env: { SKETCHFAB_API_TOKEN: 'sf-env-token-value' }, loadKeys: async () => ({ ...savedKeys(), env: { ...savedKeys().env, SKETCHFAB_API_TOKEN: 'sf-env-token-value' }, sources: { ...savedKeys().sources, sketchfab: 'env' }, choices: { s3: savedKeys().choices.s3 } }), keychain: kc2 });
  const named = await envWins.call('get_sketchfab_scene', { uid: 'a'.repeat(32), settings: { 'source-account': 'Office' } });
  assert.match(named.data.error, /come from the environment \(SKETCHFAB_API_TOKEN\)/);
  assert.deepEqual(kc2.reads.load, [], 'no saved key is read for a platform the environment sets');
});

test('the schema checker used on every result does catch a mismatch', () => {
  const schema = { type: 'object', properties: { a: { type: 'integer' }, b: { type: ['string', 'null'], enum: ['x', null] } }, required: ['a'], additionalProperties: false };
  assert.deepEqual(schemaProblems(schema, { a: 1, b: null }), []);
  assert.equal(schemaProblems(schema, { a: 1.5 }).length, 1);
  assert.equal(schemaProblems(schema, { b: 'y', c: 1 }).length, 3);
  assert.equal(schemaProblems({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, true).length, 1);
});
