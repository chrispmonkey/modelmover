import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sketchfab } from './sketchfab.js';
import { Lepoly } from './lepoly.js';
import { Migrator, FORMATS } from './migrator.js';
import { ApiError } from './http.js';

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const WRITE_SCOPES = ['asset.create'];

/**
 * The local app: serves the interface and a small JSON API on 127.0.0.1.
 * Keys live in this process's memory only; they are sent to Sketchfab and Lepoly and nowhere else.
 */
export function createApp({ outDir, concurrency, env = process.env } = {}) {
  const session = { sketchfab: null, lepoly: null, me: null, key: null, models: null, collectionsCount: null };
  let migrator = null;
  const listeners = new Set();

  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of listeners) res.write(payload);
  };

  function bindMigrator() {
    migrator = new Migrator({ sketchfab: session.sketchfab, lepoly: session.lepoly, outDir, concurrency });
    migrator.on('items', (items) => broadcast('items', items));
    migrator.on('run', (run) => broadcast('run', run));
  }

  async function connect({ sketchfabToken, lepolyKey }) {
    const errors = {};
    const sketchfab = sketchfabToken ? new Sketchfab(sketchfabToken) : null;
    const lepoly = lepolyKey ? new Lepoly(lepolyKey) : null;
    const [me, key] = await Promise.all([
      sketchfab ? sketchfab.me().catch((error) => ((errors.sketchfab = message(error, 'sketchfab')), null)) : ((errors.sketchfab = 'Paste your Sketchfab API token.'), null),
      lepoly ? lepoly.keyInfo().catch((error) => ((errors.lepoly = message(error, 'lepoly')), null)) : ((errors.lepoly = 'Paste your Lepoly API key.'), null),
    ]);
    if (key && !WRITE_SCOPES.every((scope) => key.scopes?.includes(scope))) {
      errors.lepoly = 'This Lepoly key can only read. Create a key with the edit or manage preset.';
    }
    if (Object.keys(errors).length) return { ok: false, errors };
    Object.assign(session, { sketchfab, lepoly, me, key, models: null, collectionsCount: null });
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
      lepoly: session.key ? { name: session.key.name, space: session.key.space, preset: session.key.preset, expiresAt: session.key.expiresAt } : null,
      outDir: migrator?.outDir ?? null,
      formats: FORMATS,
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
    if (req.method !== 'GET' && !String(req.headers['content-type']).startsWith('application/json')) return false; // forces a CORS preflight we never answer
    return true;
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
      });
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
        return json(res, status, { error: error instanceof ApiError ? error.toJSON() : { code: 'ERROR', message: error.message } });
      }
    }

    // Static files.
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (file.includes('..') || !TYPES[extname(file)]) return json(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    try {
      const content = await readFile(join(WEB_DIR, file));
      res.writeHead(200, {
        'content-type': TYPES[extname(file)],
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; img-src 'self' https://media.sketchfab.com data:; style-src 'self'; script-src 'self'; connect-src 'self'",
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
