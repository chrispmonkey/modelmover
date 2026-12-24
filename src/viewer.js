// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The 3D viewer's server half: three.js from node_modules, and the model files the viewer shows.
//
//   /vendor/three/…              three's build and examples/jsm files, nothing else. Bare imports
//                                ('three', 'three/addons/…') are rewritten to these paths, so the
//                                page needs no import map and no inline script.
//   /api/view/sketchfab/:uid     a Sketchfab model: the copy in the export folder, else Sketchfab's
//                                GLB, streamed and kept in the export folder for next time.
//   /api/view/held-back/:uid     the full-quality file an optimized model left on this computer.
//   /api/view/local/:uid         the file that was sent to lepoly (the optimized copy, for those).
//   /api/view/lepoly/:asset/:ver a lepoly version's GLB (or its original, when that is a GLB),
//                                streamed through here because the page may only fetch from here.
//
// Every file is streamed, never read whole. Local paths come from the manifest or the export folder
// and must resolve inside the export folder.

import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ApiError } from './http.js';
import { fileNameFromUrl, safeName } from './util.js';

export const SKETCHFAB_UID = /^[a-f0-9]{32}$/i;
export const LEPOLY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const VIEWABLE = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json' };

// ---- three.js, vendored -------------------------------------------------------------------------

let foundThree;
/** The folder of the installed `three` package, or null when it isn't installed. */
export function findThree() {
  if (foundThree === undefined) {
    try {
      const entry = fileURLToPath(import.meta.resolve('three')); // …/three/build/three.module.js
      foundThree = existsSync(entry) ? dirname(dirname(entry)) : null;
    } catch {
      foundThree = null;
    }
  }
  return foundThree;
}

/** Where a bare three specifier lives under /vendor, or null to leave it alone. */
export function vendorPath(specifier) {
  if (specifier === 'three') return '/vendor/three/build/three.module.js';
  if (specifier === 'three/webgpu') return '/vendor/three/build/three.webgpu.js';
  if (specifier === 'three/tsl') return '/vendor/three/build/three.tsl.js';
  const addon = /^three\/(?:addons|examples\/jsm)\/([\w./-]+\.js)$/.exec(specifier);
  return addon && !addon[1].split('/').includes('..') ? `/vendor/three/examples/jsm/${addon[1]}` : null;
}

/** Rewrites `from 'three'`, `import 'three/addons/…'` and `import('three')` to /vendor paths. */
export function rewriteImports(source) {
  return source.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(three(?:\/[^'"\s]*)?)\2/g, (whole, lead, quote, specifier) => {
    const path = vendorPath(specifier);
    return path ? `${lead}${quote}${path}${quote}` : whole;
  });
}

// Only build/ and examples/jsm/, only .js and .wasm, plain names: no dot segments, no encoded tricks.
const VENDOR_FILE = /^(build|examples\/jsm)\/((?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|wasm))$/;
const VENDOR_TYPES = { '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };

// three's Basis (KTX2) transcoder builds its bindings with `new Function`, which the page's policy
// refuses (its workers inherit it), so a model with KTX2 textures never finished loading. Rather than
// allow eval, the two places are served as plain closures that do the same (what Emscripten itself
// emits with DYNAMIC_EXECUTION=0).
const TRANSCODER = 'examples/jsm/libs/basis/basis_transcoder.js';
const EVAL_FREE = [
  [
    'var invokerFn=newFunc(Function,args)(...closureArgs);',
    `var invokerFn=function(...passed){if(passed.length!==argCount-2){throwBindingError("function "+humanName+" called with "+passed.length+" arguments, expected "+(argCount-2))}var destructors=needsDestructorStack?[]:null;var thisWired=isClassMethodFunc?argTypes[1].toWireType(destructors,this):undefined;var wired=passed.map((value,i)=>argTypes[i+2].toWireType(destructors,value));var rv=cppInvokerFunc(cppTargetFunc,...(isClassMethodFunc?[thisWired,...wired]:wired));if(needsDestructorStack){runDestructors(destructors)}else{for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i){if(argTypes[i].destructorFunction!==null){argTypes[i].destructorFunction(i===1?thisWired:wired[i-2])}}}if(returns){return argTypes[0].fromWireType(rv)}};`,
  ],
  [
    'var invokerFunction=newFunc(Function,params)(...args);',
    `var invokerFunction=function(obj,func,destructorsRef,pointer){var offset=0;var values=types.map(type=>{var value=type.readValueFromPointer(pointer+offset);offset+=type.argPackAdvance;return value});var rv=kind===1?new func(...values):func.call(...(kind===0?[obj,...values]:values));if(!retType.isVoid){return emval_returnValue(retType,destructorsRef,rv)}};`,
  ],
];

/** The transcoder without `new Function`. Throws when three's file no longer has the places to change. */
export function withoutEval(source) {
  return EVAL_FREE.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error('three’s Basis transcoder changed: src/viewer.js can no longer make it run under the page’s policy.');
    return text.replace(from, () => to);
  }, source);
}

