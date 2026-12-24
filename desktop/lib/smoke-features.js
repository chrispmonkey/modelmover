// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The smoke test's feature checks: each thing the app can load is used for real, so a package that
// lacks a dependency, a decoder or a file fails here and not on someone's computer.

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { connect } from 'node:tls';
import { createServer } from 'node:https';
import { extname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DRACO_GLB, KTX2_GLB } from './smoke-fixtures.js';

/** A flat grid of `n`×`n` squares with a `size`px PNG and JPEG texture, as a Document. */
async function gridModel({ n = 40, size = 512 } = {}) {
  const [{ Document }, { default: sharp }] = await Promise.all([import('@gltf-transform/core'), import('sharp')]);
  const document = new Document();
  const buffer = document.createBuffer();
  const accessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let y = 0; y <= n; y++) {
    for (let x = 0; x <= n; x++) {
      positions.push(x / n, y / n, 0);
      uvs.push(x / n, y / n);
      if (x < n && y < n) {
        const i = y * (n + 1) + x;
        indices.push(i, i + 1, i + n + 2, i, i + n + 2, i + n + 1);
      }
    }
  }
  const pixels = Buffer.alloc(size * size * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7 + Math.floor(i / size)) % 256;
  const image = () => sharp(pixels, { raw: { width: size, height: size, channels: 3 } });
  const texture = async (format) => document.createTexture(format).setImage(new Uint8Array(await image()[format]().toBuffer())).setMimeType(`image/${format}`);
  const material = document.createMaterial('grid').setBaseColorTexture(await texture('png')).setEmissiveTexture(await texture('jpeg'));
  const primitive = document
    .createPrimitive()
    .setMaterial(material)
    .setAttribute('POSITION', accessor('VEC3', new Float32Array(positions)))
    .setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array(uvs)))
    .setIndices(accessor('SCALAR', new Uint16Array(indices)));
  document.createScene().addChild(document.createNode().setMesh(document.createMesh().addPrimitive(primitive)));
  return document;
}

/** The engine's own optimizer on a textured model; resolves with the optimized GLB and the numbers. */
async function optimize(engineRoot, dir) {
  const [{ NodeIO }, { default: sharp }, { optimizeGlb, optimizerAvailable }] = await Promise.all([
    import('@gltf-transform/core'),
    import('sharp'),
    import(pathToFileURL(join(engineRoot, 'src', 'optimize.js')).href),
  ]);
  if (!optimizerAvailable()) throw new Error('the engine cannot find the optimizer packages');
  const input = join(dir, 'grid.glb');
  const output = join(dir, 'grid.optimized.glb');
  await new NodeIO().write(input, await gridModel());
  const result = await optimizeGlb(input, output, { textureSize: 128 });
  const textures = (await new NodeIO().read(output)).getRoot().listTextures();
  const widths = await Promise.all(textures.map(async (t) => (await sharp(Buffer.from(t.getImage())).metadata()).width));
  const detail = { ...result, textureWidths: widths };
  const ok = result.trianglesBefore === 3200 && result.trianglesAfter < result.trianglesBefore && result.outputBytes < result.inputBytes && widths.length === 2 && widths.every((w) => w === 128);
  return { ok, detail, glb: await readFile(output) };
}

async function meshoptModel() {
  const [{ NodeIO }, { EXTMeshoptCompression }, { MeshoptEncoder }] = await Promise.all([import('@gltf-transform/core'), import('@gltf-transform/extensions'), import('meshoptimizer')]);
  await MeshoptEncoder.ready;
  const document = await gridModel({ n: 8, size: 16 });
  document.createExtension(EXTMeshoptCompression).setRequired(true);
  return Buffer.from(await new NodeIO().registerExtensions([EXTMeshoptCompression]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).writeBinary(document));
}

/** Opens a GLB in the app's own 3D viewer, in the page, and says what arrived. */
const viewerScript = (base64) => `(async () => {
  const bytes = Uint8Array.from(atob('${base64}'), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
  const { openViewer } = await import('/viewer.js');
  const viewer = await openViewer({ title: 'Smoke test', instant: true, sources: [{ id: 'smoke', label: 'Smoke test', url }] });
  const slot = viewer.a;
  const until = Date.now() + 20000;
  while (Date.now() < until && slot && slot.state !== 'ready' && slot.state !== 'error') await new Promise((r) => setTimeout(r, 100));
  let meshes = 0, textured = 0;
  slot?.model?.traverse((o) => {
    if (!o.isMesh) return;
    meshes += 1;
    const map = o.material?.map;
    if (map && (map.image?.width || map.mipmaps?.length)) textured += 1;
  });
  const out = { state: slot?.state ?? 'no 3D view', meshes, textured, message: (slot?.state === 'ready' ? '' : viewer.root?.textContent?.slice(0, 300)) };
  viewer.close({ instant: true });
  URL.revokeObjectURL(url);
  return out;
})()`;

