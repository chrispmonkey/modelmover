// Bugs found auditing accounts and the OS keychain: the list of saved accounts outgrowing what one
// keychain item takes (a `security -i` line, a Credential Manager blob), a key too long for one
// `security -i` line saved cut short without a word, a route or swap with an account that can't be
// that side leaving both sides disconnected, and the start-up line naming saved accounts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENV_KEY_NAMES, createApp } from '../src/server.js';
import { createKeychain, savedNames, withSavedKeys } from '../src/keychain.js';
import { UsageError, sideConfig, useSavedAccounts } from '../src/cli.js';
import { PROVIDERS } from '../src/providers/index.js';
import { AUTH, S3_KEYS, SESSION, fakeKeychainSpawn, startFakes } from './fakes.js';

const SERVICE = 'Model Mover Test';

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: many saved accounts, with long names, all come back`, async () => {
    const fake = fakeKeychainSpawn(platform);
    const kc = createKeychain({ platform, spawn: fake.spawn, service: SERVICE, env: { SystemRoot: 'C:\\Windows' } });
    const ids = [];
    for (let i = 0; i < 25; i++) {
      const saved = await kc.save({ provider: 's3', label: `Bucket ${i} ${'é漢'.repeat(30)}`, who: `AKID${i}`.padEnd(120, 'x'), credentials: { accessKeyId: `AKID${i}`, secretAccessKey: `secret-${i}`, bucket: `bucket-${i}`, endpoint: `https://${'e'.repeat(60)}.example.com` }, plain: ['accessKeyId', 'bucket', 'endpoint'] });
      assert.equal(saved.ok, true, saved.error);
      ids.push(saved.id);
    }
    const list = await kc.list();
    assert.equal(list.ok, true, list.error);
    assert.deepEqual(list.accounts.map((a) => a.id).sort(), [...ids].sort());
    assert.equal(list.accounts.find((a) => a.id === ids[3]).label, `Bucket 3 ${'é漢'.repeat(30)}`);
    const all = await kc.loadAll();
    assert.equal(all.accounts.length, 25);
    assert.equal(all.accounts.find((a) => a.id === ids[7]).credentials.secretAccessKey, 'secret-7');
    // Forgetting one, then all, leaves nothing behind (no piece of the list either).
    assert.equal((await kc.forget(ids[0])).ok, true);
    assert.equal((await kc.list()).accounts.length, 24);
    assert.equal((await kc.forgetAll()).ok, true);
    assert.deepEqual([...fake.store.keys()], []);
  });
}

test('darwin: a key too long for one `security -i` line is refused, not saved cut short', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  const long = `tok_${'k'.repeat(2400)}`;
  const saved = await kc.save({ provider: 'cesium', credentials: { token: long } });
  assert.equal(saved.ok, false, 'not saved: it would come back shorter');
  assert.match(saved.error, /too long/);
  assert.equal(saved.error.includes('kkkk'), false);
  assert.deepEqual((await kc.list()).accounts, []);
  // A long key that fits still round-trips exactly.
  const fits = `tok_${'k'.repeat(1800)}`;
  const ok = await kc.save({ provider: 'cesium', credentials: { token: fits } });
  assert.equal(ok.ok, true, ok.error);
  assert.equal((await kc.load(ok.id)).account.credentials.token, fits);
});

test('the start-up line names saved accounts by platform and name', () => {
  assert.equal(savedNames([{ id: 'acct-aaaaaa', provider: 'sketchfab', label: 'Studio' }, { id: 'acct-bbbbbb', provider: 'lepoly', label: null }], PROVIDERS), 'Sketchfab (Studio), Lepoly');
});

// ---- through the app's routes --------------------------------------------------------------------

let fakes;
let root;
const servers = [];

before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-audit-acc-'));
  await mkdir(join(root, 'models'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(64, 1));
});

after(async () => {
  for (const server of servers) {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
  await fakes?.close();
  await rm(root, { recursive: true, force: true });
});

async function start({ env = {}, keychain = null } = {}) {
  const app = createApp({ sessionToken: SESSION,  outDir: join(root, `state-${servers.length}`), env, keychain });
  await app.connectFromEnv();
  await app.loadSaved();
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  servers.push(server);
  const call = (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = text;
          try {
            data = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, data });
        });
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  return { call };
}

