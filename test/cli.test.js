import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { S3_KEYS, startFakes } from './fakes.js';
import { UsageError, pickPair, sideConfig, pairConfig, chooseModels, chooseFormat, concurrencyOf } from '../src/cli.js';

const BIN = fileURLToPath(new URL('../bin/modelmover.js', import.meta.url));
let fakes;
let dir;
let models;

/** Runs the CLI with only the environment given (no keys leak in from the shell running the tests). */
function cli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, MODELMOVER_NO_KEYCHAIN: '1', ...env }, timeout: 20_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr, out: stdout + stderr });
    });
  });
}

before(async () => {
  fakes = await startFakes();
  dir = await mkdtemp(join(tmpdir(), 'cli-test-'));
  models = join(dir, 'models');
  await mkdir(models);
  await writeFile(join(models, 'chair.glb'), Buffer.from('glTF-chair-' + 'c'.repeat(200)));
  await writeFile(join(models, 'chair.glb.json'), JSON.stringify({ name: 'Oak chair', tags: ['wood'], collections: ['Kitchen'] }));
  await writeFile(join(models, 'lamp.glb'), Buffer.from('glTF-lamp-' + 'l'.repeat(300)));
});

after(async () => {
  await fakes?.close();
  await rm(dir, { recursive: true, force: true });
});

