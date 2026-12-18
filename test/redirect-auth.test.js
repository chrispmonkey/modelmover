// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Downloads send a key and may be redirected to a file host (a CDN or a signed URL). The key must not follow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const listen = (handler) => new Promise((resolve) => { const s = createServer(handler).listen(0, '127.0.0.1', () => resolve(s)); });

test('a redirect to another host does not carry the Authorization header', async () => {
  let seen = 'not called';
  const files = await listen((req, res) => { seen = req.headers.authorization ?? null; res.end('glTF'); });
  const api = await listen((req, res) => { res.writeHead(302, { location: `http://127.0.0.1:${files.address().port}/model.glb` }); res.end(); });
  try {
    const res = await fetch(`http://127.0.0.1:${api.address().port}/download`, { headers: { authorization: 'Bearer secret-key' } });
    assert.equal(await res.text(), 'glTF');
    assert.equal(seen, null, 'the file host must not receive the key');
  } finally {
    api.close();
    files.close();
  }
});
