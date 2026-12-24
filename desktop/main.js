// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Model Mover, the desktop app: the engine runs in this process (as `modelmover` runs it), its pages
// show in a locked-down window, and nobody needs a terminal.
//
// The session secret is made here, given to the engine, and handed to the window as an HttpOnly
// cookie set straight into its (separate) session: it never appears in a URL, a terminal or a file.
//
//   electron .            development (the repository's src/ is the engine)
//   electron . --smoke    starts, loads the app, checks it from inside the window, prints the
//                         result as JSON and quits (0 when every check passed). Needs a scratch
//                         MODELMOVER_STATE_DIR, and never touches the keychain.
//                         --smoke-shot=<file.png> also saves a picture of the window.

import { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, nativeTheme, session as electronSession, shell } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineRoot, startEngine } from './lib/engine.js';
import { featureChecks } from './lib/smoke-features.js';
import { createSetup } from './lib/setup.js';
import { menuTemplate } from './lib/menu.js';
import { externalUrl, harden, permissionAllowed, requestAllowed, secureWebPreferences, withCsp } from './lib/security.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NAME = 'Model Mover';
const APP_ID = 'com.upleveltech.modelmover';
const SMOKE = process.argv.includes('--smoke');
const SHOT = process.argv.find((a) => a.startsWith('--smoke-shot='))?.slice('--smoke-shot='.length) || null;
const DEV = !app.isPackaged;
const LIGHT_BG = '#f6f6f4';
const DARK_BG = '#151514';

const log = (...parts) => {
  if (DEV || SMOKE) console.log('[modelmover]', ...parts);
};

// ---- before ready --------------------------------------------------------------------------------

app.setName(NAME);
// The smoke test never writes outside its scratch folder, exports included.
if (SMOKE && process.env.MODELMOVER_STATE_DIR?.trim()) process.env.MODELMOVER_OUT = join(process.env.MODELMOVER_STATE_DIR.trim(), 'smoke-export');
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
// Every renderer in Chromium's sandbox, whatever a window asks for.
app.enableSandbox();

// Electron's own profile (cookies, local storage, the single-instance lock) goes in a folder of its
// own, inside the state folder when MODELMOVER_STATE_DIR moves that (tests), else beside the records
// in the per-user folder ("Model Mover" on macOS and Windows), never mixed into it.
if (SMOKE && !process.env.MODELMOVER_STATE_DIR?.trim()) {
  // The smoke test runs beside anything else, with its own profile, in a scratch state folder.
  console.error('--smoke needs MODELMOVER_STATE_DIR set to a scratch folder.');
  process.exit(2);
}
app.setPath('userData', process.env.MODELMOVER_STATE_DIR?.trim() ? join(process.env.MODELMOVER_STATE_DIR.trim(), SMOKE ? 'electron-smoke' : 'electron') : join(app.getPath('appData'), NAME, 'electron'));

// One app at a time: a second launch focuses this one's window, and quits.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  main().catch((error) => {
    console.error(error);
    if (!SMOKE) dialog.showErrorBox(`${NAME} couldn’t start`, String(error?.message ?? error));
    app.exit(1);
  });
}

// ---- state ---------------------------------------------------------------------------------------

let engine = null;
let setup = null;
let win = null;
let tray = null;
let inBackground = false; // the window closed while models move: the app lives in the tray / menu bar
let quitting = false; // a quit was confirmed: windows close without asking
let shutDown = false; // the engine has stopped: the next quit goes through
let updates = null;
const openedExternally = []; // the smoke test's record, instead of opening a browser

function openExternal(url) {
  const safe = externalUrl(url, engine?.origin);
  if (!safe) return;
  if (SMOKE) return void openedExternally.push(safe);
  shell.openExternal(safe).catch(() => {});
}

// ---- the window ----------------------------------------------------------------------------------

let appSession = null;

function windowOptions() {
  return {
    width: 1280,
    height: 860,
    minWidth: 820,
    minHeight: 560,
    title: NAME,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_BG : LIGHT_BG,
    autoHideMenuBar: false,
    ...(process.platform === 'linux' ? { icon: join(HERE, 'assets', 'icon.png') } : {}),
    webPreferences: secureWebPreferences({ session: appSession, devTools: DEV }),
  };
}

