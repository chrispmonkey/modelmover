// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { extname, join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sketchfab } from './sketchfab.js';
import { Lepoly } from './lepoly.js';
import { Migrator, FORMATS, canonicalFromMove } from './migrator.js';
import { Transfer } from './transfer.js';
import { ApiError } from './http.js';
import { explainLimit, preflight, PRICING_URL } from './plans.js';
import { optimizerAvailable } from './optimize.js';
import { confined, createViewerRoutes, findThree, lepolyLink, localOriginal, serveVendor, sketchfabScenes } from './viewer.js';
import { PROVIDERS, createProvider, listProviders, supportedPairs, SketchfabProvider, LepolyProvider } from './providers/index.js';
import { helpArticle, helpIndex } from './help.js';
import { newAccountId } from './keychain.js';
import { defaultOutDir, endpointKey } from './util.js';
import { MatchVerdicts } from './state.js';
import { canLook, findCopies, findCopy, lookAtDestination, pairKey } from './detect.js';
import { DISCLOSURE, DownloadWindow, cannotSwitch, changesCsv, readCredits, switchPlan } from './download-window.js';
import { createRemote, remoteRoutes, unavailableRoutes } from './remote.js';
import { RecentRoutes, routeSummary } from './recent-routes.js';

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.hdr': 'application/octet-stream' };
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const MODEL_TYPES = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json' };
const WRITE_SCOPES = ['asset.create'];
const SIDES = ['source', 'destination'];
// Providers read from a folder on this computer (path expansion, thumbnails served from disk).
const FOLDER_SOURCES = new Set(['local', 'fab']);
// Marks a request body as a phone's (the remote bridge sets it; JSON can't).
const FROM_PHONE = Symbol('from a phone');

/** Whether a host name is this computer or its local network, as far as the name itself says. */
function localHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) return /^\[(::1?|::ffff:.*|f[cd].*|fe[89ab].*)\]$/.test(host);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return !host.includes('.') || /\.(localhost|local|lan|internal|home\.arpa)$/.test(host);
}

// The environment variables that hold each provider's credentials (first one set wins).
export const ENV_CREDENTIALS = {
  sketchfab: { token: ['SKETCHFAB_API_TOKEN', 'SKETCHFAB_TOKEN'] },
  lepoly: { key: ['LEPOLY_API_KEY'] },
  s3: { accessKeyId: ['S3_ACCESS_KEY_ID'], secretAccessKey: ['S3_SECRET_ACCESS_KEY'] },
  scenario: { apiKey: ['SCENARIO_API_KEY'], apiSecret: ['SCENARIO_API_SECRET'] },
  polycam: { token: ['POLYCAM_API_TOKEN'] },
  echo3d: { apiKey: ['ECHO3D_API_KEY'], clientId: ['ECHO3D_CLIENT_ID'], clientSecret: ['ECHO3D_CLIENT_SECRET'] },
  cgtrader: { token: ['CGTRADER_ACCESS_TOKEN'] },
  aps: { clientId: ['APS_CLIENT_ID'], clientSecret: ['APS_CLIENT_SECRET'] },
  huggingface: { token: ['HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN'] },
  cesium: { token: ['CESIUM_ION_TOKEN'] },
  meshy: { apiKey: ['MESHY_API_KEY'] },
  tripo: { apiKey: ['TRIPO_API_KEY'] },
  rodin: { apiKey: ['RODIN_API_KEY'] },
  thingiverse: { token: ['THINGIVERSE_TOKEN'] },
  myminifactory: { token: ['MYMINIFACTORY_TOKEN'] },
  unity: { keyId: ['UNITY_KEY_ID'], secretKey: ['UNITY_SECRET_KEY'], organizationId: ['UNITY_ORGANIZATION_ID'] },
  gdrive: { clientId: ['GDRIVE_CLIENT_ID'], clientSecret: ['GDRIVE_CLIENT_SECRET'], refreshToken: ['GDRIVE_REFRESH_TOKEN'] },
};
// Every variable that can hold a key, Dropbox's included (it takes a refresh token or an access token).
export const ENV_KEY_NAMES = {
  ...ENV_CREDENTIALS,
  dropbox: { refreshToken: ['DROPBOX_REFRESH_TOKEN'], appKey: ['DROPBOX_APP_KEY'], appSecret: ['DROPBOX_APP_SECRET'], accessToken: ['DROPBOX_ACCESS_TOKEN'] },
};
// Pages of the single-page app: served index.html, so a reload or a shared link lands in the right view.
const PAGES = /^\/(help(\/[a-z0-9-]+)?|start|welcome)\/?$/;

// The page's Content Security Policy. Everything comes from this server; the 3D viewer adds only what
// three.js needs to read models:
//   script-src 'wasm-unsafe-eval'  compiles the Draco, Basis (KTX2) and Meshopt decoders, which are
//                                  WebAssembly. It allows WebAssembly only, not eval() of JavaScript.
//   worker-src blob:               the Draco and KTX2 loaders start their decoder workers from a blob.
//   img-src blob:                  textures inside a GLB are handed to the image decoder as blob: URLs.
//   connect-src blob: data:        …and fetched back as blob: URLs (ImageBitmapLoader); a .gltf may
//                                  embed its buffers as data: URIs.
const CSP = [
  "default-src 'self'",
  "img-src 'self' https: data: blob:",
  "style-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
].join('; ');

// Every route of the lepoly API (v1), so the app can do anything the API can. The browser reaches them
// through /api/lepoly/… on this machine; the key never leaves this process. Anything else is refused.
const ID = '[A-Za-z0-9_-]{1,128}';
const LEPOLY_ROUTES = [
  ['GET', '/key'],
  ['GET', '/libraries'], ['POST', '/libraries'],
  ['GET', '/libraries/:id'], ['DELETE', '/libraries/:id'],
  ['GET', '/libraries/:id/assets'],
  ['GET', '/libraries/:id/collections'], ['POST', '/libraries/:id/collections'],
  ['GET', '/libraries/:id/collections/:id'], ['PATCH', '/libraries/:id/collections/:id'], ['DELETE', '/libraries/:id/collections/:id'],
  ['GET', '/libraries/:id/collections/:id/assets'], ['POST', '/libraries/:id/collections/:id/assets'],
  ['PUT', '/libraries/:id/collections/:id/assets/:id'], ['DELETE', '/libraries/:id/collections/:id/assets/:id'],
  ['GET', '/collections/:id'], ['PATCH', '/collections/:id'], ['DELETE', '/collections/:id'],
  ['GET', '/collections/:id/assets'], ['POST', '/collections/:id/assets'],
  ['PUT', '/collections/:id/assets/:id'], ['DELETE', '/collections/:id/assets/:id'],
  ['GET', '/assets/:id'], ['PATCH', '/assets/:id'], ['DELETE', '/assets/:id'],
  ['GET', '/assets/:id/versions'],
  ['GET', '/assets/:id/versions/:id'], ['DELETE', '/assets/:id/versions/:id'],
  ['POST', '/assets/:id/versions/:id/publish'], ['POST', '/assets/:id/versions/:id/make-current'],
  ['GET', '/assets/:id/versions/:id/download'],
  ['POST', '/assets/:id/versions/:id/exports'], ['GET', '/assets/:id/versions/:id/exports/:id'],
  ['DELETE', '/uploads/:id'],
  ['GET', '/search'],
  // Files go through /api/files (the bytes need this process to reach storage); creating from an upload
  // stays here for completeness.
  ['POST', '/libraries/:id/assets'], ['POST', '/assets/:id/versions'],
].map(([method, path]) => ({ method, pattern: new RegExp(`^${path.replace(/:id/g, ID)}$`) }));

export const allowedLepolyRoute = (method, path) => LEPOLY_ROUTES.some((route) => route.method === method && route.pattern.test(path));