/** Resolves /vendor/three/<rel> to a file inside three's build/ or examples/jsm/, or null. */
export async function vendorFile(root, rel) {
  if (!root || typeof rel !== 'string' || !VENDOR_FILE.test(rel) || rel.split('/').some((part) => part === '.' || part === '..')) return null;
  const [, area] = VENDOR_FILE.exec(rel);
  try {
    const realRoot = await realpath(root);
    const allowed = join(realRoot, ...area.split('/')) + sep;
    const real = await realpath(resolve(realRoot, rel)); // follows links: the target must stay inside too
    if (!real.startsWith(allowed)) return null;
    const info = await stat(real);
    return info.isFile() ? { path: real, size: info.size, mtimeMs: info.mtimeMs } : null;
  } catch {
    return null;
  }
}

const rewritten = new Map(); // path → { tag, body }: three's files don't change while the app runs

export async function serveVendor(req, res, pathname, root = findThree()) {
  let rel;
  try {
    rel = decodeURIComponent(pathname.slice('/vendor/three/'.length));
  } catch {
    rel = null;
  }
  const file = await vendorFile(root, rel);
  if (!file) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: root ? 'Not found.' : 'This copy of Model Mover is missing the 3D viewer’s files. Reinstall Model Mover.' } }));
  }
  const patched = rel === TRANSCODER;
  const tag = `"${file.size.toString(36)}-${Math.round(file.mtimeMs).toString(36)}${patched ? '-closures' : ''}"`;
  const headers = { 'content-type': VENDOR_TYPES[extname(file.path)], 'cache-control': 'no-cache', etag: tag, 'x-content-type-options': 'nosniff' };
  if (req.headers['if-none-match'] === tag) {
    res.writeHead(304, headers);
    return res.end();
  }
  if (extname(file.path) === '.wasm') {
    res.writeHead(200, { ...headers, 'content-length': file.size });
    return createReadStream(file.path).pipe(res);
  }
  let cached = rewritten.get(file.path);
  if (!cached || cached.tag !== tag) {
    const source = await readFile(file.path, 'utf8');
    cached = { tag, body: Buffer.from(rewriteImports(patched ? withoutEval(source) : source)) };
    rewritten.set(file.path, cached);
  }
  res.writeHead(200, { ...headers, 'content-length': cached.body.length });
  res.end(cached.body);
}

// ---- model files --------------------------------------------------------------------------------

const viewable = (name) => Boolean(VIEWABLE[extname(String(name ?? '')).toLowerCase()]);
// lepoly keeps an uploaded original packed, as "chair.glb.zip": one GLB inside.
const packedGlb = (name) => /\.(glb|gltf)\.zip$/i.test(String(name ?? ''));

/** Waits until a stream takes more data, or is gone. */
const drained = (stream) =>
  new Promise((resolve) => {
    const done = () => {
      stream.off('drain', done);
      stream.off('close', done);
      resolve();
    };
    stream.on('drain', done);
    stream.on('close', done);
  });

/**
 * Opens the first file of a zip as it streams in, without the central directory and without holding
 * it in memory. Resolves with { name, stream } once the entry's header has arrived.
 */
