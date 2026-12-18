// Accounts and the OS keychain through the app's routes, with a fake keychain tool: Remember saves
// only after the connection works, nothing saved is ever sent back, saved accounts load at start,
// the environment wins, rename, forget, "use this account", and the trust checks on every new route.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { createKeychain } from '../src/keychain.js';
import { AUTH, S3_KEYS, SESSION, fakeKeychainSpawn, startFakes } from './fakes.js';

let fakes;
let root;
const servers = [];
const seen = [];

before(async () => {
  fakes = await startFakes();
  root = await mkdtemp(join(tmpdir(), 'mm-accounts-'));
  await mkdir(join(root, 'models'), { recursive: true });
  await writeFile(join(root, 'models', 'chair.glb'), Buffer.alloc(64, 1));
});

after(async () => {
  for (const server of servers) {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
  await fakes.close();
  await rm(root, { recursive: true, force: true });
});

async function start({ keychain, env = {} } = {}) {
  const app = createApp({ sessionToken: SESSION,  outDir: join(root, `state-${servers.length}`), env, keychain });
  await app.connectFromEnv();
  const loaded = await app.loadSaved();
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  servers.push(server);
  const call = (method, path, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...AUTH, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          seen.push(text);
          let data = text;
          try {
            data = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, data, text });
        });
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  return { app, call, port, loaded };
}

const s3 = (extra = {}) => ({ ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket', ...extra });
const keychainFor = (fake) => createKeychain({ platform: 'darwin', spawn: fake.spawn, service: 'Model Mover Test', env: {} });
const items = (fake) => [...fake.store.keys()].map((k) => k.split('|')[1]).sort();

test('without a keychain: nothing offered, nothing saved', async () => {
  const { call } = await start();
  const { data } = await call('GET', '/api/session');
  assert.deepEqual(data.keychain, { available: false, where: null, saved: [] });
  await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } });
  const r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3(), remember: true });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.remembered.ok, false);
  assert.match(r.data.remembered.error, /no keychain/);
});

test('Remember: saved only once the connection works; values never come back', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const { call } = await start({ keychain: keychainFor(fake) });
  assert.equal((await call('GET', '/api/session')).data.keychain.available, true);
  await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } });

  // A refused key is never saved.
  let r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3({ secretAccessKey: 'wrong-secret-value' }), remember: true });
  assert.equal(r.data.ok, false);
  assert.equal(fake.store.size, 0);

  // Off by default: a working connection without the box saves nothing.
  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3() });
  assert.equal(r.data.ok, true);
  assert.equal(fake.store.size, 0);

  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3(), remember: true, label: 'Studio bucket' });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.remembered.ok, true, r.data.remembered.error);
  const id = r.data.account;
  assert.match(id, /^acct-/);
  assert.deepEqual(items(fake), [`${id}:secretAccessKey`, 'index'].sort());
  assert.equal(fake.store.get(`Model Mover Test|${id}:secretAccessKey`), S3_KEYS.secretAccessKey);
  assert.equal(fake.store.get('Model Mover Test|index').includes(S3_KEYS.secretAccessKey), false);

  const { data } = await call('GET', '/api/accounts');
  const acct = data.accounts.find((a) => a.id === id);
  assert.deepEqual([acct.provider, acct.label, acct.saved, acct.active, acct.connected], ['s3', 'Studio bucket', true, true, ['destination']]);
  assert.deepEqual(data.keychain.saved.map((a) => [a.id, a.provider, a.label]), [[id, 's3', 'Studio bucket']]);
  assert.equal(data.accounts.find((a) => a.provider === 'local').canSave, false, 'a folder has no key to save');

  // The same keys again are the same account, not a second one.
  r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3() });
  assert.equal(r.data.account, id);
  assert.equal(r.data.session.accounts.filter((a) => a.provider === 's3').length, 1);

  r = await call('POST', '/api/accounts/rename', { account: id, label: 'Renamed' });
  assert.equal(r.data.ok, true);
  assert.match(fake.store.get('Model Mover Test|index'), /"label":"Renamed"/);
  r = await call('POST', '/api/accounts/save', { account: data.accounts.find((a) => a.provider === 'local').id });
  assert.equal(r.data.ok, false);
  assert.equal((await call('POST', '/api/accounts/rename', { account: 'acct-nope00', label: 'x' })).status, 404);

  for (const text of seen) for (const secret of [S3_KEYS.secretAccessKey, 'wrong-secret-value']) assert.equal(text.includes(secret), false, `${secret} in ${text.slice(0, 200)}`);
});