const pick = (object, keys) => Object.fromEntries(keys.filter((key) => object?.[key] !== undefined && object?.[key] !== null).map((key) => [key, object[key]]));
const httpUrl = (value) => (/^https?:\/\//i.test(String(value ?? '')) ? value : null);
const expandPath = (path) => resolve(String(path).replace(/^~(?=$|[\\/])/, homedir()));
const csv = (rows) => rows.map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');

/**
 * The session secret in what someone pasted: the whole printed link (with or without http://), or
 * just the token. Anything else comes back as it was, and simply won't match.
 */
export function tokenFromPasted(pasted) {
  const text = String(pasted ?? '').trim();
  const query = text.match(/[?&#]token=([^&#\s]*)/);
  if (!query) return text;
  try {
    return decodeURIComponent(query[1]);
  } catch {
    return query[1];
  }
}

/**
 * The local app: serves the interface and a small JSON API on 127.0.0.1.
 *
 * Credentials live in this process's memory (`accounts`): they are sent to the service they belong to
 * and nowhere else, never back to the browser, never to a file. A platform can have several accounts
 * (three Sketchfab accounts, two Dropboxes); each side of a copy uses one. They come from the connect
 * steps, the environment (one account per platform, "from environment"), or the OS keychain, where an
 * account is saved only when the user asks ("Remember on this computer") and its connection worked
 * (`keychain`, see ./keychain.js). Two layers share them:
 *   - the Sketchfab → lepoly move (session, migrator: optimize, full quality later, the lepoly tab);
 *   - any other source → destination pair (sides, transfer: ./providers/ and ./transfer.js).
 */
// `bases` points the clients at other API roots, `providerConfig` adds settings per provider and
// `threeDir` points at another copy of three; only the tests use them. `keychain` (from
// ./keychain.js) saves keys when asked; without one, nothing is saved and the page doesn't offer it.
// `sessionToken` fixes the session secret (the tests); else MODELMOVER_TOKEN, else a new random one.
// `recordsDir` is where the copy records live (bin/ passes the per-user folder of ./state.js; without
// it, outDir), `legacyDirs` the folders older versions kept them in (brought in once).
// `remote` turns on the Phone remote section (./remote.js): { dir } is its folder (bin/ passes
// <state folder>/remote), `hosts` and `port` fix where it listens (the tests). Without it, the
// section says it isn't available.
// `desktop` is given by the desktop app only (desktop/lib/setup.js): { state(), act(name) }, served as
// /api/desktop for its setup page.
export function createApp({ outDir, recordsDir, legacyDirs = [], concurrency, env = process.env, bases = {}, providerConfig = {}, threeDir = findThree(), keychain = null, sessionToken, remote: remoteOptions = null, desktop = null } = {}) {
  // The session secret: only a browser that opened the link printed in the terminal (or a script
  // sending it as a Bearer token) may use the API. New on every launch, so old cookies stop working.
  const secret = String(sessionToken ?? (env.MODELMOVER_TOKEN?.trim() || randomBytes(32).toString('base64url')));
  const session = { sketchfab: null, lepoly: null, me: null, key: null, models: null, collectionsCount: null, plan: null };
  let migrator = null;
  // account id → { id, provider, label, origin: 'env' | 'keychain' | 'entered', credentials, who,
  // verified (its connection worked), usedAt }. In memory only; saved ones are also in the keychain.
  const accounts = new Map();
  // The keychain as the page sees it: whether it can be used, and the saved accounts (id → entry).
  const kc = { available: false, saved: new Map() };
  const sides = { source: null, destination: null }; // { id, provider, options, libraries }
  let transfer = null;
  let sourceModels = null;
  const listeners = new Set();
  outDir ??= defaultOutDir();
  const stateDir = outDir;
  // The routes used lately, for the desktop's and the phone's route pickers.
  const recentRoutes = new RecentRoutes(stateDir ? join(stateDir, 'recent-routes.json') : null);
  recordsDir = resolve(recordsDir ?? outDir);
  const verdicts = new MatchVerdicts(recordsDir);

  // Every credential value given since the last full disconnect, the wrong ones included (an error
  // could quote them), so nothing that leaves this process can carry one.
  const given = new Set();
  const PLAIN_FIELDS = ['path', 'endpoint', 'region', 'bucket', 'prefix'];
  function remember(credentials) {
    for (const [name, value] of Object.entries(credentials ?? {})) if (!PLAIN_FIELDS.includes(name) && typeof value === 'string' && value.trim().length >= 6) given.add(value.trim());
  }
  function secrets() {
    for (const account of accounts.values()) remember(account.credentials);
    // As typed, and as JSON writes it (a secret with a quote or a backslash in it is escaped there).
    // A session secret too short to be one (a MODELMOVER_TOKEN of "dev") isn't hidden: it would be
    // cut out of every word, and every answer, that holds it.
    const forms = new Set([...given, ...(secret.length >= 6 ? [secret] : [])].flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]));
    return [...forms].sort((a, b) => b.length - a.length);
  }
  const scrub = (text) => secrets().reduce((out, secret) => out.split(secret).join('[hidden]'), text);
  // As JSON, with keys hidden inside the text of values only: a "key" that happens to read like a
  // field name or like punctuation can't rewrite what the answer is made of.
  const scrubbedJson = (value) => JSON.stringify(value, (_, v) => (typeof v === 'string' ? scrub(v) : v));

  // Others that follow the app's events in-process (the phone remote): (event, data) => ….
  const taps = new Set();
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${scrubbedJson(data)}\n\n`;
    for (const res of listeners) res.write(payload);
    for (const tap of taps) {
      try {
        tap(event, data);
      } catch {}
    }
  };

  // ---- the download window (Beta): models made downloadable for a moment, and switching them back ----

  // The journal lives with the records (per user), and journals older versions left in export folders are adopted.
  const downloadWindow = DownloadWindow.for(recordsDir, { outDir: stateDir, legacyDirs: [stateDir, ...legacyDirs] });
  const windowState = { pending: [], owner: null, lastRecovery: null, restoring: false };
  const publicWindow = () => ({ ...windowState, journal: downloadWindow.path, record: downloadWindow.recordPath, disclosure: DISCLOSURE });
  async function refreshWindow() {
    const report = await downloadWindow.report();
    windowState.pending = report.pending;
    windowState.owner = report.owner;
    broadcast('download-window', publicWindow());
    return publicWindow();
  }
  downloadWindow.on('change', () => refreshWindow().catch(() => {}));
  const windowRead = refreshWindow().catch(() => null);

  /** A Sketchfab client for switching back: the one in use, else any Sketchfab account held. */
  function sketchfabClient() {
    if (session.sketchfab) return session.sketchfab;
    for (const side of SIDES) if (sides[side]?.id === 'sketchfab') return sides[side].provider.client;
    const token = accountFor('sketchfab')?.credentials?.token;
    return token ? new Sketchfab(token, bases.sketchfab ? { base: bases.sketchfab } : undefined) : null;
  }

  /**
   * Switches back every model the journal says may still be downloadable (a crash, a restart, a
   * switch back that failed). `auto`: started by the app itself (at start-up, or once Sketchfab connects).
   */
  async function restoreDownloads({ auto = false } = {}) {
    await windowRead;
    const pending = await downloadWindow.pending();
    if (!pending.length) return { restored: [], failed: [], checked: 0 };
    const client = sketchfabClient();
    const owner = downloadWindow.journal?.owner;
    const unrestored = (error) => pending.map((e) => ({ uid: e.uid, name: e.name, editUrl: e.editUrl, error }));
    if (!client) return { restored: [], failed: unrestored(`Connect the Sketchfab account${owner?.username ? ` ${owner.username}` : ''} to switch it back.`), checked: 0, needsSketchfab: true };
    let me;
    try {
      me = await client.me();
    } catch (error) {
      return { restored: [], failed: unrestored(`Sketchfab couldn’t be reached: ${error.message}`), checked: 0 };
    }
    // Each model belongs to the account that switched it; only that account can switch it back.
    if (!pending.some((e) => (downloadWindow.ownerOf(e)?.id ?? me.uid) === me.uid)) {
      const other = downloadWindow.ownerOf(pending[0]) ?? owner;
      return { restored: [], failed: unrestored(`These models belong to the Sketchfab account ${other?.username ?? other?.id}; connect that account to switch them back.`), checked: 0, wrongAccount: true };
    }
    downloadWindow.client = client;
    downloadWindow.ownerId = me.uid;
    downloadWindow.ownerName = me.username ?? null;
    windowState.restoring = true;
    broadcast('download-window', publicWindow());
    try {
      const result = await downloadWindow.restoreAll();
      windowState.lastRecovery = { at: new Date().toISOString(), auto, restored: result.restored.map((r) => ({ uid: r.uid, name: r.name })), failed: result.failed };
      return result;
    } finally {
      windowState.restoring = false;
      await refreshWindow().catch(() => {});
    }
  }
  /** Once a Sketchfab account is connected: switch back what an earlier run left, without being asked. */
  const autoRestore = () => {
    if (windowState.pending.length && !windowState.restoring) restoreDownloads({ auto: true }).catch(() => {});
  };

  function bindMigrator() {
    migrator = new Migrator({ sketchfab: session.sketchfab, lepoly: session.lepoly, outDir, recordsDir, legacyDirs, concurrency });
    migrator.on('items', (items) => broadcast('items', items));
    migrator.on('run', (run) => {
      if (run.status === 'blocked') session.plan = null; // the plan may have changed under us: look again next time
      broadcast('run', run);
    });
  }

  // lepoly clients for accounts that are not a side (the Library tab can browse any lepoly account held).
  const libraryClients = new Map(); // key → lepoly
  /**
   * The lepoly account the Library tab (and the lepoly routes) use: a lepoly destination, else a
   * lepoly source, else the default lepoly account held (one whose key wasn't refused). Null with none.
   */
  function libraryTarget() {
    for (const side of ['destination', 'source']) {
      const s = sides[side];
      if (s?.id === 'lepoly') return { account: sideAccount(side), client: side === 'destination' && session.lepoly ? session.lepoly : s.provider.client };
    }
    if (session.lepoly) return { account: null, client: session.lepoly };
    const held = [...accounts.values()].filter((a) => a.provider === 'lepoly' && a.status !== 'bad' && a.credentials?.key);
    const account = held.includes(accountFor('lepoly')) ? accountFor('lepoly') : held[0];
    if (!account) return null;
    let client = libraryClients.get(account.credentials.key);
    if (!client) libraryClients.set(account.credentials.key, (client = new Lepoly(account.credentials.key, bases.lepoly ? { base: bases.lepoly } : undefined)));
    return { account, client };
  }
  /** The lepoly client of whatever is connected: the move's, a lepoly side, else a lepoly account held. */
  const lepolyClient = () => libraryTarget()?.client ?? null;

  /** What the page needs for the Library tab: whose library, and whether several lepoly accounts are held. */
  function publicLibrary() {
    const target = libraryTarget();
    if (!target) return null;
    const lepolyAccounts = [...accounts.values()].filter((a) => a.provider === 'lepoly');
    const label = target.account?.label ?? target.account?.display ?? session.key?.space?.name ?? null;
    return { account: target.account?.id ?? null, label, several: lepolyAccounts.length > 1 };
  }

  async function plan(libraryId, refresh) {
    const lepoly = lepolyClient();
    // The plan belongs to one account: another lepoly account in use means asking again.
    if (session.plan && !refresh && session.planOf === lepoly) return session.plan;
    session.planOf = lepoly;
    const target = libraryId ?? (await lepoly.libraries())[0]?.id;
    if (!target) return null; // no library yet: nothing to announce into
    session.plan = await lepoly.plan(target);
    return session.plan;
  }

  // ---- the Sketchfab → lepoly move ------------------------------------------------------------------

  async function connect({ sketchfabToken, lepolyKey }, { mirror = true } = {}) {
    remember({ token: sketchfabToken, key: lepolyKey });
    const errors = {};
    const sketchfab = sketchfabToken ? new Sketchfab(sketchfabToken, bases.sketchfab ? { base: bases.sketchfab } : undefined) : null;
    const lepoly = lepolyKey ? new Lepoly(lepolyKey, bases.lepoly ? { base: bases.lepoly } : undefined) : null;
    const [me, key] = await Promise.all([
      sketchfab ? sketchfab.me().catch((error) => ((errors.sketchfab = message(error, 'sketchfab')), null)) : ((errors.sketchfab = 'Paste your Sketchfab API token.'), null),
      lepoly ? lepoly.keyInfo().catch((error) => ((errors.lepoly = message(error, 'lepoly')), null)) : ((errors.lepoly = 'Paste your lepoly API key.'), null),
    ]);
    if (key && !WRITE_SCOPES.every((scope) => key.scopes?.includes(scope))) {
      errors.lepoly = 'This lepoly key can only read. Create a key with the edit or manage preset.';
    }
    if (Object.keys(errors).length) return { ok: false, errors };
    Object.assign(session, { sketchfab, lepoly, me, key, models: null, collectionsCount: null, plan: null });
    bindMigrator();
    await migrator.loadManifest();
    if (mirror) {
      // The same two accounts, as the source and destination of the any-to-any layer.
      const sf = accountWith('sketchfab', { token: sketchfabToken.trim() }, { who: me?.uid ?? me?.username, label: me?.username });
      const lp = accountWith('lepoly', { key: lepolyKey.trim() }, { who: key?.id ?? key?.name, label: key?.space?.name ?? key?.name });
      const source = new SketchfabProvider({ ...(providerConfig.sketchfab ?? {}), client: sketchfab, ...(bases.sketchfab ? { base: bases.sketchfab } : {}) });
      const destination = new LepolyProvider({ ...(providerConfig.lepoly ?? {}), client: lepoly });
      await Promise.all([source.connect().catch(() => null), destination.connect().catch(() => null)]);
      sides.source = { id: 'sketchfab', provider: source, options: {}, accountId: sf.id };
      sides.destination = { id: 'lepoly', provider: destination, options: {}, accountId: lp.id };
      transfer = null;
      sourceModels = null;
    }
    autoRestore();
    return { ok: true, session: publicSession() };
  }

  function message(error, service) {
    if (error.status === 401) return service === 'sketchfab' ? 'Sketchfab did not accept this token.' : 'lepoly did not accept this key: it may be mistyped, expired or revoked.';
    return error.message;
  }

  function forgetMove() {
    Object.assign(session, { sketchfab: null, lepoly: null, me: null, key: null, models: null, collectionsCount: null, plan: null });
    migrator = null;
  }

  // ---- any source → any destination ---------------------------------------------------------------

  /** 'migrator' for Sketchfab → lepoly (optimize, full quality later), 'transfer' for any other pair. */
  const pairKind = () => (!sides.source || !sides.destination ? null : sides.source.id === 'sketchfab' && sides.destination.id === 'lepoly' ? 'migrator' : 'transfer');
  const busy = () => Boolean(migrator?.busy || transfer?.busy);

  function publicSide(side) {
    const s = sides[side];
    if (!s) return null;
    const p = s.provider;
    return {
      provider: s.id,
      name: PROVIDERS[s.id].name,
      scope: p.scope ?? null,
      account: pick(p.account, ['id', 'name', 'username', 'planName', 'preset', 'canUpload', 'endpoint']),
      capabilities: { source: p.capabilities.source, destination: p.capabilities.destination, formats: p.capabilities.formats, maxFileBytes: p.capabilities.maxFileBytes ?? null, idempotent: p.capabilities.idempotent },
      plan: p.plan ? pick(p.plan, ['name', 'tier', 'storageBytes', 'maxUploadBytes', 'modelsPerDay', 'overPlan', 'upgradeTo', 'private']) : null,
      options: s.options ?? {},
      libraries: s.libraries ?? null,
      zip: FOLDER_SOURCES.has(s.id) && p.root !== p.path,
    };
  }

  function publicSession() {
    return {
      connected: Boolean(session.sketchfab && session.lepoly),
      sketchfab: session.me,
      lepoly: session.key ? { name: session.key.name, space: session.key.space, preset: session.key.preset, scopes: session.key.scopes, expiresAt: session.key.expiresAt } : null,
      pair: pairKind(),
      source: publicSide('source'),
      destination: publicSide('destination'),
      // Platforms with keys held (any account), and for each, its default account's field names (never
      // values, so a connect step can leave them empty) and where those keys came from.
      saved: providersHeld(),
      held: Object.fromEntries(providersHeld().map((id) => [id, Object.keys(accountFor(id).credentials)])),
      keySources: Object.fromEntries(providersHeld().map((id) => [id, accountFor(id).origin])),
      accounts: [...accounts.values()].map(publicAccount),
      keychain: publicKeychain(),
      library: publicLibrary(),
      outDir: migrator?.outDir ?? resolve(stateDir),
      recordsDir,
      formats: FORMATS,
      optimizer: optimizerAvailable(),
      viewer: Boolean(threeDir),
      pricingUrl: PRICING_URL,
      downloadWindow: publicWindow(),
    };
  }

  // ---- accounts, and saving them in the OS keychain ------------------------------------------------

  const providersHeld = () => [...new Set([...accounts.values()].map((a) => a.provider))].sort();
  const sideAccount = (side) => (sides[side]?.accountId ? accounts.get(sides[side].accountId) ?? null : null);
  const cleanLabel = (label) => (typeof label === 'string' && label.trim() ? label.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 80) : null);
  const secretNames = (provider) => PROVIDERS[provider]?.credentials.filter((c) => c.secret).map((c) => c.name) ?? [];
  // Two sets of keys are one account when every secret matches. A folder has no secret: it is the
  // same account when it is the same folder (each folder is an account of its own, for this session).
  const sameSecrets = (provider, a, b) =>
    secretNames(provider).length > 0
      ? secretNames(provider).every((name) => (a?.[name] ?? '') === (b?.[name] ?? ''))
      : Boolean(a?.path) && JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

  /** A platform's default account: the one connected, else the environment's, else the latest used or saved. */
  function accountFor(provider) {
    for (const side of SIDES) if (sides[side]?.id === provider && sideAccount(side)) return sideAccount(side);
    const when = (a) => String(a.usedAt ?? kc.saved.get(a.id)?.savedAt ?? '');
    return [...accounts.values()].filter((a) => a.provider === provider).sort((a, b) => (a.origin === 'env' ? -1 : 0) - (b.origin === 'env' ? -1 : 0) || when(b).localeCompare(when(a)))[0] ?? null;
  }

  /** The account that already has these keys (the same user, or the same secrets), or a new one. */
  function accountWith(provider, credentials, { who = null, label = null } = {}) {
    let account = [...accounts.values()].find((a) => a.provider === provider && sameSecrets(provider, a.credentials, credentials));
    if (!account) {
      account = { id: newAccountId(), provider, label: cleanLabel(label), origin: 'entered', credentials, who: who === null || who === undefined ? null : String(who), verified: true, usedAt: null };
      accounts.set(account.id, account);
    }
    account.usedAt = new Date().toISOString();
    return account;
  }

  function publicAccount(a) {
    const saved = kc.saved.get(a.id);
    return {
      id: a.id,
      provider: a.provider,
      name: PROVIDERS[a.provider]?.name ?? a.provider,
      // An environment account is named like any other (its platform, or who it is); where its keys
      // come from is said once, by `origin` and `envVars`.
      label: a.label ?? PROVIDERS[a.provider]?.name ?? a.provider,
      origin: a.origin,
      fields: Object.keys(a.credentials),
      connected: SIDES.filter((side) => sides[side]?.accountId === a.id),
      active: accountFor(a.provider) === a,
      saved: Boolean(saved),
      savedAt: saved?.savedAt ?? null,
      canSave: kc.available && a.origin !== 'env' && a.verified && secretNames(a.provider).length > 0,
      // Who it is on the platform (a user name, or the folder or bucket it reaches), when known.
      who: a.display ?? null,
      // 'ready' (its connection worked), 'bad' (the platform refused the key) or 'unchecked'.
      status: a.status ?? (a.verified ? 'ready' : 'unchecked'),
      problem: a.status === 'bad' ? a.problem ?? null : null,
      models: Number.isFinite(a.models) ? a.models : null,
      canSource: Boolean(PROVIDERS[a.provider]?.capabilities.source),
      canDestination: Boolean(PROVIDERS[a.provider]?.capabilities.destination),
      envVars: a.origin === 'env' ? envVarsOf(a.provider) : null,
    };
  }

  /** The environment variables an environment account was read from (names only). */
  function envVarsOf(provider) {
    const names = ENV_KEY_NAMES[provider] ?? {};
    return Object.values(names).flatMap((list) => list.filter((name) => env[name])).slice(0, 4);
  }

  function publicKeychain() {
    const saved = [...kc.saved].map(([id, e]) => ({ id, provider: e.provider, name: PROVIDERS[e.provider]?.name ?? e.provider, label: e.label ?? PROVIDERS[e.provider]?.name ?? e.provider, savedAt: e.savedAt }));
    return { available: kc.available, where: keychain?.where ?? null, saved };
  }

  async function refreshSaved() {
    kc.available = Boolean(keychain && (await keychain.available()));
    if (!kc.available) return kc.saved.clear();
    const list = await keychain.list();
    if (list.ok) kc.saved = new Map(list.accounts.filter((a) => PROVIDERS[a.provider]).map((a) => [a.id, { provider: a.provider, label: a.label, savedAt: a.savedAt }]));
  }

  function findAccount(id) {
    const account = accounts.get(String(id ?? ''));
    if (!account) throw new ApiError('app', 404, 'UNKNOWN_ACCOUNT', 'No account has that id. GET /api/accounts lists them.');
    return account;
  }
  const fromEnvironment = (account) => {
    const vars = envVarsOf(account.provider);
    const where = vars.length ? `the environment (${vars.join(', ')})` : 'the environment';
    return { ok: false, error: `These ${PROVIDERS[account.provider].name} keys come from ${where}, not from Model Mover. To change or remove them, change or unset ${vars.length > 1 ? 'those variables' : 'that variable'} where it is set, then start Model Mover again.` };
  };

  // While a copy runs (or is pausing, or organizing), the accounts of its two sides stay as they are:
  // their keys, and whether they are saved. A paused or finished copy lets them change.
  const IN_USE = 'A copy is using this account. Pause or finish it first.';
  const usedBySide = (account) => Boolean(account) && SIDES.some((side) => sides[side]?.accountId === account.id);
  function refuseIfCopyUses(...list) {
    if (busy() && list.some(usedBySide)) throw new ApiError('app', 409, 'ACCOUNT_IN_USE', IN_USE);
  }
  function refuseIfCopying() {
    if (busy()) throw new ApiError('app', 409, 'ACCOUNT_IN_USE', 'A copy is using these accounts. Pause or finish it first.');
  }

  /**
   * Saves an account whose connection worked. Resolves with { ok, savedAt } or { ok: false, error }
   * in plain words; the error never quotes a value (scrub() also runs on everything sent).
   */
  async function rememberAccount(id) {
    const account = findAccount(id);
    const entry = PROVIDERS[account.provider];
    if (account.origin === 'env') return fromEnvironment(account);
    if (!kc.available) return { ok: false, error: 'This computer has no keychain Model Mover can use, so the key stays in memory only.' };
    if (!secretNames(account.provider).length) return { ok: false, error: `${entry.name} has no key to save.` };
    if (!account.verified) return { ok: false, error: `Connect this ${entry.name} account first: a key is saved only once it has worked.` };
    const known = new Set(entry.credentials.map((c) => c.name));
    const credentials = Object.fromEntries(Object.entries(account.credentials).filter(([name]) => known.has(name)));
    const plain = entry.credentials.filter((c) => !c.secret).map((c) => c.name);
    const result = await keychain.save({ id: account.id, provider: account.provider, label: account.label, who: account.who, credentials, plain });
    if (!result.ok) return { ok: false, error: scrub(result.error ?? 'The key wasn’t saved.') };
    kc.saved.set(account.id, { provider: account.provider, label: account.label, savedAt: result.savedAt });
    return { ok: true, savedAt: result.savedAt };
  }

  async function renameAccount(id, label) {
    const account = findAccount(id);
    if (account.origin === 'env') return fromEnvironment(account);
    const clean = cleanLabel(label);
    if (!clean) return { ok: false, error: 'Give the account a name.' };
    account.label = clean;
    if (kc.saved.has(account.id)) {
      const result = await keychain.rename(account.id, clean);
      if (!result.ok) return { ok: false, error: scrub(result.error) };
      kc.saved.get(account.id).label = clean;
    }
    return { ok: true };
  }

  /** Removes one saved account (or all) from the keychain. Connected ones keep working until the program stops. */
  async function forgetAccounts(id) {
    // An account only in this session: it leaves memory, unless a side uses it.
    const only = id ? accounts.get(String(id)) : null;
    // Keys from the environment aren't Model Mover's to forget, keychain or not.
    if (only?.origin === 'env') return fromEnvironment(only);
    if (id) refuseIfCopyUses(only);
    else refuseIfCopyUses(...[...kc.saved.keys()].map((which) => accounts.get(which)));
    if (only && !kc.saved.has(only.id)) {
      const using = SIDES.find((side) => sides[side]?.accountId === only.id);
      if (using) return { ok: false, error: `This account is the ${using} now. Switch to another account first.` };
      accounts.delete(only.id);
      return { ok: true };
    }
    if (!kc.available) return { ok: false, error: 'This computer has no keychain Model Mover can use.' };
    if (id) {
      const account = accounts.get(String(id));
      if (!account && !kc.saved.has(String(id))) throw new ApiError('app', 404, 'UNKNOWN_ACCOUNT', 'No account has that id.');
    }
    const ids = id ? [String(id)] : [...kc.saved.keys()];
    const result = id ? await keychain.forget(String(id)) : await keychain.forgetAll();
    if (!result.ok) return { ok: false, error: scrub(result.error ?? 'The saved key wasn’t removed.') };
    for (const which of ids) {
      kc.saved.delete(which);
      const account = accounts.get(which);
      if (!account) continue;
      if (SIDES.some((side) => sides[side]?.accountId === which)) account.origin = 'entered';
      else accounts.delete(which);
    }
    return { ok: true };
  }

  /** At start: accounts saved in the keychain join the ones in memory (an environment account wins over its twin). */
  async function loadSaved({ check = false } = {}) {
    await refreshSaved();
    if (!kc.available) {
      if (check) checkAll();
      return { available: false, loaded: [], errors: {} };
    }
    const all = await keychain.loadAll();
    const loaded = [];
    for (const saved of all.accounts ?? []) {
      const entry = PROVIDERS[saved.provider];
      if (!entry || accounts.has(saved.id)) continue;
      const credentials = cleanCredentials(entry, saved.credentials);
      if (!entry.credentials.every((field) => !field.required || credentials[field.name])) continue;
      if ([...accounts.values()].some((a) => a.provider === saved.provider && a.origin === 'env' && sameSecrets(saved.provider, a.credentials, credentials))) continue;
      accounts.set(saved.id, { id: saved.id, provider: saved.provider, label: saved.label, origin: 'keychain', credentials, who: saved.who, verified: true, status: 'unchecked', usedAt: null });
      loaded.push({ id: saved.id, provider: saved.provider, label: saved.label });
    }
    if (check) checkAll();
    return { available: true, loaded, errors: all.errors ?? {} };
  }

  /** In the background, one at a time: tests every account not checked yet, so the header can say which work. */
  function checkAll() {
    const queue = [...accounts.values()].filter((a) => a.status !== 'ready' && a.status !== 'bad');
    (async () => {
      for (const account of queue) if (accounts.has(account.id)) await testAccount(account).catch(() => {});
    })();
  }

  /**
   * Connects with a platform without using it as a side: checks the keys, and says who they belong to.
   * Resolves with { ok, provider } or { ok: false, errors } (field → plain words).
   */
  async function tryConnect(id, side, credentials, rawOptions = {}) {
    const entry = PROVIDERS[id];
    const errors = {};
    for (const field of entry.credentials) if (field.required && !credentials[field.name]) errors[field.name] = `Fill in the ${field.label.toLowerCase().replace(/ \(.*\)$/, '')}.`;
    if (Object.keys(errors).length) return { ok: false, errors };
    const options = cleanOptions(id, side, rawOptions);
    const config = { ...(providerConfig[id] ?? {}), ...credentials, ...options };
    if (bases[id]) config.base = bases[id];
    if (FOLDER_SOURCES.has(id)) config.path = expandPath(credentials.path);
    try {
      const provider = createProvider(id, config);
      await provider.connect();
      return { ok: true, provider, options };
    } catch (error) {
      return { ok: false, errors: fieldErrors(id, error), code: error?.code ?? 'ERROR' };
    }
  }

  /** Tests an account's keys as they are, and records whether they work. */
  async function testAccount(account) {
    const entry = PROVIDERS[account.provider];
    const side = entry.capabilities.source ? 'source' : 'destination';
    const result = await tryConnect(account.provider, side, account.credentials);
    if (!accounts.has(account.id)) return result;
    if (result.ok) Object.assign(account, { status: 'ready', problem: null, verified: true, display: displayOf(result.provider) ?? account.display, who: identity(result.provider) ?? account.who });
    else markBad(account, result.errors);
    return result;
  }

  function markBad(account, errors) {
    account.status = 'bad';
    account.problem = scrub(Object.values(errors ?? {})[0] ?? 'The platform refused this key.');
  }

  /** What to show under an account's name: the user name, else the folder, bucket or space it reaches. */
  const displayOf = (provider) => {
    const a = provider?.account ?? {};
    const name = a.username ?? a.email ?? a.space?.name ?? a.name ?? provider?.scope ?? null;
    return name === null || name === undefined ? null : String(name).slice(0, 120);
  };

  function cleanCredentials(entry, raw = {}) {
    const out = {};
    for (const field of entry.credentials) {
      const value = raw?.[field.name];
      if (typeof value === 'string' && value.trim()) out[field.name] = value.trim().slice(0, 4096);
    }
    return out;
  }

  /**
   * A saved secret goes only to the endpoint it was typed for: moving an account to another one needs
   * the secret typed again. Null when nothing moves. Keys from the environment that haven't been
   * anywhere yet (no bucket, no endpoint) aren't moving.
   */
  function movedWithoutSecret(entry, current, typed) {
    if (typed.endpoint === undefined || !(current?.bucket || current?.endpoint)) return null;
    if (endpointKey(typed.endpoint) === endpointKey(current.endpoint)) return null;
    const missing = entry.credentials.filter((field) => field.secret && current[field.name] && !typed[field.name]);
    return missing.length ? Object.fromEntries(missing.map((field) => [field.name, `The endpoint changed: type the ${field.label.toLowerCase()} again. A saved one isn’t sent to another endpoint.`])) : null;
  }

  /** A new endpoint from a phone: https, and not this computer or its local network. */
  function fromPhoneEndpoint(typed, current = {}) {
    if (typed.endpoint === undefined || endpointKey(typed.endpoint) === endpointKey(current.endpoint)) return null;
    let url = null;
    try {
      url = new URL(typed.endpoint);
    } catch {}
    if (url?.protocol !== 'https:') return { endpoint: 'From a phone, the endpoint must start with https://. For storage over plain http, add it on the computer.' };
    if (localHost(url.hostname)) return { endpoint: 'That address is this computer or its local network: add it on the computer, not from a phone.' };
    return null;
  }

  function cleanOptions(id, side, raw = {}) {
    if (id === 'sketchfab' && side === 'destination') return { publish: raw.publish === true, private: raw.private === true };
    if (id === 'lepoly' && side === 'destination') return typeof raw.libraryId === 'string' && raw.libraryId ? { libraryId: raw.libraryId.slice(0, 128) } : {};
    if (id === 'lepoly' && side === 'source') {
      const ids = (Array.isArray(raw.libraryIds) ? raw.libraryIds : raw.libraryId ? [raw.libraryId] : []).filter((v) => typeof v === 'string' && v).slice(0, 100);
      return ids.length ? { libraryIds: ids } : {};
    }
    return {};
  }

  /** What went wrong while connecting, in plain words, on the field to fix. */
  function fieldErrors(id, error) {
    const code = String(error?.code ?? '');
    const status = error?.status;
    const said = error?.message ?? String(error);
    if (code === 'NETWORK_ERROR' || code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
      return id === 's3' ? { endpoint: 'Couldn’t reach the storage at this endpoint. Check the address, and that this computer is online.' } : { _: `Couldn’t reach ${PROVIDERS[id].name}. Check that this computer is online, then try again.` };
    }
    if (id === 'sketchfab') {
      if (status === 401 || code === 'UNAUTHORIZED') return { token: 'Sketchfab didn’t accept this token. Copy it again from Settings → Password & API; a token stops working once a new one is generated.' };
      if (code === 'RATE_LIMITED') return { _: 'Sketchfab asked to slow down. Wait a minute and try again.' };
    }
    if (id === 'lepoly') {
      if (status === 401 || code === 'UNAUTHORIZED') return { key: 'lepoly didn’t accept this key: it may be mistyped, expired or revoked. Make a new one in your space’s settings → API keys.' };
      if (status === 403) return { key: 'This key may not do that. Make a key with the edit or manage preset.' };
    }
    if (id === 's3') {
      const map = {
        InvalidAccessKeyId: ['accessKeyId', 'This storage doesn’t know this access key ID. Copy it again, and check the endpoint is the one the key was made for.'],
        SignatureDoesNotMatch: ['secretAccessKey', 'The secret doesn’t match the access key ID. Copy the secret again (it is shown once); if it is right, the region may be wrong.'],
        NoSuchBucket: ['bucket', 'There is no bucket of that name at this endpoint. Check the spelling, and the endpoint or region.'],
        PermanentRedirect: ['region', 'The bucket is in another region. Set the region to the bucket’s.'],
        AuthorizationHeaderMalformed: ['region', 'The region is wrong for this bucket. Set it to the bucket’s region (auto for R2).'],
        AccessDenied: ['accessKeyId', 'These keys may not list this bucket. Give the key read and write access to it.'],
        UNAUTHORIZED: ['accessKeyId', 'Fill in the access key ID and the secret.'],
        NO_BUCKET: ['bucket', 'Name the bucket.'],
        BAD_BUCKET: ['bucket', said],
        BAD_REGION: ['region', said],
        ERR_INVALID_URL: ['endpoint', 'The endpoint is not a web address. It looks like https://<account>.r2.cloudflarestorage.com.'],
      };
      if (map[code]) return { [map[code][0]]: map[code][1] };
      if (error instanceof TypeError && /URL/i.test(said)) return { endpoint: map.ERR_INVALID_URL[1] };
    }
    if (id === 'scenario') {
      if (status === 401 || code === 'UNAUTHORIZED') return { apiSecret: 'Scenario didn’t accept this key and secret. Copy both again; the secret is shown once, when the key is made.' };
      if (code === 'CHOOSE_PROJECT' || code === 'NO_PROJECT') return { projectId: said };
      if (status === 403) return { apiKey: 'This key may not read assets in this project. Make a key in the project itself.' };
    }
    if (id === 'polycam') {
      if (status === 401 || code === 'UNAUTHORIZED') return { token: `${said} Make a new token in the Polycam dashboard → API Keys.` };
      if (status === 403) return { token: said };
    }
    if (id === 'echo3d') {
      if (code === 'INVALID_CLIENT') return { clientSecret: 'echo3D didn’t accept this client id and secret. Copy both again; if the secret is lost, make a new API client.' };
      if (code === 'UNKNOWN_KEY' || status === 404) return { apiKey: 'echo3D knows no collection with this API key. Copy it again from the collection’s API details.' };
      if (status === 401 || status === 403) return { apiKey: 'This API client’s account may not use this collection. Make the client with an account that has access to it.' };
    }
    if (id === 'thingiverse') {
      if (code === 'NOT_A_USER') return { token: 'This is the App Token. Get a user access token: open the authorize link and copy access_token from the address bar.' };
      if (status === 401 || code === 'UNAUTHORIZED') return { token: 'Thingiverse didn’t accept this token. Get a new one through the authorize link.' };
      if (status === 403) return { token: said };
    }
    if (id === 'myminifactory') {
      if (code === 'NOT_A_USER') return { token: 'This looks like an API key. Get a user access token through the authorize link.' };
      if (status === 401 || code === 'UNAUTHORIZED') return { token: 'MyMiniFactory didn’t accept this token. It lasts about six hours; get a new one.' };
      if (code === 'CHALLENGED' || status === 403) return { token: said };
    }
    if (id === 'unity') {
      if (status === 401 || code === 'UNAUTHORIZED') return { secretKey: 'Unity didn’t accept this key id and secret key. Copy both again; if the secret is lost, add a new key to the service account.' };
      if (code === 'NO_ORGANIZATION') return { organizationId: said };
      if (code === 'CHOOSE_PROJECT' || code === 'NO_PROJECT') return { projectId: said };
      if (status === 403) return { keyId: 'This service account has no Asset Manager role in this project. Give it Asset Management Viewer to read, or Contributor to copy models in.' };
    }
    if (id === 'gdrive') {
      if (code === 'INVALID_GRANT') return { refreshToken: 'Google didn’t accept this refresh token: it was revoked, expired (7 days while the app is in Testing), or was made with another client. Make a new one in the OAuth Playground.' };
      if (code === 'INVALID_CLIENT' || code === 'NO_CLIENT') return { clientSecret: 'Google didn’t accept this client id and secret. Copy both again from the Clients page.' };
      if (code === 'NO_CREDENTIALS') return { refreshToken: 'Fill in the refresh token.' };
      if (code === 'INSUFFICIENT_SCOPE') return { refreshToken: 'This refresh token can’t use Drive files. Make it again with the https://www.googleapis.com/auth/drive scope.' };
      if (code === 'API_DISABLED') return { clientId: said };
      if (code === 'NOT_FOUND' || code === 'NOT_A_FOLDER') return { folder: said };
      if (status === 401) return { refreshToken: 'Google Drive didn’t accept the token. Make a new refresh token.' };
    }
    if (id === 'dropbox') {
      if (code === 'NO_CREDENTIALS') return { refreshToken: 'Give a refresh token with the app key and secret, or an access token.' };
      if (code === 'NO_CLIENT') return { appKey: 'A refresh token needs the app key (and secret) of the app it was made for.' };
      if (code === 'INVALID_GRANT') return { refreshToken: 'Dropbox didn’t accept this refresh token: it was revoked or made for another app. Make a new one.' };
      if (code === 'INVALID_CLIENT') return { appSecret: 'Dropbox didn’t accept this app key and secret. Copy both again from the Settings tab.' };
      if (code === 'EXPIRED_TOKEN') return { accessToken: 'This access token has expired (they last a few hours). Use a refresh token with the app key and secret.' };
      if (code === 'MISSING_SCOPE') return { accessToken: said };
      if (code === 'UNAUTHORIZED' || status === 401) return { accessToken: 'Dropbox didn’t accept this token. Copy it again, or generate a new one.' };
      if (code === 'NOT_FOUND' || code === 'NOT_A_FOLDER') return { path: said };
    }
    if (['meshy', 'tripo', 'rodin'].includes(id)) {
      const where = { meshy: 'on Meshy’s API Keys page', tripo: 'in the Tripo API console', rodin: 'in the Hyper3D API dashboard' }[id];
      if (status === 401 || code === 'UNAUTHORIZED') return { apiKey: `${said} Make a new key ${where}.` };
      if (status === 403) return { apiKey: id === 'meshy' ? `${said} Check the key’s IP allowlist.` : said };
    }
    if (id === 'cesium') {
      if (code === 'MISSING_SCOPE' || code === 'PLAN_LIMIT' || status === 402) return { token: said };
      if (status === 401 || code === 'UNAUTHORIZED') return { token: 'Cesium ion didn’t accept this token. Copy it again from Access Tokens, or make a new one.' };
      if (status === 403) return { token: 'This token may not do that. Make one with assets:list, assets:read and assets:write.' };
    }
    if (id === 'aps') {
      if (code === 'INVALID_CLIENT' || status === 401) return { clientSecret: 'APS didn’t accept this client ID and secret. Copy both again from the APS developer portal.' };
      if (code === 'INVALID_SCOPE') return { clientId: 'APS refused the scopes this app needs. Turn on the Data Management API for this application.' };
      if (code === 'NO_SUCH_BUCKET') return { bucket: 'There is no bucket with this key. Check the spelling, or create the bucket in your Autodesk Platform Services account first.' };
      if (code === 'NOT_OWNER' || status === 403) return { bucket: 'Only the APS application that owns this bucket can use it. Use that app’s ID and secret, or another bucket.' };
      if (code === 'BUCKET_TAKEN') return { bucket: 'That bucket key is already taken somewhere in APS. Choose a more specific one.' };
      if (code === 'BAD_BUCKET' || code === 'NO_BUCKET') return { bucket: said };
    }
    if (id === 'huggingface') {
      if (code === 'BAD_REPO') return { repo: 'Name the repo as owner/name, such as ann/3d-models.' };
      if (code === 'NO_REPO') return { repo: 'Hugging Face knows no repo of that name this token can see. Check the owner, the name and the repo type.' };
      if (code === 'NO_BRANCH') return { branch: 'The repo has no branch of that name. Use main, or make the branch first.' };
      if (code === 'GATED') return { repo: 'The repo is gated: open it on huggingface.co and accept its conditions.' };
      if (code === 'INVALID_TOKEN' || status === 401) return { token: 'Hugging Face didn’t accept this token. Copy it again from Settings → Access Tokens, or make a new one.' };
      if (status === 403 || code === 'READ_ONLY_TOKEN') return { token: 'This token can only read. Make a Write token, or a fine-grained one that may write to this repo.' };
    }
    if (id === 'cgtrader') {
      if (status === 401 || code === 'UNAUTHORIZED') return { token: 'CGTrader didn’t accept this access token. It may be mistyped or expired; get a new one from your OAuth application.' };
      if (code === 'NO_CATEGORY' || code === 'UNKNOWN_CATEGORY') return { category: said };
      if (code === 'NO_SUBCATEGORY' || code === 'UNKNOWN_SUBCATEGORY') return { subcategory: said };
      if (code === 'BAD_LICENSE' || code === 'NO_CUSTOM_LICENSE') return { license: said };
      if (code === 'BAD_PRICE') return { price: said };
      if (code === 'ACCOUNT_SUSPENDED' || status === 403) return { token: said };
    }
    if (FOLDER_SOURCES.has(id)) {
      if (code === 'EACCES' || code === 'EPERM') return { path: 'This app may not use that folder. Choose another, or change its permissions.' };
      if (code === 'NOT_FOUND' || code === 'ENOENT') return { path: 'There’s nothing at that path.' };
      if (code === 'BAD_ZIP' || /zip/i.test(said)) return { path: `That .zip can’t be read: ${said}` };
    }
    return { _: said };
  }

  /** Checks a folder before using it: a source must exist; a destination is a folder, not a zip. */
  async function checkLocal(side, path) {
    const info = await stat(path).catch(() => null);
    const isZip = extname(path).toLowerCase() === '.zip';
    if (side === 'source') {
      if (!info) return { path: `There’s no folder or .zip at ${path}.` };
      if (info.isFile() && !isZip) return { path: 'That’s a file. Give the folder it is in, or a .zip.' };
      // The same check as a destination's, for a source chosen after its destination.
      const other = sides.destination;
      if (other?.id === 'local' && !isZip) {
        const to = other.provider.path;
        if (to === path || to.startsWith(path + sep)) return { path: 'The destination folder is inside this one. Copy into a folder outside the source folder, or the copies would be read as new models.' };
      }
    } else {
      if (isZip) return { path: 'A .zip can only be read. Give a folder to copy into; it is made if it doesn’t exist.' };
      if (info?.isFile()) return { path: 'That’s a file. Give a folder to copy into.' };
      const other = sides.source;
      if (FOLDER_SOURCES.has(other?.id)) {
        const from = other.provider.path;
        if (path === from || path.startsWith(from + sep)) return { path: 'Copy into a folder outside the source folder, or the copies would be read as new models.' };
      }
    }
    return null;
  }

  /** Connects one side with credentials (or those already held for that provider). */
  async function connectSide(body = {}) {
    const { side, provider: id } = body;
    if (!SIDES.includes(side)) throw new ApiError('app', 400, 'BAD_SIDE', 'Say whether this is the source or the destination.');
    const entry = PROVIDERS[id];
    if (!entry) throw new ApiError('app', 400, 'UNKNOWN_PROVIDER', `Unknown provider "${id}". Known: ${Object.keys(PROVIDERS).join(', ')}.`);
    if (!entry.capabilities[side]) throw new ApiError('app', 400, 'WRONG_SIDE', `${entry.name} can’t be the ${side}.`);
    if (busy()) throw new ApiError('app', 409, 'BUSY', 'Pause the move before changing where models come from or go.');
    remember(cleanCredentials(entry, body.credentials));
    // A connect adds or updates an account and selects it. It starts from the account named, else the
    // one this side uses, else the platform's default; a field left empty keeps that account's value
    // (so a saved secret needn't be retyped).
    const named = body.account ? findAccount(body.account) : null;
    if (named && named.provider !== id) throw new ApiError('app', 400, 'WRONG_ACCOUNT', `That account is for ${PROVIDERS[named.provider].name}, not ${entry.name}.`);
    const base = named ?? (sides[side]?.id === id ? sideAccount(side) : null) ?? accountFor(id);
    const typed = cleanCredentials(entry, body.credentials);
    const moved = movedWithoutSecret(entry, base?.credentials, typed);
    if (moved) return { ok: false, errors: moved, help: entry.guide.help };
    const credentials = { ...(base?.credentials ?? {}), ...typed };
    const missing = entry.credentials.filter((field) => field.required && !credentials[field.name]);
    if (!missing.length && FOLDER_SOURCES.has(id)) {
      const problem = await checkLocal(side, expandPath(credentials.path));
      if (problem) return { ok: false, errors: problem, help: entry.guide.help };
    }
    const tried = await tryConnect(id, side, credentials, body.options);
    if (!tried.ok) {
      // An account used as it is, refused by the platform: its key no longer works.
      if (base && !Object.keys(typed).length && !missing.length) markBad(base, tried.errors);
      return { ok: false, errors: tried.errors, ...(tried.code ? { code: tried.code } : {}), help: entry.guide.help };
    }
    const { provider, options } = tried;
    if (id === 'lepoly' && side === 'destination' && provider.account?.canUpload === false) {
      return { ok: false, errors: { key: 'This key can only read. To copy models into lepoly, make a key with the edit or manage preset.' }, help: entry.guide.help };
    }
    if (['aps', 'huggingface', 'gdrive', 'dropbox'].includes(id) && side === 'destination' && sides.source?.id === id && sides.source.provider.scope === provider.scope) {
      return { ok: false, errors: { [{ gdrive: 'folder', dropbox: 'path' }[id] ?? 'prefix']: 'This is where the models come from. Choose another folder or prefix.' }, help: entry.guide.help };
    }
    if (id === 's3' && side === 'destination' && sides.source?.id === 's3' && sides.source.provider.scope === provider.scope) {
      return { ok: false, errors: { prefix: 'This is where the models come from. Choose another bucket or prefix.' }, help: entry.guide.help };
    }
    const other = sides[side === 'source' ? 'destination' : 'source'];
    if (id === 'scenario' && other?.id === 'scenario' && other.provider.scope === provider.scope) {
      return { ok: false, errors: { projectId: 'This project is already the other side. Choose another project, or copying would only make duplicates.' }, help: entry.guide.help };
    }
    if (id === 'echo3d' && other?.id === 'echo3d' && other.provider.scope === provider.scope) {
      return { ok: false, errors: { apiKey: 'This collection is already the other side. Choose another collection, or copying would only make duplicates.' }, help: entry.guide.help };
    }
    if (id === 'sketchfab' && other?.id === 'sketchfab') {
      return { ok: false, errors: { token: 'Sketchfab is already the other side. Copying a Sketchfab account into itself would only make duplicates: pick another source or destination.' }, help: entry.guide.help };
    }
    let libraries = null;
    if (id === 'lepoly') {
      libraries = (await provider.client.libraries().catch(() => [])).map((l) => ({ id: l.id, name: l.name, slug: l.slug ?? null, assetCount: l.assetCount ?? null }));
      if (options.libraryId && !libraries.some((l) => l.id === options.libraryId)) return { ok: false, errors: { libraryId: 'This key reaches no library with that id.' }, help: entry.guide.help };
    }
    // Which account this is: the one it started from when nothing was typed; else the account of the
    // same user (or with the same secrets), else a new one. An environment account is never changed.
    const who = identity(provider);
    let account = !Object.keys(typed).length && base ? base : [...accounts.values()].find((a) => a.provider === id && ((who && a.who === who) || sameSecrets(id, a.credentials, credentials))) ?? null;
    if (account?.origin === 'env' && !sameSecrets(id, account.credentials, credentials)) account = null;
    const isNew = !account;
    account ??= { id: newAccountId(), provider: id, label: null, origin: 'entered', credentials, who: null, verified: false, usedAt: null };
    const before = { ...sides };
    const previous = { credentials: account.credentials };
    sides[side] = { id, provider, options, libraries, accountId: account.id };
    account.credentials = credentials;
    if (isNew) accounts.set(account.id, account);
    if (side === 'source') sourceModels = null;
    transfer = null;
    const synced = await syncMove();
    if (!synced.ok) {
      Object.assign(sides, before);
      if (isNew) accounts.delete(account.id);
      else account.credentials = previous.credentials;
      return { ok: false, errors: synced.errors, help: entry.guide.help };
    }
    Object.assign(account, { who: who ?? account.who, verified: true, status: 'ready', problem: null, display: displayOf(provider) ?? account.display, usedAt: new Date().toISOString() });
    account.label = cleanLabel(body.label) ?? account.label ?? cleanLabel(defaultLabel(provider));
    // Saved only now that the connection worked: when asked, or to keep a saved account up to date.
    const saving = body.remember === true || (kc.saved.has(account.id) && Object.keys(typed).length > 0);
    const remembered = saving ? await rememberAccount(account.id) : null;
    if (id === 'sketchfab') autoRestore();
    if (sides.source?.accountId && sides.destination?.accountId) recentRoutes.note(sides.source.accountId, sides.destination.accountId);
    return { ok: true, account: account.id, session: publicSession(), ...(remembered ? { remembered } : {}) };
  }

  async function setRoute(from, to) {
    refuseIfCopying();
    if (from.id === to.id) throw new ApiError('app', 400, 'SAME_ACCOUNT', 'Pick two different accounts.');
    // Checked before either side is let go: a refusal thrown halfway would leave both disconnected.
    if (!PROVIDERS[from.provider].capabilities.source) throw new ApiError('app', 400, 'WRONG_SIDE', `${PROVIDERS[from.provider].name} can’t be the source.`);
    if (!PROVIDERS[to.provider].capabilities.destination) throw new ApiError('app', 400, 'WRONG_SIDE', `${PROVIDERS[to.provider].name} can’t be the destination.`);
    const before = { ...sides };
    const restore = async () => {
      Object.assign(sides, before);
      sourceModels = null;
      transfer = null;
      await syncMove();
    };
    sides.source = sides.destination = null;
    let first;
    let second = null;
    try {
      first = await connectSide({ side: 'source', provider: from.provider, account: from.id });
      second = first.ok ? await connectSide({ side: 'destination', provider: to.provider, account: to.id }) : null;
    } catch (error) {
      await restore();
      throw error;
    }
    if (first.ok && second.ok) return second;
    await restore();
    const refused = first.ok ? second : first;
    const which = first.ok ? to : from;
    return { ok: false, account: which.id, errors: refused.errors, error: `${which.label ?? PROVIDERS[which.provider].name}: ${Object.values(refused.errors ?? {})[0] ?? 'it didn’t connect.'}`, session: publicSession() };
  }

  /** Who a connected account is, when the platform says (a user id or name), to tell accounts apart. */
  function identity(provider) {
    // An S3 key is an account of its own: two keys for one bucket are two accounts. The access key
    // id isn't secret; with the endpoint, it says which key this is.
    if (provider.id === 's3' && provider.client?.credentials?.accessKeyId) return `s3:${provider.client.endpoint?.host ?? ''}/${provider.client.credentials.accessKeyId}`;
    const a = provider.account ?? {};
    const who = a.id ?? a.uid ?? a.username ?? a.name ?? null;
    return who === null || who === undefined ? null : String(who);
  }
  const defaultLabel = (provider) => provider.account?.username ?? provider.account?.name ?? provider.scope ?? null;

  /** Keeps the Sketchfab → lepoly move bound to the connected pair, or lets it go. */
  async function syncMove() {
    if (pairKind() === 'migrator') {
      const token = sideAccount('source')?.credentials.token;
      const key = sideAccount('destination')?.credentials.key;
      if (session.sketchfab?.token === token && session.lepoly?.key === key && migrator) return { ok: true };
      const result = await connect({ sketchfabToken: token, lepolyKey: key }, { mirror: false });
      if (!result.ok) return { ok: false, errors: { ...(result.errors.sketchfab ? { token: result.errors.sketchfab } : {}), ...(result.errors.lepoly ? { key: result.errors.lepoly } : {}) } };
      return { ok: true };
    }
    if (session.sketchfab || session.lepoly) forgetMove();
    return { ok: true };
  }

  async function disconnectSide(body = {}) {
    if (busy()) throw new ApiError('app', 409, 'BUSY', 'Pause the move before disconnecting.');
    const which = SIDES.includes(body.side) ? [body.side] : SIDES;
    for (const side of which) sides[side] = null;
    // Forget every account no longer connected on either side, except those saved in the keychain:
    // they stay ready, as they would after a restart (Forget removes them).
    dropUnused();
    if (!sides.source && !sides.destination) given.clear();
    if (which.includes('source')) sourceModels = null;
    transfer = null;
    await syncMove();
    return publicSession();
  }

  function dropUnused() {
    for (const account of [...accounts.values()]) {
      if (SIDES.some((side) => sides[side]?.accountId === account.id) || kc.saved.has(account.id)) continue;
      accounts.delete(account.id);
    }
  }

  function requirePair() {
    if (!pairKind()) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect where models come from and where they go first.');
  }

  function bindTransfer() {
    requirePair();
    const source = sides.source.provider;
    const destination = sides.destination.provider;
    if (transfer && transfer.source === source && transfer.destination === destination) return transfer;
    transfer = new Transfer({ source, destination, stateDir, recordsDir, legacyDirs, concurrency: Math.max(1, Math.min(Number(concurrency) || 2, 4)) });
    if (check.status === 'done' && check.key === checkKey() && check.result) transfer.found = { matches: new Map(Object.entries(check.result.matches)), looked: check.result.looked, at: check.result.at };
    transfer.on('items', (items) => broadcast('items', items.map(clientItem)));
    transfer.on('run', (run) => broadcast('run', clientRun(run)));
    return transfer;
  }

  // Transfer items and runs, in the shape the page already reads for the move (uid, assetId, viewerUrl).
  const clientItem = (item) => ({ ...item, uid: item.sourceId, assetId: item.destId, viewerUrl: httpUrl(item.destUrl) });
  const clientRun = (run) => ({ ...run, kind: 'transfer', task: 'move', heldBack: { count: 0, bytes: 0 }, outDir: resolve(stateDir) });
  const clientSnapshot = (snapshot) => (snapshot ? { run: clientRun(snapshot.run), items: snapshot.items.map(clientItem) } : null);

  function activeSnapshot() {
    const kind = pairKind();
    if (kind === 'migrator') return migrator ? migrator.snapshot() : null;
    if (kind === 'transfer' && transfer) return clientSnapshot(transfer.snapshot());
    return null;
  }

  async function sourceList(refresh = false) {
    if (!sides.source) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect where models come from first.');
    if (!sourceModels || refresh) sourceModels = await sides.source.provider.listModels();
    const account = sideAccount('source');
    if (account) account.models = sourceModels.length; // cheap: only when the list is already here
    return sourceModels;
  }

  function thumbnailOf(model) {
    if (httpUrl(model.thumbnail)) return model.thumbnail;
    if (model.thumbnail && FOLDER_SOURCES.has(sides.source?.id)) return `/api/source/thumbnail?id=${encodeURIComponent(model.sourceId)}`;
    return null;
  }

  async function clientModels(models) {
    const t = pairKind() === 'transfer' ? bindTransfer() : null;
    if (t) await t.loadManifest();
    return models.map((m) => {
      const entry = t?.entry(m);
      const main = Object.keys(m.formats ?? {})[0] ?? null;
      return {
        id: m.sourceId,
        name: m.name,
        description: (m.description ?? '').slice(0, 280),
        tags: m.tags,
        collections: m.collections,
        license: m.license?.label ?? null,
        visibility: m.visibility,
        createdAt: m.createdAt,
        sizeBytes: m.sizeBytes,
        format: main,
        faceCount: m.extra?.faceCount ?? null,
        available: m.extra?.available !== false,
        // Not downloadable, but could be for a moment (the Beta option): the owner's published, public
        // models. noSwitch says why one with downloads off can't be (the panel explains it).
        ...(() => {
          if (sides.source?.id !== 'sketchfab' || m.extra?.available !== false) return { switchable: false };
          const why = cannotSwitch({ forSale: m.extra?.forSale, isPrivate: m.visibility === 'private', published: m.visibility !== 'draft' });
          return why ? { switchable: false, noSwitch: why } : { switchable: true };
        })(),
        thumbnail: thumbnailOf(m),
        url: httpUrl(m.url),
        transferred: entry && ['done', 'processing'].includes(entry.state) ? { state: entry.state, destId: entry.destId, url: httpUrl(entry.url), at: entry.transferredAt ?? null, ...(entry.markedByHand ? { markedByHand: true } : {}) } : null,
      };
    });
  }

  function transferOptions(raw = {}) {
    const out = { mapCollections: raw.mapCollections !== false, includeTags: raw.includeTags !== false };
    const formats = sides.source?.provider.capabilities.formats.out ?? [];
    if (typeof raw.format === 'string' && formats.includes(raw.format)) out.format = raw.format;
    if (typeof raw.publish === 'boolean') out.publish = raw.publish;
    if (typeof raw.private === 'boolean') out.private = raw.private;
    if (raw.temporarilyDownloadable === true && sides.source?.id === 'sketchfab') out.temporarilyDownloadable = true;
    return out;
  }

  /** The limits each side puts on a move, for the pre-flight check. */
  async function limits() {
    const describe = async (side) => {
      const s = sides[side];
      if (!s) return null;
      const p = s.provider;
      let plan = p.plan ? pick(p.plan, ['name', 'tier', 'storageBytes', 'maxUploadBytes', 'modelsPerDay', 'overPlan', 'upgradeTo', 'private']) : null;
      if (side === 'destination' && pairKind() === 'migrator') plan = await planOrNull();
      return { provider: s.id, name: PROVIDERS[s.id].name, maxFileBytes: plan?.maxUploadBytes ?? p.capabilities.maxFileBytes ?? null, plan, planName: p.account?.planName ?? plan?.name ?? null };
    };
    return { source: await describe('source'), destination: await describe('destination') };
  }

  const planOrNull = () => plan(undefined, false).catch(() => null);

  /** What would happen, without moving anything: no download, no upload. */
  async function dryRun(body = {}) {
    requirePair();
    const kind = pairKind();
    let runner;
    let all;
    if (kind === 'migrator') {
      requireSession();
      all = (await models()).map(canonicalFromMove);
      await migrator.loadManifest();
      const destination = sides.destination.provider;
      const current = await planOrNull();
      destination.plan = current;
      destination.capabilities.maxFileBytes = current?.maxUploadBytes ?? null;
      runner = new Transfer({ source: sides.source.provider, destination, stateDir, recordsDir });
      // This pair's record is the move's manifest.json.
      runner.loadManifest = async () => migrator.manifest;
      runner.entry = (model) => {
        const entry = migrator.manifest.items[model.sourceId];
        return entry ? { state: 'done', destId: entry.assetId } : null;
      };
    } else {
      runner = bindTransfer();
      all = await sourceList();
    }
    const wanted = Array.isArray(body.ids) && body.ids.length ? new Set(body.ids) : null;
    const chosen = wanted ? all.filter((m) => wanted.has(m.sourceId)) : all;
    // Models with no file are refused there, or counted as "would be switched" with the Beta option:
    // a practice run never changes anything.
    const report = await runner.dryRun(chosen, transferOptions(body.options ?? {}));
    report.totals = {
      models: report.models.length,
      transfer: report.models.filter((r) => r.action === 'transfer').length,
      skip: report.models.filter((r) => r.action === 'skip').length,
      fail: report.models.filter((r) => r.action === 'fail').length,
      bytes: report.models.filter((r) => r.action === 'transfer').reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0),
      ...('temporary' in report.totals ? { temporary: report.models.filter((r) => r.temporary).length } : {}),
    };
    return { ...report, kind, uploads: 0, limits: await limits() };
  }

  // ---- what is already on the destination (./detect.js) ------------------------------------------
  // One listing of the destination, indexed in memory, matched against the source's models: "Already
  // in" (the copy names this model as its origin) and "Probably in" (same name and size). Run when the
  // catalog loads, kept for CHECK_TTL_MS per pair and library, stopped when another check starts.

  const CHECK_TTL_MS = 10 * 60 * 1000;
  const check = { key: null, status: 'idle', controller: null, result: null, index: null, count: 0, error: null, doneAt: 0, libraryId: null };
  const destinationName = () => (sides.destination ? PROVIDERS[sides.destination.id].name : 'the destination');
  /** The pair and library a check is for: source account and scope, destination account and scope. */
  function checkKey(libraryId = check.libraryId) {
    const s = sides.source;
    const d = sides.destination;
    if (!s || !d) return null;
    const destScope = d.id === 'lepoly' ? libraryId ?? d.provider.libraryId ?? d.provider.scope ?? '' : d.provider.scope ?? '';
    return pairKey(s.provider, d.provider, destScope);
  }
  const checkText = () => `Checking what’s already in ${destinationName()}…`;
  function publicCheck(full = false) {
    const r = check.result;
    const counts = { exact: 0, probable: 0 };
    for (const m of Object.values(r?.matches ?? {})) counts[m.kind]++;
    return {
      status: check.status, // idle · checking · done · failed · cancelled · unavailable
      destination: sides.destination ? { provider: sides.destination.id, name: destinationName() } : null,
      libraryId: check.libraryId,
      text: check.status === 'checking' ? `${checkText()}${check.count ? ` ${check.count.toLocaleString('en')} looked at` : ''}` : null,
      looked: r?.looked ?? check.count,
      capped: r?.capped ?? false,
      at: r?.at ?? null,
      error: check.error,
      counts,
      ...(full ? { matches: r?.matches ?? {} } : {}),
    };
  }

  /** Starts a check (or returns the one running or fresh for this pair and library). */
  async function startCheck({ libraryId = null, refresh = false } = {}) {
    requirePair();
    const kind = pairKind();
    if (kind === 'migrator') requireSession();
    if (kind === 'migrator' && !libraryId) throw new ApiError('app', 400, 'NO_LIBRARY', 'Choose the lepoly library to look in.');
    const key = checkKey(libraryId);
    const fresh = check.key === key && (check.status === 'checking' || (['done', 'unavailable'].includes(check.status) && Date.now() - check.doneAt < CHECK_TTL_MS));
    if (fresh && !refresh) return publicCheck();
    check.controller?.abort();
    const controller = new AbortController();
    Object.assign(check, { key, status: 'checking', controller, result: null, index: null, count: 0, error: null, libraryId });
    broadcast('destination-check', publicCheck());
    const destination = sides.destination.provider;
    const done = (fields) => {
      if (check.controller !== controller) return; // a newer check took over
      Object.assign(check, fields, { controller: null, doneAt: Date.now() });
      broadcast('destination-check', publicCheck());
    };
    (async () => {
      if (!canLook(destination)) return done({ status: 'unavailable', result: { matches: {}, looked: 0, at: new Date().toISOString() } });
      const list = kind === 'migrator' ? (await models()).map(canonicalFromMove) : await sourceList();
      let lastSent = 0;
      const looked = await lookAtDestination(destination, {
        signal: controller.signal,
        libraryId: sides.destination.id === 'lepoly' ? libraryId ?? destination.libraryId ?? undefined : undefined,
        onProgress: (count) => {
          check.count = count;
          if (Date.now() - lastSent > 400) {
            lastSent = Date.now();
            broadcast('destination-check', publicCheck());
          }
        },
      });
      const rejected = await verdicts.rejected(key);
      const matches = findCopies(looked.index, list, { sourceProvider: sides.source.id, rejected });
      if (kind === 'transfer' && transfer) transfer.found = { matches, looked: looked.looked, capped: looked.capped, at: looked.at };
      done({ status: 'done', index: looked.index, result: { matches: Object.fromEntries(matches), looked: looked.looked, capped: looked.capped, at: looked.at } });
    })().catch((error) => done(error.code === 'CHECK_CANCELLED' ? { status: 'cancelled' } : { status: 'failed', error: scrub(error.message) }));
    return publicCheck();
  }

  /**
   * What the user says about a model found on the destination:
   *   copied    record it as copied, as that destination model (it then shows as "In <destination>")
   *   not-same  that destination model is another one: never offer it for this model again
   *   undo      forget both
   */
  async function setVerdict({ id, verdict, destId, destName = null, destUrl = null, libraryId = null }) {
    requirePair();
    if (!id || typeof id !== 'string') throw new ApiError('app', 400, 'NO_MODEL', 'Say which model.');
    if (!['copied', 'not-same', 'undo'].includes(verdict)) throw new ApiError('app', 400, 'BAD_VERDICT', 'verdict is copied, not-same or undo.');
    if (verdict !== 'undo' && (!destId || typeof destId !== 'string')) throw new ApiError('app', 400, 'NO_DESTINATION', 'Say which model on the destination.');
    const kind = pairKind();
    const key = checkKey(libraryId ?? check.libraryId);
    const source = kind === 'migrator' ? (await models()).find((m) => m.uid === id) : (await sourceList()).find((m) => String(m.sourceId) === id);
    if (!source) throw new ApiError('app', 404, 'NO_MODEL', 'No such model on the source.');
    const canonical = kind === 'migrator' ? canonicalFromMove(source) : source;
    let migrated = null;
    if (verdict === 'copied') {
      if (kind === 'migrator') {
        const lib = libraryId ?? check.libraryId;
        if (!lib) throw new ApiError('app', 400, 'NO_LIBRARY', 'Choose the lepoly library first.');
        migrated = await migrator.markCopied(id, { libraryId: lib, assetId: destId, name: source.name, viewerUrl: httpUrl(destUrl), sketchfabUrl: source.viewerUrl ?? null });
      } else {
        const entry = await bindTransfer().markCopied(canonical, { destId, url: httpUrl(destUrl), name: destName ?? source.name });
        migrated = { state: 'done', destId: entry.destId, url: httpUrl(entry.url), at: entry.transferredAt, markedByHand: true };
      }
      await verdicts.clear(key, id);
    } else if (verdict === 'not-same') {
      await verdicts.reject(key, id, destId);
    } else {
      await verdicts.clear(key, id);
      if (kind === 'migrator') await migrator.unmarkCopied(id);
      else await bindTransfer().unmarkCopied(canonical);
    }
    // The match as it stands now: another candidate may take the rejected one's place.
    let match = null;
    if (check.index && check.key === key && check.result) {
      const rejected = (await verdicts.rejected(key)).get(id) ?? null;
      match = findCopy(check.index, canonical, { sourceProvider: sides.source.id, rejected });
      if (match) check.result.matches[id] = match;
      else delete check.result.matches[id];
      if (transfer?.found) match ? transfer.found.matches.set(id, match) : transfer.found.matches.delete(id);
    }
    return { id, match, migrated };
  }

  async function startTransfer(body = {}) {
    requirePair();
    if (pairKind() === 'migrator') return routes['POST /api/migration']({ ...(body.options ?? {}), ...body, uids: body.ids ?? body.uids });
    const t = bindTransfer();
    const wanted = new Set(Array.isArray(body.ids) ? body.ids : []);
    const chosen = (await sourceList()).filter((m) => wanted.has(m.sourceId));
    if (!chosen.length) throw new ApiError('app', 400, 'NOTHING_SELECTED', 'Select at least one model.');
    const libraryId = body.options?.libraryId;
    if (sides.destination.id === 'lepoly' && typeof libraryId === 'string' && libraryId) {
      if (!(sides.destination.libraries ?? []).some((l) => l.id === libraryId)) throw new ApiError('app', 400, 'NO_LIBRARY', 'This key reaches no library with that id.');
      sides.destination.provider.libraryId = libraryId;
      sides.destination.options = { ...sides.destination.options, libraryId };
    }
    if (sides.destination.id === 'lepoly' && !sides.destination.provider.libraryId) throw new ApiError('app', 400, 'NO_LIBRARY', 'Choose the lepoly library to copy into.');
    return clientSnapshot(await t.start(chosen, transferOptions(body.options ?? body)));
  }

  /** What's running: the move, or the transfer. */
  function runner() {
    requirePair();
    if (pairKind() === 'migrator') {
      requireSession();
      return migrator;
    }
    return bindTransfer();
  }

  const runSummary = (r) => (r === migrator ? r.summary() : clientRun(r.summary()));

  async function retry(body = {}) {
    const r = runner();
    const ids = Array.isArray(body.ids ?? body.uids) ? body.ids ?? body.uids : undefined;
    if (r === migrator) r.retry(ids);
    else r.retry(ids?.map((id) => r.sourceKey({ sourceId: String(id) })));
    return runSummary(r);
  }

  /** Checks that what landed is still at the destination. Reads only. */
  async function verify() {
    const r = runner();
    const items = [...r.items.values()];
    const landed = items.filter((item) => (item.stage === 'done' || item.stage === 'skipped') && (item.destId ?? item.assetId));
    const exists = r === migrator ? (id) => session.lepoly.assetExists(id) : (id) => (r.destination.exists ? r.destination.exists(id) : true);
    const missing = [];
    const unchecked = [];
    const queue = [...landed];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          try {
            if (!(await exists(item.destId ?? item.assetId))) missing.push({ id: item.sourceId ?? item.uid, name: item.name });
          } catch (error) {
            unchecked.push({ id: item.sourceId ?? item.uid, name: item.name, message: error.message });
          }
        }
      }),
    );
    const failed = items.filter((item) => item.stage === 'failed');
    return {
      total: items.length,
      landed: landed.length,
      present: landed.length - missing.length - unchecked.length,
      missing,
      unchecked,
      failed: failed.map((item) => ({ id: item.sourceId ?? item.uid, name: item.name, code: item.error?.code ?? null, message: item.error?.explained?.title ?? item.error?.message ?? null })),
      waiting: items.filter((item) => !['done', 'skipped', 'failed'].includes(item.stage)).length,
      checkedAt: new Date().toISOString(),
    };
  }

  async function recordsCsv() {
    if (pairKind() === 'migrator') return (await routes['GET /api/manifest.csv']()).csv;
    const t = bindTransfer();
    const rows = [['source_provider', 'source_scope', 'source_id', 'name', 'source_url', 'destination_provider', 'destination_scope', 'destination_id', 'destination_url', 'state', 'format', 'file', 'size_bytes', 'transferred_at']];
    for (const r of await t.records()) rows.push([r.source.provider, r.source.scope, r.source.id, r.name, r.sourceUrl, r.destination.provider, r.destination.scope, r.destination.id, r.destination.url, r.state, r.format, r.fileName, r.sizeBytes, r.transferredAt]);
    return csv(rows);
  }

  // ---- HTTP -------------------------------------------------------------------------------------

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(scrubbedJson(body ?? null)); // a route with nothing to say answers null (JSON has no undefined)
  };

  const errorBody = (error) => ({ error: error instanceof ApiError ? { ...error.toJSON(), explained: explainLimit(error) } : { code: 'ERROR', message: error.message } });
  const errorStatus = (error) => (error instanceof ApiError ? (error.status >= 400 && error.status < 600 ? error.status : 502) : 500);

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1e6) throw new Error('Request too large');
      chunks.push(chunk);
    }
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  }

  /** Only this machine's browser, on this app's own origin, may talk to the API. */
  function trusted(req, port) {
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!allowedHosts.has(req.headers.host)) return false; // DNS rebinding
    // A plain <img> or <script> GET from another site has no Origin, yet can start a download and write
    // files here. Browsers say where every request comes from: only this app's page (or the address
    // bar) may reach it; another site may only link to the app's pages.
    const site = req.headers['sec-fetch-site'];
    const linkToPage = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && !String(req.url).startsWith('/api/');
    if (site && site !== 'same-origin' && site !== 'none' && !linkToPage) return false;
    const origin = req.headers.origin;
    if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))) return false;
    if (req.method === 'GET') return true;
    // JSON, or a file with our own header: both force a CORS preflight that we never answer.
    if (String(req.headers['content-type']).startsWith('application/json')) return true;
    return req.headers['x-modelmover'] === '1';
  }

  /** Streams a file from the browser to lepoly: a new asset in a library, or a new version of an asset. */
  async function uploadFile(req, url) {
    const lepoly = requireLepoly();
    const fileName = String(url.searchParams.get('fileName') ?? '').replace(/[\\/]/g, '').slice(0, 200);
    const libraryId = url.searchParams.get('libraryId');
    const assetId = url.searchParams.get('assetId');
    if (!fileName || (!libraryId === !assetId)) throw new ApiError('app', 400, 'BAD_UPLOAD', 'Give a file name, and a library or an asset.');
    const dir = await mkdtemp(join(tmpdir(), 'sf2lp-upload-'));
    const filePath = join(dir, fileName);
    try {
      await pipeline(req, createWriteStream(filePath));
      const { size } = await stat(filePath);
      const upload = assetId ? await lepoly.stageVersion(assetId, { fileName, sizeBytes: size }) : await lepoly.stage(libraryId, { fileName, sizeBytes: size });
      await lepoly.sendFile(upload, filePath);
      const note = url.searchParams.get('note') || undefined;
      if (assetId) return { kind: 'version', ...(await lepoly.createVersion(assetId, { uploadId: upload.id, note })) };
      const name = url.searchParams.get('name') || fileName.replace(/\.[^.]+$/, '');
      return { kind: 'asset', ...(await lepoly.createAsset(libraryId, { uploadId: upload.id, name: name.slice(0, 200), note })) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function models(refresh) {
    if (!session.models || refresh) session.models = await session.sketchfab.listModels();
    return session.models;
  }

  const routes = {
    'GET /api/session': async () => publicSession(),
    ...(desktop
      ? {
          'GET /api/desktop': async () => desktop.state(),
          'POST /api/desktop': async (body) => {
            const answer = await desktop.act(body?.action);
            if (!answer) throw new ApiError('app', 400, 'UNKNOWN_ACTION', 'The desktop app has no such action.');
            return answer;
          },
        }
      : {}),
    'POST /api/connect': async (body) => connect(body),
    'POST /api/disconnect': async () => {
      if (busy()) throw new ApiError('app', 409, 'BUSY', 'Pause the move before disconnecting.');
      forgetMove();
      Object.assign(sides, { source: null, destination: null });
      // Accounts saved in the keychain stay ready (Forget removes them); everything else is forgotten.
      dropUnused();
      given.clear();
      transfer = null;
      sourceModels = null;
      return publicSession();
    },
    'GET /api/models': async (_body, url) => {
      requireSession();
      const list = await models(url.searchParams.has('refresh'));
      await migrator.loadManifest();
      // Only what is in this lepoly account's libraries counts as moved (records keep every account's).
      const ids = await session.lepoly.libraries().then((list) => new Set(list.map((l) => l.id)), () => null);
      return list.map((model) => {
        const why = model.available ? null : cannotSwitch({ forSale: model.forSale, isPrivate: model.isPrivate, published: Boolean(model.publishedAt) });
        return { ...model, migrated: migrator.recordIn(model.uid, ids?.size ? ids : null), switchable: !model.available && !why, ...(why ? { noSwitch: why } : {}) };
      });
    },
    'GET /api/collections': async () => {
      requireSession();
      if (session.collectionsCount === null) {
        const collections = await session.sketchfab.collectionsWithModels();
        session.collectionsCount = collections.length;
      }
      return { count: session.collectionsCount };
    },
    'GET /api/libraries': async () => requireLepoly().libraries(),
    'POST /api/libraries': async (body) => {
      const lepoly = requireLepoly();
      const name = String(body.name ?? '').trim();
      if (!name) throw new ApiError('app', 400, 'NAME_REQUIRED', 'Give the library a name.');
      return lepoly.createLibrary(name.slice(0, 100), sides.source ? `Models copied from ${PROVIDERS[sides.source.id].name}.` : 'Made with Model Mover.');
    },
    'GET /api/plan': async (_body, url) => {
      requireLepoly();
      return plan(url.searchParams.get('libraryId') || undefined, url.searchParams.has('refresh'));
    },
    'POST /api/explain': async (body) => explainLimit(body),
    'POST /api/preflight': async (body) => {
      requireSession();
      const current = await plan(undefined, false).catch(() => null);
      const wanted = new Set(body.uids ?? []);
      const optimized = body.quality === 'optimized';
      const format = optimized ? 'glb' : (body.format ?? 'glb');
      const files = (await models())
        .filter((model) => wanted.has(model.uid) && model.available && !migrator.manifest.items[model.uid])
        .map((model) => ({ sizeBytes: model.archives?.[format]?.size ?? model.archives?.glb?.size ?? 0 }));
      let notes = preflight(current, files);
      if (optimized) {
        // Sizes after optimizing are only known model by model, so don't warn from the full-quality sizes.
        notes = notes.filter((note) => note.code !== 'PLAN_UPLOAD_TOO_LARGE' && note.code !== 'PLAN_STORAGE_QUOTA_EXCEEDED');
      }
      return { plan: current, notes };
    },
    'GET /api/download-window': async () => (await windowRead, refreshWindow()),
    'POST /api/download-window/restore': async () => ({ ...(await restoreDownloads()), state: publicWindow() }),
    // The confirmation's numbers, read when it opens: credits left against those it may use, the
    // models that would stay "No download" for lack of them, and those lent a license.
    'POST /api/download-window/plan': async (body) => {
      const models = Array.isArray(body?.models) ? body.models.slice(0, 5000).map((m) => ({ name: String(m?.name ?? '').slice(0, 300), license: m?.license ? String(m.license).slice(0, 100) : null })) : [];
      return { ...switchPlan(models, await readCredits(sketchfabClient())), disclosure: DISCLOSURE };
    },
    'GET /api/download-window/changes.csv': async () => null,
    'GET /api/migration': async () => (migrator ? migrator.snapshot() : null),
    'POST /api/migration': async (body) => {
      requireSession();
      const all = await models();
      const wanted = new Set(body.uids ?? []);
      const selected = all.filter((model) => wanted.has(model.uid));
      if (!selected.length) throw new ApiError('app', 400, 'NOTHING_SELECTED', 'Select at least one model.');
      if (!FORMATS[body.format ?? 'glb']) throw new ApiError('app', 400, 'BAD_FORMAT', 'Unknown format.');
      return migrator.start(selected, {
        libraryId: body.libraryId,
        format: body.format ?? 'glb',
        keepFiles: body.keepFiles !== false,
        includeTags: body.includeTags !== false,
        mapCollections: body.mapCollections !== false,
        quality: body.quality === 'optimized' ? 'optimized' : 'full',
        plan: session.plan,
        temporarilyDownloadable: body.temporarilyDownloadable === true,
      });
    },
    'POST /api/migration/upgrade': async (body) => {
      requireSession();
      return migrator.startUpgrade(body.uids, { plan: session.plan });
    },
    'POST /api/migration/remove': async (body) => {
      requireSession();
      if (body.confirm !== true) throw new ApiError('app', 400, 'CONFIRM', 'Removing deletes the assets from lepoly; confirm it.');
      if (!Array.isArray(body.uids) || !body.uids.length) throw new ApiError('app', 400, 'NOTHING_SELECTED', 'Select the models to remove.');
      const result = await migrator.removeFromLepoly(body.uids);
      session.plan = null; // storage was freed
      return result;
    },
    'POST /api/migration/pause': async () => (migrator?.pause(), migrator?.summary()),
    'POST /api/migration/resume': async () => (migrator?.resume(), migrator?.summary()),
    'POST /api/migration/retry': async (body) => (migrator?.retry(body.uids), migrator?.summary()),
    'POST /api/migration/reset': async () => {
      if (migrator && ['running', 'pausing', 'organizing'].includes(migrator.status)) throw new ApiError('app', 409, 'BUSY', 'Pause the move first.');
      bindMigrator();
      await migrator.loadManifest();
      return null;
    },
    'GET /api/manifest.csv': async () => {
      requireSession();
      await migrator.loadManifest();
      const rows = [['sketchfab_uid', 'name', 'sketchfab_url', 'lepoly_asset_id', 'lepoly_url', 'format', 'file', 'size_bytes', 'migrated_at']];
      for (const [uid, entry] of Object.entries(migrator.manifest.items)) {
        rows.push([uid, entry.name, entry.sketchfabUrl, entry.assetId, entry.viewerUrl, entry.format, entry.fileName, entry.sizeBytes, entry.migratedAt]);
      }
      return { csv: csv(rows) };
    },

    // ---- any source → any destination ----
    'GET /api/providers': async () => ({ providers: listProviders(), pairs: supportedPairs() }),
    'GET /api/connections': async () => {
      const { pair, source, destination, saved } = publicSession();
      return { pair, source, destination, saved };
    },
    'POST /api/connections': async (body) => connectSide(body),
    'POST /api/connections/disconnect': async (body) => disconnectSide(body),
    'GET /api/source/models': async (_body, url) => clientModels(await sourceList(url.searchParams.has('refresh'))),
    'GET /api/source/collections': async () => {
      if (!sides.source) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect where models come from first.');
      const list = sides.source.provider.collections ? await sides.source.provider.collections() : [];
      return list.map((c) => ({ id: c.id, name: c.name, models: c.modelIds.length }));
    },
    'GET /api/destination/libraries': async () => {
      if (sides.destination?.id !== 'lepoly') throw new ApiError('app', 400, 'NOT_LEPOLY', 'Only a lepoly destination has libraries.');
      const libraries = (await sides.destination.provider.client.libraries()).map((l) => ({ id: l.id, name: l.name, slug: l.slug ?? null, assetCount: l.assetCount ?? null }));
      sides.destination.libraries = libraries;
      return libraries;
    },
    'GET /api/transfer': async () => {
      if (!pairKind()) return null;
      return pairKind() === 'migrator' ? (migrator ? migrator.snapshot() : null) : clientSnapshot(bindTransfer().snapshot());
    },
    'POST /api/transfer': async (body) => startTransfer(body),
    'POST /api/transfer/dry-run': async (body) => dryRun(body),
    'POST /api/transfer/pause': async () => {
      const r = runner();
      r.pause();
      return runSummary(r);
    },
    'POST /api/transfer/resume': async () => {
      const r = runner();
      r.resume();
      return runSummary(r);
    },
    'POST /api/transfer/stop': async () => {
      const r = runner();
      // The move has no abort: it pauses once the models in flight land.
      if (typeof r.stop === 'function') r.stop();
      else r.pause();
      return runSummary(r);
    },
    'POST /api/transfer/retry': async (body) => retry(body),
    'POST /api/transfer/reset': async () => {
      if (pairKind() === 'migrator') return routes['POST /api/migration/reset']();
      if (busy()) throw new ApiError('app', 409, 'BUSY', 'Pause the transfer first.');
      transfer = null;
      sourceModels = null;
      await bindTransfer().loadManifest();
      return null;
    },
    'POST /api/transfer/verify': async () => verify(),
    'GET /api/destination/check': async () => publicCheck(true),
    'POST /api/destination/check': async (body) => startCheck(body ?? {}),
    'POST /api/destination/check/cancel': async () => {
      check.controller?.abort();
      return publicCheck();
    },
    'POST /api/destination/match': async (body) => setVerdict(body ?? {}),
    'GET /api/help': async (_body, url) => helpIndex({ full: url.searchParams.has('full') }),

    // ---- accounts (several per platform), and saving them in the OS keychain. Ids, names and
    // dates only, never a value. ----
    'GET /api/accounts': async () => {
      await refreshSaved();
      const current = sides.source?.accountId && sides.destination?.accountId ? { source: sides.source.accountId, destination: sides.destination.accountId } : null;
      return { accounts: [...accounts.values()].map(publicAccount), keychain: publicKeychain(), recentRoutes: recentRoutes.list({ exists: (id) => accounts.has(id), current }) };
    },
    // Uses an account as the source or the destination: a connect without typing anything.
    'POST /api/accounts/use': async (body) => {
      const account = findAccount(body.account);
      refuseIfCopying();
      const result = await connectSide({ side: body.side, provider: account.provider, account: account.id, options: body.options });
      if (result.ok) return result;
      return { ...result, account: account.id, error: `${account.label ?? PROVIDERS[account.provider].name}: ${Object.values(result.errors ?? {})[0] ?? 'it didn’t connect.'}`, session: publicSession() };
    },
    // Uses two accounts at once, as the source and the destination (a recent route, or the last one
    // after a restart). Both sides are let go first (a folder can't be checked against itself), and
    // put back as they were if either refuses.
    'POST /api/accounts/route': async (body) => setRoute(findAccount(body.source), findAccount(body.destination)),
    // Swaps the source and the destination accounts.
    'POST /api/accounts/swap': async () => {
      const from = sideAccount('source');
      const to = sideAccount('destination');
      if (!from || !to) throw new ApiError('app', 400, 'NOT_CONNECTED', 'Connect both sides first.');
      return setRoute(to, from);
    },
    // Adds an account from the Accounts panel: its connection is tested first; no side changes.
    'POST /api/accounts/add': async (body) => {
      const entry = PROVIDERS[body.provider];
      if (!entry) throw new ApiError('app', 400, 'UNKNOWN_PROVIDER', 'Pick a platform.');
      const credentials = cleanCredentials(entry, body.credentials);
      remember(credentials);
      const refused = body[FROM_PHONE] ? fromPhoneEndpoint(credentials) : null;
      if (refused) return { ok: false, errors: refused, help: entry.guide.help };
      let tried = await tryConnect(body.provider, entry.capabilities.source ? 'source' : 'destination', credentials);
      // A folder that doesn't exist yet can still be where models go: it is made then.
      if (!tried.ok && FOLDER_SOURCES.has(body.provider) && entry.capabilities.destination) tried = await tryConnect(body.provider, 'destination', credentials);
      if (!tried.ok) return { ok: false, errors: tried.errors, help: entry.guide.help };
      const who = identity(tried.provider);
      let account = [...accounts.values()].find((a) => a.provider === body.provider && a.origin !== 'env' && ((who && a.who === who && secretNames(body.provider).length) || sameSecrets(body.provider, a.credentials, credentials)));
      refuseIfCopyUses(account);
      if (!account) {
        account = { id: newAccountId(), provider: body.provider, label: null, origin: 'entered', credentials, who, verified: true, usedAt: null };
        accounts.set(account.id, account);
      }
      const before = account.credentials;
      Object.assign(account, { credentials, who: who ?? account.who, verified: true, status: 'ready', problem: null, display: displayOf(tried.provider) ?? account.display });
      account.label = cleanLabel(body.label) ?? account.label ?? cleanLabel(defaultLabel(tried.provider)) ?? entry.name;
      // Saved when asked, or to keep a saved account's copy the same as what is used now.
      const remembered = body.remember === true || (kc.saved.has(account.id) && JSON.stringify(Object.entries(before ?? {}).sort()) !== JSON.stringify(Object.entries(credentials).sort())) ? await rememberAccount(account.id) : null;
      return { ok: true, account: account.id, session: publicSession(), ...(remembered ? { remembered } : {}) };
    },
    // Edits an account: a new name, new keys (tested before they replace the old ones; a field left
    // empty keeps its value), Remember on or off. A side using it reconnects with the new keys.
    'POST /api/accounts/update': async (body) => {
      const account = findAccount(body.account);
      if (account.origin === 'env') return { ...fromEnvironment(account), session: publicSession() };
      const entry = PROVIDERS[account.provider];
      const typed = cleanCredentials(entry, body.credentials);
      remember(typed);
      const refused = (body[FROM_PHONE] ? fromPhoneEndpoint(typed, account.credentials) : null) ?? movedWithoutSecret(entry, account.credentials, typed);
      if (refused) return { ok: false, errors: refused, help: entry.guide.help };
      if (Object.keys(typed).length) {
        refuseIfCopyUses(account);
        const using = SIDES.filter((side) => sides[side]?.accountId === account.id);
        const credentials = { ...account.credentials, ...typed };
        const tried = await tryConnect(account.provider, entry.capabilities.source ? 'source' : 'destination', credentials);
        if (!tried.ok) return { ok: false, errors: tried.errors, help: entry.guide.help };
        // The new keys work. A side using the account reconnects with them; if one can't (a folder
        // that is now the other side, a key that can only read…), the account keeps its old keys and
        // both sides are put back as they were, so the account and its sides always agree.
        const previous = Object.fromEntries(['credentials', 'who', 'verified', 'status', 'problem', 'display'].map((key) => [key, account[key]]));
        const before = { ...sides };
        Object.assign(account, { credentials, who: identity(tried.provider) ?? account.who, verified: true, status: 'ready', problem: null, display: displayOf(tried.provider) ?? account.display });
        for (const side of using) {
          const result = await connectSide({ side, provider: account.provider, account: account.id, options: sides[side].options }).catch((error) => ({ ok: false, error: error.message }));
          if (result.ok) continue;
          Object.assign(account, previous);
          Object.assign(sides, before);
          sourceModels = null;
          transfer = null;
          await syncMove();
          const why = result.error ?? Object.values(result.errors ?? {})[0] ?? 'it didn’t connect.';
          return { ok: false, error: scrub(`The new keys work, but the ${side === 'source' ? 'source' : 'destination'} couldn’t use them: ${why} Nothing was changed: the account keeps its old keys.`), help: entry.guide.help, session: publicSession() };
        }
      }
      if (body.label !== undefined && cleanLabel(body.label) && cleanLabel(body.label) !== account.label) {
        const renamed = await renameAccount(account.id, body.label);
        if (!renamed.ok) return { ...renamed, session: publicSession() };
      }
      let remembered = null;
      if (body.remember === true && (!kc.saved.has(account.id) || Object.keys(typed).length)) remembered = await rememberAccount(account.id);
      if (body.remember === false && kc.saved.has(account.id)) {
        const result = await keychain.forget(account.id);
        if (!result.ok) return { ok: false, error: scrub(result.error), session: publicSession() };
        kc.saved.delete(account.id);
        account.origin = 'entered';
      }
      if (remembered && !remembered.ok) return { ok: false, error: remembered.error, session: publicSession() };
      return { ok: true, account: account.id, session: publicSession() };
    },
    // Tests an account's keys as they are, without using it.
    'POST /api/accounts/test': async (body) => {
      const account = findAccount(body.account);
      const result = await testAccount(account);
      return { ok: result.ok, ...(result.ok ? {} : { errors: result.errors }), session: publicSession() };
    },
    'POST /api/accounts/save': async (body) => {
      if (body.label !== undefined) await renameAccount(body.account, body.label);
      const result = await rememberAccount(body.account);
      return { ...result, session: publicSession() };
    },
    'POST /api/accounts/rename': async (body) => ({ ...(await renameAccount(body.account, body.label)), session: publicSession() }),
    'POST /api/accounts/forget': async (body) => ({ ...(await forgetAccounts(body.account)), session: publicSession() }),
    'POST /api/accounts/forget-all': async () => {
      const result = await forgetAccounts(null);
      await refreshSaved();
      return { ...result, session: publicSession() };
    },
  };

  const viewerState = () => ({ session, migrator, lepoly: lepolyClient(), lepolyOf: (side) => (SIDES.includes(side) && sides[side]?.id === 'lepoly' ? sides[side].provider.client : null) });
  // A model's Sketchfab settings, read once per 10 minutes for the computer's viewer and the phone alike.
  const sketchfabScene = sketchfabScenes({ get: viewerState });
  const viewer = createViewerRoutes({ get: viewerState, scenes: sketchfabScene });

  function requireSession() {
    if (!session.sketchfab || !session.lepoly) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect Sketchfab and lepoly first.');
  }

  function requireLepoly() {
    const lepoly = lepolyClient();
    if (!lepoly) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect lepoly first.');
    return lepoly;
  }

  function sendStream(res, file, type) {
    res.writeHead(200, { 'content-type': type, 'content-length': file.size, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    const stream = createReadStream(file.path);
    stream.on('error', (error) => res.destroy(error));
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  /** A local source model's thumbnail (Sketchfab and lepoly thumbnails are links the page loads itself). */
  async function sourceThumbnail(res, url) {
    const s = sides.source;
    const entry = FOLDER_SOURCES.has(s?.id) ? s.provider.index.get(url.searchParams.get('id')) : null;
    const type = IMAGE_TYPES[extname(entry?.thumbnail ?? '').toLowerCase()];
    const file = type ? await confined(s.provider.root, entry.thumbnail) : null;
    if (!file) return json(res, 404, { error: { code: 'NOT_FOUND', message: 'No thumbnail.' } });
    sendStream(res, file, type);
  }

  /** A model file on this computer for the 3D viewer: a local source's, or the copy in a local destination. */
  async function transferView(res, url) {
    const id = url.searchParams.get('id') ?? '';
    const side = url.searchParams.get('side') === 'source' ? 'source' : 'destination';
    const s = sides[side];
    let file = null;
    if (FOLDER_SOURCES.has(s?.id) && side === 'source') {
      const entry = s.provider.index.get(id);
      const main = entry?.files.find((f) => f.name === entry.main);
      file = main ? await confined(s.provider.root, main.path) : null;
    } else if (s?.id === 'local' && side === 'destination' && pairKind() === 'transfer') {
      const t = bindTransfer();
      await t.loadManifest();
      const entry = t.entry({ sourceId: id });
      if (entry?.destId && !/[\\/]|\.\./.test(entry.destId)) {
        const folder = join(s.provider.path, entry.destId);
        const sidecar = JSON.parse(await readFile(join(folder, 'model.json'), 'utf8').catch(() => '{}'));
        file = sidecar.main ? await confined(folder, sidecar.main) : null;
      }
    } else {
      throw new ApiError('app', 404, 'NOT_VIEWABLE', 'Only models in a local folder are opened from here.');
    }
    if (!file) throw new ApiError('app', 404, 'FILE_MISSING', 'The model’s file isn’t there any more.');
    const type = MODEL_TYPES[extname(file.path).toLowerCase()];
    if (!type) throw new ApiError('app', 415, 'NOT_VIEWABLE', `The viewer opens GLB and glTF; this model is a ${extname(file.path) || 'file'}.`);
    sendStream(res, file, type);
  }

  // ---- the session: the link in the terminal -------------------------------------------------------

  const secretBuffer = Buffer.from(secret);
  /** Whether `given` is the session secret, in constant time. */
  function isSecret(given) {
    const candidate = Buffer.from(String(given ?? ''));
    if (candidate.length !== secretBuffer.length) {
      timingSafeEqual(secretBuffer, secretBuffer); // the same work either way
      return false;
    }
    return timingSafeEqual(candidate, secretBuffer);
  }
  // Cookies ignore ports, so each port's cookie has its own name: two apps on one machine don't mix.
  const cookieName = (port) => `mm_session_${port}`;
  function hasSession(req, port) {
    const auth = String(req.headers.authorization ?? '');
    if (auth.startsWith('Bearer ') && isSecret(auth.slice(7).trim())) return true;
    const name = `${cookieName(port)}=`;
    const cookie = String(req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(name));
    if (!cookie) return false;
    try {
      return isSecret(decodeURIComponent(cookie.slice(name.length)));
    } catch {
      return false; // a malformed cookie is no session
    }
  }
  const NO_SESSION = 'Open Model Mover from the link in your terminal.';
  /**
   * The page shown without a session. Its form takes the printed link (or just its token) and goes
   * through the same exchange as the link: GET ?link=…, answered with a cookie and a redirect that
   * drops it from the address bar. Nothing pasted is ever written back into the page.
   */
  const noSessionPage = ({ refused = false } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Model Mover</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#1c1c1a}main{max-width:32rem;padding:24px}h1{font-size:1.4rem;margin:0 0 8px}p{margin:0 0 8px;color:#55554f}code{font:14px ui-monospace,monospace}form{margin:20px 0 0;display:grid;gap:8px}label{font-weight:600}.row{display:flex;gap:8px}input{flex:1;min-width:0;font:15px ui-monospace,monospace;padding:8px 10px;border:1px solid #c9c9c2;border-radius:8px;background:#fff;color:inherit}button{font:inherit;font-weight:600;padding:8px 16px;border:0;border-radius:8px;background:#1c1c1a;color:#fff;cursor:pointer}.err{color:#a3261c}@media (prefers-color-scheme:dark){body{background:#151514;color:#eee}p{color:#aaa}input{background:#1f1f1d;border-color:#444}button{background:#eee;color:#151514}.err{color:#ff8a7a}}</style></head>
<body><main><h1>Open Model Mover from the link in your terminal</h1><p>For your safety, this page only opens from the link Model Mover prints when it starts, such as <code>http://localhost:4949/?token=…</code>. Each start makes a new link, so an old bookmark or tab stops working.</p><p>Find the terminal window where Model Mover runs and open its link, or start it again with <code>modelmover</code>.</p>
<form method="get" autocomplete="off"><label for="link">Or paste your link</label><div class="row"><input id="link" name="link" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-describedby="link-help${refused ? ' link-error' : ''}"><button type="submit">Open</button></div><p id="link-help">The whole link from the terminal, or just the part after <code>token=</code>.</p>${refused ? '<p id="link-error" class="err" role="alert">That link didn’t open Model Mover. It may be from an earlier start: copy the newest one from the terminal.</p>' : ''}</form></main></body></html>`;

  async function handle(req, res, port) {
    // Checked before anything reads the request: a malformed Host header must not reach new URL().
    if (!trusted(req, port)) return json(res, 403, { error: { code: 'FORBIDDEN', message: 'Open this app from http://localhost:' + port } });
    const url = new URL(req.url, `http://${req.headers.host}`);

    // The link from the terminal: its token becomes a cookie, and leaves the address bar and history.
    // A link pasted in the no-session page's form (?link=, the whole link or just the token) too.
    const api = url.pathname.startsWith('/api/');
    const pasted = !api && req.method === 'GET' && url.searchParams.has('link');
    if (pasted) {
      const given = tokenFromPasted(url.searchParams.get('link'));
      url.searchParams.delete('link');
      url.searchParams.delete('retry');
      if (!isSecret(given)) {
        url.searchParams.set('retry', '1');
        res.writeHead(303, { location: `${url.pathname}${url.search}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
        return res.end();
      }
      url.searchParams.set('token', given);
    }
    if (!api && req.method === 'GET' && url.searchParams.has('token') && isSecret(url.searchParams.get('token'))) {
      url.searchParams.delete('token');
      url.searchParams.delete('retry');
      res.writeHead(303, {
        location: `${url.pathname}${url.search}`,
        'set-cookie': `${cookieName(port)}=${encodeURIComponent(secret)}; HttpOnly; SameSite=Strict; Path=/`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      });
      return res.end();
    }
    const signedIn = hasSession(req, port);
    if (api && !signedIn) return json(res, 401, { error: { code: 'NO_SESSION', message: NO_SESSION } });
    if (!api && !signedIn && (url.pathname === '/' || PAGES.test(url.pathname))) {
      res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer' });
      return res.end(noSessionPage({ refused: url.searchParams.get('retry') === '1' }));
    }

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${scrubbedJson(activeSnapshot())}\n\n`);
      listeners.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => {
        clearInterval(ping);
        listeners.delete(res);
      });
      return;
    }

    if (url.pathname.startsWith('/api/lepoly/')) {
      try {
        const lepoly = requireLepoly();
        const path = url.pathname.slice('/api/lepoly'.length);
        if (!allowedLepolyRoute(req.method, path)) return json(res, 404, { error: { code: 'NOT_FOUND', message: `lepoly has no ${req.method} ${path}.` } });
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : undefined;
        const query = Object.fromEntries(url.searchParams);
        const answer = await lepoly.call(req.method, path, { query, body: body && Object.keys(body).length ? body : undefined });
        if (req.method === 'DELETE' || req.method === 'PATCH' || req.method === 'POST') session.plan = null;
        // A model deleted here is no longer "in lepoly" for the Move tab, which can then move it again.
        const deleted = req.method === 'DELETE' && path.match(/^\/assets\/([^/]+)$/);
        if (deleted) await migrator?.forgetAsset(decodeURIComponent(deleted[1]));
        res.writeHead(answer.status === 204 ? 200 : answer.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          ...(answer.headers.get('location') ? { 'x-lepoly-location': answer.headers.get('location') } : {}),
          ...(answer.headers.get('retry-after') ? { 'x-lepoly-retry-after': answer.headers.get('retry-after') } : {}),
        });
        return res.end(scrubbedJson(answer.data ?? null));
      } catch (error) {
        return json(res, errorStatus(error), errorBody(error));
      }
    }

    if (url.pathname === '/api/files' && req.method === 'POST') {
      try {
        return json(res, 202, await uploadFile(req, url));
      } catch (error) {
        return json(res, errorStatus(error), errorBody(error));
      }
    }

    if (url.pathname === '/api/source/thumbnail' && req.method === 'GET') return sourceThumbnail(res, url).catch((error) => json(res, errorStatus(error), errorBody(error)));
    if (url.pathname === '/api/transfer/view' && req.method === 'GET') return transferView(res, url).catch((error) => json(res, errorStatus(error), errorBody(error)));

    if (url.pathname.startsWith('/api/help/') && req.method === 'GET') {
      const article = await helpArticle(url.pathname.slice('/api/help/'.length)).catch(() => null);
      return article ? json(res, 200, article) : json(res, 404, { error: { code: 'NOT_FOUND', message: 'No such help article.' } });
    }

    if (await viewer(req, res, url)) return;

    if (url.pathname.startsWith('/api/')) {
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return json(res, 404, { error: { code: 'NOT_FOUND', message: 'No such route.' } });
      try {
        const body = req.method === 'POST' ? await readBody(req) : undefined;
        if (url.pathname === '/api/download-window/changes.csv') {
          await downloadWindow.load();
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="sketchfab-changes.csv"' });
          return res.end(scrub(changesCsv(downloadWindow.changes())));
        }
        if (url.pathname === '/api/manifest.csv' || url.pathname === '/api/transfer/records.csv') {
          const text = url.pathname === '/api/manifest.csv' ? (await route(body, url)).csv : await recordsCsv();
          const name = url.pathname === '/api/manifest.csv' ? 'modelmover-manifest.csv' : 'modelmover-transfers.csv';
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
          return res.end(scrub(text));
        }
        return json(res, 200, await route(body, url));
      } catch (error) {
        return json(res, errorStatus(error), errorBody(error));
      }
    }

    if (url.pathname.startsWith('/vendor/three/')) return serveVendor(req, res, url.pathname, threeDir).catch((error) => res.destroy(error));

    // Static files; the app's own pages are index.html.
    const file = url.pathname === '/' || PAGES.test(url.pathname) ? 'index.html' : url.pathname.slice(1);
    if (file.includes('..') || !TYPES[extname(file)]) return json(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    try {
      const content = await readFile(join(WEB_DIR, file));
      res.writeHead(200, {
        'content-type': TYPES[extname(file)],
        'cache-control': 'no-store',
        'content-security-policy': CSP,
        'referrer-policy': 'no-referrer',
      });
      res.end(content);
    } catch {
      json(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    }
  }

  // The CSV route is answered by recordsCsv(); it is listed so unknown-route checks find it.
  routes['GET /api/transfer/records.csv'] = async () => null;

  // ---- a model's details and files, for the phone remote (read only) ------------------------------
  // What the Move tab shows of a model (its card, its 3D sources, its copy's status), with the source's
  // own metadata. Files are picked as web/view3d.js and web/app.js pick them; nothing here starts a
  // download from a platform: the Sketchfab original is offered once it is on this computer.

  /** The source model with this catalog id, or null. */
  async function remoteSourceModel(id) {
    requirePair();
    if (pairKind() === 'migrator') {
      requireSession();
      return (await models(false)).find((m) => m.uid === id) ?? null;
    }
    return (await sourceList()).find((m) => String(m.sourceId) === id) ?? null;
  }

  const viewFormat = (name) => MODEL_TYPES[extname(String(name ?? '')).toLowerCase()] ? extname(name).slice(1).toLowerCase() : null;
  const lepolyVersion = async (client, assetId) => {
    try {
      const n = (await client.asset(assetId))?.currentVersion?.number;
      return Number.isInteger(n) ? n : null;
    } catch {
      return null;
    }
  };
  const onLepoly = (n) => (n ? `On lepoly v${n}` : 'On lepoly');
  const runItemOf = (id) => (activeSnapshot()?.items ?? []).find((i) => String(i.uid ?? i.sourceId) === id) ?? null;

  /** The copy's status at the destination: the current run's item if it has one, else the records. */
  function copyStatus(item, record) {
    const at = (s) => (s === 'done' || s === 'skipped' ? 'copied' : s);
    if (item) {
      return {
        status: at(item.stage),
        url: httpUrl(item.viewerUrl ?? record?.url) ?? null,
        copiedAt: record?.at ?? null,
        quality: item.quality ?? record?.quality ?? null,
        markedByHand: Boolean(record?.markedByHand),
        error: item.stage === 'failed' && item.error ? { code: item.error.code ?? 'ERROR', message: item.error.explained?.title ?? item.error.message ?? '' } : null,
      };
    }
    if (record) return { status: record.state === 'processing' ? 'processing' : 'copied', url: httpUrl(record.url) ?? null, copiedAt: record.at ?? null, quality: record.quality ?? null, markedByHand: Boolean(record.markedByHand), error: null };
    return { status: 'not-copied', url: null, copiedAt: null, quality: null, markedByHand: false, error: null };
  }

  /**
   * Everything the phone shows of one model, or null. Internal shape (remote.js projects it):
   * viewable files carry no path; modelFile() resolves them.
   */
  async function remoteModel(id) {
    const m = await remoteSourceModel(id);
    if (!m) return null;
    const side = (k) => ({ provider: sides[k].id, name: PROVIDERS[sides[k].id].name });
    const item = runItemOf(id);
    if (pairKind() === 'migrator') {
      await migrator.loadManifest();
      const ids = await session.lepoly.libraries().then((list) => new Set(list.map((l) => l.id)), () => null);
      const entry = migrator.recordIn(m.uid, ids?.size ? ids : null);
      const why = m.available ? null : cannotSwitch({ forSale: m.forSale, isPrivate: m.isPrivate, published: Boolean(m.publishedAt) });
      const viewable = [];
      const original = await localOriginal(migrator, m.uid);
      // scene: the computer's viewer draws this one with the model's Sketchfab settings (view3d.js moveSources).
      if (original || m.available || entry) viewable.push({ id: 'original', label: 'Sketchfab original', detail: original ? 'On this computer' : 'Not on this computer yet: open it once in the app on the computer', format: 'glb', sizeBytes: original?.size ?? m.archives?.glb?.size ?? null, onComputer: Boolean(original), version: null, scene: true });
      if (entry?.heldBack?.file && viewFormat(entry.heldBack.file) && (await confined(migrator.outDir, entry.heldBack.file))) {
        const f = await confined(migrator.outDir, entry.heldBack.file);
        viewable.push({ id: 'held-back', label: 'Full quality', detail: 'Kept on this computer', format: viewFormat(f.path), sizeBytes: f.size, onComputer: true, version: null });
      }
      if (entry?.quality === 'optimized' && entry.localFile && viewFormat(entry.localFile)) {
        const f = await confined(migrator.outDir, entry.localFile);
        if (f) viewable.push({ id: 'optimized', label: 'Optimized', detail: 'The copy sent to lepoly', format: viewFormat(f.path), sizeBytes: f.size, onComputer: true, version: null });
      }
      const assetId = (item && (item.stage === 'done' || item.stage === 'skipped') && item.assetId) || entry?.assetId;
      if (assetId) {
        const n = await lepolyVersion(session.lepoly, assetId);
        viewable.push({ id: 'lepoly', label: onLepoly(n), detail: entry?.quality === 'optimized' && !entry?.upgradedAt ? 'Optimized, the current version' : 'The current version', format: 'glb', sizeBytes: null, onComputer: false, version: n });
      }
      return {
        kind: 'migrator',
        name: m.name,
        source: side('source'),
        destination: side('destination'),
        description: m.description ?? '',
        author: null,
        url: httpUrl(m.viewerUrl),
        createdAt: m.createdAt ?? null,
        publishedAt: m.publishedAt ?? null,
        visibility: m.isPrivate ? 'private' : m.publishedAt ? 'public' : 'draft',
        faceCount: m.faceCount ?? null,
        vertexCount: m.vertexCount ?? null,
        license: m.license ? { label: m.license, url: null } : null,
        tags: m.tags ?? [],
        categories: m.categories ?? [],
        collections: [],
        available: m.available,
        sizeBytes: m.archives?.glb?.size ?? null,
        format: 'glb',
        files: Object.entries(m.archives ?? {}).map(([format, a]) => ({ format, sizeBytes: a?.size ?? null, name: null })),
        thumbnails: [m.thumbnail && 'small', m.thumbnailLarge && 'large'].filter(Boolean),
        switchable: !m.available && !why,
        noSwitch: why ?? null,
        copy: copyStatus(item, entry ? { url: entry.viewerUrl, at: entry.migratedAt ?? null, quality: entry.quality ?? 'full', markedByHand: entry.markedByHand, state: 'done' } : null),
        viewable,
      };
    }
    const t = bindTransfer();
    await t.loadManifest();
    const entry = t.entry(m);
    const s = sides.source;
    const d = sides.destination;
    const local = FOLDER_SOURCES.has(s.id) ? s.provider.index.get(m.sourceId) : null;
    const files = [];
    if (local) {
      for (const f of local.files.slice(0, 200)) {
        const found = await confined(s.provider.root, f.path);
        files.push({ format: extname(f.name).slice(1).toLowerCase() || null, sizeBytes: found?.size ?? null, name: f.name });
      }
    } else for (const [format, info] of Object.entries(m.formats ?? {})) files.push({ format, sizeBytes: info?.sizeBytes ?? null, name: null });
    const viewable = [];
    const main = local?.files.find((f) => f.name === local.main);
    if (main && viewFormat(main.name)) {
      const f = await confined(s.provider.root, main.path);
      if (f) viewable.push({ id: 'original', label: 'Original', detail: 'In the source folder', format: viewFormat(main.name), sizeBytes: f.size, onComputer: true, version: null });
    }
    if (s.id === 'lepoly') {
      const n = await lepolyVersion(s.provider.client, m.sourceId);
      viewable.push({ id: 'original', label: onLepoly(n), detail: 'The original, its current version', format: 'glb', sizeBytes: null, onComputer: false, version: n });
    }
    const landed = item && (item.stage === 'done' || item.stage === 'skipped') ? item.destId ?? item.assetId : entry && ['done', 'processing'].includes(entry.state) ? entry.destId : null;
    if (landed && d.id === 'local') {
      const f = await transferCopyFile(m.sourceId);
      if (f && viewFormat(f.path)) viewable.push({ id: 'copy', label: 'The copy', detail: 'In the destination folder', format: viewFormat(f.path), sizeBytes: f.size, onComputer: true, version: null });
    }
    if (landed && d.id === 'lepoly') {
      const n = await lepolyVersion(d.provider.client, landed);
      viewable.push({ id: 'copy', label: onLepoly(n), detail: 'The copy, its current version', format: 'glb', sizeBytes: null, onComputer: false, version: n });
    }
    const why = s.id === 'sketchfab' && m.extra?.available === false ? cannotSwitch({ forSale: m.extra?.forSale, isPrivate: m.visibility === 'private', published: m.visibility !== 'draft' }) : null;
    return {
      kind: 'transfer',
      name: m.name,
      source: side('source'),
      destination: side('destination'),
      description: m.description ?? '',
      author: m.attribution ?? null,
      url: httpUrl(m.url),
      createdAt: m.createdAt ?? null,
      publishedAt: null,
      visibility: m.visibility ?? null,
      faceCount: m.extra?.faceCount ?? null,
      vertexCount: m.extra?.vertexCount ?? null,
      license: m.license?.label ? { label: m.license.label, url: httpUrl(m.license.url) } : null,
      tags: m.tags ?? [],
      categories: m.categories ?? [],
      collections: m.collections ?? [],
      available: m.extra?.available !== false,
      sizeBytes: m.sizeBytes ?? null,
      format: Object.keys(m.formats ?? {})[0] ?? null,
      files,
      thumbnails: m.thumbnail && (httpUrl(m.thumbnail) || local?.thumbnail) ? ['small'] : [],
      switchable: s.id === 'sketchfab' && m.extra?.available === false && !why,
      noSwitch: why ?? null,
      copy: copyStatus(item, entry ? { url: entry.url, at: entry.transferredAt ?? null, quality: null, markedByHand: entry.markedByHand, state: entry.state === 'processing' ? 'processing' : entry.state === 'done' ? 'done' : null } : null),
      viewable,
    };
  }

  /**
   * The Sketchfab settings of one viewable file, as the computer's viewer reads them: { options } or
   * { options: null, reason, none } (sketchfabScenes). Throws NOT_FOUND for a file that has none.
   */
  async function remoteModelScene(id, fileId) {
    const detail = await remoteModel(id);
    if (!detail) throw new ApiError('app', 404, 'NOT_FOUND', 'No model of the source has that id.');
    if (!detail.viewable.some((v) => v.id === fileId && v.scene)) throw new ApiError('app', 404, 'NOT_FOUND', 'This file has no Sketchfab settings.');
    return sketchfabScene(String(id).toLowerCase());
  }

  /** The copy of a model in a local destination folder: { path, size }, or null. */
  async function transferCopyFile(id) {
    const d = sides.destination;
    if (d?.id !== 'local' || pairKind() !== 'transfer') return null;
    const t = bindTransfer();
    await t.loadManifest();
    const entry = t.entry({ sourceId: id });
    if (!entry?.destId || /[\\/]|\.\./.test(entry.destId)) return null;
    const folder = join(d.provider.path, entry.destId);
    const sidecar = JSON.parse(await readFile(join(folder, 'model.json'), 'utf8').catch(() => '{}'));
    return sidecar.main ? confined(folder, sidecar.main) : null;
  }

  /**
   * One viewable file of a model, as the 3D viewer would show it: { kind: 'local', path, size, type }
   * (inside the export, source or destination folder) or { kind: 'lepoly', url, sizeBytes, type, tag }
   * (a lepoly version's GLB, or its original when that is a plain GLB / glTF). Throws ApiError.
   */
  async function remoteModelFile(id, fileId) {
    const detail = await remoteModel(id);
    if (!detail) throw new ApiError('app', 404, 'NOT_FOUND', 'No model of the source has that id.');
    const wanted = detail.viewable.find((v) => v.id === fileId);
    if (!wanted) throw new ApiError('app', 404, 'NOT_FOUND', 'This model has no such viewable file.');
    const local = (f) => (f ? { kind: 'local', path: f.path, size: f.size, type: MODEL_TYPES[extname(f.path).toLowerCase()] } : null);
    const lepoly = async (client, assetId) => {
      const { link, kind, versionId } = await lepolyLink(client, assetId, 'current');
      const name = String(link?.fileName ?? link?.url ?? '').replace(/[?#].*$/, '');
      if (!link?.url) throw new ApiError('lepoly', 502, 'NO_DOWNLOAD', 'lepoly gave no download link for this version.');
      // lepoly keeps an uploaded GLB as "name.glb.zip": it is unpacked on the way to the phone, as the
      // computer's own viewer does (viewer.js), so its unpacked size isn't known ahead.
      const packed = kind === 'original' && /\.(glb|gltf)\.zip$/i.test(name);
      const shown = packed ? name.replace(/\.zip$/i, '') : name;
      if (kind === 'original' && !viewFormat(shown)) throw new ApiError('lepoly', 409, 'EXPORT_NOT_READY', 'lepoly hasn’t made a GLB of this version yet. On the computer, open the model in the lepoly tab and use Get GLB on this version.');
      return { kind: 'lepoly', url: link.url, packed, sizeBytes: packed ? null : Number(link.sizeBytes) || null, type: MODEL_TYPES[`.${viewFormat(shown) ?? 'glb'}`], tag: `lepoly-${versionId}-${kind}` };
    };
    let found = null;
    if (detail.kind === 'migrator') {
      const entry = migrator.manifest.items[id] ?? migrator.recordIn(id);
      if (fileId === 'original') {
        found = local(await localOriginal(migrator, id));
        if (!found) throw new ApiError('app', 409, 'NOT_ON_COMPUTER', 'The Sketchfab original isn’t on the computer yet. Open it once in 3D in the app on the computer, or copy the model; then it opens here.');
      } else if (fileId === 'held-back') found = local(await confined(migrator.outDir, entry?.heldBack?.file));
      else if (fileId === 'optimized') found = local(await confined(migrator.outDir, entry?.localFile));
      else if (fileId === 'lepoly') {
        const item = runItemOf(id);
        found = await lepoly(session.lepoly, (item && item.assetId) || entry?.assetId);
      }
    } else {
      const s = sides.source;
      if (fileId === 'original' && FOLDER_SOURCES.has(s.id)) {
        const entry = s.provider.index.get(id);
        const main = entry?.files.find((f) => f.name === entry.main);
        found = local(main ? await confined(s.provider.root, main.path) : null);
      } else if (fileId === 'original' && s.id === 'lepoly') found = await lepoly(s.provider.client, id);
      else if (fileId === 'copy' && sides.destination.id === 'local') found = local(await transferCopyFile(id));
      else if (fileId === 'copy' && sides.destination.id === 'lepoly') {
        const item = runItemOf(id);
        const t = bindTransfer();
        found = await lepoly(sides.destination.provider.client, (item && (item.destId ?? item.assetId)) || t.entry({ sourceId: id })?.destId);
      }
    }
    if (!found) throw new ApiError('app', 404, 'FILE_MISSING', 'The model’s file isn’t there any more.');
    if (!found.type) throw new ApiError('app', 415, 'NOT_VIEWABLE', 'The viewer opens GLB and glTF only.');
    return found;
  }

  /** A model's thumbnail: { kind: 'local', path, size, type } or { kind: 'url', url }. Throws when it has none. */
  async function remoteModelThumbnail(id, size = 'small') {
    const m = await remoteSourceModel(id);
    const none = new ApiError('app', 404, 'NOT_FOUND', 'This model has no thumbnail.');
    if (!m) throw new ApiError('app', 404, 'NOT_FOUND', 'No model of the source has that id.');
    if (pairKind() === 'migrator') {
      const url = httpUrl(size === 'large' ? m.thumbnailLarge ?? m.thumbnail : m.thumbnail);
      if (!url) throw none;
      return { kind: 'url', url };
    }
    if (httpUrl(m.thumbnail)) return { kind: 'url', url: m.thumbnail };
    const entry = FOLDER_SOURCES.has(sides.source.id) ? sides.source.provider.index.get(String(m.sourceId)) : null;
    const type = IMAGE_TYPES[extname(entry?.thumbnail ?? '').toLowerCase()];
    const file = type ? await confined(sides.source.provider.root, entry.thumbnail) : null;
    if (!file) throw none;
    return { kind: 'local', path: file.path, size: file.size, type };
  }

  // ---- the phone remote (./remote.js): what it may reach of the app, and nothing else ---------------
  // A fixed set of functions, never the routes table: status by platform name, the source's models,
  // start / pause / resume / stop, progress. No account, key, setting or folder is reachable from here.
  const remoteBridge = {
    scrub,
    subscribe: (fn) => (taps.add(fn), () => taps.delete(fn)),
    status() {
      const kind = pairKind();
      const platform = (side) => ({ provider: sides[side].id, name: PROVIDERS[sides[side].id].name });
      return {
        pair: kind
          ? {
              kind,
              source: platform('source'),
              destination: platform('destination'),
              libraryId: sides.destination.id === 'lepoly' ? sides.destination.options?.libraryId ?? sides.destination.provider.libraryId ?? null : null,
              libraries: sides.destination.id === 'lepoly' ? (sides.destination.libraries ?? []).map((l) => ({ id: l.id, name: l.name })) : [],
              formats: kind === 'migrator' ? Object.keys(FORMATS) : sides.source.provider.capabilities.formats?.out ?? [],
              accounts: { source: sides.source.accountId ?? null, destination: sides.destination.accountId ?? null },
              summary: routeSummary(PROVIDERS[sides.source.id].name, sides.source.id),
            }
          : null,
        busy: busy(),
        run: activeSnapshot()?.run ?? null,
      };
    },
    async catalog({ refresh = false } = {}) {
      requirePair();
      if (pairKind() === 'migrator') {
        requireSession();
        const list = await models(refresh);
        await migrator.loadManifest();
        return list.map((m) => ({ id: m.uid, name: m.name, sizeBytes: m.archives?.glb?.size ?? null, format: 'glb', thumbnail: m.thumbnail, available: m.available, switchable: m.switchable === true, copied: Boolean(migrator.manifest.items[m.uid]) }));
      }
      return (await clientModels(await sourceList(refresh))).map((m) => ({ id: m.id, name: m.name, sizeBytes: m.sizeBytes, format: m.format, thumbnail: m.thumbnail, available: m.available, switchable: m.switchable === true, copied: Boolean(m.transferred) }));
    },
    snapshot: () => activeSnapshot(),
    // The options were checked against the protocol's schema; the app's own checks run as for the page.
    async start({ ids, options = {} }) {
      requirePair();
      // The Beta option comes as the page sends it: true only once the phone showed its confirmation.
      const { temporarilyDownloadable = false, ...chosen } = options;
      if (sides.destination.id === 'lepoly' && !chosen.libraryId) chosen.libraryId = sides.destination.options?.libraryId ?? sides.destination.provider.libraryId ?? undefined;
      if (pairKind() === 'migrator') {
        if (!chosen.libraryId) throw new ApiError('app', 400, 'NO_LIBRARY', 'Choose the lepoly library on the computer first, or send options.libraryId.');
        return routes['POST /api/migration']({ ...chosen, uids: ids, temporarilyDownloadable: temporarilyDownloadable === true });
      }
      // Ids arrive as text; a source may number its models.
      const wanted = new Set(ids.map(String));
      const chosenIds = (await sourceList()).filter((m) => wanted.has(String(m.sourceId))).map((m) => m.sourceId);
      return startTransfer({ ids: chosenIds, options: { ...chosen, temporarilyDownloadable: temporarilyDownloadable === true } });
    },
    control: (action) => routes[`POST /api/transfer/${action === 'stop' ? 'stop' : action === 'resume' ? 'resume' : 'pause'}`](),
    model: (id) => remoteModel(id),
    modelFile: (id, fileId) => remoteModelFile(id, fileId),
    modelThumbnail: (id, size) => remoteModelThumbnail(id, size),
    modelScene: (id, fileId) => remoteModelScene(id, fileId),
    verify: () => verify(),
    // The run's other controls, as the page has them.
    retry: (ids) => retry(ids ? { ids } : {}),
    reset: async () => (await routes['POST /api/transfer/reset'](), activeSnapshot()),
    dryRun: ({ ids, options }) => dryRun({ ids, options }),
    // "Checking what's already there", and "Same model" / "Not the same".
    check: () => publicCheck(true),
    startCheck: async (opts) => (await startCheck(opts), publicCheck(true)),
    cancelCheck: () => (check.controller?.abort(), publicCheck(true)),
    verdict: (body) => setVerdict(body),
    // Limits: each side's, and lepoly's plan when lepoly is connected (read as the page reads it).
    async plan({ libraryId, refresh = false } = {}) {
      const lepolyPlan = lepolyClient() ? await plan(libraryId, refresh).catch(() => null) : null;
      return { limits: pairKind() ? await limits() : { source: null, destination: null }, plan: lepolyPlan };
    },
    help: () => helpIndex(),
    helpArticle: (slug) => helpArticle(slug),
    // The Beta option: what an earlier copy left downloadable, switching it back, and the words.
    async downloadWindow() {
      await windowRead;
      const state = await refreshWindow();
      let models = [];
      if (sides.source?.id === 'sketchfab' && pairKind()) models = await remoteCatalogModels().catch(() => []);
      return { state, models };
    },
    restoreDownloads: async () => ({ ...(await restoreDownloads()), state: publicWindow() }),
    async switchPlan(ids) {
      const wanted = new Set(ids.map(String));
      const list = (await remoteCatalogModels()).filter((m) => wanted.has(m.id) && !m.available && m.switchable && !m.migrated);
      return { ...switchPlan(list.map((m) => ({ name: m.name, license: m.license ?? null })), await readCredits(sketchfabClient())), disclosure: DISCLOSURE, models: list.length };
    },
    // Accounts (the phone's accounts scope): the Accounts panel's list and actions. Keys go in only.
    accounts: () => routes['GET /api/accounts'](),
    accountAction: (action, body) => routes[`POST /api/accounts/${action}`]({ ...body, [FROM_PHONE]: true }),
    disconnect: (side) => disconnectSide({ side }),
  };

  /** The catalog as the page reads it, for the Beta option's counts and words. */
  async function remoteCatalogModels() {
    if (pairKind() === 'migrator') return (await routes['GET /api/models'](undefined, new URL('http://x/'))).map((m) => ({ id: m.uid, name: m.name, available: m.available, switchable: m.switchable, noSwitch: m.noSwitch ?? null, migrated: Boolean(m.migrated), license: m.license ?? null }));
    return (await clientModels(await sourceList())).map((m) => ({ id: String(m.id), name: m.name, available: m.available, switchable: m.switchable, noSwitch: m.noSwitch ?? null, migrated: Boolean(m.transferred), license: m.license ?? null }));
  }
  const remote = remoteOptions?.dir ? createRemote({ ...remoteOptions, bridge: remoteBridge }) : null;
  Object.assign(routes, remote ? remoteRoutes(remote) : unavailableRoutes());
  remote?.on('change', (state) => broadcast('remote', state));

  return {
    connect,
    connectSide,
    loadSaved,
    /** Whether models are moving now (a run started and not yet done, paused or blocked). */
    busy() {
      const status = activeSnapshot()?.run?.status;
      return status === 'running' || status === 'pausing' || status === 'organizing';
    },
    /** The phone remote (./remote.js), or null when the app was made without a remote folder. */
    remote,
    /** At start-up: what an earlier run left downloadable, switched back when a Sketchfab account is at hand. */
    async recoverDownloads() {
      await windowRead;
      if (!windowState.pending.length) return { restored: [], failed: [], checked: 0 };
      return restoreDownloads({ auto: true });
    },
    async listen(port = 4949, host = '127.0.0.1') {
      // What an earlier run left downloadable is known before the first request, so no page misses it.
      await windowRead;
      // Port 0: one the system picks (the desktop app). Otherwise the first free one from `port` on.
      const tries = port === 0 ? 1 : 20;
      for (let candidate = port; candidate < port + tries; candidate++) {
        let actual = candidate;
        // A request that fails outside its route's own error handling must not take the app down.
        const server = createServer((req, res) =>
          handle(req, res, actual).catch((error) => (res.headersSent ? res.destroy(error) : json(res, 500, { error: { code: 'ERROR', message: error.message } }))),
        );
        const ok = await new Promise((resolve) => {
          server.once('error', () => resolve(false));
          server.listen(candidate, host, () => resolve(true));
        });
        if (!ok) continue;
        actual = server.address().port;
        // `link` carries the session secret: print it once for the person, and nowhere else.
        // The phone remote comes back on if it was on (it says why not in its section if it can't).
        await remote?.resume();
        return { server, port: actual, url: `http://localhost:${actual}`, link: `http://localhost:${actual}/?token=${encodeURIComponent(secret)}` };
      }
      throw new Error(port === 0 ? 'No free port.' : `No free port between ${port} and ${port + 19}.`);
    },
    async connectFromEnv() {
      // One account per platform, "from environment"; it is never saved, renamed or forgotten here.
      const envAccount = (id, credentials) => accounts.set(`env-${id}`, { id: `env-${id}`, provider: id, label: null, origin: 'env', credentials, who: null, verified: false, usedAt: null });
      // Keys from the environment (a .env file, a password manager's `run`) are held for the
      // onboarding, which then doesn't ask for them again. A provider is held only when all its keys are set.
      for (const [id, fields] of Object.entries(ENV_CREDENTIALS)) {
        const values = Object.fromEntries(Object.entries(fields).map(([field, names]) => [field, names.map((n) => env[n]).find((v) => v?.trim())?.trim()]));
        if (Object.values(values).every(Boolean)) envAccount(id, values);
      }
      // Dropbox takes a refresh token with its app key, or an access token alone.
      const dropbox = Object.fromEntries(Object.entries({ refreshToken: env.DROPBOX_REFRESH_TOKEN, appKey: env.DROPBOX_APP_KEY, appSecret: env.DROPBOX_APP_SECRET, accessToken: env.DROPBOX_ACCESS_TOKEN }).filter(([, v]) => v?.trim()).map(([k, v]) => [k, v.trim()]));
      if ((dropbox.refreshToken && dropbox.appKey) || dropbox.accessToken) envAccount('dropbox', dropbox);
      const sketchfabToken = env.SKETCHFAB_API_TOKEN || env.SKETCHFAB_TOKEN;
      const lepolyKey = env.LEPOLY_API_KEY;
      if (!sketchfabToken || !lepolyKey) return null;
      return connect({ sketchfabToken, lepolyKey });
    },
  };
}
