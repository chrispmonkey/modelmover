// The session secret: only the browser that opened the terminal's link (a cookie, per port) or a
// script with the Bearer token may use the API; pages say how to get in; the secret leaks nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';

const SECRET = 'session-test-secret-abcdefghijklmnopqrstuvwxyz012345';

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

async function withApp(options, work) {
  const outDir = await mkdtemp(join(tmpdir(), 'mm-session-'));
  const logged = [];
  const originals = {};
  for (const name of ['log', 'info', 'warn', 'error']) {
    originals[name] = console[name];
    console[name] = (...args) => logged.push(args.map(String).join(' '));
  }
  const app = createApp({ outDir, env: {}, ...options });
  const listening = await app.listen(40000 + Math.floor(Math.random() * 20000));
  try {
    await work(listening, logged);
  } finally {
    Object.assign(console, originals);
    listening.server.close();
    await rm(outDir, { recursive: true, force: true });
  }
}

test('pages and the API need the session: link → cookie → 303; Bearer for scripts; everything else 401', async () => {
  await withApp({ sessionToken: SECRET }, async ({ port, link }, logged) => {
    const seen = [];
    const go = async (...args) => {
      const r = await get(port, ...args);
      seen.push(r.text, JSON.stringify({ ...r.headers, 'set-cookie': undefined }));
      return r;
    };
    // The page without the link: a friendly page, no app.
    let r = await go('/');
    assert.equal(r.status, 401);
    assert.match(r.text, /Open Model Mover from the link in your terminal/);
    assert.doesNotMatch(r.text, /<script/);
    assert.equal((await go('/help/faq')).status, 401);
    // Static files hold no data and stay public.
    assert.equal((await go('/app.css')).status, 200);

    // The link: the token becomes a cookie, and the address bar loses it.
    assert.equal(link, `http://localhost:${port}/?token=${encodeURIComponent(SECRET)}`);
    r = await go(`/help/faq?x=1&token=${encodeURIComponent(SECRET)}`);
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, '/help/faq?x=1');
    const [cookie] = r.headers['set-cookie'];
    assert.match(cookie, new RegExp(`^mm_session_${port}=`));
    for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(attribute), attribute);
    assert.ok(!/Secure/.test(cookie), 'plain http on loopback');
    const jar = cookie.split(';')[0];

    // The API: 401 without, 200 with the cookie or the Bearer token.
    r = await go('/api/session');
    assert.equal(r.status, 401);
    assert.deepEqual(JSON.parse(r.text), { error: { code: 'NO_SESSION', message: 'Open Model Mover from the link in your terminal.' } });
    assert.equal((await go('/api/session', { cookie: jar })).status, 200);
    assert.equal((await go('/', { cookie: jar })).status, 200);
    assert.equal((await go('/api/session', { authorization: `Bearer ${SECRET}` })).status, 200);
    assert.equal((await go('/api/view/lepoly/x/current')).status, 401, 'the viewer too');
    assert.equal((await go('/api/help')).status, 401, 'and help, like every /api route');

    // A wrong secret of the same length, a wrong token in the link, another port's cookie: refused.
    const wrong = SECRET.slice(0, -1) + (SECRET.endsWith('5') ? '6' : '5');
    assert.equal((await go('/api/session', { authorization: `Bearer ${wrong}` })).status, 401);
    assert.equal((await go('/api/session', { cookie: `mm_session_${port}=${wrong}` })).status, 401);
    assert.equal((await go('/api/session', { cookie: `mm_session_${port + 1}=${encodeURIComponent(SECRET)}` })).status, 401);
    r = await go(`/?token=${wrong}`);
    assert.equal(r.status, 401);
    assert.equal(r.headers['set-cookie'], undefined);

    // The Host and Sec-Fetch-Site checks still come first.
    assert.equal((await go('/api/session', { authorization: `Bearer ${SECRET}`, 'sec-fetch-site': 'cross-site' })).status, 403);

    // The secret is in no body, no other header, and nothing logged.
    for (const text of [...seen, ...logged]) assert.equal(text.includes(SECRET), false);
  });
});

test('a new secret each launch, unless MODELMOVER_TOKEN fixes one', async () => {
  const links = [];
  for (let i = 0; i < 2; i++) await withApp({}, async ({ link }) => links.push(new URL(link).searchParams.get('token')));
  assert.notEqual(links[0], links[1]);
  assert.match(links[0], /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url');
  await withApp({ env: { MODELMOVER_TOKEN: SECRET } }, async ({ port }) => {
    assert.equal((await get(port, '/api/session', { authorization: `Bearer ${SECRET}` })).status, 200);
  });
});

test('a malformed session cookie is no session (401), not a crash (500)', async () => {
  await withApp({ sessionToken: SECRET }, async ({ port }) => {
    const r = await get(port, '/api/session', { cookie: `mm_session_${port}=%E0%A4%A` });
    assert.equal(r.status, 401);
    assert.equal(JSON.parse(r.text).error.code, 'NO_SESSION');
  });
});

test('a short MODELMOVER_TOKEN still works, and does not garble every answer by being hidden in it', async () => {
  await withApp({ env: { MODELMOVER_TOKEN: 'e' } }, async ({ port }) => {
    const r = await get(port, '/api/session', { authorization: 'Bearer e' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.text);
    assert.doesNotMatch(r.text, /\[hidden\]/);
    assert.ok('connected' in body || Object.keys(body).length > 0);
  });
});
