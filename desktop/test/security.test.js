// The window's lock-down: webPreferences, which URLs stay in the app, go to the system browser or are
// dropped, which requests and permissions pass, the CSP fallback, and harden() on a fake webContents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ALLOWED_PERMISSIONS, STRICT_CSP, externalUrl, harden, isAppUrl, navigationDecision, permissionAllowed, requestAllowed, secureWebPreferences, withCsp } from '../lib/security.js';

const ORIGIN = 'http://127.0.0.1:47427';

test('webPreferences: isolation, sandbox, no Node.js, no webview, web security on', () => {
  const prefs = secureWebPreferences();
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.nodeIntegrationInWorker, false);
  assert.equal(prefs.nodeIntegrationInSubFrames, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.allowRunningInsecureContent, false);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.experimentalFeatures, false);
  assert.equal(prefs.navigateOnDragDrop, false);
  assert.equal(prefs.devTools, false, 'no devtools unless asked (development)');
  assert.equal('preload' in prefs, false, 'no preload: nothing is exposed to the page');
  const session = {};
  assert.equal(secureWebPreferences({ session, devTools: true }).session, session);
});

test('isAppUrl: same scheme, host and port only', () => {
  assert.equal(isAppUrl(`${ORIGIN}/help/faq?x=1#a`, ORIGIN), true);
  assert.equal(isAppUrl('http://127.0.0.1:47428/', ORIGIN), false);
  assert.equal(isAppUrl('http://localhost:47427/', ORIGIN), false);
  assert.equal(isAppUrl('https://127.0.0.1:47427/', ORIGIN), false);
  assert.equal(isAppUrl('not a url', ORIGIN), false);
  assert.equal(isAppUrl(`${ORIGIN}/`, 'nonsense'), false);
});

test('externalUrl: http(s) elsewhere only; no credentials, no local servers, no other schemes', () => {
  assert.equal(externalUrl('https://sketchfab.com/settings/password', ORIGIN), 'https://sketchfab.com/settings/password');
  assert.equal(externalUrl('http://example.com', ORIGIN), 'http://example.com/');
  for (const bad of ['file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,hi', 'smb://server/share', 'mailto:a@b.c', 'https://user:pw@example.com/', `${ORIGIN}/help`, 'http://localhost:4949/', 'http://127.0.0.1:9000/', 'http://[::1]:80/', 'http://0.0.0.0/', 'nonsense', '']) {
    assert.equal(externalUrl(bad, ORIGIN), null, bad);
  }
});

test('navigationDecision: allow the app, send http(s) elsewhere out, deny the rest', () => {
  assert.equal(navigationDecision(`${ORIGIN}/start`, ORIGIN), 'allow');
  assert.equal(navigationDecision('https://lepoly.com/', ORIGIN), 'external');
  assert.equal(navigationDecision('file:///Users/', ORIGIN), 'deny');
  assert.equal(navigationDecision('http://localhost:4949/', ORIGIN), 'deny');
});

test('requestAllowed: the app, https images, browser-internal URLs; nothing else', () => {
  assert.equal(requestAllowed({ url: `${ORIGIN}/api/session`, resourceType: 'xhr' }, ORIGIN), true);
  assert.equal(requestAllowed({ url: 'https://media.sketchfab.com/t.jpg', resourceType: 'image' }, ORIGIN), true);
  assert.equal(requestAllowed({ url: 'data:image/png;base64,AA', resourceType: 'image' }, ORIGIN), true);
  assert.equal(requestAllowed({ url: 'blob:http://127.0.0.1:47427/x', resourceType: 'xhr' }, ORIGIN), true);
  assert.equal(requestAllowed({ url: 'https://evil.example/x.js', resourceType: 'script' }, ORIGIN), false);
  assert.equal(requestAllowed({ url: 'https://evil.example/', resourceType: 'xhr' }, ORIGIN), false);
  assert.equal(requestAllowed({ url: 'https://evil.example/', resourceType: 'subFrame' }, ORIGIN), false);
  assert.equal(requestAllowed({ url: 'http://media.example/t.jpg', resourceType: 'image' }, ORIGIN), false, 'plain http images');
  assert.equal(requestAllowed({ url: 'http://localhost:4949/api/session', resourceType: 'xhr' }, ORIGIN), false);
  assert.equal(requestAllowed({ url: 'file:///etc/hosts', resourceType: 'other' }, ORIGIN), false);
});