export async function openZipEntry(source) {
  const chunks = source[Symbol.asyncIterator]();
  const bad = (why) => new ApiError('lepoly', 422, 'BAD_ARCHIVE', `The original’s zip can’t be read (${why}).`);
  let head = Buffer.alloc(0);
  let nameLength = 0;
  let extraLength = 0;
  for (;;) {
    const { value, done } = await chunks.next();
    if (done) throw bad('it ends early');
    head = Buffer.concat([head, value]);
    if (head.length >= 4 && head.readUInt32LE(0) !== 0x04034b50) throw bad('not a zip');
    if (head.length >= 30) {
      nameLength = head.readUInt16LE(26);
      extraLength = head.readUInt16LE(28);
      if (head.length >= 30 + nameLength + extraLength) break;
    }
  }
  const flags = head.readUInt16LE(6);
  const method = head.readUInt16LE(8);
  const packedSize = head.readUInt32LE(18);
  const unpackedSize = head.readUInt32LE(22); // 0 or 0xffffffff when the zip only says it at the end
  const name = head.subarray(30, 30 + nameLength).toString(flags & 0x800 ? 'utf8' : 'latin1');
  if (flags & 0x1) throw bad('it is encrypted');
  let rest = head.subarray(30 + nameLength + extraLength);
  let out;
  let left = Infinity;
  if (method === 8) out = createInflateRaw(); // ends by itself where the entry ends
  else if (method === 0 && !(flags & 0x8) && packedSize !== 0xffffffff) {
    out = new PassThrough();
    left = packedSize;
  } else throw bad(`compression ${method}`);
  let over = false;
  const stop = () => (over = true);
  out.once('end', stop).once('close', stop).once('error', stop);
  (async () => {
    try {
      for (;;) {
        const piece = rest.subarray(0, Math.min(rest.length, left));
        left -= piece.length;
        if (piece.length && !out.write(piece)) await drained(out);
        if (over || left <= 0) break;
        const { value, done } = await chunks.next();
        if (done) break;
        rest = value;
      }
      if (!over) out.end();
    } catch (error) {
      out.destroy(error);
    } finally {
      await chunks.return?.().catch(() => {});
    }
  })();
  const size = !(flags & 0x8) && unpackedSize && unpackedSize !== 0xffffffff ? unpackedSize : null;
  return { name, stream: out, size };
}

/** The real path of `file` if it is a file inside `root` (both resolved through links), else null. */
export async function confined(root, file) {
  if (!root || !file || typeof file !== 'string') return null;
  try {
    const realRoot = await realpath(root);
    const real = await realpath(resolve(realRoot, file));
    if (!real.startsWith(realRoot + sep)) return null;
    const info = await stat(real);
    return info.isFile() ? { path: real, size: info.size } : null;
  } catch {
    return null;
  }
}

/**
 * The full-quality Sketchfab GLB of `uid` on this computer, if there is one: { path, size }. The viewer
 * and the phone remote both look for it this way; neither starts a download here.
 */