const s3 = () => ({ ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket' });

test('a route with an account that can’t be that side changes nothing', async () => {
  // CGTrader is a destination only; its account here comes from the environment.
  const { call } = await start({ env: { CGTRADER_ACCESS_TOKEN: 'cgt_not-real-token' } });
  assert.equal((await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } })).data.ok, true);
  assert.equal((await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3() })).data.ok, true);
  const before = (await call('GET', '/api/session')).data;
  const cg = before.accounts.find((a) => a.provider === 'cgtrader');
  const bucket = before.accounts.find((a) => a.provider === 's3');
  const r = await call('POST', '/api/accounts/route', { source: cg.id, destination: bucket.id });
  assert.equal(r.status, 400);
  const after = (await call('GET', '/api/session')).data;
  assert.equal(after.source?.provider, 'local', 'the source is still connected');
  assert.equal(after.destination?.provider, 's3', 'the destination is still connected');
  assert.equal(after.pair, before.pair);
});

test('adding a saved account again with other settings keeps the keychain up to date', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const keychain = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  const { call } = await start({ keychain });
  const first = await call('POST', '/api/accounts/add', { provider: 's3', credentials: s3(), remember: true });
  assert.equal(first.data.ok, true, JSON.stringify(first.data));
  assert.equal(first.data.remembered.ok, true);
  // The same keys again, now with a prefix: the same account, so its saved copy changes too.
  const again = await call('POST', '/api/accounts/add', { provider: 's3', credentials: { ...s3(), prefix: 'renders/' } });
  assert.equal(again.data.ok, true, JSON.stringify(again.data));
  assert.equal(again.data.account, first.data.account);
  const saved = await keychain.load(first.data.account);
  assert.equal(saved.account.credentials.prefix, 'renders/', 'what a restart would load is what is used now');
});

// ---- second audit: in-use accounts, S3 identity, environment accounts, saved settings in the CLI ----

/**
 * A stand-in S3 that takes any key (the shared fake takes one): a listing is empty, an upload waits
 * while `hold(true)`, so a copy stays running for as long as a test needs.
 */
async function looseS3() {
  const held = [];
  let holding = false;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url, 'http://s3.test');
      if (req.method === 'GET' && url.searchParams.has('list-type')) {
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
      }
      if (req.method === 'PUT') {
        const done = () => (res.writeHead(200, { etag: '"e"' }), res.end());
        return holding ? held.push(done) : done();
      }
      if (req.method === 'HEAD' || req.method === 'GET') {
        res.writeHead(404, { 'content-type': 'application/xml' });
        return res.end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>');
      }
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    hold(on) {
      holding = on;
      if (!on) for (const done of held.splice(0)) done();
    },
  };
}
const key = (n) => ({ accessKeyId: `AKIDLOOSE${n}`, secretAccessKey: `loose-secret-${n}-not-real` });

test('new keys that a side can’t use: the account keeps its old keys, and says why', async () => {
  const s3x = await looseS3();
  const { call } = await start();
  const src = await call('POST', '/api/connections', { side: 'source', provider: 's3', credentials: { ...key(1), endpoint: s3x.endpoint, region: 'auto', bucket: 'shared', prefix: 'in' } });
  assert.equal(src.data.ok, true, JSON.stringify(src.data));
  const dst = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: { ...key(2), endpoint: s3x.endpoint, region: 'auto', bucket: 'shared', prefix: 'out' } });
  assert.equal(dst.data.ok, true, JSON.stringify(dst.data));
  // The new prefix works on its own, but it is where the models come from: the destination can't take it.
  const r = await call('POST', '/api/accounts/update', { account: dst.data.account, credentials: { prefix: 'in' } });
  assert.equal(r.data.ok, false, 'refused, not reported as saved');
  assert.match(r.data.error, /where the models come from/);
  assert.match(r.data.error, /old keys/);
  assert.match(r.data.session.destination.scope, /\/shared\/out\/$/, 'the destination still uses the old keys');
  // The account itself kept them: using it again connects as before.
  const again = await call('POST', '/api/accounts/use', { account: dst.data.account, side: 'destination' });
  assert.equal(again.data.ok, true, JSON.stringify(again.data));
  assert.match(again.data.session.destination.scope, /\/shared\/out\/$/);
});

