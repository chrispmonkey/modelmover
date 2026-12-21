// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// How the desktop app's windows are locked down. Plain functions with no Electron import, so the
// tests can check them without starting Electron; main.js applies them.
//
// The window shows the engine's own pages from http://127.0.0.1:<port>, the app's origin. It runs
// with no Node.js, in Chromium's sandbox, isolated from any preload (there is none), under the
// engine's Content-Security-Policy (and STRICT_CSP for any app page that came without one). It may
// navigate and open windows only within the app's origin; an http(s) link elsewhere opens in the
// system browser, anything else is dropped. Of the network, only the app's origin and https images
// (thumbnails from the platforms) are reached. Permissions are refused, but full screen (the 3D
// viewer) and writing to the clipboard.

/** webPreferences for every window: the Electron security checklist, applied. */
export function secureWebPreferences({ session, devTools = false } = {}) {
  return {
    ...(session ? { session } : {}),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    spellcheck: false,
    devTools,
  };
}

/** The CSP for an app page that arrives without one (the engine sends its own with every page). */
export const STRICT_CSP = ["default-src 'self'", "img-src 'self' https: data: blob:", "style-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "connect-src 'self' blob: data:", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"].join('; ');

/** The permissions a page of the app may have; every other request is refused. */
export const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

function parse(url) {
  try {
    return new URL(String(url));
  } catch {
    return null;
  }
}

/** Whether `url` is a page of the app: the same scheme, host and port as `origin`. */
export function isAppUrl(url, origin) {
  const u = parse(url);
  const o = parse(origin);
  return Boolean(u && o && u.origin === o.origin);
}

/**
 * The address to open in the system browser for a link to elsewhere, or null when it may not be
 * opened: only http and https, with no user name or password in it, and not the app's own origin
 * (a browser there has no session). Returns the normalized URL.
 */
export function externalUrl(url, origin) {
  const u = parse(url);
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
  if (u.username || u.password || !u.hostname) return null;
  if (origin && isAppUrl(u.href, origin)) return null;
  // Another server on this machine is no "elsewhere": a link there could reach a local service.
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/i.test(u.hostname)) return null;
  return u.href;
}

/** What to do with a navigation of a window to `url`: 'allow', 'external' (system browser) or 'deny'. */
export function navigationDecision(url, origin) {
  if (isAppUrl(url, origin)) return 'allow';
  return externalUrl(url, origin) ? 'external' : 'deny';
}

/**
 * Whether a request of the app's session may go out: the app's own origin, https images, and the
 * browser's own data:, blob: and devtools: URLs. Everything else (scripts, frames, fetches to other
 * hosts, plain http anywhere but the app) is cancelled.
 */
export function requestAllowed({ url, resourceType }, origin) {
  const u = parse(url);
  if (!u) return false;
  if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'devtools:') return true;
  if (isAppUrl(u.href, origin)) return true;
  return u.protocol === 'https:' && resourceType === 'image';
}

/** Whether a permission is granted to a page: only the allowed ones, and only for the app's origin. */
export function permissionAllowed(permission, requestingUrl, origin) {
  return ALLOWED_PERMISSIONS.has(permission) && isAppUrl(requestingUrl, origin);
}

/**
 * Response headers with a CSP added when an app page (a main or sub frame) came without one.
 * Returns the headers to use (the same object when nothing changes).
 */
export function withCsp(details, origin) {
  const { resourceType, url, responseHeaders = {} } = details;
  if (resourceType !== 'mainFrame' && resourceType !== 'subFrame') return responseHeaders;
  if (!isAppUrl(url, origin)) return responseHeaders;
  const has = Object.keys(responseHeaders).some((name) => name.toLowerCase() === 'content-security-policy');
  return has ? responseHeaders : { ...responseHeaders, 'Content-Security-Policy': [STRICT_CSP] };
}

/**
 * Locks down a webContents: navigation, redirects, new windows and <webview>. `origin()` returns the
 * app's origin (known once the engine listens); `openExternal(url)` opens the system browser;
 * `newWindowOptions()` gives the options of a window the app opens on its own origin (help in a new
 * window), so it is as locked down as the first.
 */
export function harden(contents, { origin, openExternal, newWindowOptions }) {
  const guard = (event, url) => {
    const decision = navigationDecision(url, origin());
    if (decision === 'allow') return;
    event.preventDefault();
    if (decision === 'external') openExternal(externalUrl(url, origin()));
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  // Frames inside a page (the main frame is will-navigate's).
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame) guard(event, event.url);
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const decision = navigationDecision(url, origin());
    if (decision === 'allow') return { action: 'allow', overrideBrowserWindowOptions: newWindowOptions() };
    if (decision === 'external') openExternal(externalUrl(url, origin()));
    return { action: 'deny' };
  });
}
