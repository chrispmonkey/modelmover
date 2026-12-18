import { createServer } from 'node:http';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sketchfab } from './sketchfab.js';
import { Lepoly } from './lepoly.js';
import { Migrator, FORMATS } from './migrator.js';
import { ApiError } from './http.js';
import { explainLimit, preflight, PRICING_URL } from './plans.js';
import { optimizerAvailable } from './optimize.js';
import { createViewerRoutes, findThree, serveVendor } from './viewer.js';

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const WRITE_SCOPES = ['asset.create'];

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

// Every route of the Lepoly API (v1), so the app can do anything the API can. The browser reaches them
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

/**
 * The local app: serves the interface and a small JSON API on 127.0.0.1.
 * Keys live in this process's memory only; they are sent to Sketchfab and Lepoly and nowhere else.
 */
// `bases` points the clients at other API roots and `threeDir` at another copy of three; only the tests use them.
export function createApp({ outDir, concurrency, env = process.env, bases = {}, threeDir = findThree() } = {}) {
  const session = { sketchfab: null, lepoly: null, me: null, key: null, models: null, collectionsCount: null, plan: null };
  let migrator = null;
  const listeners = new Set();

  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of listeners) res.write(payload);
  };

  function bindMigrator() {
    migrator = new Migrator({ sketchfab: session.sketchfab, lepoly: session.lepoly, outDir, concurrency });
    migrator.on('items', (items) => broadcast('items', items));
    migrator.on('run', (run) => {
      if (run.status === 'blocked') session.plan = null; // the plan may have changed under us: look again next time
      broadcast('run', run);
    });
  }

  async function plan(libraryId, refresh) {
    if (session.plan && !refresh) return session.plan;
    const target = libraryId ?? (await session.lepoly.libraries())[0]?.id;
    if (!target) return null; // no library yet: nothing to announce into
    session.plan = await session.lepoly.plan(target);
    return session.plan;
  }

  async function connect({ sketchfabToken, lepolyKey }) {
    const errors = {};
    const sketchfab = sketchfabToken ? new Sketchfab(sketchfabToken, bases.sketchfab ? { base: bases.sketchfab } : undefined) : null;
    const lepoly = lepolyKey ? new Lepoly(lepolyKey, bases.lepoly ? { base: bases.lepoly } : undefined) : null;
    const [me, key] = await Promise.all([
      sketchfab ? sketchfab.me().catch((error) => ((errors.sketchfab = message(error, 'sketchfab')), null)) : ((errors.sketchfab = 'Paste your Sketchfab API token.'), null),
      lepoly ? lepoly.keyInfo().catch((error) => ((errors.lepoly = message(error, 'lepoly')), null)) : ((errors.lepoly = 'Paste your Lepoly API key.'), null),
    ]);
    if (key && !WRITE_SCOPES.every((scope) => key.scopes?.includes(scope))) {
      errors.lepoly = 'This Lepoly key can only read. Create a key with the edit or manage preset.';
    }
    if (Object.keys(errors).length) return { ok: false, errors };
    Object.assign(session, { sketchfab, lepoly, me, key, models: null, collectionsCount: null, plan: null });
    bindMigrator();
    await migrator.loadManifest();
    return { ok: true, session: publicSession() };
  }

  function message(error, service) {
    if (error.status === 401) return service === 'sketchfab' ? 'Sketchfab did not accept this token.' : 'Lepoly did not accept this key: it may be mistyped, expired or revoked.';
    return error.message;
  }

  function publicSession() {
    return {
      connected: Boolean(session.sketchfab && session.lepoly),
      sketchfab: session.me,
      lepoly: session.key ? { name: session.key.name, space: session.key.space, preset: session.key.preset, scopes: session.key.scopes, expiresAt: session.key.expiresAt } : null,
      outDir: migrator?.outDir ?? null,
      formats: FORMATS,
      optimizer: optimizerAvailable(),
      viewer: Boolean(threeDir),
      pricingUrl: PRICING_URL,
    };
  }

  async function models(refresh) {
    if (!session.models || refresh) session.models = await session.sketchfab.listModels();
    return session.models;
  }

  // ---- HTTP -------------------------------------------------------------------------------------

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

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
    const origin = req.headers.origin;
    if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))) return false;
    if (req.method === 'GET') return true;
    // JSON, or a file with our own header: both force a CORS preflight that we never answer.
    if (String(req.headers['content-type']).startsWith('application/json')) return true;
    return req.headers['x-sketchfab-to-lepoly'] === '1';
  }

  /** Streams a file from the browser to Lepoly: a new asset in a library, or a new version of an asset. */
  async function uploadFile(req, url) {
    requireSession();
    const fileName = String(url.searchParams.get('fileName') ?? '').replace(/[\\/]/g, '').slice(0, 200);
    const libraryId = url.searchParams.get('libraryId');
    const assetId = url.searchParams.get('assetId');
    if (!fileName || (!libraryId === !assetId)) throw new ApiError('app', 400, 'BAD_UPLOAD', 'Give a file name, and a library or an asset.');
    const dir = await mkdtemp(join(tmpdir(), 'sf2lp-upload-'));
    const filePath = join(dir, fileName);
    try {
      await pipeline(req, createWriteStream(filePath));
      const { size } = await stat(filePath);
      const lepoly = session.lepoly;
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

  const routes = {
    'GET /api/session': async () => publicSession(),
    'POST /api/connect': async (body) => connect(body),
    'POST /api/disconnect': async () => {
      if (migrator && ['running', 'pausing', 'organizing'].includes(migrator.status)) throw new ApiError('app', 409, 'BUSY', 'Pause the move before disconnecting.');
      Object.assign(session, { sketchfab: null, lepoly: null, me: null, key: null, models: null });
      migrator = null;
      return publicSession();
    },
    'GET /api/models': async (_body, url) => {
      requireSession();
      const list = await models(url.searchParams.has('refresh'));
      await migrator.loadManifest();
      return list.map((model) => ({ ...model, migrated: migrator.manifest.items[model.uid] ?? null }));
    },
    'GET /api/collections': async () => {
      requireSession();
      if (session.collectionsCount === null) {
        const collections = await session.sketchfab.collectionsWithModels();
        session.collectionsCount = collections.length;
      }
      return { count: session.collectionsCount };
    },
    'GET /api/libraries': async () => {
      requireSession();
      return session.lepoly.libraries();
    },
    'POST /api/libraries': async (body) => {
      requireSession();
      const name = String(body.name ?? '').trim();
      if (!name) throw new ApiError('app', 400, 'NAME_REQUIRED', 'Give the library a name.');
      return session.lepoly.createLibrary(name.slice(0, 100), 'Models moved from Sketchfab.');
    },
    'GET /api/plan': async (_body, url) => {
      requireSession();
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
      });
    },
    'POST /api/migration/upgrade': async (body) => {
      requireSession();
      return migrator.startUpgrade(body.uids, { plan: session.plan });
    },
    'POST /api/migration/remove': async (body) => {
      requireSession();
      if (body.confirm !== true) throw new ApiError('app', 400, 'CONFIRM', 'Removing deletes the assets from Lepoly; confirm it.');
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
      return { csv: rows.map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n') };
    },
  };

  const viewer = createViewerRoutes({ get: () => ({ session, migrator }) });

  function requireSession() {
    if (!session.sketchfab || !session.lepoly) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect Sketchfab and Lepoly first.');
  }

  async function handle(req, res, port) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!trusted(req, port)) return json(res, 403, { error: { code: 'FORBIDDEN', message: 'Open this app from http://localhost:' + port } });

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify(migrator ? migrator.snapshot() : null)}\n\n`);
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
        requireSession();
        const path = url.pathname.slice('/api/lepoly'.length);
        if (!allowedLepolyRoute(req.method, path)) return json(res, 404, { error: { code: 'NOT_FOUND', message: `Lepoly has no ${req.method} ${path}.` } });
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : undefined;
        const query = Object.fromEntries(url.searchParams);
        const answer = await session.lepoly.call(req.method, path, { query, body: body && Object.keys(body).length ? body : undefined });
        if (req.method === 'DELETE' || req.method === 'PATCH' || req.method === 'POST') session.plan = null;
        // A model deleted here is no longer "in Lepoly" for the Move tab, which can then move it again.
        const deleted = req.method === 'DELETE' && path.match(/^\/assets\/([^/]+)$/);
        if (deleted) await migrator.forgetAsset(decodeURIComponent(deleted[1]));
        res.writeHead(answer.status === 204 ? 200 : answer.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          ...(answer.headers.get('location') ? { 'x-lepoly-location': answer.headers.get('location') } : {}),
          ...(answer.headers.get('retry-after') ? { 'x-lepoly-retry-after': answer.headers.get('retry-after') } : {}),
        });
        return res.end(JSON.stringify(answer.data ?? null));
      } catch (error) {
        const status = error instanceof ApiError ? (error.status >= 400 && error.status < 600 ? error.status : 502) : 500;
        return json(res, status, { error: error instanceof ApiError ? { ...error.toJSON(), explained: explainLimit(error) } : { code: 'ERROR', message: error.message } });
      }
    }

    if (url.pathname === '/api/files' && req.method === 'POST') {
      try {
        return json(res, 202, await uploadFile(req, url));
      } catch (error) {
        const status = error instanceof ApiError ? (error.status >= 400 && error.status < 600 ? error.status : 502) : 500;
        return json(res, status, { error: error instanceof ApiError ? { ...error.toJSON(), explained: explainLimit(error) } : { code: 'ERROR', message: error.message } });
      }
    }

    if (await viewer(req, res, url)) return;

    if (url.pathname.startsWith('/api/')) {
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return json(res, 404, { error: { code: 'NOT_FOUND', message: 'No such route.' } });
      try {
        const body = req.method === 'POST' ? await readBody(req) : undefined;
        if (url.pathname === '/api/manifest.csv') {
          const { csv } = await route(body, url);
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="sketchfab-to-lepoly-manifest.csv"' });
          return res.end(csv);
        }
        return json(res, 200, await route(body, url));
      } catch (error) {
        const status = error instanceof ApiError ? (error.status >= 400 && error.status < 600 ? error.status : 502) : 500;
        return json(res, status, { error: error instanceof ApiError ? { ...error.toJSON(), explained: explainLimit(error) } : { code: 'ERROR', message: error.message } });
      }
    }

    if (url.pathname.startsWith('/vendor/three/')) return serveVendor(req, res, url.pathname, threeDir).catch((error) => res.destroy(error));

    // Static files.
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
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

  return {
    connect,
    async listen(port = 4949, host = '127.0.0.1') {
      for (let candidate = port; candidate < port + 20; candidate++) {
        const server = createServer((req, res) => handle(req, res, candidate));
        const ok = await new Promise((resolve) => {
          server.once('error', () => resolve(false));
          server.listen(candidate, host, () => resolve(true));
        });
        if (ok) return { server, port: candidate, url: `http://localhost:${candidate}` };
      }
      throw new Error(`No free port between ${port} and ${port + 19}.`);
    },
    async connectFromEnv() {
      const sketchfabToken = env.SKETCHFAB_API_TOKEN || env.SKETCHFAB_TOKEN;
      const lepolyKey = env.LEPOLY_API_KEY;
      if (!sketchfabToken || !lepolyKey) return null;
      return connect({ sketchfabToken, lepolyKey });
    },
  };
}