/** What the phone remote needs of this runtime's crypto: its certificate, TLS 1.3 and its envelope. */
async function remoteCrypto(engineRoot) {
  const load = (file) => import(pathToFileURL(join(engineRoot, 'src', file)).href);
  const [{ selfSignedCertificate, pinOf }, envelope] = await Promise.all([load('x509.js'), load('remote-envelope.js')]);
  const computer = envelope.newKeyPair();
  const phone = envelope.newKeyPair();
  const shared = { code: '123456', deviceId: 'smoke-device', computerPublicKey: computer.publicKey, phonePublicKey: phone.publicKey };
  const mine = envelope.deriveKeys({ privateKey: computer.privateKey, peerPublicKey: phone.publicKey, ...shared });
  const theirs = envelope.deriveKeys({ privateKey: phone.privateKey, peerPublicKey: computer.publicKey, ...shared });
  const header = { kid: 'smoke-device', dir: 'd2p', seq: 1 };
  if (envelope.open(theirs.d2p, envelope.seal(mine.d2p, header, { hello: true })).hello !== true) throw new Error('the envelope did not open');
  const cert = selfSignedCertificate();
  const server = createServer({ key: cert.keyPem, cert: cert.certPem, minVersion: 'TLSv1.3' }, (_req, res) => res.end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port: server.address().port, rejectUnauthorized: false, minVersion: 'TLSv1.3' }, () => {
        const protocol = socket.getProtocol();
        const pinned = pinOf(socket.getPeerCertificate().raw) === cert.pin;
        socket.end();
        pinned ? resolve(protocol) : reject(new Error('the certificate is not the one made'));
      });
      socket.on('error', reject);
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function webFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await webFiles(path, base)));
    else if (!['.md', ''].includes(extname(entry.name))) out.push(relative(base, path).split(sep).join('/'));
  }
  return out;
}

/** `run` evaluates script in the app's page; `check(name, fn)` records fn's { ok, detail }. */
export async function featureChecks({ run, check, engineRoot, scratch, packaged, resourcesPath }) {
  await mkdir(scratch, { recursive: true });
  await check('the engine says it can optimize', async () => {
    const optimizer = await run(`fetch('/api/session').then((r) => r.json()).then((s) => s.optimizer)`);
    return { ok: optimizer === true, detail: optimizer };
  });
  let optimized = null;
  await check('a textured model is optimized (simplified, textures resized)', async () => {
    const { glb, ...result } = await optimize(engineRoot, scratch);
    optimized = glb;
    return result;
  });
  const models = [
    ['the optimized model', async () => optimized, true],
    ['a Meshopt-compressed model', meshoptModel, true],
    ['a Draco-compressed model', async () => Buffer.from(DRACO_GLB, 'base64'), false],
    ['a model with a KTX2 (Basis) texture', async () => Buffer.from(KTX2_GLB, 'base64'), true],
  ];
  for (const [what, make, textured] of models) {
    await check(`the 3D viewer shows ${what}`, async () => {
      const glb = await make();
      if (!glb) return { ok: false, detail: 'no model: optimizing failed' };
      const seen = await run(viewerScript(glb.toString('base64')));
      return { ok: seen.state === 'ready' && seen.meshes > 0 && (!textured || seen.textured > 0), detail: seen };
    });
  }
  await check('the viewer’s photographed lighting loads', async () => {
    const files = (await readdir(join(engineRoot, 'web', 'env'))).filter((f) => f.endsWith('.hdr'));
    const widths = await run(`import('/vendor/three/examples/jsm/loaders/HDRLoader.js').then(({ HDRLoader }) => Promise.all(${JSON.stringify(files)}.map((f) => new HDRLoader().loadAsync('/env/' + f).then((t) => t.image.width))))`);
    return { ok: files.length > 0 && widths.every((w) => w > 0), detail: { files, widths } };
  });
  await check('every page, script and picture of the app is served', async () => {
    const files = await webFiles(join(engineRoot, 'web'));
    const bad = await run(`Promise.all(${JSON.stringify(files)}.map((f) => fetch('/' + f).then((r) => (r.ok ? null : f + ' ' + r.status)))).then((all) => all.filter(Boolean))`);
    return { ok: files.length > 30 && bad.length === 0, detail: { files: files.length, bad } };
  });
  await check('every help page loads', async () => {
    const help = await run(`fetch('/api/help?full=1').then(async (r) => ({ status: r.status, body: await r.json() }))`);
    const articles = Array.isArray(help.body) ? help.body : [];
    return { ok: help.status === 200 && articles.length > 30 && articles.every((a) => a.markdown?.length > 100), detail: { status: help.status, articles: articles.length } };
  });
  await check('the phone remote’s certificate, TLS 1.3 and envelope work', async () => ({ ok: true, detail: await remoteCrypto(engineRoot) }));
  if (packaged) {
    await check('the updater and the licences are in the package', async () => {
      const { default: updater } = await import('electron-updater');
      const licences = join(resourcesPath, 'licenses', 'THIRD-PARTY-LICENSES.txt');
      const size = existsSync(licences) ? (await stat(licences)).size : 0;
      return { ok: Boolean(updater.autoUpdater) && size > 40000, detail: { licences: size } };
    });
  }
}
