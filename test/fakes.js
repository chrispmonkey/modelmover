// Fake Sketchfab, lepoly and S3 on one localhost server, for the provider and transfer tests.
// Not a test file itself (the glob is test/*.test.js).
import { createServer } from 'node:http';
import { brotliCompressSync, deflateRawSync } from 'node:zlib';
import { createHash, createHmac } from 'node:crypto';
import { canonicalRequest, signingKey } from '../src/providers/sigv4.js';
import { crc32 } from '../src/zip.js';

// The app's session secret in the tests: every API request sends it as a Bearer token.
export const SESSION = 'test-session-secret-0123456789abcdefghijklmnop';
export const AUTH = { authorization: `Bearer ${SESSION}` };
export const S3_KEYS = { accessKeyId: 'AKIDTESTONLY', secretAccessKey: 'test-secret-not-real' };

const read = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

/** A one-entry zip, deflated, built by hand (the way lepoly packs an original). */
export function deflatedZip(name, content) {
  const data = deflateRawSync(content);
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(content), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc32(content), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const cdOffset = local.length + nameBuf.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBuf.length, 12);
  end.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, end]);
}

/** Parses a multipart/form-data body: { fields: { name: [values] }, files: { name: { filename, content } } }. */
export function parseMultipart(body, contentType) {
  const boundary = /boundary=(.+)$/.exec(contentType)[1];
  const fields = {};
  const files = {};
  const parts = body.toString('latin1').split(`--${boundary}`).slice(1, -1);
  for (const part of parts) {
    const split = part.indexOf('\r\n\r\n');
    const head = part.slice(2, split);
    const value = part.slice(split + 4, -2);
    const name = /name="([^"]+)"/.exec(head)[1];
    const filename = /filename="([^"]+)"/.exec(head)?.[1];
    if (filename) files[name] = { filename, content: Buffer.from(value, 'latin1') };
    else (fields[name] ??= []).push(Buffer.from(value, 'latin1').toString('utf8'));
  }
  return { fields, files };
}

export const sha = (b) => createHash('sha256').update(b).digest('hex');

/**
 * Starts the fakes. Returns { base, close, state, files } where `state` records what each fake saw
 * and `files` holds the bytes the fakes serve.
 */