test('at start: saved accounts are ready; use one; forget one and all', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const keychain = keychainFor(fake);
  const saved = await keychain.save({ provider: 's3', label: 'From before', credentials: s3({ prefix: 'app/' }), plain: ['accessKeyId', 'endpoint', 'region', 'bucket', 'prefix'] });
  const second = await keychain.save({ provider: 's3', label: 'Other keys', credentials: s3({ accessKeyId: 'AKIDSECOND', secretAccessKey: 'second-secret-value' }), plain: ['accessKeyId', 'endpoint', 'region', 'bucket'] });
  const { call, loaded } = await start({ keychain });
  assert.deepEqual(loaded.loaded.map((a) => a.id).sort(), [saved.id, second.id].sort());

  let { data, text } = await call('GET', '/api/session');
  assert.deepEqual(data.saved, ['s3'], 'shows as Ready');
  assert.equal(data.keySources.s3, 'keychain');
  assert.equal(data.accounts.filter((a) => a.provider === 's3' && a.saved).length, 2);
  assert.equal(text.includes(S3_KEYS.secretAccessKey) || text.includes('second-secret-value'), false);

  // "Use this account": a connect without typing anything.
  let r = await call('POST', '/api/accounts/use', { account: saved.id, side: 'destination' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(r.data.session.destination.provider, 's3');
  assert.deepEqual(r.data.session.accounts.find((a) => a.id === saved.id).connected, ['destination']);
  r = await call('POST', '/api/accounts/use', { account: second.id, side: 'destination' });
  assert.equal(r.data.ok, false, 'the fake bucket refuses the second keys');
  assert.equal(r.data.session.accounts.find((a) => a.id === second.id).status, 'bad', 'a refused key is marked as not working');
  assert.equal((await call('GET', '/api/session')).data.accounts.find((a) => a.id === saved.id).connected[0], 'destination', 'a refused switch keeps the account in use');

  // Forget the one in use: gone from the keychain, still working until the program stops.
  r = await call('POST', '/api/accounts/forget', { account: saved.id });
  assert.equal(r.data.ok, true);
  assert.deepEqual(items(fake).filter((i) => i.startsWith(saved.id)), []);
  const still = r.data.session.accounts.find((a) => a.id === saved.id);
  assert.deepEqual([still.saved, still.origin, still.connected], [false, 'entered', ['destination']]);

  r = await call('POST', '/api/accounts/forget-all', {});
  assert.equal(r.data.ok, true);
  assert.equal(fake.store.size, 0);
  assert.equal(r.data.session.accounts.some((a) => a.id === second.id), false, 'a forgotten account not in use leaves memory too');
});

test('disconnecting keeps saved accounts ready and drops the rest', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const { call } = await start({ keychain: keychainFor(fake) });
  await call('POST', '/api/connections', { side: 'source', provider: 'local', credentials: { path: join(root, 'models') } });
  const r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: s3(), remember: true });
  await call('POST', '/api/disconnect', {});
  const { data } = await call('GET', '/api/session');
  assert.deepEqual(data.accounts.map((a) => a.id), [r.data.account]);
  assert.deepEqual(data.saved, ['s3']);
});

test('the environment wins: its account is the default, its twin in the keychain is skipped', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const keychain = keychainFor(fake);
  await keychain.save({ provider: 's3', credentials: s3(), plain: ['accessKeyId', 'endpoint', 'region', 'bucket'] });
  const other = await keychain.save({ provider: 's3', label: 'Saved other', credentials: s3({ accessKeyId: 'AKIDOTHER', secretAccessKey: 'other-secret-value' }), plain: ['accessKeyId'] });
  const { call } = await start({ keychain, env: { S3_ACCESS_KEY_ID: S3_KEYS.accessKeyId, S3_SECRET_ACCESS_KEY: S3_KEYS.secretAccessKey } });
  const { data } = await call('GET', '/api/session');
  assert.equal(data.keySources.s3, 'env');
  const s3Accounts = data.accounts.filter((a) => a.provider === 's3');
  assert.deepEqual(s3Accounts.map((a) => [a.origin, a.active]).sort(), [['env', true], ['keychain', false]]);
  assert.equal(s3Accounts.find((a) => a.origin === 'keychain').id, other.id);
  const env = s3Accounts.find((a) => a.origin === 'env');
  assert.equal(env.label, env.name, 'named after its platform; where its keys are is said by origin and envVars');
  assert.equal(env.canSave, false);
  for (const route of ['/api/accounts/save', '/api/accounts/rename', '/api/accounts/forget']) {
    const r = await call('POST', route, { account: env.id, label: 'x' });
    assert.equal(r.data.ok, false, route);
    assert.match(r.data.error, /environment/);
  }
  // With nothing typed, connecting S3 uses the environment's keys.
  const r = await call('POST', '/api/connections', { side: 'destination', provider: 's3', credentials: { bucket: 'models-bucket', endpoint: `${fakes.base}/s3`, region: 'auto' } });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(r.data.account, env.id);
});