test('an account a running copy uses can’t change until it is paused or finished', async () => {
  const s3x = await looseS3();
  const { call } = await start();
  const bucket = { ...key(3), endpoint: s3x.endpoint, region: 'auto', bucket: 'busy-bucket' };
  assert.equal((await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } })).data.ok, true);
  const dst = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: bucket });
  assert.equal(dst.data.ok, true, JSON.stringify(dst.data));
  const other = await call('POST', '/api/accounts/add', { provider: 's3', credentials: { ...key(4), endpoint: s3x.endpoint, region: 'auto', bucket: 'other-bucket' } });
  assert.equal(other.data.ok, true, JSON.stringify(other.data));
  const models = (await call('GET', '/api/source/models')).data.models ?? (await call('GET', '/api/source/models')).data;
  s3x.hold(true);
  const started = await call('POST', '/api/transfer', { ids: models.map((m) => m.id ?? m.sourceId) });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const refusals = [
    ['/api/accounts/add', { provider: 's3', credentials: { ...bucket, prefix: 'elsewhere' } }],
    ['/api/accounts/update', { account: dst.data.account, credentials: { prefix: 'elsewhere' } }],
    ['/api/accounts/forget', { account: dst.data.account }],
    ['/api/accounts/use', { account: other.data.account, side: 'destination' }],
    ['/api/accounts/route', { source: (await call('GET', '/api/session')).data.accounts.find((a) => a.provider === 'local').id, destination: other.data.account }],
    ['/api/accounts/swap', {}],
  ];
  for (const [path, body] of refusals) {
    const r = await call('POST', path, body);
    assert.equal(r.status, 409, `${path}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.error.code, 'ACCOUNT_IN_USE', path);
    assert.match(r.data.error.message, /^A copy is using (this account|these accounts)\. Pause or finish it first\.$/, path);
  }
  // Another account, not used by the copy, still changes; and a new name changes nothing the copy uses.
  assert.equal((await call('POST', '/api/accounts/update', { account: other.data.account, label: 'Archive' })).data.ok, true);
  assert.equal((await call('POST', '/api/accounts/update', { account: dst.data.account, label: 'Busy bucket' })).data.ok, true);
  s3x.hold(false);
  for (let i = 0; i < 100; i++) {
    const run = (await call('GET', '/api/transfer')).data?.run;
    if (run && !['running', 'pausing', 'organizing'].includes(run.status)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  // Finished: the same change goes through.
  const after = await call('POST', '/api/accounts/update', { account: dst.data.account, credentials: { prefix: 'elsewhere' } });
  assert.equal(after.data.ok, true, JSON.stringify(after.data));
});

test('S3: two keys for one bucket are two accounts; the same key again updates its account', async () => {
  const s3x = await looseS3();
  const { call } = await start();
  const where = { endpoint: s3x.endpoint, region: 'auto', bucket: 'one-bucket' };
  const first = await call('POST', '/api/accounts/add', { provider: 's3', label: 'Reader', credentials: { ...key(5), ...where } });
  const second = await call('POST', '/api/accounts/add', { provider: 's3', label: 'Writer', credentials: { ...key(6), ...where } });
  assert.equal(first.data.ok && second.data.ok, true);
  assert.notEqual(second.data.account, first.data.account, 'a second key is a second account');
  const s3s = () => second.data.session.accounts.filter((a) => a.provider === 's3');
  assert.deepEqual(s3s().map((a) => a.label).sort(), ['Reader', 'Writer']);
  // The first key with a new secret (rotated): the same account, not a third.
  const rotated = await call('POST', '/api/accounts/add', { provider: 's3', credentials: { accessKeyId: key(5).accessKeyId, secretAccessKey: 'loose-secret-5-rotated', ...where } });
  assert.equal(rotated.data.account, first.data.account);
  assert.equal(rotated.data.session.accounts.filter((a) => a.provider === 's3').length, 2);
});

test('an environment account is named once, and says once where its keys are', async () => {
  const { call } = await start({ env: { CGTRADER_ACCESS_TOKEN: 'cgt_not-real-token' } });
  const { data } = await call('GET', '/api/session');
  const cg = data.accounts.find((a) => a.provider === 'cgtrader');
  assert.equal(cg.label, PROVIDERS.cgtrader.name, 'named after its platform, not “from environment”');
  assert.deepEqual(cg.envVars, ['CGTRADER_ACCESS_TOKEN']);
  assert.equal(cg.origin, 'env');
});

test('forgetting an environment account, with no keychain, says how to remove it', async () => {
  const { call } = await start({ env: { CGTRADER_ACCESS_TOKEN: 'cgt_not-real-token' } });
  const cg = (await call('GET', '/api/session')).data.accounts.find((a) => a.provider === 'cgtrader');
  for (const path of ['/api/accounts/forget', '/api/accounts/save']) {
    const r = await call('POST', path, { account: cg.id });
    assert.equal(r.data.ok, false, path);
    assert.doesNotMatch(r.data.error, /keychain/, path);
    assert.match(r.data.error, /CGTRADER_ACCESS_TOKEN/, path);
    assert.match(r.data.error, /unset/, path);
    assert.match(r.data.error, /start Model Mover again/, path);
  }
});

test('the CLI uses a saved account’s settings, and asks which when several are saved', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const kc = createKeychain({ platform: 'darwin', spawn: fake.spawn, service: SERVICE, env: {} });
  const plain = ['accessKeyId', 'endpoint', 'region', 'bucket', 'prefix'];
  const studio = await kc.save({ provider: 's3', label: 'Studio', credentials: { ...key(7), endpoint: 'https://r2.example.com', region: 'auto', bucket: 'studio-models', prefix: 'glb' }, plain });
  const pair = { from: 'local', to: 's3' };
  const args = { 'from-dir': join(root, 'models') };
  // One saved account: used, with its bucket, endpoint, region and prefix.
  let saved = await withSavedKeys({}, kc, ENV_KEY_NAMES);
  let used = useSavedAccounts(pair, args, saved, ENV_KEY_NAMES);
  assert.equal(used.env.S3_ACCESS_KEY_ID, key(7).accessKeyId);
  assert.equal(used.env.S3_SECRET_ACCESS_KEY, key(7).secretAccessKey);
  const config = sideConfig('destination', 's3', used.args, used.env);
  assert.deepEqual([config.bucket, config.endpoint, config.region, config.prefix], ['studio-models', 'https://r2.example.com', 'auto', 'glb']);
  // An option given wins over the saved setting.
  assert.equal(useSavedAccounts(pair, { ...args, 's3-bucket': 'given-bucket' }, saved, ENV_KEY_NAMES).args['s3-bucket'], 'given-bucket');
  // Two saved accounts: the command must say which.
  await new Promise((r) => setTimeout(r, 5));
  const archive = await kc.save({ provider: 's3', label: 'Archive', credentials: { ...key(8), bucket: 'archive-models' }, plain });
  saved = await withSavedKeys({}, kc, ENV_KEY_NAMES);
  assert.throws(() => useSavedAccounts(pair, args, saved, ENV_KEY_NAMES), (e) => e instanceof UsageError && /^2 S3-compatible storage accounts are saved/.test(e.message) && /--destination-account/.test(e.message) && /Studio/.test(e.message));
  used = useSavedAccounts(pair, { ...args, 'destination-account': 'studio' }, saved, ENV_KEY_NAMES);
  assert.equal(used.args['s3-bucket'], 'studio-models');
  assert.equal(used.env.S3_ACCESS_KEY_ID, key(7).accessKeyId);
  used = useSavedAccounts(pair, { ...args, 'destination-account': archive.id }, saved, ENV_KEY_NAMES);
  assert.equal(used.args['s3-bucket'], 'archive-models');
  assert.equal(used.args['s3-endpoint'], undefined, 'nothing from the other account');
  assert.equal(used.env.S3_SECRET_ACCESS_KEY, key(8).secretAccessKey);
  assert.throws(() => useSavedAccounts(pair, { ...args, 'destination-account': 'nope' }, saved, ENV_KEY_NAMES), /No saved S3-compatible storage account has the name or id "nope"/);
  assert.throws(() => useSavedAccounts({ from: 's3', to: 'local' }, args, saved, ENV_KEY_NAMES), /--source-account/);
  // The environment still wins, and then a named saved account is a mistake to point out.
  const fromEnv = await withSavedKeys({ S3_ACCESS_KEY_ID: 'AKIDENVONLY', S3_SECRET_ACCESS_KEY: 'env-secret-only' }, kc, ENV_KEY_NAMES);
  assert.equal(useSavedAccounts(pair, args, fromEnv, ENV_KEY_NAMES).env.S3_ACCESS_KEY_ID, 'AKIDENVONLY');
  assert.throws(() => useSavedAccounts(pair, { ...args, 'destination-account': 'Studio' }, fromEnv, ENV_KEY_NAMES), /environment/);
  assert.ok(studio.ok);
});
