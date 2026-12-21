// The no-session page's "paste your link" field: the whole printed link or just its token goes through
// the same exchange as the link itself (cookie + redirect), and the page never shows what was pasted.
// Also: listen(0) lets the system pick the port (the desktop app), and busy() says whether models move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, tokenFromPasted } from '../src/server.js';

const SECRET = 'paste-test-secret-abcdefghijklmnopqrstuvwxyz0123456';

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    })
      .on('error', reject)
      .end();
  });
}

async function withApp(work, { port = 47420, ...options } = {}) {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-paste-'));
  const app = createApp({ outDir, recordsDir: outDir, env: {}, sessionToken: SECRET, ...options });
  const listening = await app.listen(port);
  try {
    await work(listening, app);
  } finally {
    listening.server.close();
    await rm(outDir, { recursive: true, force: true });
  }
}

test('tokenFromPasted: the whole link, a link without http://, or just the token', () => {
  assert.equal(tokenFromPasted(`http://localhost:4949/?token=${encodeURIComponent(SECRET)}`), SECRET);
  assert.equal(tokenFromPasted(`  localhost:4951/help/faq?x=1&token=${SECRET}\n`), SECRET);
  assert.equal(tokenFromPasted(`http://127.0.0.1:4949/?token=a%2Bb`), 'a+b');
  assert.equal(tokenFromPasted(SECRET), SECRET);
  assert.equal(tokenFromPasted(` ${SECRET} `), SECRET);
  assert.equal(tokenFromPasted(''), '');
  assert.equal(tokenFromPasted(undefined), '');
  assert.equal(tokenFromPasted('http://localhost:4949/?token=%E0%A4%A'), '%E0%A4%A', 'malformed escapes come back raw, and won’t match');
});

test('the no-session page has a paste field that never shows or pre-fills the token', async () => {
  await withApp(async ({ port }) => {
    const r = await get(port, '/');
    assert.equal(r.status, 401);
    assert.match(r.text, /<form method="get"/);
    assert.match(r.text, /<label for="link">Or paste your link<\/label>/);
    const input = r.text.match(/<input[^>]*>/)[0];
    assert.match(input, /name="link"/);
    assert.match(input, /type="password"/, 'what is pasted is not shown');
    assert.match(input, /autocomplete="off"/);
    assert.doesNotMatch(input, /value=/, 'nothing pre-filled');
    assert.doesNotMatch(r.text, /<script/);
    assert.match(r.headers['content-security-policy'], /form-action 'self'/);
    assert.equal(r.text.includes(SECRET), false);
  });
});

test('pasting the whole link, or just the token, signs in through the same cookie + redirect', async () => {
  await withApp(async ({ port, link }) => {
    for (const pasted of [link, SECRET, `localhost:${port}/?token=${SECRET}`]) {
      const r = await get(port, `/help/faq?x=1&link=${encodeURIComponent(pasted)}`);
      assert.equal(r.status, 303, pasted);
      assert.equal(r.headers.location, '/help/faq?x=1', 'the pasted link leaves the address bar');
      const [cookie] = r.headers['set-cookie'];
      assert.match(cookie, new RegExp(`^mm_session_${port}=`));
      for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(attribute), attribute);
      assert.equal((await get(port, '/api/session', { cookie: cookie.split(';')[0] })).status, 200);
    }
  });
});

test('a wrong paste: redirected without it, the page says so, no cookie, nothing echoed', async () => {
  await withApp(async ({ port }) => {
    const wrong = 'not-the-secret-' + 'x'.repeat(30);
    let r = await get(port, `/?link=${encodeURIComponent(`http://localhost:${port}/?token=${wrong}`)}`);
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, '/?retry=1');
    assert.equal(r.headers['set-cookie'], undefined);
    r = await get(port, r.headers.location);
    assert.equal(r.status, 401);
    assert.match(r.text, /role="alert"/);
    assert.match(r.text, /didn’t open Model Mover/);
    assert.equal(r.text.includes(wrong), false);
    // Without retry=1 there is no error message.
    assert.doesNotMatch((await get(port, '/')).text, /role="alert"/);
    // A paste of nothing is refused the same way.
    assert.equal((await get(port, '/?link=')).headers.location, '/?retry=1');
    // ?link= on the API is not an exchange.
    assert.equal((await get(port, `/api/session?link=${SECRET}`)).status, 401);
  });
});

test('signed in from the page after a refused paste, the retry flag is dropped', async () => {
  await withApp(async ({ port }) => {
    const r = await get(port, `/?retry=1&link=${encodeURIComponent(SECRET)}`);
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, '/');
  });
});

test('listen(0): the system picks a free port, and the Host check uses it', async () => {
  await withApp(
    async ({ port, url, link }) => {
      assert.ok(port > 0);
      assert.equal(url, `http://localhost:${port}`);
      assert.equal(new URL(link).port, String(port));
      assert.equal((await get(port, '/api/session', { authorization: `Bearer ${SECRET}` })).status, 200);
      assert.equal((await get(port, '/api/session', { authorization: `Bearer ${SECRET}`, host: `127.0.0.1:${port}` })).status, 200);
      assert.equal((await get(port, '/api/session', { authorization: `Bearer ${SECRET}`, host: 'localhost:0' })).status, 403);
    },
    { port: 0 },
  );
});

test('busy() is false while nothing moves', async () => {
  await withApp(async (_listening, app) => {
    assert.equal(app.busy(), false);
  });
});
