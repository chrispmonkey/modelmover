// Regressions found auditing the core providers (S3 paths, SigV4 addressing).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../src/providers/index.js';
import { S3Client } from '../src/providers/s3.js';
import { canonicalModel } from '../src/providers/metadata.js';
import { S3_KEYS, startFakes } from './fakes.js';

let fakes;
let dir;
before(async () => {
  fakes = await startFakes();
  dir = await mkdtemp(join(tmpdir(), 'mm-audit-core-'));
});
after(async () => {
  await fakes.close();
  await rm(dir, { recursive: true, force: true });
});

const s3 = (extra = {}) => createProvider('s3', { ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket', ...extra });

test('S3 upload: a file name with ../ inside it stays in the model folder', async () => {
  const dest = s3({ prefix: 'audit-up' });
  const src = join(dir, 'up');
  await mkdir(src, { recursive: true });
  await writeFile(join(src, 'm.glb'), 'glb');
  await writeFile(join(src, 'evil.json'), '{"name":"hijacked"}');
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'm.glb', name: 'Victim' });
  const pkg = {
    files: [
      { path: join(src, 'm.glb'), name: 'm.glb', sizeBytes: 3 },
      { path: join(src, 'evil.json'), name: 'textures/../../Other/model.json', sizeBytes: 19 },
      { path: join(src, 'evil.json'), name: 'a/../../../outside.json', sizeBytes: 19 },
    ],
    main: 'm.glb',
    thumbnail: null,
  };
  await dest.upload(pkg, model);
  const keys = [...fakes.state.s3.objects.keys()].filter((k) => k.startsWith('audit-up/') || k === 'outside.json');
  assert.ok(keys.length > 0);
  for (const key of keys) assert.ok(key.startsWith('audit-up/Victim/'), `${key} was written outside the model's folder`);
});

test('S3 client: a key with a dot segment is never sent as another key', async () => {
  const client = new S3Client({ ...S3_KEYS, endpoint: `${fakes.base}/s3`, region: 'auto', bucket: 'models-bucket' });
  await assert.rejects(client.putBuffer('audit-dot/a/../b.txt', Buffer.from('x')));
  assert.equal(fakes.state.s3.objects.has('audit-dot/b.txt'), false);
});

test('S3 download: an object key with ../ cannot write beside the work folder', async () => {
  const objects = fakes.state.s3.objects;
  objects.set('audit-dl/Chair/model.json', Buffer.from(JSON.stringify({ name: 'Chair', main: 'chair.glb' })));
  objects.set('audit-dl/Chair/chair.glb', Buffer.from('glb'));
  objects.set('audit-dl/Chair/../Chair-evil/x.glb', Buffer.from('evil'));
  objects.set('audit-dl/Chair-evil/x.glb', Buffer.from('evil'));
  const source = s3({ prefix: 'audit-dl' });
  const models = await source.listModels();
  const chair = models.find((m) => m.sourceId === 'Chair');
  const work = join(dir, 'dl');
  await mkdir(work, { recursive: true });
  await source.download(chair, { dir: join(work, 'Chair') }).catch(() => {});
  assert.deepEqual((await readdir(work)).sort(), ['Chair'], 'nothing written beside the model folder');
});

test('S3 on AWS: a bucket name with dots is addressed path-style (its TLS certificate covers one level only)', () => {
  const client = new S3Client({ ...S3_KEYS, region: 'eu-west-1', bucket: 'my.models.bucket' });
  const url = client.url('a/b.glb');
  assert.equal(url.host, 's3.eu-west-1.amazonaws.com');
  assert.equal(url.pathname, '/my.models.bucket/a/b.glb');
  assert.equal(new S3Client({ ...S3_KEYS, region: 'eu-west-1', bucket: 'plain-bucket' }).url('k').host, 'plain-bucket.s3.eu-west-1.amazonaws.com');
});

test('S3 source: a folder whose keys have a dot segment does not break the listing of the others', async () => {
  const objects = fakes.state.s3.objects;
  objects.set('audit-ls/Good/model.json', Buffer.from(JSON.stringify({ name: 'Good', main: 'g.glb' })));
  objects.set('audit-ls/Good/g.glb', Buffer.from('glb'));
  objects.set('audit-ls/x/../Bad/model.json', Buffer.from(JSON.stringify({ name: 'Bad' })));
  objects.set('audit-ls/x/../Bad/b.glb', Buffer.from('glb'));
  const models = await s3({ prefix: 'audit-ls' }).listModels();
  assert.ok(models.some((m) => m.name === 'Good'));
});

test('a custom license keeps its link through model.json', async () => {
  const { resolveLicense } = await import('../src/providers/licenses.js');
  const { fromSidecar, toSidecar } = await import('../src/providers/metadata.js');
  const license = { id: 'custom', label: 'Studio EULA', url: 'https://studio.example/eula' };
  assert.deepEqual(resolveLicense(license), license);
  const model = canonicalModel({ sourceProvider: 'local', sourceId: 'a', name: 'A', license });
  assert.deepEqual(canonicalModel({ sourceProvider: 's3', sourceId: 'a', ...fromSidecar(JSON.parse(JSON.stringify(toSidecar(model)))) }).license, license);
});

test('Sketchfab collections: a name past 64 characters is found again on the next run, not made twice', async () => {
  const { SketchfabProvider } = await import('../src/providers/sketchfab.js');
  const long = 'A very long collection name that goes on and on past the Sketchfab limit';
  const calls = [];
  const provider = new SketchfabProvider({
    client: {
      token: 't',
      async *paginate() {
        yield { name: long.slice(0, 64), uid: 'col-made-last-run' };
      },
    },
  });
  provider.call = async (method, path) => {
    calls.push(`${method} ${path}`);
    return { data: { uid: 'new' }, headers: new Headers() };
  };
  const { made } = await provider.ensureCollections([{ name: long, description: '', destIds: ['m1'] }]);
  assert.deepEqual(calls, ['POST /collections/col-made-last-run/models']);
  assert.equal(made[0].id, 'col-made-last-run');
});