export async function localOriginal(migrator, uid) {
  const root = migrator.outDir;
  await migrator.loadManifest();
  const entry = migrator.manifest.items[uid] ?? null;
  const named = [entry?.heldBack?.file, entry?.quality !== 'optimized' ? entry?.localFile : null].filter(viewable);
  for (const file of named) {
    const found = await confined(root, file);
    if (found) return found;
  }
  // Not in the manifest (not moved yet, or a copy from a viewing): look in its folder.
  const models = join(root, 'models');
  const suffix = `-${uid.slice(0, 8).toLowerCase()}`;
  let dirs = [];
  try {
    dirs = (await readdir(models, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name.toLowerCase().endsWith(suffix));
  } catch {}
  const found = [];
  for (const dir of dirs) {
    let names = [];
    try {
      names = await readdir(join(models, dir.name));
    } catch {}
    for (const name of names) {
      if (extname(name).toLowerCase() !== '.glb' || /\.optimized\.glb$/i.test(name)) continue;
      const file = await confined(root, join(models, dir.name, name));
      if (file) found.push(file);
    }
  }
  return found.sort((a, b) => b.size - a.size)[0] ?? null;
}

/**
 * Where a lepoly version's viewable file is: its GLB, or (no GLB made yet) its original when that is a
 * GLB or glTF, maybe packed as a zip. { link: { url, fileName?, sizeBytes? }, kind: 'glb' | 'original',
 * versionId, versionNumber }. The 3D viewer and the phone remote both pick the file this way.
 */
export async function lepolyLink(lepoly, assetId, versionWanted) {
  let versionNumber = null;
  let versionId = versionWanted;
  if (versionWanted === 'current') {
    const asset = await lepoly.asset(assetId);
    versionId = asset.currentVersion?.id;
    versionNumber = Number.isInteger(asset.currentVersion?.number) ? asset.currentVersion.number : null;
    if (!versionId) throw new ApiError('lepoly', 404, 'NO_VERSION', 'This model has no current version yet.');
  }
  const base = `/assets/${encodeURIComponent(assetId)}/versions/${encodeURIComponent(versionId)}`;
  let link;
  let kind = 'glb';
  try {
    link = (await lepoly.call('GET', `${base}/download`, { query: { file: 'glb' } })).data;
  } catch (error) {
    const notReady = /EXPORT|NOT_READY/i.test(String(error.code)) || error.status === 409;
    if (!notReady) throw error;
    // No GLB made yet. A version uploaded as a GLB can be shown from its original.
    const original = (await lepoly.call('GET', `${base}/download`, { query: { file: 'original' } })).data;
    const name = original?.fileName ?? fileNameFromUrl(original?.url ?? '', '');
    if (!original?.url || !(viewable(name) || packedGlb(name))) {
      throw new ApiError(
        'lepoly',
        409,
        'EXPORT_NOT_READY',
        `lepoly hasn’t made a GLB of this version yet, and its original${name ? ` (${extname(name)})` : ''} can’t be shown here. In the lepoly tab, open the model and use Get GLB on this version, then view it again.`,
      );
    }
    link = original;
    kind = 'original';
  }
  return { link, kind, versionId, versionNumber };
}

/**
 * A model's Sketchfab viewer settings, as the computer's viewer and the phone remote both read them:
 * lookup(uid) → { options } | { options: null, reason, none }. Never throws. One Sketchfab call per
 * model per 10 minutes (an answer, a refusal or a failure alike); "not connected" isn't kept.
 * `get()` returns { session } as for createViewerRoutes.
 */
export function sketchfabScenes({ get, now = () => Date.now() }) {
  const kept = new Map(); // uid → { at, body }
  return async function lookup(uid) {
    const hit = kept.get(uid);
    if (hit && hit.at > now() - 600_000) return hit.body;
    const { session } = get();
    if (!session.sketchfab) return { options: null, reason: 'Sketchfab is not connected.' };
    let body;
    try {
      const options = await session.sketchfab.viewerOptions(uid, { signal: AbortSignal.timeout(8000) });
      body = options ? { options } : { options: null, reason: 'none', none: true };
    } catch (error) {
      const why = error instanceof ApiError && error.status === 404 ? 'Sketchfab has no settings for this model.' : 'Sketchfab didn’t send this model’s settings.';
      body = { options: null, reason: why, none: error instanceof ApiError && error.status === 404 };
    }
    kept.set(uid, { at: now(), body });
    return body;
  };
}

/**
 * The viewer's routes. `get()` returns { session, migrator, lepoly }: the server's live state (lepoly:
 * the lepoly client of whatever is connected, the move's or a lepoly source or destination).
 * `scenes` is the Sketchfab settings lookup (sketchfabScenes), shared with the phone remote.
 * Resolves true when it answered the request.
 */
export function createViewerRoutes({ get, scenes = sketchfabScenes({ get }) }) {
  const inflight = new Map(); // uid → Promise: one Sketchfab download per model at a time

  function fail(res, error) {
    if (res.headersSent) return res.destroy(error);
    const status = error instanceof ApiError ? (error.status >= 400 && error.status < 600 ? error.status : 502) : 500;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: error instanceof ApiError ? error.toJSON() : { code: 'ERROR', message: error.message } }));
  }

  function connected() {
    const { session, migrator } = get();
    if (!session.sketchfab || !session.lepoly || !migrator) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect Sketchfab and lepoly first.');
    return { session, migrator };
  }

  async function entryOf(migrator, uid) {
    await migrator.loadManifest();
    return migrator.manifest.items[uid] ?? null;
  }

  function sendFile(res, file, headers) {
    res.writeHead(200, {
      'content-type': VIEWABLE[extname(file.path).toLowerCase()] ?? 'application/octet-stream',
      'content-length': file.size,
      'cache-control': 'no-store',
      ...headers,
    });
    const stream = createReadStream(file.path);
    stream.on('error', (error) => res.destroy(error));
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  async function viewSketchfab(res, uid) {
    const { session, migrator } = connected();
    const local = await localOriginal(migrator, uid);
    if (local) return sendFile(res, local, { 'x-view-origin': 'local' });
    if (inflight.has(uid)) {
      // Someone is already fetching it (the other side of a comparison, a double click): wait, then read the copy.
      await inflight.get(uid).catch(() => {});
      const copy = await localOriginal(migrator, uid);
      if (copy) return sendFile(res, copy, { 'x-view-origin': 'local' });
    }
    let done;
    const promise = new Promise((resolve, reject) => (done = { resolve, reject }));
    promise.catch(() => {});
    inflight.set(uid, promise);
    try {
      await streamFromSketchfab(res, session, migrator, uid);
      done.resolve();
    } catch (error) {
      done.reject(error);
      throw error;
    } finally {
      inflight.delete(uid);
    }
  }

  async function streamFromSketchfab(res, session, migrator, uid) {
    // Sketchfab limits these links: one request here, and the file is kept so the next view is local.
    const links = await session.sketchfab.downloadLinks(uid);
    const glb = links.glb;
    if (!glb?.url) throw new ApiError('Sketchfab', 404, 'NO_GLB', 'Sketchfab has no GLB of this model, so it can’t be shown here.');
    const model = session.models?.find((m) => m.uid === uid);
    const dir = model ? migrator.modelDir(model) : join(migrator.outDir, 'models', `${safeName('model')}-${uid.slice(0, 8)}`);
    let fileName = fileNameFromUrl(glb.url, 'model.glb');
    if (extname(fileName).toLowerCase() !== '.glb') fileName = 'model.glb';
    const target = join(dir, fileName);
    const part = `${target}.view.part`;
    const response = await fetch(glb.url);
    if (!response.ok || !response.body) throw new ApiError('Sketchfab', response.status, `HTTP_${response.status}`, `The download from Sketchfab failed (${response.status}).`);
    const total = Number(response.headers.get('content-length')) || glb.size || 0;
    await mkdir(dir, { recursive: true });
    const source = Readable.fromWeb(response.body);
    const file = createWriteStream(part);
    res.writeHead(200, {
      'content-type': VIEWABLE['.glb'],
      ...(total ? { 'content-length': total } : {}),
      'cache-control': 'no-store',
      'x-view-origin': 'sketchfab',
    });
    // The copy keeps going if the viewer is closed half-way: the link is spent either way.
    res.on('close', () => !res.writableFinished && source.unpipe(res));
    source.on('error', (error) => {
      file.destroy(error);
      res.destroy(error);
    });
    source.pipe(file);
    source.pipe(res);
    try {
      await finished(file);
      const { size } = await stat(part);
      if (total && size !== total) throw new ApiError('Sketchfab', 0, 'DOWNLOAD_INCOMPLETE', 'The download from Sketchfab ended early.');
      await rename(part, target);
    } catch (error) {
      await rm(part, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function viewManifestFile(res, uid, which) {
    const { migrator } = connected();
    const entry = await entryOf(migrator, uid);
    const file = which === 'held-back' ? entry?.heldBack?.file : entry?.localFile;
    if (!file) {
      throw which === 'held-back'
        ? new ApiError('app', 404, 'NOTHING_HELD_BACK', 'This model has no full-quality file waiting on this computer.')
        : new ApiError('app', 404, 'NO_LOCAL_COPY', 'No copy of this model was kept on this computer.');
    }
    if (!viewable(file)) throw new ApiError('app', 415, 'NOT_VIEWABLE', `The copy on this computer is a ${extname(file) || 'file'} the viewer can’t open; it shows GLB and glTF.`);
    const found = await confined(migrator.outDir, file);
    if (!found) throw new ApiError('app', 404, 'FILE_MISSING', 'The file is no longer in the export folder.');
    sendFile(res, found, { 'x-view-origin': 'local' });
  }

  async function viewLepoly(req, res, assetId, versionWanted) {
    const { session, lepoly: connectedLepoly, lepolyOf } = get();
    // ?side=source|destination: that side's lepoly account (lepoly → lepoly has two).
    const side = new URL(req.url, 'http://localhost').searchParams.get('side');
    const lepoly = (side && lepolyOf?.(side)) || (session.lepoly ?? connectedLepoly);
    if (!lepoly) throw new ApiError('app', 401, 'NOT_CONNECTED', 'Connect lepoly first.');
    const { link, kind, versionId } = await lepolyLink(lepoly, assetId, versionWanted);
    if (!link?.url) throw new ApiError('lepoly', 502, 'NO_DOWNLOAD', 'lepoly gave no download link for this version.');
    const controller = new AbortController();
    res.on('close', () => !res.writableFinished && controller.abort());
    let upstream;
    try {
      upstream = await fetch(link.url, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) return;
      throw new ApiError('lepoly storage', 0, 'NETWORK_ERROR', `Could not reach lepoly’s storage: ${error.cause?.code ?? error.message}`);
    }
    if (!upstream.ok || !upstream.body) throw new ApiError('lepoly storage', upstream.status, `HTTP_${upstream.status}`, `lepoly’s storage refused the download (${upstream.status}).`);
    let name = link.fileName ?? fileNameFromUrl(link.url, kind === 'glb' ? 'model.glb' : 'model');
    let body = Readable.fromWeb(upstream.body);
    let length = Number(upstream.headers.get('content-length')) || link.sizeBytes || 0;
    const headers = { 'x-view-origin': 'lepoly', 'x-view-file': kind, 'x-view-version': versionId };
    if (packedGlb(name)) {
      // Unpacked on the way through; its size is only known at the end.
      const entry = await openZipEntry(body);
      if (!viewable(entry.name)) {
        body.destroy();
        throw new ApiError('lepoly', 409, 'EXPORT_NOT_READY', `lepoly hasn’t made a GLB of this version yet, and its original holds ${entry.name}, which can’t be shown here. In the lepoly tab, open the model and use Get GLB on this version, then view it again.`);
      }
      name = entry.name;
      body = entry.stream;
      length = 0;
      headers['x-view-packed-bytes'] = String(Number(upstream.headers.get('content-length')) || link.sizeBytes || '');
      if (entry.size) headers['x-view-expected-bytes'] = String(entry.size); // for the progress bar only
    }
    res.writeHead(200, {
      'content-type': VIEWABLE[extname(name).toLowerCase()] ?? VIEWABLE['.glb'],
      ...(length ? { 'content-length': length } : {}),
      'cache-control': 'no-store',
      ...headers,
    });
    body.on('error', (error) => res.destroy(error));
    body.pipe(res);
  }

  /** Always answers 200: the viewer shows the default look, with a note, when settings can't be had. */
  async function viewSketchfabScene(res, uid) {
    const body = await scenes(uid);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  return async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/view/')) return false;
    try {
      if (req.method !== 'GET') throw new ApiError('app', 405, 'METHOD_NOT_ALLOWED', 'The viewer only reads.');
      const parts = url.pathname.slice('/api/view/'.length).split('/');
      const [kind, a, b] = parts;
      if (kind === 'sketchfab' && parts.length === 3 && b === 'scene') {
        if (!SKETCHFAB_UID.test(a)) throw new ApiError('app', 400, 'BAD_ID', 'That is not a Sketchfab model id.');
        await viewSketchfabScene(res, a.toLowerCase());
      } else if (['sketchfab', 'held-back', 'local'].includes(kind) && parts.length === 2) {
        if (!SKETCHFAB_UID.test(a)) throw new ApiError('app', 400, 'BAD_ID', 'That is not a Sketchfab model id.');
        if (kind === 'sketchfab') await viewSketchfab(res, a.toLowerCase());
        else await viewManifestFile(res, a.toLowerCase(), kind);
      } else if (kind === 'lepoly' && parts.length === 3) {
        if (!LEPOLY_ID.test(a) || !(LEPOLY_ID.test(b) || b === 'current')) throw new ApiError('app', 400, 'BAD_ID', 'That is not a lepoly asset or version id.');
        await viewLepoly(req, res, a, b);
      } else {
        throw new ApiError('app', 404, 'NOT_FOUND', 'No such model source.');
      }
    } catch (error) {
      fail(res, error);
    }
    return true;
  };
}
