// Fab: an export folder read like a local folder, marked as Fab, source only, with a license note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider, PROVIDERS } from '../src/providers/index.js';
import { pickPair, sideConfig } from '../src/cli.js';

test('Fab export folder: models found, marked as Fab, carried with a license note', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'x2x-fab-'));
  try {
    await mkdir(join(dir, 'Rusty_Barrel'), { recursive: true });
    await writeFile(join(dir, 'Rusty_Barrel', 'Rusty_Barrel.glb'), Buffer.from('glTF'));
    const fab = createProvider('fab', { path: dir });
    await fab.connect();
    const models = await fab.listModels();
    assert.equal(models.length, 1);
    assert.equal(models[0].sourceProvider, 'fab');
    const pkg = await fab.download(models[0], { dir: join(dir, '.work') });
    assert.equal(pkg.main.split('/').pop(), 'Rusty_Barrel.glb');
    assert.match(pkg.note, /Fab license/);
    assert.equal(fab.capabilities.destination, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI: Fab reads --from-dir and can’t be a destination', () => {
  assert.deepEqual(sideConfig('source', 'fab', { 'from-dir': '/tmp/fab' }), { path: '/tmp/fab' });
  assert.throws(() => sideConfig('source', 'fab', {}), /--from-dir/);
  assert.throws(() => pickPair({ from: 'local', to: 'fab' }), /can’t be where models go/);
  assert.equal(PROVIDERS.fab.capabilities.source, true);
});
