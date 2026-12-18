// Keys from the environment (a .env file, `op run`, `bws run`…) are held for the app's connect steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { AUTH, SESSION } from './fakes.js';

const get = (port, path) =>
  new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...AUTH } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.end();
  });

test('every provider whose keys are all in the environment is held, none of the secrets reach the page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-env-'));
  const env = { SCENARIO_API_KEY: 'sc-key', SCENARIO_API_SECRET: 'sc-secret-value', POLYCAM_API_TOKEN: 'poly_secret', ECHO3D_API_KEY: 'only-one-of-three', S3_ACCESS_KEY_ID: 'AKIDX', S3_SECRET_ACCESS_KEY: 's3-secret' };
  const app = createApp({ sessionToken: SESSION,  outDir: dir, env });
  await app.connectFromEnv();
  const { server, port } = await app.listen(40000 + Math.floor(Math.random() * 20000));
  try {
    const text = await get(port, '/api/session');
    assert.deepEqual(JSON.parse(text).saved.sort(), ['polycam', 's3', 'scenario'], 'echo3D needs all three of its keys');
    for (const secret of ['sc-secret-value', 'poly_secret', 's3-secret']) assert.equal(text.includes(secret), false);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