test('the new routes go through the same trust checks', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const { call, port } = await start({ keychain: keychainFor(fake) });
  const routes = [
    ['GET', '/api/accounts'],
    ['POST', '/api/accounts/use'],
    ['POST', '/api/accounts/save'],
    ['POST', '/api/accounts/rename'],
    ['POST', '/api/accounts/forget'],
    ['POST', '/api/accounts/forget-all'],
    ['POST', '/api/accounts/add'],
    ['POST', '/api/accounts/update'],
    ['POST', '/api/accounts/test'],
    ['POST', '/api/accounts/route'],
    ['POST', '/api/accounts/swap'],
  ];
  for (const [method, path] of routes) {
    const body = method === 'POST' ? {} : undefined;
    assert.equal((await call(method, path, body, { origin: 'https://evil.example' })).status, 403, `${path} from another origin`);
    assert.equal((await call(method, path, body, { 'sec-fetch-site': 'cross-site' })).status, 403, `${path} cross-site`);
    assert.equal((await call(method, path, body, { host: `evil.example:${port}` })).status, 403, `${path} with another Host`);
    if (method === 'POST') assert.equal((await call(method, path, body, { 'content-type': 'text/plain' })).status, 403, `${path} as a plain form`);
  }
  assert.equal(fake.calls.filter((c) => c.args[0] === '-i' || c.args[0] === 'delete-generic-password').length, 0, 'nothing reached the keychain');
});

test('several folder accounts: add, use, a route at once, swap, update, test, forget', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const { call } = await start({ keychain: keychainFor(fake) });
  await mkdir(join(root, 'other'), { recursive: true });
  let r = await call('POST', '/api/accounts/add', { provider: 'local', credentials: { path: join(root, 'models') }, label: 'Main' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  const main = r.data.account;
  r = await call('POST', '/api/accounts/add', { provider: 'local', credentials: { path: join(root, 'out-a') }, label: 'Out A' });
  assert.equal(r.data.ok, true, 'a folder that doesn’t exist yet can be a destination');
  const outA = r.data.account;
  r = await call('POST', '/api/accounts/add', { provider: 'local', credentials: { path: join(root, 'other') }, label: 'Other' });
  const other = r.data.account;
  r = await call('POST', '/api/accounts/add', { provider: 'local', credentials: { path: join(root, 'models') }, label: 'Again' });
  assert.equal(r.data.account, main, 'the same folder is the same account');
  r = await call('POST', '/api/accounts/add', { provider: 's3', credentials: s3({ secretAccessKey: 'wrong-secret-value' }) });
  assert.equal(r.data.ok, false);
  assert.equal(r.data.session, undefined);
  assert.equal(fake.store.size, 0, 'a refused key is never saved');

  r = await call('POST', '/api/accounts/route', { source: main, destination: outA });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(r.data.session.pair, 'transfer');
  r = await call('POST', '/api/accounts/use', { account: other, side: 'destination' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.deepEqual(r.data.session.accounts.find((a) => a.id === other).connected, ['destination']);
  r = await call('POST', '/api/accounts/swap', {});
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.deepEqual([r.data.session.accounts.find((a) => a.id === other).connected, r.data.session.accounts.find((a) => a.id === main).connected], [['source'], ['destination']]);
  r = await call('POST', '/api/accounts/route', { source: main, destination: main });
  assert.equal(r.status, 400);

  // The model count is known once the source has been listed.
  await call('GET', '/api/source/models');
  assert.equal((await call('GET', '/api/accounts')).data.accounts.find((a) => a.id === other).models, 0);

  r = await call('POST', '/api/accounts/update', { account: outA, label: 'Out A, renamed' });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.session.accounts.find((a) => a.id === outA).label, 'Out A, renamed');
  r = await call('POST', '/api/accounts/test', { account: outA });
  assert.equal(r.data.ok, true);
  r = await call('POST', '/api/accounts/forget', { account: main });
  assert.equal(r.data.ok, false, 'an account in use stays');
  assert.match(r.data.error, /Switch to another account first/);
  r = await call('POST', '/api/accounts/forget', { account: outA });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.session.accounts.some((a) => a.id === outA), false);
});

test('a saved S3 account: Remember off and on again, a new key tested before it replaces the old', async () => {
  const fake = fakeKeychainSpawn('darwin');
  const { call } = await start({ keychain: keychainFor(fake) });
  let r = await call('POST', '/api/accounts/add', { provider: 's3', credentials: s3(), remember: true, label: 'Bucket' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  const id = r.data.account;
  assert.equal(r.data.session.accounts.find((a) => a.id === id).saved, true);
  r = await call('POST', '/api/accounts/update', { account: id, credentials: { secretAccessKey: 'wrong-secret-value' } });
  assert.equal(r.data.ok, false);
  assert.equal(fake.store.get(`Model Mover Test|${id}:secretAccessKey`), S3_KEYS.secretAccessKey, 'the old key stays');
  r = await call('POST', '/api/accounts/update', { account: id, remember: false });
  assert.equal(r.data.ok, true);
  assert.equal(fake.store.size, 1, 'only the index is left');
  assert.equal(r.data.session.accounts.find((a) => a.id === id).saved, false);
  r = await call('POST', '/api/accounts/update', { account: id, remember: true });
  assert.equal(r.data.session.accounts.find((a) => a.id === id).saved, true);
  for (const text of seen) assert.equal(text.includes(S3_KEYS.secretAccessKey) || text.includes('wrong-secret-value'), false);
});