function createWindow() {
  win = new BrowserWindow(windowOptions());
  win.once('ready-to-show', () => {
    if (!SMOKE || SHOT) win.show();
  });
  win.on('close', (event) => {
    if (quitting || !engine?.app.busy()) return;
    event.preventDefault();
    askWhileMoving().then((choice) => {
      if (choice === 'background') toBackground();
      else if (choice === 'quit') confirmQuit();
    });
  });
  win.on('closed', () => {
    win = null;
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone:', details.reason);
    if (details.reason !== 'clean-exit' && win) win.loadURL(`${engine.origin}/`);
  });
  // The first run starts on the setup page, until it is finished or skipped.
  win.loadURL(`${engine.origin}${SMOKE || setup.seen() ? '/' : '/welcome'}`);
  return win;
}

function showWindow() {
  if (!engine) return;
  if (!win) createWindow();
  if (inBackground) leaveBackground();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---- closing while models move -------------------------------------------------------------------

async function askWhileMoving() {
  const { response } = await dialog.showMessageBox(win ?? undefined, {
    type: 'question',
    buttons: ['Keep Copying in the Background', 'Stop and Quit', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: 'Models are still being copied.',
    detail: `${NAME} can keep copying with its window closed, from the ${process.platform === 'darwin' ? 'menu bar' : 'system tray'}, and quit once the copy ends. Stopping now leaves the rest for next time: what was copied is remembered.`,
  });
  return ['background', 'quit', 'cancel'][response];
}

let watch = null;
function toBackground() {
  inBackground = true;
  if (!tray) {
    const image = nativeImage.createFromPath(join(HERE, 'assets', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'));
    if (process.platform === 'darwin') image.setTemplateImage(true);
    tray = new Tray(image);
    tray.setToolTip(`${NAME}: copying models`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Show ${NAME}`, click: () => showWindow() },
        { type: 'separator' },
        { label: 'Stop Copying and Quit', click: () => confirmQuit() },
      ]),
    );
    tray.on('click', () => showWindow());
  }
  win?.hide();
  if (process.platform === 'darwin') app.dock?.hide();
  // Quit once the copy ends (done, paused, or stopped at a limit).
  clearInterval(watch);
  watch = setInterval(() => {
    if (engine?.app.busy()) return;
    clearInterval(watch);
    if (!inBackground) return;
    if (Notification.isSupported()) new Notification({ title: NAME, body: 'The copy has ended, so Model Mover has quit. Open it again to see what was copied.' }).show();
    confirmQuit();
  }, 3000);
}

function leaveBackground() {
  inBackground = false;
  clearInterval(watch);
  tray?.destroy();
  tray = null;
  if (process.platform === 'darwin') app.dock?.show();
}

function confirmQuit() {
  quitting = true;
  app.quit();
}

app.on('window-all-closed', () => {
  if (!inBackground) confirmQuit();
});

app.on('activate', () => showWindow());

app.on('before-quit', (event) => {
  if (shutDown) return;
  event.preventDefault();
  if (!quitting && engine?.app.busy()) {
    askWhileMoving().then((choice) => {
      if (choice === 'background') toBackground();
      else if (choice === 'quit') confirmQuit();
    });
    return;
  }
  quitting = true;
  shutdown().finally(() => {
    shutDown = true;
    app.quit();
  });
});

let stopping = null;
function shutdown() {
  stopping ??= (async () => {
    if (!engine) return;
    // What a copy made downloadable on Sketchfab is switched back before the app goes.
    await engine.switchBackOpen({ budgetMs: 15000, log }).catch(() => {});
    await appSession?.cookies.remove(engine.origin, `mm_session_${engine.port}`).catch(() => {});
    // The phone remote's listener goes too (its on/off setting is kept for the next start).
    await engine.app.remote?.close().catch(() => {});
    engine.server.closeAllConnections?.();
    await new Promise((resolve) => engine.server.close(() => resolve()));
  })();
  return stopping;
}

// ---- start ---------------------------------------------------------------------------------------

async function main() {
  // The smoke test never hangs, wherever the app gets stuck, and says how far it got.
  let stage = 'waiting for Electron';
  if (SMOKE) {
    setTimeout(() => {
      console.log(JSON.stringify({ ok: false, error: `timed out: ${stage}` }));
      app.exit(1);
    }, 180000);
  }
  await app.whenReady();
  stage = 'starting the engine';
  nativeTheme.themeSource = 'system';
  app.setAboutPanelOptions({
    applicationName: NAME,
    applicationVersion: app.getVersion(),
    copyright: 'Copyright 2026 Christopher Price. Apache-2.0. Uses libvips (LGPL-3.0-or-later): Help → Open Source Licences.',
    website: 'https://github.com/chrispmonkey/modelmover',
    ...(process.platform === 'linux' ? { iconPath: join(HERE, 'assets', 'icon.png') } : {}),
  });

  setup = createSetup({
    file: join(app.getPath('userData'), 'setup.json'),
    includeProtected: () => engine?.includeProtected(),
    notify: sendNotification,
    openSettings: (url) => (SMOKE ? Promise.resolve() : shell.openExternal(url)),
  });
  await setup.load();
  engine = await startEngine({ packaged: app.isPackaged, keychain: !SMOKE, legacy: !SMOKE, askFirst: process.platform === 'darwin' && !setup.state().oldRecords, desktop: setup, log });
  log(`engine on ${engine.origin}`);
  stage = 'checking the app';

  // The window's own session: no other site's cookies, and the app's rules on every request.
  appSession = electronSession.fromPartition('persist:modelmover');
  appSession.setSpellCheckerEnabled(false);
  appSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(permissionAllowed(permission, details?.requestingUrl ?? contents?.getURL(), engine.origin)));
  appSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => permissionAllowed(permission, requestingOrigin, engine.origin));
  appSession.setDevicePermissionHandler(() => false);
  appSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !requestAllowed(details, engine.origin) }));
  const cspSeen = [];
  appSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = withCsp(details, engine.origin);
    if (SMOKE && details.resourceType === 'mainFrame') cspSeen.push(Object.entries(responseHeaders).find(([k]) => k.toLowerCase() === 'content-security-policy')?.[1]?.[0] ?? null);
    callback({ responseHeaders });
  });
  appSession.on('will-download', (event, item) => {
    // Downloads only from the app itself (its CSV exports); the system's save dialog asks where.
    if (!requestAllowed({ url: item.getURL(), resourceType: 'other' }, engine.origin)) event.preventDefault();
  });
  // The session secret, as the cookie the engine expects, set only in this session.
  await appSession.cookies.set({ url: engine.origin, name: `mm_session_${engine.port}`, value: encodeURIComponent(engine.secret), httpOnly: true, sameSite: 'strict', path: '/' });

  setMenu();

  createWindow();
  if (SMOKE) return smoke(cspSeen);

  updates = await startUpdates();
  if (updates) setMenu(); // with Check for Updates in it
}

function setMenu() {
  const actions = {
    openExportFolder: () => openFolder(engine.outDir),
    openRecordsFolder: () => openFolder(engine.recordsDir),
    showHelp: () => {
      showWindow();
      win.loadURL(`${engine.origin}/help`);
    },
    showLicenses: () => shell.openPath(app.isPackaged ? join(process.resourcesPath, 'licenses', 'THIRD-PARTY-LICENSES.txt') : join(HERE, 'generated', 'THIRD-PARTY-LICENSES.txt')),
    showWelcome: () => {
      showWindow();
      win.loadURL(`${engine.origin}/welcome`);
    },
    checkForUpdates: updates ? () => updates.check(true) : null,
    about: () => aboutBox(),
    openExternal,
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({ name: NAME, devTools: DEV, actions })));
}

// Every webContents (the window, a help window it opens) gets the same rules.
app.on('web-contents-created', (_event, contents) => {
  harden(contents, { origin: () => engine?.origin ?? 'http://127.0.0.1:0', openExternal, newWindowOptions: () => ({ ...windowOptions(), show: true }) });
});

/**
 * The setup page's test notification: the first one is when the system asks. Resolves with 'sent',
 * 'refused', 'unsupported', or 'unknown' when the system says neither.
 */
function sendNotification() {
  if (SMOKE || !Notification.isSupported()) return Promise.resolve('unsupported');
  return new Promise((resolve) => {
    const note = new Notification({ title: NAME, body: 'Notifications work. You’ll hear from Model Mover when a background copy ends.' });
    const timer = setTimeout(() => resolve('unknown'), 4000);
    const answer = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    note.once('show', () => answer('sent'));
    note.once('failed', () => answer('refused'));
    note.show();
  });
}

async function openFolder(path) {
  await mkdir(path, { recursive: true }).catch(() => {});
  const error = await shell.openPath(path);
  if (error) dialog.showMessageBox(win ?? undefined, { type: 'warning', message: 'The folder didn’t open.', detail: `${path}\n\n${error}` });
}

function aboutBox() {
  dialog.showMessageBox(win ?? undefined, {
    type: 'info',
    title: `About ${NAME}`,
    message: `${NAME} ${app.getVersion()}`,
    detail: 'Copy your 3D models between platforms. Runs on your computer; keys never leave it.\n\nCopyright 2026 Christopher Price. Apache-2.0.\nUses libvips (LGPL-3.0-or-later) and other open source software: Help → Open Source Licences.\nhttps://github.com/chrispmonkey/modelmover',
    icon: nativeImage.createFromPath(join(HERE, 'assets', 'icon.png')),
  });
}

// ---- updates -------------------------------------------------------------------------------------

/**
 * Updates from GitHub Releases (electron-updater), in packaged builds only, and off with
 * MODELMOVER_NO_UPDATE=1. Each download is checked against the SHA-512 in the release's
 * latest*.yml, and before installing, against the code signature: on macOS by Squirrel.Mac (the same
 * Developer ID as the running app), on Windows by the publisher name built into the app.
 */
async function startUpdates() {
  if (!app.isPackaged || /^(1|true|yes)$/i.test(process.env.MODELMOVER_NO_UPDATE ?? '')) return null;
  let autoUpdater;
  try {
    ({ autoUpdater } = (await import('electron-updater')).default);
  } catch (error) {
    log('updates off:', error.message);
    return null;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = null;
  autoUpdater.on('error', (error) => log('update error:', error?.message ?? error));
  autoUpdater.on('update-downloaded', (info) => {
    // Not before the setup page has said what a notification is for: this one can come by itself.
    if (setup.seen() && Notification.isSupported()) new Notification({ title: `${NAME} ${info.version} is ready`, body: 'It will be installed when you quit.' }).show();
  });
  const check = async (asked = false) => {
    try {
      const result = await autoUpdater.checkForUpdates();
      const newer = result?.isUpdateAvailable ?? (result?.updateInfo?.version && result.updateInfo.version !== app.getVersion());
      if (asked) dialog.showMessageBox(win ?? undefined, { type: 'info', message: newer ? `${NAME} ${result.updateInfo.version} is being downloaded.` : `${NAME} ${app.getVersion()} is the newest version.`, detail: newer ? 'It will be installed when you quit.' : '' });
    } catch (error) {
      if (asked) dialog.showMessageBox(win ?? undefined, { type: 'warning', message: 'Couldn’t check for updates.', detail: String(error?.message ?? error) });
    }
  };
  check();
  setInterval(check, 6 * 60 * 60 * 1000).unref?.();
  return { check };
}

// ---- the smoke test ------------------------------------------------------------------------------

async function smoke(cspSeen) {
  const results = {};
  const fail = (name, detail) => (results[name] = { ok: false, detail });
  const pass = (name, detail) => (results[name] = { ok: true, ...(detail === undefined ? {} : { detail }) });
  const timer = setTimeout(() => {
    console.log(JSON.stringify({ ok: false, results, error: 'timed out' }));
    app.exit(1);
  }, 120000);
  try {
    await new Promise((resolve, reject) => {
      if (!win.webContents.isLoading()) return resolve();
      win.webContents.once('did-finish-load', resolve);
      win.webContents.once('did-fail-load', (_e, code, description) => reject(new Error(`load failed: ${code} ${description}`)));
    });
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const page = await run(`({ href: location.href, title: document.title, hasApp: !!document.querySelector('script[src]') })`);
    const url = new URL(page.href);
    url.origin === engine.origin ? pass('loaded on the app origin', page.href) : fail('loaded on the app origin', page.href);
    !url.search.includes('token') ? pass('no token in the address') : fail('no token in the address', page.href);
    page.hasApp ? pass('the app page, not the no-session page', page.title) : fail('the app page, not the no-session page', page.title);
    const status = await run(`fetch('/api/session').then((r) => r.status)`);
    status === 200 ? pass('/api/session is 200 from the window', status) : fail('/api/session is 200 from the window', status);
    const node = await run(`[typeof require, typeof process, typeof module, typeof window.electron].join(',')`);
    node === 'undefined,undefined,undefined,undefined' ? pass('no Node.js in the page') : fail('no Node.js in the page', node);
    cspSeen.some((csp) => csp && /default-src 'self'/.test(csp) && /script-src 'self'/.test(csp)) ? pass('a CSP on the page', cspSeen[0]) : fail('a CSP on the page', cspSeen);
    const remote = await run(`fetch('https://example.com/').then(() => 'reached', () => 'blocked')`);
    remote === 'blocked' ? pass('fetch to another site is blocked') : fail('fetch to another site is blocked', remote);
    const opened = await run(`String(window.open('https://example.com/docs', '_blank'))`);
    opened === 'null' && openedExternally.includes('https://example.com/docs') ? pass('window.open elsewhere goes to the system browser') : fail('window.open elsewhere goes to the system browser', { opened, openedExternally });
    await run(`window.open('file:///etc/hosts'); window.open('javascript:alert(1)'); 'done'`);
    openedExternally.length === 1 ? pass('file: and javascript: are dropped') : fail('file: and javascript: are dropped', openedExternally);
    await run(`location.href = 'https://example.com/elsewhere'; 'ok'`).catch(() => null);
    await new Promise((r) => setTimeout(r, 500));
    const after = win.webContents.getURL();
    isOwn(after) && openedExternally.includes('https://example.com/elsewhere') ? pass('navigation elsewhere stays in the app', after) : fail('navigation elsewhere stays in the app', { after, openedExternally });
    const mic = await run(`navigator.mediaDevices?.getUserMedia ? Promise.race([navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted', (e) => e.name), new Promise((r) => setTimeout(() => r('no answer'), 3000))]) : Promise.resolve('none')`);
    mic !== 'granted' ? pass('the microphone is refused', mic) : fail('the microphone is refused', mic);
    const cookies = await appSession.cookies.get({ url: engine.origin });
    cookies.length === 1 && cookies[0].httpOnly ? pass('the session cookie is HttpOnly', cookies[0].name) : fail('the session cookie is HttpOnly', cookies.map((c) => c.name));
    // Why cookie encryption can stay off: the secret is never written to disk.
    cookies[0]?.session ? pass('the session cookie is not written to disk') : fail('the session cookie is not written to disk', cookies[0]);
    if (SHOT) {
      await new Promise((r) => setTimeout(r, 1500));
      const image = await win.webContents.capturePage();
      await mkdir(dirname(SHOT), { recursive: true });
      await writeFile(SHOT, image.toPNG());
      pass('screenshot', SHOT);
    }
    const check = async (name, fn) => {
      try {
        const { ok, detail } = await fn();
        ok ? pass(name, detail) : fail(name, detail);
      } catch (error) {
        fail(name, String(error?.stack ?? error));
      }
    };
    await featureChecks({ run, check, engineRoot: engineRoot({ packaged: app.isPackaged }), scratch: join(app.getPath('userData'), 'features'), packaged: app.isPackaged, resourcesPath: process.resourcesPath });
    await win.loadURL(`${engine.origin}/welcome`);
    const welcome = await run(`new Promise((done) => { const at = Date.now(); const look = () => { const n = document.querySelectorAll('.welcome-item').length; n || Date.now() - at > 8000 ? done({ n, title: document.querySelector('h1')?.textContent ?? '', focused: document.activeElement?.tagName }) : setTimeout(look, 100); }; look(); })`);
    welcome.n >= 2 && welcome.focused === 'H1' ? pass('the setup page', welcome) : fail('the setup page', welcome);
    if (SHOT) {
      await new Promise((r) => setTimeout(r, 1000));
      await writeFile(SHOT.replace(/\.png$/, '-welcome.png'), (await win.webContents.capturePage()).toPNG());
    }
  } catch (error) {
    fail('ran', String(error?.stack ?? error));
  }
  clearTimeout(timer);
  const ok = Object.values(results).every((r) => r.ok);
  console.log(JSON.stringify({ ok, packaged: app.isPackaged, electron: process.versions.electron, node: process.versions.node, results }, null, 2));
  quitting = true;
  await shutdown();
  shutDown = true;
  app.exit(ok ? 0 : 1);
}

function isOwn(url) {
  try {
    return new URL(url).origin === engine.origin;
  } catch {
    return false;
  }
}
