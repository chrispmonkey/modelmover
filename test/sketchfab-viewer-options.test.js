// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A model's Sketchfab 3D settings, for showing the Sketchfab side of a comparison the way it looks there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Sketchfab } from '../src/sketchfab.js';
import { createViewerRoutes } from '../src/viewer.js';

const UID = '51a339fde3ed4ac0beb57c736d94cd0e';
const listen = (handler) => new Promise((resolve) => { const s = createServer(handler).listen(0, '127.0.0.1', () => resolve(s)); });
const base = (s) => `http://127.0.0.1:${s.address().port}`;

test('viewerOptions reads a model’s settings with the token', async () => {
  let auth;
  const web = await listen((req, res) => { auth = req.headers.authorization; res.end(JSON.stringify({ camera: { fov: 45 } })); });
  try {
    const options = await new Sketchfab('tok').viewerOptions(UID, { web: base(web) });
    assert.deepEqual(options, { camera: { fov: 45 } });
    assert.equal(auth, 'Token tok');
  } finally { web.close(); }
});

test('paginate does not follow a next page to another host', async () => {
  let other = 0;
  const elsewhere = await listen((req, res) => { other++; res.end('{"results":[]}'); });
  const api = await listen((req, res) => res.end(JSON.stringify({ results: [{ uid: 'a' }], next: `${base(elsewhere)}/steal` })));
  try {
    const seen = [];
    for await (const m of new Sketchfab('tok', { base: base(api) }).paginate('/me/models')) seen.push(m.uid);
    assert.deepEqual(seen, ['a']);
    assert.equal(other, 0);
  } finally { api.close(); elsewhere.close(); }
});

async function ask(viewerOptions) {
  const sketchfab = { viewerOptions };
  const handle = createViewerRoutes({ get: () => ({ session: { sketchfab }, migrator: null }) });
  const server = await listen((req, res) => handle(req, res, new URL(req.url, 'http://x')));
  try {
    const res = await fetch(`${base(server)}/api/view/sketchfab/${UID}/scene`);
    return { status: res.status, body: await res.json() };
  } finally { server.close(); }
}

test('the scene route answers the settings', async () => {
  const { status, body } = await ask(async () => ({ lighting: {} }));
  assert.equal(status, 200);
  assert.deepEqual(body, { options: { lighting: {} } });
});

test('the scene route never fails the viewer: an error becomes null with a reason', async () => {
  const { status, body } = await ask(async () => { throw new Error('socket hang up'); });
  assert.equal(status, 200);
  assert.equal(body.options, null);
  assert.match(body.reason, /didn’t send/);
});