export async function startFakes() {
  const files = {
    chairGlb: Buffer.from('glTF-chair-' + 'c'.repeat(200)),
    lampGlb: Buffer.from('glTF-lamp-' + 'l'.repeat(300)),
    rockStl: Buffer.from('solid rock ' + 'r'.repeat(120)),
    thumb: Buffer.from('PNGDATA'),
    sfGlb: Buffer.from('glTF-sketchfab-' + 's'.repeat(80)),
  };
  const state = {
    lepoly: { exportPolls: 0, linkRequests: [], created: [], uploads: [], collections: [], added: [] },
    sketchfab: { uploads: [], polls: {}, collections: [], deleted: [] },
    s3: { objects: new Map(), requests: [], multipart: new Map(), badSignatures: 0, refuse: null },
  };
  let base;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const body = await read(req);
    const p = url.pathname;
    const json = (status, data, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };
    const xml = (status, text, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/xml', ...headers });
      res.end(text);
    };
    let m;

    // ---- storage behind signed links --------------------------------------------------------
    if (p === '/store/chair.glb.zip') return res.end(deflatedZip('chair.glb', files.chairGlb));
    if (p === '/store/lamp.glb') {
      const br = brotliCompressSync(files.lampGlb);
      res.writeHead(200, { 'content-encoding': 'br', 'content-type': 'model/gltf-binary', 'content-length': br.length });
      return res.end(br);
    }
    if (p === '/store/rock.stl') return res.end(brotliCompressSync(files.rockStl)); // stored brotli, no header
    if (p === '/store/thumb.png') return res.end(files.thumb);
    if (p.startsWith('/store/win/') && windowFile(state.sketchfab.window, p, res)) return;
    if (p === '/store/sf_model.glb') {
      res.writeHead(200, { 'content-length': files.sfGlb.length });
      return res.end(files.sfGlb);
    }
    if (p.startsWith('/put/') && req.method === 'PUT') {
      state.lepoly.uploads.push({ path: p, bytes: body.length });
      res.writeHead(200, { etag: `"${body.length}"` });
      return res.end();
    }

    // ---- lepoly ------------------------------------------------------------------------------
    if (p.startsWith('/lp/')) {
      const lp = p.slice(3);
      const L = state.lepoly;
      // A key with "studio" in it belongs to a second space, for two lepoly accounts at once.
      if (lp === '/key') return json(200, { name: 'k', preset: 'manage', scopes: ['asset.create', 'asset.update', 'asset.delete'], space: String(req.headers.authorization).includes('studio') ? { name: 'Studio', slug: 'studio' } : { name: 'Space', slug: 'space' } });
      if (lp === '/libraries') return json(200, { data: [{ id: 'L1', slug: 'lib-one', name: 'Lib One' }] });
      if (lp === '/libraries/L1/collections' && req.method === 'GET') return json(200, { data: [{ id: 'C1', name: 'Furniture', description: 'Things to sit on' }] });
      if (lp === '/libraries/L1/collections/C1/assets') return json(200, { data: [{ id: 'A1' }, { id: 'A2' }] });
      if (lp === '/libraries/L1/assets' && req.method === 'GET') {
        const page = url.searchParams.get('cursor');
        const assets = [
          {
            id: 'A1',
            name: 'Chair',
            description: 'A wooden chair.\n\n*Imported from [Sketchfab](https://sketchfab.com/3d-models/abc) · Tags: wood, chair · License: CC Attribution*',
            createdAt: '2026-01-02T00:00:00Z',
            viewerUrl: 'https://lepoly.test/A1',
            currentVersion: { id: 'V1', number: 1, original: { sizeBytes: 999 } },
            thumbnails: { '1:1': { url: `${base}/store/thumb.png` } },
          },
          { id: 'A2', name: 'Lamp', description: 'Bright.', currentVersion: { id: 'V2', number: 1 } },
          { id: 'A3', name: 'Rock', description: '', currentVersion: { id: 'V3', number: 2 } },
        ];
        // Two pages, to exercise the cursor.
        return page ? json(200, { data: assets.slice(2) }) : json(200, { data: assets.slice(0, 2), nextCursor: 'p2' });
      }
      if ((m = lp.match(/^\/assets\/(A\d)\/versions\/(V\d)\/download$/))) {
        const file = url.searchParams.get('file');
        L.linkRequests.push(`${m[1]}:${file}`);
        if (m[1] === 'A1' && file === 'original') return json(200, { url: `${base}/store/chair.glb.zip`, fileName: 'chair.glb.zip', sizeBytes: null, expiresAt: new Date(Date.now() + 9e5).toISOString() });
        // As lepoly answers for a GLB upload with no export made yet: the original is the GLB, zipped.
        if (m[1] === 'A1' && file === 'glb') return json(409, { error: { code: 'EXPORT_NOT_READY', message: 'No GLB export yet.' } });
        if (m[1] === 'A2' && file === 'original') return json(404, { error: { code: 'FILE_UNAVAILABLE', message: 'The original was not kept.' } });
        if (m[1] === 'A2' && file === 'glb') return json(200, { url: `${base}/store/lamp.glb`, fileName: 'lamp.glb', sizeBytes: files.lampGlb.length, contentEncoding: 'br' });
        if (m[1] === 'A3' && file === 'original') return json(200, { url: `${base}/store/rock.stl`, fileName: 'rock.stl', sizeBytes: files.rockStl.length, contentEncoding: 'br' });
        return json(404, { error: { code: 'NOT_FOUND', message: lp } });
      }
      if ((m = lp.match(/^\/assets\/(A\d)\/versions\/(V\d)\/exports$/)) && req.method === 'POST') return json(202, { status: 'preparing' }, { 'retry-after': '1' });
      if ((m = lp.match(/^\/assets\/(A\d)\/versions\/(V\d)\/exports\/glb$/))) {
        L.exportPolls++;
        return json(200, { status: 'ready' });
      }
      // destination side
      if (lp === '/libraries/DEST/uploads' && req.method === 'POST') {
        const { fileName, sizeBytes } = JSON.parse(body);
        if (sizeBytes > 2 * 1024 ** 3) return json(403, { error: { code: 'PLAN_UPLOAD_TOO_LARGE', message: 'Too large.', details: { tier: 'pro', upgradeTo: 'team', limit: { name: 'maxUploadBytes', value: 500 * 1024 ** 2 } } } });
        return json(201, { id: `up-${fileName}`, mode: 'single', status: 'pending', sizeBytes, url: `${base}/put/${fileName}` });
      }
      if (lp === '/libraries/DEST/assets' && req.method === 'POST') {
        const payload = JSON.parse(body);
        L.created.push({ ...payload, idempotencyKey: req.headers['idempotency-key'] });
        const id = `new-${L.created.length}`;
        return json(202, { asset: { id }, version: { id: 'v1' } }, { location: `/lp/assets/${id}/versions/v1`, 'retry-after': '1' });
      }
      if ((m = lp.match(/^\/assets\/(new-\d+)\/versions\/v1$/))) return json(200, { id: 'v1', processing: 'ready' });
      if ((m = lp.match(/^\/assets\/(new-\d+)$/))) return json(200, { id: m[1], viewerUrl: `https://lepoly.test/${m[1]}` });
      if ((m = lp.match(/^\/assets\/(A\d)$/))) return json(200, { id: m[1], currentVersion: { id: 'V1' }, thumbnails: { '1:1': { url: `${base}/store/thumb.png` } } });
      if (lp === '/libraries/DEST/collections' && req.method === 'POST') {
        L.collections.push(JSON.parse(body));
        return json(201, { id: 'DC1', name: JSON.parse(body).name });
      }
      if ((m = lp.match(/^\/collections\/(\w+)\/assets$/)) && req.method === 'POST') {
        L.added.push({ collection: m[1], ...JSON.parse(body) });
        return json(200, {});
      }
      return json(404, { error: { code: 'NOT_FOUND', message: lp } });
    }

    // ---- Sketchfab ---------------------------------------------------------------------------
    if (p.startsWith('/sf/')) {
      const sf = p.slice(3);
      const S = state.sketchfab;
      if (req.headers.authorization !== 'Token sf-token') return json(401, { detail: 'Invalid token.' });
      if (sf === '/me') return json(200, { uid: 'me1', username: 'ann', displayName: 'Ann', account: S.account ?? 'basic', profileUrl: 'https://sketchfab.com/ann' });
      if (S.window) {
        const handled = windowRoute(S.window, sf, req, body, url, json, res);
        if (handled !== false) return handled;
      }
      if (sf === '/me/models') {
        const user = { uid: 'me1', username: 'ann', displayName: 'Ann', profileUrl: 'https://sketchfab.com/ann' };
        if (url.searchParams.get('sort_by')) return json(200, { results: S.uploads.map((u) => ({ uid: u.uid, name: u.fields.name[0], source: u.fields.source[0], createdAt: u.createdAt })) });
        if (url.searchParams.get('page') === '2') {
          return json(200, { results: [{ uid: 'theirs', name: 'Not mine', user: { uid: 'other' }, archives: { glb: { size: 10 } } }], next: null });
        }
        return json(200, {
          results: [
            ...(S.window ? [...S.window.models.values()].map((m) => windowListing(m, base)) : []),
            { uid: 'm1', name: 'Boat', description: 'A boat', tags: [{ name: 'sea' }, { name: 'NoAI' }], categories: [{ name: 'Cars & Vehicles' }], license: { slug: 'by-nc', label: 'CC Attribution-NonCommercial' }, user, archives: { glb: { size: files.sfGlb.length } }, thumbnails: { images: [{ url: `${base}/store/thumb.png`, width: 1920 }] }, createdAt: '2025-05-05T00:00:00Z', publishedAt: '2025-05-06T00:00:00Z' },
          ],
          next: `${base}/sf/me/models?page=2`,
        });
      }
      if (sf === '/models/m1/download') return json(200, { glb: { url: `${base}/store/sf_model.glb`, size: files.sfGlb.length } });
      if (sf === '/me/collections') return json(200, { results: S.collections.map((c) => ({ uid: c.uid, name: c.name })).concat([{ uid: 'col1', name: 'Boats' }]), next: null });
      if (sf === '/collections/col1/models' && req.method === 'GET') return json(200, { results: [{ uid: 'm1' }, { uid: 'theirs' }], next: null });
      if ((m = sf.match(/^\/collections\/(newcol\d+)\/models$/)) && req.method === 'GET') {
        return json(200, { results: (S.collections.find((c) => c.uid === m[1])?.models ?? []).map((uid) => ({ uid })), next: null });
      }
      if (sf === '/models' && req.method === 'POST') {
        if (S.throttle > 0) {
          S.throttle--;
          return json(429, { detail: 'Request was throttled.' }, { 'retry-after': '1' });
        }
        const form = parseMultipart(body, req.headers['content-type']);
        const uid = `up${S.uploads.length + 1}`;
        S.uploads.push({ uid, createdAt: new Date().toISOString(), ...form });
        return json(201, { uid, uri: `${base}/sf/models/${uid}` }, { location: `${base}/sf/models/${uid}` });
      }
      if ((m = sf.match(/^\/models\/(up\d+)$/)) && req.method === 'GET') {
        S.polls[m[1]] = (S.polls[m[1]] ?? 0) + 1;
        return json(200, { uid: m[1], viewerUrl: `https://sketchfab.com/3d-models/${m[1]}`, status: { processing: S.polls[m[1]] > 1 ? 'SUCCEEDED' : 'PROCESSING' } });
      }
      if ((m = sf.match(/^\/models\/(\w+)$/)) && req.method === 'DELETE') {
        S.deleted.push(m[1]);
        res.writeHead(204);
        return res.end();
      }
      if (sf === '/collections' && req.method === 'POST') {
        const form = new URLSearchParams(body.toString());
        const uid = `newcol${S.collections.length + 1}`;
        S.collections.push({ uid, name: form.get('name'), models: form.getAll('models') });
        return json(201, { uid });
      }
      return json(404, { detail: 'Not found.' });
    }

    // ---- S3 (path-style: /s3/<bucket>/<key>) -------------------------------------------------
    if (p.startsWith('/s3/')) {
      const S = state.s3;
      // Check the signature the way S3 would: over what actually arrived.
      const auth = /Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]+)/.exec(req.headers.authorization ?? '');
      const payloadHash = req.headers['x-amz-content-sha256'];
      let valid = Boolean(auth) && auth[1] === S3_KEYS.accessKeyId && (payloadHash === 'UNSIGNED-PAYLOAD' || payloadHash === sha(body));
      if (valid) {
        const headers = Object.fromEntries(auth[4].split(';').map((h) => [h, req.headers[h]]));
        const query = [...url.searchParams.entries()];
        const { text } = canonicalRequest({ method: req.method, path: req.url.split('?')[0], query, headers, payloadHash });
        const toSign = ['AWS4-HMAC-SHA256', req.headers['x-amz-date'], `${auth[2]}/${auth[3]}/s3/aws4_request`, sha(text)].join('\n');
        valid = createHmac('sha256', signingKey(S3_KEYS.secretAccessKey, auth[2], auth[3], 's3')).update(toSign).digest('hex') === auth[5];
      }
      if (!valid) {
        S.badSignatures++;
        return xml(403, '<Error><Code>SignatureDoesNotMatch</Code><Message>bad signature</Message></Error>');
      }
      const [, , bucket, ...rest] = p.split('/');
      const key = rest.map(decodeURIComponent).join('/');
      S.requests.push({ method: req.method, key, query: url.search, bytes: body.length });
      if (bucket !== 'models-bucket') return xml(404, '<Error><Code>NoSuchBucket</Code><Message>no</Message></Error>');
      if (S.refuse && req.method === 'PUT' && S.refuse.test(key)) return xml(400, '<Error><Code>InvalidArgument</Code><Message>refused for the test</Message></Error>');
      if (!key && req.method === 'GET' && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const keys = [...S.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const max = Number(url.searchParams.get('max-keys') ?? 1000);
        const start = Number(url.searchParams.get('continuation-token') ?? 0);
        const page = keys.slice(start, start + Math.min(max, 3)); // tiny pages, to exercise continuation
        const truncated = start + page.length < keys.length;
        const contents = page.map((k) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><Size>${S.objects.get(k).length}</Size><LastModified>2026-12-01T00:00:00.000Z</LastModified></Contents>`).join('');
        return xml(200, `<ListBucketResult><IsTruncated>${truncated}</IsTruncated>${contents}${truncated ? `<NextContinuationToken>${start + page.length}</NextContinuationToken>` : ''}</ListBucketResult>`);
      }
      if (req.method === 'POST' && url.searchParams.has('uploads')) {
        const id = `mp${S.multipart.size + 1}`;
        S.multipart.set(id, { key, parts: new Map() });
        return xml(200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
      }
      if (req.method === 'PUT' && url.searchParams.has('uploadId')) {
        const upload = S.multipart.get(url.searchParams.get('uploadId'));
        upload.parts.set(Number(url.searchParams.get('partNumber')), body);
        res.writeHead(200, { etag: `"${sha(body).slice(0, 16)}"` });
        return res.end();
      }
      if (req.method === 'POST' && url.searchParams.has('uploadId')) {
        const id = url.searchParams.get('uploadId');
        const upload = S.multipart.get(id);
        const numbers = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((x) => Number(x[1]));
        S.objects.set(key, Buffer.concat(numbers.map((n) => upload.parts.get(n))));
        upload.completed = numbers.length;
        return xml(200, `<CompleteMultipartUploadResult><Key>${key}</Key></CompleteMultipartUploadResult>`);
      }
      if (req.method === 'DELETE' && url.searchParams.has('uploadId')) {
        S.multipart.get(url.searchParams.get('uploadId')).aborted = true;
        res.writeHead(204);
        return res.end();
      }
      if (req.method === 'PUT') {
        S.objects.set(key, body);
        res.writeHead(200, { etag: '"x"' });
        return res.end();
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const object = S.objects.get(key);
        if (!object) return xml(404, '<Error><Code>NoSuchKey</Code><Message>no such key</Message></Error>');
        res.writeHead(200, { 'content-length': object.length });
        return res.end(req.method === 'HEAD' ? undefined : object);
      }
      if (req.method === 'DELETE') {
        S.objects.delete(key);
        res.writeHead(204);
        return res.end();
      }
    }
    json(404, { error: 'unknown route ' + p });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  return { base, state, files, close: () => new Promise((resolve) => server.close(resolve)) };
}

// ---- a fake OS keychain, behind a fake child_process.spawn ----------------------------------------

/**
 * A spawn() that answers like the platform's keychain tool, keeping items in `store` (a Map of
 * "service|account" → value). `calls` records every command, its arguments, environment and stdin.
 * `behave(call)` may return 'hang' (never answers), 'missing' (ENOENT) or a { code, stdout, stderr }
 * to override the tool for one call.
 */
const LINE_MAX = 4096; // `security -i` reads each command line into a buffer this size
export function fakeKeychainSpawn(platform, { behave = () => null } = {}) {
  const store = new Map();
  const calls = [];
  const quoted = (s) => (/^[\x20-\x7e]*$/.test(s) && !/["\\]/.test(s) ? `"${s}"` : `0x${Buffer.from(s, 'utf8').toString('hex').toUpperCase()}  "${s.replace(/\n/g, '\\012')}"`);

  const tools = {
    darwin(call) {
      const [cmd, ...rest] = call.args;
      const flag = (list, name) => list[list.indexOf(name) + 1];
      if (cmd === 'default-keychain') return { code: 0, stdout: '    "/Users/test/Library/Keychains/login.keychain-db"\n' };
      if (cmd === '-i') {
        // One command per line: add-generic-password -U -s "svc" -a "acct" -l "svc" -D "API key" -X <hex>.
        // Like the real tool, a line is read into a 4,096-byte buffer: a longer one is cut there (the
        // value saved short, and silently), and the rest is read as another, unknown, command.
        let code = 0;
        for (const whole of call.input.split('\n').filter(Boolean)) {
          const line = whole.slice(0, LINE_MAX - 1);
          const m = line.match(/^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -l "[^"]+" -D "API key" -X ([0-9a-f]*)$/);
          if (!m) {
            code = 2;
            continue;
          }
          store.set(`${m[1]}|${m[2]}`, Buffer.from(m[3].slice(0, m[3].length - (m[3].length % 2)), 'hex').toString('utf8'));
          code = 0;
        }
        return { code };
      }
      const key = `${flag(rest, '-s')}|${flag(rest, '-a')}`;
      if (cmd === 'find-generic-password') return store.has(key) ? { code: 0, stdout: 'keychain: "x"\n', stderr: `password: ${quoted(store.get(key))}\n` } : { code: 44, stderr: 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n' };
      if (cmd === 'delete-generic-password') return store.delete(key) ? { code: 0 } : { code: 44 };
      return { code: 1 };
    },
    linux(call) {
      const [cmd, ...rest] = call.args;
      const attr = (name) => rest[rest.indexOf(name) + 1];
      const key = `${attr('service')}|${attr('account')}`;
      if (cmd === 'store') return store.set(key, call.input), { code: 0 };
      if (cmd === 'lookup') return store.has(key) ? { code: 0, stdout: `${store.get(key)}\n` } : { code: 1 };
      if (cmd === 'clear') return store.delete(key), { code: 0 };
      return { code: 1 };
    },
    win32(call) {
      const req = JSON.parse(call.input);
      const [service, ...account] = String(req.target ?? '').split('/');
      const key = `${service}|${account.join('/')}`;
      if (req.op === 'probe') return { code: 0 };
      if (req.op === 'get') return store.has(key) ? { code: 0, stdout: Buffer.from(store.get(key), 'utf8').toString('base64') } : { code: 3 };
      if (req.op === 'set') {
        const value = Buffer.from(req.value, 'base64').toString('utf8');
        // CredWrite refuses a blob over 2,560 bytes (CRED_MAX_CREDENTIAL_BLOB_SIZE); it is UTF-16.
        if (Buffer.byteLength(value, 'utf16le') > 2560) return { code: 1 };
        return store.set(key, value), { code: 0 };
      }
      if (req.op === 'remove') return store.delete(key), { code: 0 };
      return { code: 1 };
    },
  };

  const spawn = (command, args, options) => {
    const listeners = { stdout: [], stderr: [], close: [], error: [] };
    const stream = (name) => ({ on: (event, fn) => event === 'data' && listeners[name].push(fn) });
    const call = { command, args, env: options?.env, shell: options?.shell, input: '' };
    calls.push(call);
    const child = {
      stdout: stream('stdout'),
      stderr: stream('stderr'),
      killed: false,
      kill() {
        child.killed = true;
      },
      on: (event, fn) => listeners[event]?.push(fn),
      stdin: {
        on() {},
        end(data) {
          call.input = data === undefined ? '' : String(data);
          setImmediate(() => {
            const override = behave(call);
            if (override === 'hang') return;
            if (override === 'missing') return listeners.error.forEach((fn) => fn(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })));
            const r = override ?? tools[platform](call);
            if (r.stdout) listeners.stdout.forEach((fn) => fn(Buffer.from(r.stdout)));
            if (r.stderr) listeners.stderr.forEach((fn) => fn(Buffer.from(r.stderr)));
            listeners.close.forEach((fn) => fn(r.code ?? 0));
          });
        },
      },
    };
    call.child = child;
    return child;
  };
  return { spawn, store, calls };
}

// ---- a Sketchfab that tracks downloadability, for the download window (download-window.js) -------

/**
 * Turns on the download-window fake: models the owner can't download until they are switched.
 * models: [{ uid, name, isDownloadable = false, license = 'by' (slug or null), price, isPrivate,
 *            publishedAt, processing, readyAfter = 0 (polls of /download before the file is there),
 *            bytes, owner = 'me1', downloadMs = 0 }]
 * Returns the state the tests read and tune:
 *   log: every GET, PATCH and download, in order ({ op, uid, body, open }).
 *   maxOpen: the most models ever downloadable-by-switch at once.
 *   failOpen: uids whose PATCH to downloadable answers 403.
 *   failRevert: uid → how many PATCHes back answer 403 before one works (Infinity: never).
 *   stuck: uids that stay downloadable whatever is PATCHed.
 *   noLicenseRefused: true → making a model with no license downloadable without one answers 400.
 *   credits: { remaining, renews_at } (null: the account has no viewOnlyLimit).
 */
export function windowFake(sketchfabState, models, options = {}) {
  const W = {
    models: new Map(),
    original: new Map(),
    log: [],
    open: new Set(),
    maxOpen: 0,
    failOpen: new Set(),
    failRevert: new Map(),
    stuck: new Set(),
    noLicenseRefused: true,
    credits: { remaining: 10, renews_at: '2027-01-05' },
    ...options,
  };
  for (const m of models) {
    const model = { isDownloadable: false, license: 'by', price: 0, isPrivate: false, publishedAt: '2025-01-01T00:00:00Z', processing: 'SUCCEEDED', readyAfter: 0, owner: 'me1', downloadMs: 0, ...m, bytes: m.bytes ?? Buffer.from(`glTF-${m.uid}-` + 'w'.repeat(64)), polls: 0 };
    W.models.set(model.uid, model);
    W.original.set(model.uid, { isDownloadable: model.isDownloadable, license: model.license });
  }
  sketchfabState.window = W;
  return W;
}

const LICENSES = { by: 'CC Attribution', 'by-nc': 'CC Attribution-NonCommercial', 'by-nc-nd': 'CC Attribution-NonCommercial-NoDerivs', st: 'Standard', cc0: 'CC0 Public Domain' };
const licenseObject = (slug) => (slug ? { slug, label: LICENSES[slug] ?? slug } : null);

function windowListing(m, base) {
  return {
    uid: m.uid,
    name: m.name,
    user: { uid: m.owner, username: m.owner === 'me1' ? 'ann' : 'someone' },
    isDownloadable: m.isDownloadable,
    // /me/models gives archive sizes only for what can be downloaded, like the real one appears to.
    archives: m.isDownloadable ? { glb: { size: m.bytes.length } } : {},
    license: licenseObject(m.license),
    isPrivate: m.isPrivate,
    price: m.price || null,
    publishedAt: m.publishedAt,
    createdAt: '2025-01-01T00:00:00Z',
    thumbnails: { images: [{ url: `${base}/store/thumb.png`, width: 480 }] },
  };
}

function windowRoute(W, sf, req, body, url, json, res) {
  let m;
  if (sf === '/me/account' && W.accountFails) return json(403, { detail: 'Account details are unavailable.' });
  if (sf === '/me/account') return json(200, { account: 'basic', ...(W.credits ? { viewOnlyLimit: { type: 'view_only', ...W.credits } } : {}) });
  if ((m = sf.match(/^\/models\/([\w-]+)$/)) && W.models.has(m[1])) {
    const model = W.models.get(m[1]);
    if (req.method === 'GET') {
      W.log.push({ op: 'get', uid: model.uid });
      return json(200, {
        uid: model.uid,
        name: model.name,
        user: { uid: model.owner },
        isDownloadable: model.isDownloadable,
        license: licenseObject(model.license),
        price: model.price,
        isPrivate: model.isPrivate,
        isProtected: false,
        publishedAt: model.publishedAt,
        viewerUrl: `https://sketchfab.com/3d-models/${model.uid}`,
        status: { processing: model.processing },
      });
    }
    if (req.method === 'PATCH') {
      if (!String(req.headers['content-type']).startsWith('application/json')) return json(415, { detail: 'JSON only in this fake.' });
      const fields = JSON.parse(body.toString() || '{}');
      W.log.push({ op: 'patch', uid: model.uid, body: fields, open: W.open.size });
      if (fields.isDownloadable === true) {
        if (W.failOpen.has(model.uid)) return json(403, { detail: 'You do not have permission to perform this action.' });
        if (W.noLicenseRefused && !model.license && !fields.license) return json(400, { license: ['A license is required for downloadable models.'] });
      }
      if (fields.isDownloadable === false && W.failRevert.get(model.uid) > 0) {
        W.failRevert.set(model.uid, W.failRevert.get(model.uid) - 1);
        return json(403, { detail: 'Upload limit reached: no view-only credits left.' });
      }
      if ('license' in fields) model.license = fields.license;
      if (typeof fields.isDownloadable === 'boolean' && !(W.stuck.has(model.uid) && fields.isDownloadable === false)) {
        model.isDownloadable = fields.isDownloadable;
        if (fields.isDownloadable === false && W.credits && W.creditsCharged !== false) W.credits.remaining--;
      }
      const switched = model.isDownloadable && !W.original.get(model.uid).isDownloadable;
      if (switched) W.open.add(model.uid);
      else W.open.delete(model.uid);
      W.maxOpen = Math.max(W.maxOpen, W.open.size);
      res.writeHead(204);
      return res.end();
    }
  }
  if ((m = sf.match(/^\/models\/([\w-]+)\/download$/)) && W.models.has(m[1])) {
    const model = W.models.get(m[1]);
    W.log.push({ op: 'links', uid: model.uid, downloadable: model.isDownloadable });
    if (!model.isDownloadable) return json(400, { detail: 'Model is not downloadable.' });
    if (model.polls++ < model.readyAfter) return json(400, { detail: 'Model is not downloadable.' });
    const base = `http://${req.headers.host}`;
    return json(200, { glb: { url: `${base}/store/win/${model.uid}.glb`, size: model.bytes.length, expires: 300 } });
  }
  return false;
}

/** The window fake's file links (/store/win/<uid>.glb): served while the model is downloadable. */
export function windowFile(W, path, res) {
  const m = path.match(/^\/store\/win\/([\w-]+)\.glb$/);
  if (!m || !W?.models.has(m[1])) return false;
  const model = W.models.get(m[1]);
  W.log.push({ op: 'file', uid: model.uid, downloadable: model.isDownloadable });
  const send = () => {
    if (model.failDownload) {
      res.writeHead(500);
      return res.end('boom');
    }
    res.writeHead(200, { 'content-length': model.bytes.length });
    res.end(model.bytes);
  };
  if (model.downloadMs) setTimeout(send, model.downloadMs);
  else send();
  return true;
}