test('permissions: only full screen and clipboard writes, only for the app', () => {
  assert.deepEqual([...ALLOWED_PERMISSIONS].sort(), ['clipboard-sanitized-write', 'fullscreen']);
  assert.equal(permissionAllowed('fullscreen', `${ORIGIN}/`, ORIGIN), true);
  assert.equal(permissionAllowed('fullscreen', 'https://example.com/', ORIGIN), false);
  for (const p of ['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'openExternal', 'clipboard-read', 'pointerLock', 'display-capture', 'hid', 'serial', 'usb', 'fileSystem', 'unknown']) {
    assert.equal(permissionAllowed(p, `${ORIGIN}/`, ORIGIN), false, p);
  }
});

test('withCsp: an app page without a CSP gets the strict one; others are left as they are', () => {
  const added = withCsp({ resourceType: 'mainFrame', url: `${ORIGIN}/`, responseHeaders: { 'Content-Type': ['text/html'] } }, ORIGIN);
  assert.deepEqual(added['Content-Security-Policy'], [STRICT_CSP]);
  for (const part of ["default-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'"]) assert.ok(STRICT_CSP.includes(part), part);
  assert.doesNotMatch(STRICT_CSP, /'unsafe-inline'|'unsafe-eval'|\*/);
  const own = { 'content-security-policy': ["default-src 'none'"] };
  assert.equal(withCsp({ resourceType: 'mainFrame', url: `${ORIGIN}/`, responseHeaders: own }, ORIGIN), own);
  const json = { 'Content-Type': ['application/json'] };
  assert.equal(withCsp({ resourceType: 'xhr', url: `${ORIGIN}/api/session`, responseHeaders: json }, ORIGIN), json);
});

/** A webContents with just what harden() uses. */
function fakeContents() {
  const contents = new EventEmitter();
  contents.setWindowOpenHandler = (handler) => (contents.openHandler = handler);
  return contents;
}
const event = (extra = {}) => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra });

test('harden: navigation, redirects, frames, window.open and <webview> on a webContents', () => {
  const contents = fakeContents();
  const opened = [];
  harden(contents, { origin: () => ORIGIN, openExternal: (url) => opened.push(url), newWindowOptions: () => ({ webPreferences: secureWebPreferences() }) });

  let e = event();
  contents.emit('will-navigate', e, `${ORIGIN}/help`);
  assert.equal(e.defaultPrevented, false);
  e = event();
  contents.emit('will-navigate', e, 'https://sketchfab.com/');
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(opened, ['https://sketchfab.com/']);
  e = event();
  contents.emit('will-redirect', e, 'file:///etc/passwd');
  assert.equal(e.defaultPrevented, true);
  assert.equal(opened.length, 1, 'file: is never opened');
  e = event({ url: 'https://ads.example/', isMainFrame: false });
  contents.emit('will-frame-navigate', e);
  assert.equal(e.defaultPrevented, true);
  e = event({ url: 'https://x.example/', isMainFrame: true });
  contents.emit('will-frame-navigate', e);
  assert.equal(e.defaultPrevented, false, 'the main frame is will-navigate’s, not handled twice');
  e = event();
  contents.emit('will-attach-webview', e);
  assert.equal(e.defaultPrevented, true);

  const own = contents.openHandler({ url: `${ORIGIN}/help` });
  assert.equal(own.action, 'allow');
  assert.equal(own.overrideBrowserWindowOptions.webPreferences.sandbox, true);
  assert.deepEqual(contents.openHandler({ url: 'https://lepoly.com/' }), { action: 'deny' });
  assert.equal(opened.at(-1), 'https://lepoly.com/');
  assert.deepEqual(contents.openHandler({ url: 'javascript:alert(1)' }), { action: 'deny' });
  assert.equal(opened.length, 3);
});