test('pair, side configs and model choice', async () => {
  assert.deepEqual(pickPair({}), { from: 'sketchfab', to: 'lepoly', legacy: true, defaulted: true });
  assert.equal(pickPair({ from: 'sketchfab', to: 'lepoly' }).defaulted, false);
  // One side alone isn't completed with the old pair: --from dropbox doesn't quietly go to Lepoly.
  assert.throws(() => pickPair({ from: 'dropbox' }), /--to as well/);
  assert.throws(() => pickPair({ to: 's3' }), /--from as well/);
  assert.equal(pickPair({ from: 'local' }, { listing: true }).from, 'local', '`list` only reads the source');
  assert.equal(pickPair({ from: 'LOCAL', to: 's3' }).legacy, false);
  assert.throws(() => pickPair({ from: 'ftp', to: 's3' }), UsageError);
  assert.throws(() => sideConfig('source', 's3', { 's3-bucket': 'b-1' }, {}), /S3_ACCESS_KEY_ID/);
  assert.throws(() => sideConfig('destination', 's3', { 's3-bucket': 'Bad_Bucket' }, { S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b' }), /Bucket names/);
  assert.deepEqual(sideConfig('destination', 's3', { 's3-bucket': 'my-bucket', 's3-region': 'auto', 's3-prefix': 'p/' }, { S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b' }), {
    accessKeyId: 'a',
    secretAccessKey: 'b',
    bucket: 'my-bucket',
    region: 'auto',
    prefix: 'p/',
  });
  assert.deepEqual(sideConfig('source', 'lepoly', { library: 'one, two' }, { LEPOLY_API_KEY: 'lp_x' }).libraryIds, ['one', 'two']);
  assert.equal(sideConfig('destination', 'sketchfab', { publish: true }, { SKETCHFAB_API_TOKEN: 't' }).publish, true);
  assert.throws(() => sideConfig('destination', 'local', {}), /--to-dir/);
  await assert.rejects(pairConfig({ from: 'local', to: 'local' }, { 'from-dir': models, 'to-dir': join(models, 'copies') }), /outside the source folder/);
  await assert.rejects(pairConfig({ from: 'local', to: 'local' }, { 'from-dir': join(dir, 'nope'), 'to-dir': join(dir, 'x') }), /no folder/);

  const list = [{ sourceId: 'a1', name: 'Chair' }, { sourceId: 'b2', name: 'Lamp' }];
  assert.deepEqual(chooseModels(list, 'Lamp, a1').map((m) => m.sourceId), ['b2', 'a1']);
  assert.throws(() => chooseModels(list, 'Sofa'), /"Sofa"/);
  const provider = { name: 'Lepoly', capabilities: { formats: { out: ['original', 'glb'] } } };
  assert.equal(chooseFormat(provider), 'original');
  assert.throws(() => chooseFormat(provider, 'usdz'), UsageError);
  assert.equal(concurrencyOf('9', 2), 4);
  assert.throws(() => concurrencyOf('zero', 2), UsageError);
});

test('mistakes in the command exit with 2 and say what to change', async () => {
  for (const args of [['migrate', '--from', 'ftp'], ['migrate', '--bogus'], ['nonsense'], ['migrate', '--from', 'local', '--to', 'local', '--from-dir', models], ['upgrade', '--from', 'local', '--from-dir', models, '--to', 'local', '--to-dir', join(dir, 'x')]]) {
    const r = await cli(args);
    assert.equal(r.code, 2, `${args.join(' ')}\n${r.out}`);
  }
  const keys = await cli(['migrate', '--from', 'local', '--from-dir', models, '--to', 's3', '--s3-bucket', 'models-bucket']);
  assert.equal(keys.code, 2);
  assert.match(keys.stderr, /S3_ACCESS_KEY_ID/);
  const help = await cli(['--help']);
  for (const flag of ['--from', '--to-dir', '--s3-endpoint', '--s3-prefix', '--dry-run', '--models', '--yes', '--wait', 'S3_SECRET_ACCESS_KEY']) assert.ok(help.stdout.includes(flag), flag);
});

test('list and copy local folder → local folder; a second run skips what is there', async () => {
  const listed = await cli(['list', '--from', 'local', '--from-dir', models]);
  assert.equal(listed.code, 0, listed.out);
  assert.match(listed.stdout, /chair\.glb .* Oak chair/);
  const args = ['migrate', '--from', 'local', '--from-dir', models, '--to', 'local', '--to-dir', join(dir, 'copies'), '--out', join(dir, 'records')];
  const first = await cli([...args, '--yes']);
  assert.equal(first.code, 0, first.out);
  assert.match(first.stdout, /2 copied, 0 already there, 0 failed/);
  assert.equal((await readdir(join(dir, 'copies'))).filter((f) => !f.endsWith('.json')).length, 2);
  const again = await cli([...args, '--yes']);
  assert.equal(again.code, 0, again.out);
  assert.match(again.stdout, /0 to copy.*2 already there/);
});

test('local folder → S3: the dry run sends nothing, the copy lands, the secret is never printed', async () => {
  const env = { S3_ACCESS_KEY_ID: S3_KEYS.accessKeyId, S3_SECRET_ACCESS_KEY: S3_KEYS.secretAccessKey };
  const args = ['migrate', '--from', 'local', '--from-dir', models, '--to', 's3', '--s3-endpoint', `${fakes.base}/s3`, '--s3-region', 'auto', '--s3-bucket', 'models-bucket', '--s3-prefix', 'cli/', '--out', join(dir, 's3-records')];
  const before = fakes.state.s3.requests.filter((r) => r.method === 'PUT').length;
  const dry = await cli([...args, '--dry-run', '--models', 'Oak chair'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /would copy\s+Oak chair/);
  assert.doesNotMatch(dry.stdout, /lamp/i);
  assert.match(dry.stdout, /Nothing was downloaded or uploaded/);
  assert.equal(fakes.state.s3.requests.filter((r) => r.method === 'PUT').length, before);

  const run = await cli([...args, '--yes'], env);
  assert.equal(run.code, 0, run.out);
  assert.match(run.stdout, /2 copied/);
  assert.ok([...fakes.state.s3.objects.keys()].some((k) => k.startsWith('cli/') && k.endsWith('chair.glb')));
  for (const r of [dry, run]) assert.ok(!r.out.includes(S3_KEYS.secretAccessKey));

  // The records live in the per-user folder, not in --out: a run with another --out still knows.
  const elsewhere = await cli([...args.slice(0, -2), '--out', join(dir, 's3-records-other'), '--yes'], env);
  assert.equal(elsewhere.code, 0, elsewhere.out);
  assert.match(elsewhere.stdout, /0 to copy, 2 already there/);

  fakes.state.s3.refuse = /lamp/;
  // Fresh records (another state folder) and --no-check: everything is sent again.
  const failing = await cli([...args.slice(0, -2), '--out', join(dir, 's3-records-2'), '--no-check', '--yes'], { ...env, MODELMOVER_STATE_DIR: join(dir, 'state-2') });
  fakes.state.s3.refuse = null;
  assert.equal(failing.code, 1, failing.out);
  assert.match(failing.stdout, /1 failed/);
});

test('saved accounts and `keys` on the command line: checked before anything runs, never a key shown', async () => {
  // MODELMOVER_NO_KEYCHAIN is set for every run here (see cli()), so the keychain is never read.
  const off = await cli(['keys', 'list']);
  assert.equal(off.code, 2, off.out);
  assert.match(off.stderr, /keychain is turned off/);
  for (const [args, said] of [[['keys', 'bogus'], /Use keys list/], [['keys', 'forget'], /Name what to forget/], [['keys', 'rename', 'acct-x'], /new name/]]) {
    const r = await cli(args);
    assert.equal(r.code, 2, r.out);
    assert.match(r.stderr, said, 'a wrong `keys` command is a usage error, keychain or not');
  }
  const folder = await cli(['migrate', '--from', 'local', '--from-dir', models, '--to', 'local', '--to-dir', join(dir, 'acct-copies'), '--source-account', 'Studio', '--dry-run']);
  assert.equal(folder.code, 2, folder.out);
  assert.match(folder.stderr, /Local folder needs no keys/);
  const none = await cli(['migrate', '--from', 'local', '--from-dir', models, '--to', 's3', '--destination-account', 'Studio', '--dry-run']);
  assert.equal(none.code, 2, none.out);
  assert.match(none.stderr, /No S3-compatible storage account is saved/);
  const envWins = await cli(['migrate', '--from', 'local', '--from-dir', models, '--to', 's3', '--destination-account', 'Studio', '--dry-run'], { S3_ACCESS_KEY_ID: 'AKIDEXAMPLE', S3_SECRET_ACCESS_KEY: 'secret-value-xyz' });
  assert.equal(envWins.code, 2, envWins.out);
  assert.match(envWins.stderr, /come from the environment \(S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY\)/);
  assert.equal(envWins.out.includes('secret-value-xyz'), false);

  // `list --from sketchfab` reads Sketchfab only: it asks for that key alone, not Lepoly's too.
  const sf = await cli(['list', '--from', 'sketchfab']);
  assert.equal(sf.code, 2, sf.out);
  assert.match(sf.stderr, /Set SKETCHFAB_API_TOKEN \(/);
  assert.equal(/LEPOLY_API_KEY/.test(sf.stderr), false, sf.stderr);

  const help = await cli(['--help']);
  for (const text of ['--source-account', '--destination-account', '--no-keychain', 'MODELMOVER_NO_KEYCHAIN', 'keys rename', 'keys forget', 'forget-all', 'MODELMOVER_OUT', 'MODELMOVER_TOKEN']) assert.ok(help.stdout.includes(text), text);
});

test('the Node version check runs before any other module is loaded', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(BIN, 'utf8');
  assert.equal(/^import /m.test(source), false, 'no static import: it would load every module before the check');
  assert.ok(source.indexOf('process.versions.node') < source.indexOf('await import('));
});
