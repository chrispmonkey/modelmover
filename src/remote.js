// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Phone remote: a phone on the same Wi-Fi watches and controls copies running on this computer.
// The contract is modelmover-remote/1 (docs/remote-protocol.md; schemas in ./remote-schema.js).
//
// - Off by default. Turned on from the app (Accounts → Phone remote), `modelmover --remote` or
//   `modelmover remote on`; the choice is kept, so it comes back on with the app.
// - Its own listener, separate from the app's 127.0.0.1 server: HTTPS (TLS 1.3 only) on this
//   computer's local network addresses (10.x, 172.16–31.x, 192.168.x), never 0.0.0.0. Connections
//   from anywhere else are closed before TLS starts.
// - The certificate is self-signed (./x509.js), made the first time and kept in the per-user state
//   folder (remote/key.pem, mode 0600). The phone pins its SHA-256, read from the pairing QR code.
// - Pairing: the computer makes a one-time offer (2 minutes, single use) shown as a QR code:
//   modelmover://pair?v=1&h=<address>&p=<port>&fp=<pin>&c=<code>&o=<offer>&e=<expiry>&n=<name>
//   The phone connects, checks the pin before sending anything, and sends the code inside that TLS
//   connection (POST /v1/pair). Only a hash of the code is kept. The phone gets a device id and a
//   long random token; only the token's SHA-256 is kept. Tries are rate-limited, and three wrong
//   codes cancel the offer.
// - The remote API is a short, fixed list of routes (ENDPOINTS). It names platforms (never accounts,
//   keys or anything about keys), lists the source's models, starts / pauses / resumes / stops a copy
//   with the options the app already checks, streams progress (server-sent events) and lists recent
//   runs. Nothing else of the app is reachable: every other path is 404.
// - Revoking a device removes it and closes its connections at once, also when another process (the
//   CLI, the MCP server) revoked it: the files are watched.
// - An audit log (remote/audit.log, JSON lines, no secrets) records pairing, revoking and every action.
//
// Files in <state folder>/remote/ (folder 0700, files 0600):
//   config.json   { enabled, port, computerId }
//   key.pem, cert.pem
//   devices.json  paired phones: id, name, token hash, envelope keys (for a future relay)
//   offers.json   pairing offers: id, SHA-256 of the code, expiry, used / cancelled
//   listener.json while listening: pid, port, addresses, pin (so `modelmover remote pair` can make an offer)
//   runs.json     the last 20 runs, as the remote shows them
//   audit.log     what happened

import { EventEmitter } from 'node:events';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unwatchFile, watchFile, writeFileSync, appendFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createServer } from 'node:https';
import { hostname, networkInterfaces } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { X509Certificate } from 'node:crypto';
import { selfSignedCertificate, pinOfPem } from './x509.js';
import { deriveKeys, isPublicKey, newKeyPair, open as openEnvelope } from './remote-envelope.js';
import { projectAccountResult, projectAccounts, projectCheck, projectDryRun, projectHelpArticle, projectHelpIndex, projectPlan, projectRestore, projectSwitchPlan, projectVerdict, projectWindow, FOLDER_PROVIDERS } from './remote-views.js';
import { ENDPOINTS, ENVELOPE_ALG, ERRORS, PROTOCOL, PROTOCOLS, SCHEMAS, URI_SCHEME } from './remote-schema.js';
import { schemaProblems } from './json-schema.js';
import { openZipEntry } from './viewer.js';
import { plainText } from './util.js';
import { SCENE_FORMAT, fromSketchfabOptions } from '../web/sketchfab-scene.js';

export const DEFAULT_REMOTE_PORT = 47470;
export const OFFER_TTL_MS = 2 * 60 * 1000;
export const MAX_DEVICES = 20;
const accountIdOrNull = (id) => (typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null);
const MAX_BODY = 16 * 1024;
const WRONG_CODES_PER_OFFER = 3;
// Sliding windows: [limit, window in ms].
export const LIMITS = {
  pairPerAddress: [10, 60_000], // any pairing try, per phone address
  pairFailuresPerAddress: [5, 60_000], // wrong codes, per address
  pairFailures: [20, 60_000], // wrong codes, from anywhere
  authFailuresPerAddress: [20, 60_000], // wrong device tokens, per address
  accountChangesPerDevice: [10, 60_000], // account actions (accounts scope), per phone
};
/** Scopes a phone can be given on the computer, beyond watching and running copies. */
export const SCOPES = ['accounts'];
// Credential fields that aren't secret (an S3 bucket, a region): not hidden from answers.
const PLAIN_FIELDS = new Set(['path', 'endpoint', 'region', 'bucket', 'prefix']);
const MAX_STREAMS_PER_DEVICE = 3;
const MAX_STREAMS = 32;
/** Connections at once from one address. A phone uses a few; this stops one device holding them all. */
export const MAX_CONNECTIONS_PER_ADDRESS = 16;
const HANDSHAKE_MS = 10_000;
// A phone that stops reading its events is dropped past this much unsent (it reconnects).
const MAX_STREAM_BACKLOG = 8 * 1024 * 1024;

// ---- addresses ----------------------------------------------------------------------------------

/** IPv4 as a number, or null. */
function ipv4(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text ?? ''));
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return parts;
}

/** A private (RFC 1918) IPv4 address: where a phone on the same Wi-Fi is. */
export function isPrivateIPv4(address) {
  const p = ipv4(address);
  if (!p) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

/**
 * Whether a peer is on the local network: private IPv4, link-local, loopback (the tests, and a phone
 * emulator on this computer), or the IPv6 equivalents. Everything else is closed at once.
 */
export function isLanAddress(address) {
  let a = String(address ?? '').toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  const p = ipv4(a);
  if (p) return isPrivateIPv4(a) || p[0] === 127 || (p[0] === 169 && p[1] === 254);
  if (a === '::1') return true;
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

/** This computer's local network addresses (IPv4, private), from its network interfaces. */
export function lanAddresses(interfaces = networkInterfaces()) {
  const out = [];
  for (const list of Object.values(interfaces ?? {})) for (const i of list ?? []) if ((i.family === 'IPv4' || i.family === 4) && !i.internal && isPrivateIPv4(i.address)) out.push(i.address);
  return [...new Set(out)].slice(0, 8);
}

/** The computer's name for the phone: the host name without ".local", 64 characters at most. */
export const computerName = (name = hostname()) => plainText(String(name || 'Computer').replace(/\.local\.?$/i, '')).slice(0, 64) || 'Computer';

// ---- the pairing URI ----------------------------------------------------------------------------

/** The QR code's text. */
export function pairingUri({ hosts, port, pin, code, offer, expiresAt, name }) {
  const q = new URLSearchParams();
  q.set('v', '1');
  for (const h of hosts) q.append('h', h);
  q.set('p', String(port));
  q.set('fp', pin);
  q.set('c', code);
  q.set('o', offer);
  q.set('e', String(Math.floor(expiresAt / 1000)));
  if (name) q.set('n', name);
  return `${URI_SCHEME}://pair?${q}`;
}

/** A pairing URI read back, as SCHEMAS.pairingUri describes; null when it isn't one. */
export function parsePairingUri(text) {
  let url;
  try {
    url = new URL(String(text));
  } catch {
    return null;
  }
  if (url.protocol !== `${URI_SCHEME}:` || url.hostname !== 'pair') return null;
  const q = url.searchParams;
  const one = (k) => (q.getAll(k).length === 1 ? q.get(k) : undefined);
  const value = { v: one('v'), h: q.getAll('h'), p: Number(one('p')), fp: one('fp'), c: one('c'), o: one('o'), e: Number(one('e')) };
  if (one('n') !== undefined) value.n = one('n');
  for (const k of Object.keys(value)) if (value[k] === undefined) delete value[k];
  return schemaProblems(SCHEMAS.pairingUri, value).length ? null : value;
}

/** A pin (base64url SHA-256) as people compare it: the first 8 bytes in hex pairs. */
export const pinWords = (pin) => Buffer.from(String(pin ?? ''), 'base64url').subarray(0, 8).toString('hex').toUpperCase().match(/../g)?.join(':') ?? '';

// ---- files ------------------------------------------------------------------------------------

const sha256 = (text) => createHash('sha256').update(String(text)).digest();
const newId = () => randomBytes(16).toString('base64url');

function readJsonSync(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

let tmpCount = 0;
/** Writes a file only this user can read, atomically (a temporary file, then a rename). */
function writePrivate(path, text) {
  const tmp = `${path}.${process.pid}.${++tmpCount}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600); // the mode above is masked by the umask; this isn't
  renameSync(tmp, path);
}

/** The remote's files (see the top of this file). Synchronous: they are small and rarely written. */
export class RemoteStore {
  constructor(dir) {
    this.dir = resolve(dir);
    this.paths = Object.fromEntries(['config.json', 'key.pem', 'cert.pem', 'devices.json', 'offers.json', 'listener.json', 'runs.json', 'audit.log'].map((f) => [f.replace(/\..*$/, ''), join(this.dir, f)]));
    this.cache = { devices: null, devicesMtime: -1 };
  }

  ensureDir() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.dir, 0o700);
    } catch {}
  }

  config() {
    const c = readJsonSync(this.paths.config) ?? {};
    return { enabled: c.enabled === true, port: Number.isInteger(c.port) ? c.port : null, computerId: typeof c.computerId === 'string' ? c.computerId : null };
  }

  setConfig(changes) {
    this.ensureDir();
    const next = { ...this.config(), ...changes };
    next.computerId ??= newId();
    writePrivate(this.paths.config, JSON.stringify(next, null, 2));
    return next;
  }

  computerId() {
    return this.config().computerId ?? this.setConfig({}).computerId;
  }

  /** The certificate and key, made the first time. { keyPem, certPem, pin, fingerprint256 }. */
  certificate() {
    if (existsSync(this.paths.key) && existsSync(this.paths.cert)) {
      try {
        const keyPem = readFileSync(this.paths.key, 'utf8');
        const certPem = readFileSync(this.paths.cert, 'utf8');
        const x = new X509Certificate(certPem);
        return { keyPem, certPem, pin: pinOfPem(certPem), fingerprint256: x.fingerprint256 };
      } catch {
        // Unreadable: make a new one (phones paired with the old one must pair again).
      }
    }
    this.ensureDir();
    const made = selfSignedCertificate();
    writePrivate(this.paths.key, made.keyPem);
    writePrivate(this.paths.cert, made.certPem);
    return { keyPem: made.keyPem, certPem: made.certPem, pin: made.pin, fingerprint256: made.fingerprint256 };
  }

  hasCertificate() {
    return existsSync(this.paths.cert);
  }

  /** Paired devices, read again whenever the file changed (another process may have revoked one). */
  devices() {
    let mtime = -1;
    try {
      mtime = statSync(this.paths.devices).mtimeMs;
    } catch {}
    if (mtime !== this.cache.devicesMtime || !this.cache.devices) {
      const data = readJsonSync(this.paths.devices);
      this.cache.devices = Array.isArray(data?.devices) ? data.devices.filter((d) => d && typeof d.id === 'string' && typeof d.tokenHash === 'string').map((d) => ({ ...d, name: plainText(d.name), app: d.app ? plainText(d.app) : d.app })) : [];
      this.cache.devicesMtime = mtime;
    }
    return this.cache.devices;
  }

  /** Changes the devices as they are on disk now, so another process's change isn't undone. */
  changeDevices(change) {
    this.ensureDir();
    this.cache.devicesMtime = -1;
    const next = change(this.devices().map((d) => ({ ...d })));
    writePrivate(this.paths.devices, JSON.stringify({ version: 1, devices: next }, null, 2));
    this.cache.devicesMtime = -1;
    return next;
  }

  offers() {
    const data = readJsonSync(this.paths.offers);
    return Array.isArray(data?.offers) ? data.offers : [];
  }

  changeOffers(change, now = Date.now()) {
    this.ensureDir();
    // Offers gone for over 10 minutes are dropped: their hash is of no use to anyone.
    const kept = this.offers().filter((o) => now - Date.parse(o.expiresAt) < 10 * 60 * 1000);
    const next = change(kept.map((o) => ({ ...o })));
    writePrivate(this.paths.offers, JSON.stringify({ version: 1, offers: next }, null, 2));
    return next;
  }

  listener() {
    const l = readJsonSync(this.paths.listener);
    if (!l || !Number.isInteger(l.pid)) return null;
    try {
      process.kill(l.pid, 0); // still running?
    } catch (error) {
      if (error.code === 'ESRCH') return null;
    }
    return l;
  }

  setListener(info) {
    if (info) {
      this.ensureDir();
      writePrivate(this.paths.listener, JSON.stringify(info, null, 2));
    } else if (readJsonSync(this.paths.listener)?.pid === process.pid) rmSync(this.paths.listener, { force: true });
  }

  runs() {
    const data = readJsonSync(this.paths.runs);
    return Array.isArray(data?.runs) ? data.runs : [];
  }

  saveRuns(runs) {
    this.ensureDir();
    writePrivate(this.paths.runs, JSON.stringify({ version: 1, runs: runs.slice(0, 20) }, null, 2));
  }

  /** One line in the audit log. Never a code, token or key: only what happened, to which device, from where. */
  audit(event, fields = {}) {
    try {
      this.ensureDir();
      try {
        if (statSync(this.paths.audit).size > 1_000_000) renameSync(this.paths.audit, `${this.paths.audit}.1`);
      } catch {}
      appendFileSync(this.paths.audit, `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`, { mode: 0o600 });
    } catch {
      // An audit line that can't be written must not stop the remote.
    }
  }

  auditLines() {
    try {
      return readFileSync(this.paths.audit, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  }
}

/** A device as the computer lists it (never its token's hash or its keys). */
export const publicDevice = (d, connected = false) => ({
  id: d.id,
  name: d.name,
  platform: d.platform ?? 'other',
  app: d.app ?? null,
  pairedAt: d.pairedAt ?? null,
  lastSeenAt: d.lastSeenAt ?? null,
  connected,
  scopes: scopesOf(d),
  // Scopes the phone asked for and nobody has answered yet: the app shows "Allow" next to it.
  requested: Object.keys(d.requested ?? {}).filter((s) => SCOPES.includes(s) && !scopesOf(d).includes(s)),
});
const scopesOf = (d) => (Array.isArray(d?.scopes) ? d.scopes.filter((s) => SCOPES.includes(s)) : []);

/**
 * Gives a paired phone a scope, or takes it back (on the computer only: the app's Phone remote section).
 * Returns the device, or null when no device has that id.
 */
export function setDeviceScope(store, deviceId, scope, on, { by = 'app' } = {}) {
  if (!SCOPES.includes(scope)) throw new RemoteError('BAD_REQUEST', `No such scope: ${scope}.`);
  let found = null;
  store.changeDevices((list) =>
    list.map((d) => {
      if (d.id !== deviceId) return d;
      const scopes = new Set(scopesOf(d));
      if (on) scopes.add(scope);
      else scopes.delete(scope);
      const requested = { ...(d.requested ?? {}) };
      delete requested[scope];
      found = { ...d, scopes: [...scopes], requested };
      return found;
    }),
  );
  if (found) store.audit(on ? 'scope-granted' : 'scope-removed', { device: found.id, name: found.name, scope, by });
  return found;
}

/** Makes a one-time pairing offer in `store`. The code is returned once and only its hash is kept. */
export function makeOffer(store, { by = 'app', now = Date.now() } = {}) {
  const code = randomBytes(32).toString('base64url');
  const offer = { id: newId(), codeHash: sha256(code).toString('hex'), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + OFFER_TTL_MS).toISOString(), by, failures: 0, usedAt: null, cancelled: null };
  // One live offer at a time: a new one replaces any still open.
  store.changeOffers((list) => [...list.map((o) => (o.usedAt || o.cancelled || Date.parse(o.expiresAt) <= now ? o : { ...o, cancelled: 'replaced' })), offer], now);
  store.audit('offer-created', { offer: offer.id, by, expiresAt: offer.expiresAt });
  return { id: offer.id, code, expiresAt: Date.parse(offer.expiresAt) };
}

/** Cancels every open offer. */
export function cancelOffers(store, { by = 'app', now = Date.now() } = {}) {
  let cancelled = 0;
  store.changeOffers((list) => list.map((o) => (o.usedAt || o.cancelled || Date.parse(o.expiresAt) <= now ? o : (cancelled++, { ...o, cancelled: 'cancelled' }))), now);
  if (cancelled) store.audit('offer-cancelled', { by });
  return cancelled;
}

/** Removes a paired device by id (or its exact name, when only one has it). Returns it, or null. */
export function revokeDevice(store, which, { by = 'app' } = {}) {
  const list = store.devices();
  let device = list.find((d) => d.id === which);
  if (!device) {
    const named = list.filter((d) => d.name.toLowerCase() === String(which ?? '').toLowerCase());
    if (named.length === 1) [device] = named;
  }
  if (!device) return null;
  store.changeDevices((devices) => devices.filter((d) => d.id !== device.id));
  store.audit('revoked', { device: device.id, name: device.name, by });
  return device;
}

// ---- rate limits ----------------------------------------------------------------------------------

export class RateLimiter {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.hits = new Map();
  }

  /** Seconds until `key` may go again under [limit, windowMs], or 0 when it may now. Doesn't count. */
  wait(key, [limit, windowMs]) {
    const now = this.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    this.hits.set(key, list);
    if (list.length < limit) return 0;
    return Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
  }

  hit(key) {
    if (this.hits.size > 10_000) this.hits.clear(); // a flood of addresses can't grow this for ever
    const list = this.hits.get(key) ?? [];
    list.push(this.now());
    this.hits.set(key, list);
  }
}

// ---- what the phone sees of runs, items and models ------------------------------------------------

const int = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : 0);
const intOrNull = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
const text = (s, max) => String(s ?? '').slice(0, max);
const platformOf = (p) => (p && typeof p === 'object' && p.provider ? { provider: text(p.provider, 32), name: text(p.name, 64) } : null);

export function projectRun(run, platforms = {}) {
  if (!run) return null;
  const counts = Object.fromEntries(['queued', 'downloading', 'uploading', 'processing', 'done', 'failed', 'skipped'].map((k) => [k, int(run.counts?.[k])]));
  const fromRun = (side) => (run[side]?.id ? { provider: run[side].id, name: run[side].name } : null);
  return {
    id: run.startedAt ? text(run.startedAt, 64) : null,
    status: /^[a-z-]{1,32}$/.test(run.status ?? '') ? run.status : 'idle',
    total: int(run.total),
    counts,
    totalBytes: int(run.totalBytes),
    downloadedBytes: int(run.downloadedBytes),
    uploadedBytes: int(run.uploadedBytes),
    startedAt: run.startedAt ?? null,
    finishedAt: run.finishedAt ?? null,
    blocked: run.blocked ? { code: text(run.blocked.code ?? 'BLOCKED', 64), message: text(run.blocked.explained ? `${run.blocked.explained.title}. ${run.blocked.explained.action ?? ''}`.trim() : run.blocked.message, 500) } : null,
    source: platformOf(fromRun('source') ? { provider: run.source.id, name: run.source.name } : platforms.source),
    destination: platformOf(fromRun('destination') ? { provider: run.destination.id, name: run.destination.name } : platforms.destination),
  };
}

export const projectItem = (item) => ({
  id: text(item.sourceId ?? item.uid ?? item.key, 256),
  name: text(item.name, 300),
  stage: /^[a-z-]{1,32}$/.test(item.stage ?? '') ? item.stage : 'queued',
  progress: Math.min(1, Math.max(0, Number(item.progress) || 0)),
  sizeBytes: intOrNull(item.sizeBytes),
  error: item.error ? { code: text(item.error.code ?? 'ERROR', 64), message: text(item.error.explained?.title ?? item.error.message, 500) } : null,
  url: typeof item.viewerUrl === 'string' && /^https:\/\//i.test(item.viewerUrl) && item.viewerUrl.length <= 2048 ? item.viewerUrl : null,
});

export const projectModel = (m) => ({
  id: text(m.id, 256),
  name: text(m.name, 300),
  sizeBytes: intOrNull(m.sizeBytes),
  format: m.format ? text(m.format, 32) : null,
  thumbnail: typeof m.thumbnail === 'string' && /^https:\/\//i.test(m.thumbnail) && m.thumbnail.length <= 2048 ? m.thumbnail : null,
  available: m.available !== false,
  copied: Boolean(m.copied),
  switchable: m.switchable === true,
  hasThumbnail: Boolean(m.thumbnail),
});

// ---- a model's details, files and thumbnail ---------------------------------------------------------

/** Largest model file the phone is sent (GET /v1/model/file): 200 MB. A bigger one answers TOO_LARGE. */
export const MAX_MODEL_FILE_BYTES = 200 * 1024 * 1024;
/** Largest thumbnail the phone is sent (GET /v1/model/thumbnail): 10 MB. */
export const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
/** The scene@1 HDRI presets (web/env/, the computer viewer's files), for GET /v1/env: these three only, by name. */
const ENV_FILES = { 'hdri-studio': 'studio_small_09_1k.hdr', 'hdri-overcast': 'kloofendal_overcast_puresky_1k.hdr', 'hdri-interior': 'lebombo_1k.hdr' };
/** Largest lighting environment the phone is sent (GET /v1/env): 4 MB. */
export const MAX_ENV_BYTES = 4 * 1024 * 1024;
// A catalog id is looked up among the source's models, never used as a path; it only has to be text.
const MODEL_ID = /^[^\u0000-\u001f\u007f]{1,256}$/;
const FILE_ID = /^[a-z-]{1,32}$/;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const IMAGE_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const MODEL_EXT = { '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json' };

const https = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) && u.length <= 2048 ? u : null);
const strings = (list, max, each) => (Array.isArray(list) ? list : []).filter((s) => typeof s === 'string' && s).slice(0, max).map((s) => text(s, each));
const q = (id) => encodeURIComponent(id);

/** A model as GET /v1/model shows it (SCHEMAS.modelDetailResponse), from the app's bridge.model(). */
export function projectDetail(d, id) {
  const viewable = (d.viewable ?? []).slice(0, 8).map((v) => ({
    id: v.id,
    label: text(v.label, 64),
    detail: v.detail ? text(v.detail, 200) : null,
    format: v.format === 'gltf' ? 'gltf' : 'glb',
    sizeBytes: intOrNull(v.sizeBytes),
    onComputer: Boolean(v.onComputer),
    version: Number.isInteger(v.version) && v.version > 0 ? v.version : null,
    url: `/v1/model/file?id=${q(id)}&file=${q(v.id)}`,
    // Only the Sketchfab original: the file the computer's viewer draws with Sketchfab's settings.
    scene: v.scene === true ? `/v1/model/scene?id=${q(id)}&file=${q(v.id)}` : null,
  }));
  const copy = d.copy ?? {};
  return {
    model: {
      id: text(id, 256),
      kind: d.kind === 'migrator' ? 'migrator' : 'transfer',
      name: text(d.name, 300),
      source: platformOf(d.source),
      destination: platformOf(d.destination),
      description: text(d.description, 10_000),
      author: d.author ? text(d.author, 300) : null,
      url: https(d.url),
      createdAt: typeof d.createdAt === 'string' ? text(d.createdAt, 40) : null,
      publishedAt: typeof d.publishedAt === 'string' ? text(d.publishedAt, 40) : null,
      visibility: ['public', 'private', 'draft', 'unlisted'].includes(d.visibility) ? d.visibility : null,
      faceCount: intOrNull(d.faceCount),
      vertexCount: intOrNull(d.vertexCount),
      license: d.license?.label ? { label: text(d.license.label, 200), url: https(d.license.url) } : null,
      tags: strings(d.tags, 100, 100),
      categories: strings(d.categories, 50, 100),
      collections: strings(d.collections, 100, 200),
      available: d.available !== false,
      sizeBytes: intOrNull(d.sizeBytes),
      format: d.format ? text(d.format, 32) : null,
      files: (d.files ?? []).slice(0, 200).map((f) => ({ format: f.format ? text(f.format, 32) : null, sizeBytes: intOrNull(f.sizeBytes), name: f.name ? text(f.name, 300) : null })),
      thumbnails: (d.thumbnails ?? []).filter((s) => s === 'small' || s === 'large').map((size) => ({ size, url: `/v1/model/thumbnail?id=${q(id)}${size === 'large' ? '&size=large' : ''}` })),
      switchable: Boolean(d.switchable),
      noSwitch: d.noSwitch ? text(d.noSwitch, 500) : null,
      copy: {
        status: /^[a-z-]{1,32}$/.test(copy.status ?? '') ? copy.status : 'not-copied',
        url: https(copy.url),
        copiedAt: typeof copy.copiedAt === 'string' ? text(copy.copiedAt, 40) : null,
        quality: copy.quality === 'optimized' || copy.quality === 'full' ? copy.quality : null,
        markedByHand: Boolean(copy.markedByHand),
        error: copy.error ? { code: text(copy.error.code ?? 'ERROR', 64), message: text(copy.error.message, 500) } : null,
      },
      viewable,
    },
  };
}

/** Largest scene the phone is sent (GET /v1/model/scene), as JSON: 256 KiB. A bigger one is left out, with a reason. */
export const MAX_SCENE_BYTES = 256 * 1024;
// A link of any scheme (https://, file://, data-less schemes alike) or a scheme-relative //host.
const LINK = /[a-z][a-z0-9+.-]*:\/\/|^\s*\/\//i;

/** `value` with every string that is a link, or that `secret` flags, left out (from arrays as well as objects). */
function withoutLinks(value, secret) {
  if (typeof value === 'string') return LINK.test(value) || secret(value) ? undefined : value;
  if (Array.isArray(value)) return value.map((v) => withoutLinks(v, secret)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const kept = withoutLinks(v, secret);
      if (kept !== undefined) out[k] = kept;
    }
    return out;
  }
  return value;
}

/**
 * What GET /v1/model/scene answers (SCHEMAS.sceneResponse), from the app's bridge.modelScene(): the
 * model's Sketchfab settings turned into a modelmover/scene@1 look here, with fromSketchfabOptions (the
 * computer's viewer turns them with the same function). Sketchfab's own ids go (source.uid, the
 * environment's uid), so does any string that is a link or holds a key (`secret(text)` says), and a
 * material left without its name. Never throws: what can't be sent is scene: null with a reason.
 */
export function projectScene(found, { secret = () => false, maxBytes = MAX_SCENE_BYTES } = {}) {
  const none = found?.none === true;
  if (!found?.options) {
    const reason = none || found?.reason === 'none' ? 'Sketchfab has no settings for this model.' : text(found?.reason || 'Sketchfab didn’t send this model’s settings.', 500);
    return { scene: null, reason, none };
  }
  let scene;
  try {
    scene = fromSketchfabOptions(found.options);
    if (scene?.format !== SCENE_FORMAT) throw new Error('not a scene');
  } catch {
    return { scene: null, reason: 'Sketchfab’s settings for this model couldn’t be read.', none: false };
  }
  scene.source = { kind: 'sketchfab' };
  if (scene.extras?.sketchfab) delete scene.extras.sketchfab.environmentUid;
  scene = withoutLinks(scene, secret);
  if (Array.isArray(scene.materials)) {
    scene.materials = scene.materials.filter((m) => typeof m?.name === 'string' && m.name);
    if (!scene.materials.length) delete scene.materials;
  }
  if (Buffer.byteLength(JSON.stringify(scene)) > maxBytes) return { scene: null, reason: 'This model’s Sketchfab settings are too large to send to the phone.', none: false };
  return { scene, reason: null, none: false };
}

/**
 * The byte range a Range header asks for within `size`: null (send it all: no header, a malformed
 * one or several ranges, which HTTP lets a server ignore), 'unsatisfiable', or { start, end } inclusive.
 */
export function parseRange(header, size) {
  if (header === undefined || header === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (m[2] !== '' && Number(m[2]) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end };
}

/** What POST /v1/copy/verify answers (SCHEMAS.verifyResponse), from the app's verify(). */
export function projectVerify(v) {
  const one = (m) => ({ id: text(m.id, 256), name: text(m.name, 300) });
  return {
    total: int(v.total),
    landed: int(v.landed),
    present: int(v.present),
    waiting: int(v.waiting),
    missing: (v.missing ?? []).slice(0, 500).map(one),
    unchecked: (v.unchecked ?? []).slice(0, 500).map((m) => ({ ...one(m), message: text(m.message, 500) })),
    failed: (v.failed ?? []).slice(0, 500).map((m) => ({ ...one(m), code: m.code ? text(m.code, 64) : null, message: m.message ? text(m.message, 500) : null })),
    checkedAt: text(v.checkedAt, 40),
  };
}

// ---- the service --------------------------------------------------------------------------------

class RemoteError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.status = ERRORS[code]?.[0] ?? 500;
    Object.assign(this, extra);
  }
}

/**
 * The phone remote of one app. `bridge` is how it reaches the app (see createApp in ./server.js):
 *   status() → { pair: null | { kind, source, destination, libraryId, libraries, formats }, busy, run }
 *   catalog({ refresh }) → [{ id, name, sizeBytes, format, thumbnail, available, copied }]
 *   snapshot() → { run, items } | null
 *   start({ ids, options }) → { run, items }
 *   control('pause' | 'resume' | 'stop') → run summary
 *   subscribe((event, data) => …) → unsubscribe
 *   scrub(text) → text with every key the app holds hidden
 *   model(id) → a model's details (see projectDetail), or null
 *   modelFile(id, fileId) → { kind: 'local', path, size } | { kind: 'lepoly', url, sizeBytes, tag }
 *   modelThumbnail(id, 'small' | 'large') → { kind: 'local', path } | { kind: 'url', url }
 *   verify() → what the app's Verify finds
 * `hosts` fixes the addresses to listen on (the tests: ['127.0.0.1']); by default, the LAN ones.
 */
export function createRemote({ dir, bridge, hosts = null, port = null, now = () => Date.now(), name = computerName(), interfaces = () => networkInterfaces(), watch = true, maxFileBytes = MAX_MODEL_FILE_BYTES, fetch: fetchImpl = globalThis.fetch, allowHttpImages = false, handshakeMs = HANDSHAKE_MS } = {}) {
  const store = new RemoteStore(dir);
  const events = new EventEmitter();
  const limiter = new RateLimiter(now);
  let servers = [];
  let listening = null; // { port, addresses }
  let starting = null;
  let lastError = null;
  let offer = null; // the latest offer made here: { id, code, expiresAt, uri }
  const sockets = new Set();
  const deviceSockets = new Map(); // device id → Set(socket)
  const streams = new Set(); // { res, deviceId, ping }
  const seen = new Map(); // device id → last seen, not yet written
  let seenTimer = null;
  let addressTimer = null;
  let unsubscribe = null;
  const lastRunStatus = new Map();
  let cert = null;
  const scrub = (s) => (bridge?.scrub ? bridge.scrub(s) : s);
  const changed = () => events.emit('change', state());

  // ---- state for the app's page ----

  function state() {
    const config = store.config();
    const connected = new Set([...deviceSockets.entries()].filter(([, set]) => set.size).map(([id]) => id));
    const live = offer && offer.expiresAt > now() && !isUsed(offer.id) ? offer : null;
    return {
      available: true,
      enabled: config.enabled,
      listening: Boolean(listening),
      port: listening?.port ?? config.port ?? null,
      addresses: listening?.addresses ?? [],
      computer: name,
      fingerprint: cert ? pinWords(cert.pin) : null,
      error: lastError,
      devices: store.devices().map((d) => publicDevice(d, connected.has(d.id))),
      offer: live ? { id: live.id, uri: live.uri, expiresAt: new Date(live.expiresAt).toISOString() } : null,
    };
  }
  const isUsed = (id) => store.offers().some((o) => o.id === id && (o.usedAt || o.cancelled));

  // ---- turning it on and off ----

  async function enable({ port: wanted = null, by = 'app' } = {}) {
    store.setConfig({ enabled: true, ...(wanted ? { port: wanted } : {}) });
    store.audit('remote-on', { by });
    await start(wanted);
    changed();
    return state();
  }

  async function disable({ by = 'app' } = {}) {
    store.setConfig({ enabled: false });
    store.audit('remote-off', { by });
    cancelOffers(store, { by, now: now() });
    offer = null;
    await stop('remote-off');
    changed();
    return state();
  }

  /** Starts listening if the remote is on (at app start, or when another process turned it on). */
  async function resume() {
    if (store.config().enabled) await start().catch(() => {});
    return state();
  }

  function start(wanted = null) {
    if (listening) return Promise.resolve(listening);
    starting ??= (async () => {
      lastError = null;
      const addresses = hosts ?? lanAddresses(interfaces());
      if (!addresses.length) {
        lastError = 'This computer isn’t on a local network (Wi-Fi or Ethernet) right now. Connect it, then turn Phone remote on again.';
        throw new RemoteError('UNAVAILABLE', lastError);
      }
      cert = store.certificate();
      const first = wanted ?? port ?? store.config().port ?? DEFAULT_REMOTE_PORT;
      for (let candidate = first; candidate < first + 10; candidate++) {
        const made = [];
        let ok = true;
        for (const address of addresses) {
          const server = makeServer();
          const bound = await new Promise((done) => {
            server.once('error', () => done(false));
            server.listen(candidate, address, () => done(true));
          });
          if (!bound) {
            ok = false;
            break;
          }
          made.push(server);
        }
        if (ok) {
          servers = made;
          const actual = candidate === 0 ? made[0].address().port : candidate;
          listening = { port: actual, addresses: [...addresses] };
          if (candidate !== 0) store.setConfig({ port: actual });
          store.setListener({ pid: process.pid, port: actual, addresses, pin: cert.pin, name, startedAt: new Date(now()).toISOString() });
          watchAddresses();
          return listening;
        }
        await Promise.all(made.map((s) => new Promise((done) => s.close(() => done()))));
        if (candidate === 0) break;
      }
      lastError = `No free port from ${first} to ${first + 9} for Phone remote.`;
      throw new RemoteError('UNAVAILABLE', lastError);
    })().finally(() => (starting = null));
    return starting;
  }

  async function stop(reason = 'remote-off') {
    clearInterval(addressTimer);
    addressTimer = null;
    for (const stream of [...streams]) endStream(stream, reason);
    const closing = servers.map((s) => new Promise((done) => s.close(() => done())));
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    deviceSockets.clear();
    servers = [];
    if (listening) store.setListener(null);
    listening = null;
    flushSeen();
    await Promise.all(closing);
  }

  /** A Wi-Fi change gives new addresses: listen on those instead (phones reconnect). */
  function watchAddresses() {
    if (hosts || addressTimer) return;
    addressTimer = setInterval(() => {
      const now2 = lanAddresses(interfaces());
      if (!listening || JSON.stringify(now2) === JSON.stringify(listening.addresses)) return;
      stop('remote-off')
        .then(() => (now2.length ? start() : null))
        .catch(() => {})
        .finally(changed);
    }, 30_000);
    addressTimer.unref?.();
  }

  // ---- pairing offers ----

  function createOffer({ by = 'app' } = {}) {
    if (!listening) throw new RemoteError('UNAVAILABLE', 'Turn Phone remote on first.');
    const made = makeOffer(store, { by, now: now() });
    offer = { ...made, uri: pairingUri({ hosts: listening.addresses, port: listening.port, pin: cert.pin, code: made.code, offer: made.id, expiresAt: made.expiresAt, name }) };
    changed();
    return { uri: offer.uri, id: offer.id, expiresAt: new Date(offer.expiresAt).toISOString(), addresses: listening.addresses, port: listening.port, fingerprint: pinWords(cert.pin) };
  }

  function cancelOffer({ by = 'app' } = {}) {
    cancelOffers(store, { by, now: now() });
    offer = null;
    changed();
    return state();
  }

  // ---- devices ----

  function revoke(id, { by = 'app' } = {}) {
    const device = revokeDevice(store, id, { by });
    if (!device) throw new RemoteError('NOT_FOUND', 'No paired device has that id.');
    closeDevice(device.id, 'revoked');
    changed();
    return state();
  }

  function closeDevice(id, reason) {
    for (const stream of [...streams]) if (stream.deviceId === id) endStream(stream, reason);
    for (const socket of deviceSockets.get(id) ?? []) socket.destroy();
    deviceSockets.delete(id);
  }

  /** Devices removed by another process: close their connections. */
  function closeRevoked() {
    const known = new Set(store.devices().map((d) => d.id));
    let any = false;
    for (const id of new Set([...deviceSockets.keys(), ...[...streams].map((s) => s.deviceId)])) {
      if (!known.has(id)) {
        closeDevice(id, 'revoked');
        any = true;
      }
    }
    if (any) changed();
  }

  function track(deviceId, socket) {
    let set = deviceSockets.get(deviceId);
    if (!set) deviceSockets.set(deviceId, (set = new Set()));
    if (set.has(socket)) return;
    set.add(socket);
    socket.once('close', () => {
      set.delete(socket);
      if (!set.size) deviceSockets.delete(deviceId);
    });
  }

  function touch(deviceId) {
    seen.set(deviceId, new Date(now()).toISOString());
    if (seenTimer) return;
    seenTimer = setTimeout(flushSeen, 60_000);
    seenTimer.unref?.();
  }

  function flushSeen() {
    clearTimeout(seenTimer);
    seenTimer = null;
    if (!seen.size) return;
    const updates = new Map(seen);
    seen.clear();
    try {
      store.changeDevices((list) => list.map((d) => (updates.has(d.id) ? { ...d, lastSeenAt: updates.get(d.id) } : d)));
    } catch {}
  }

  // ---- HTTP ----

  function makeServer() {
    const server = createServer(
      {
        key: cert.keyPem,
        cert: cert.certPem,
        minVersion: 'TLSv1.3',
        requestTimeout: 30_000,
        headersTimeout: 10_000,
        keepAliveTimeout: 5_000,
        maxHeaderSize: 8 * 1024,
        handshakeTimeout: handshakeMs,
        connectionsCheckingInterval: 5_000, // so the two timeouts above are kept to the second or so
      },
      (req, res) => handle(req, res).catch((error) => (res.headersSent ? res.destroy() : send(res, 500, errorBody('ERROR', error.message)))),
    );
    server.maxConnections = 64;
    const perAddress = new Map();
    // Before TLS: only the local network may connect.
    server.on('connection', (socket) => {
      const from = socket.remoteAddress;
      if (!isLanAddress(from) || (perAddress.get(from) ?? 0) >= MAX_CONNECTIONS_PER_ADDRESS) return socket.destroy();
      perAddress.set(from, (perAddress.get(from) ?? 0) + 1);
      sockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
        if (perAddress.get(from) > 1) perAddress.set(from, perAddress.get(from) - 1);
        else perAddress.delete(from);
      });
    });
    server.on('tlsClientError', (_error, socket) => socket.destroy());
    return server;
  }

  const errorBody = (code, message, extra = {}) => ({ error: { code, message: scrub(String(message ?? '')).slice(0, 500), ...extra } });

  /** Hides `values` (what a phone sent as keys in this request) in `text`, as typed and as JSON writes them. */
  const hide = (text, values = []) => values.flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]).sort((a, b) => b.length - a.length).reduce((out, v) => out.split(v).join('[hidden]'), text);

  /** `body` as JSON, keys hidden inside the text of its values only: its field names and shape stay. */
  const json = (body, hidden) => JSON.stringify(body, (_, v) => (typeof v === 'string' ? hide(scrub(v), hidden) : v));

  function send(res, status, body, headers = {}) {
    if (res.headersSent) return res.end();
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
    res.end(json(body, res.hidden));
  }

  const fail = (res, error) => {
    if (error instanceof RemoteError) {
      const extra = Object.fromEntries(['retryAfter', 'sizeBytes', 'maxBytes'].filter((k) => Number.isInteger(error[k])).map((k) => [k, error[k]]));
      return send(res, error.status, errorBody(error.code, error.message, extra), { ...(error.retryAfter ? { 'retry-after': String(error.retryAfter) } : {}), ...(error.headers ?? {}) });
    }
    // An error from the app: its code if the protocol knows it, else by its kind. Never a 401 or
    // 403 from a platform: to the phone, those mean its own token.
    const code = String(error?.code ?? '');
    if (ERRORS[code] && !['UNAUTHORIZED', 'FORBIDDEN', 'PAIRING_FAILED'].includes(code)) return send(res, ERRORS[code][0], errorBody(code, error.message));
    if (code === 'NO_SESSION') return send(res, 409, errorBody('NOT_CONNECTED', error.message));
    const status = Number(error?.status);
    if (status >= 400 && status < 500 && error?.service === 'app') return send(res, 400, errorBody('BAD_REQUEST', error.message));
    return send(res, 500, errorBody('ERROR', error?.message ?? 'Something went wrong.'));
  };

  async function readJson(req) {
    const type = String(req.headers['content-type'] ?? '');
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_BODY) throw new RemoteError('TOO_LARGE', 'The body is over 16 KiB.');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new RemoteError('TOO_LARGE', 'The body is over 16 KiB.');
      chunks.push(chunk);
    }
    if (!size) return {};
    if (!/^application\/json\b/i.test(type)) throw new RemoteError('UNSUPPORTED_MEDIA_TYPE', 'Send JSON (content-type: application/json).');
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new RemoteError('BAD_REQUEST', 'The body is not JSON.');
    }
  }

  function check(schemaName, value) {
    const problems = schemaProblems(SCHEMAS[schemaName], value);
    if (problems.length) throw new RemoteError('BAD_REQUEST', `The request doesn’t match ${schemaName}: ${problems.slice(0, 3).join('; ')}.`);
    return value;
  }

  const DUMMY = sha256('no such device');
  /** The device a request's token belongs to, in constant time; throws UNAUTHORIZED or RATE_LIMITED. */
  function authenticate(req, ip) {
    const retry = limiter.wait(`auth:${ip}`, LIMITS.authFailuresPerAddress);
    if (retry) throw new RemoteError('RATE_LIMITED', 'Too many wrong device tokens from this address. Wait a little.', { retryAfter: retry });
    const header = String(req.headers.authorization ?? '');
    const m = /^Bearer (mmr1\.([A-Za-z0-9_-]{22})\.[A-Za-z0-9_-]{43})$/.exec(header);
    const device = m ? store.devices().find((d) => d.id === m[2]) : null;
    const given = sha256(m?.[1] ?? header);
    const expected = device ? Buffer.from(device.tokenHash, 'hex') : DUMMY;
    const ok = expected.length === given.length && timingSafeEqual(expected, given) && Boolean(device);
    if (!ok) {
      limiter.hit(`auth:${ip}`);
      if (limiter.wait(`auth:${ip}`, LIMITS.authFailuresPerAddress)) store.audit('rate-limited', { what: 'device-token', ip });
      throw new RemoteError('UNAUTHORIZED', header ? 'This phone is not paired with this computer any more. Pair it again.' : 'Send the device token: Authorization: Bearer <token>.');
    }
    return device;
  }

  async function handle(req, res) {
    const ip = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (!isLanAddress(ip)) return req.socket.destroy();
    // Browsers always say where a request comes from; the phone app never does. A web page that
    // reaches this address (DNS rebinding, a link on the LAN) is refused before anything else.
    if (req.headers.origin !== undefined || Object.keys(req.headers).some((h) => h.startsWith('sec-fetch-'))) return send(res, 403, errorBody('FORBIDDEN', 'Browsers can’t use the phone remote.'));
    let url;
    try {
      url = new URL(req.url, 'https://remote.invalid'); // the Host header plays no part
    } catch {
      return send(res, 400, errorBody('BAD_REQUEST', 'Bad path.'));
    }
    const routes = ENDPOINTS.filter((e) => e.path === url.pathname);
    if (!routes.length) return send(res, 404, errorBody('NOT_FOUND', 'No such endpoint.'));
    const endpoint = routes.find((e) => e.method === req.method);
    if (!endpoint) return send(res, 405, errorBody('METHOD_NOT_ALLOWED', `Use ${routes.map((e) => e.method).join(' or ')}.`), { allow: routes.map((e) => e.method).join(', ') });
    try {
      let device = null;
      if (endpoint.auth) {
        device = authenticate(req, ip);
        track(device.id, req.socket);
        touch(device.id);
      }
      if (endpoint.scope && !scopesOf(device).includes(endpoint.scope)) {
        throw new RemoteError('SCOPE_REQUIRED', 'This phone may not change accounts. On the computer, in Accounts → Phone remote, turn on “Can change accounts” for it (POST /v1/accounts/request asks).');
      }
      if (endpoint.scope && endpoint.method === 'POST') {
        const retry = limiter.wait(`accounts:${device.id}`, LIMITS.accountChangesPerDevice);
        if (retry) throw new RemoteError('RATE_LIMITED', 'Too many account changes from this phone. Wait a minute.', { retryAfter: retry });
        limiter.hit(`accounts:${device.id}`);
      }
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      // Keys the phone sends are hidden from this answer whatever it says (an error quoting one).
      if (body?.credentials && typeof body.credentials === 'object') res.hidden = secretValues(body.credentials);
      // Pairing checks its own body, after its rate limits and the protocol version.
      if (endpoint.request && endpoint.path !== '/v1/pair') check(endpoint.request, body ?? {});
      const key = `${endpoint.method} ${endpoint.path}`;
      if (key === 'GET /v1/events') return openStream(req, res, device);
      if (STREAMS[key]) return await STREAMS[key]({ url, device, ip, req, res });
      const [status, answer] = await HANDLERS[key]({ body, url, device, ip, req, res });
      return send(res, status, answer);
    } catch (error) {
      return fail(res, error);
    }
  }

  // ---- the endpoints ----

  const platformsNow = () => {
    const s = bridge?.status?.() ?? null;
    return { source: s?.pair?.source ?? null, destination: s?.pair?.destination ?? null };
  };
  const snapshotNow = () => {
    const snap = bridge?.snapshot?.() ?? null;
    const platforms = platformsNow();
    return { run: projectRun(snap?.run, platforms), items: (snap?.items ?? []).slice(0, 5000).map(projectItem) };
  };
  const audit = (event, device, fields = {}) => store.audit(event, { device: device?.id, name: device?.name, ...fields });

  const HANDLERS = {
    'GET /v1/hello': async () => [200, { protocol: PROTOCOL, protocols: PROTOCOLS, app: 'Model Mover' }],
    'POST /v1/pair': async ({ body, ip }) => [201, pair(body, ip)],
    'GET /v1/status': async ({ device }) => {
      const s = bridge?.status?.() ?? { pair: null, busy: false, run: null };
      const pair = s.pair
        ? {
            kind: s.pair.kind,
            source: platformOf(s.pair.source),
            destination: platformOf(s.pair.destination),
            libraryId: s.pair.libraryId ?? null,
            libraries: (s.pair.libraries ?? []).slice(0, 500).map((l) => ({ id: text(l.id, 128), name: text(l.name, 200) })),
            formats: (s.pair.formats ?? []).slice(0, 32).map((f) => text(f, 32)),
            // Which account each side uses (ids only) and what the route does, for the route picker.
            accounts: { source: accountIdOrNull(s.pair.accounts?.source), destination: accountIdOrNull(s.pair.accounts?.destination) },
            summary: text(s.pair.summary, 300),
          }
        : null;
      return [200, { protocol: PROTOCOL, computer: { id: store.computerId(), name }, device: { id: device.id, name: device.name, scopes: scopesOf(device) }, pair, busy: Boolean(s.busy), run: projectRun(s.run, platformsNow()) }];
    },
    'GET /v1/catalog': async ({ url }) => {
      const page = Math.max(1, Math.floor(Number(url.searchParams.get('page') ?? 1)) || 1);
      const perPage = Math.min(200, Math.max(1, Math.floor(Number(url.searchParams.get('perPage') ?? 50)) || 50));
      if (!bridge?.status?.()?.pair) throw new RemoteError('NOT_CONNECTED', 'Connect where models come from and where they go on the computer first.');
      const all = await bridge.catalog({ refresh: url.searchParams.get('refresh') === '1' });
      const models = all.slice((page - 1) * perPage, page * perPage).map(projectModel);
      return [200, { models, page, perPage, total: all.length, pages: Math.ceil(all.length / perPage) }];
    },
    'GET /v1/copy': async () => [200, snapshotNow()],
    'POST /v1/copy/start': async ({ body, device, ip }) => {
      if (!bridge?.status?.()?.pair) throw new RemoteError('NOT_CONNECTED', 'Connect where models come from and where they go on the computer first.');
      const options = body.options ?? {};
      await bridge.start({ ids: [...new Set(body.ids)], options });
      audit('copy-start', device, { ip, models: body.ids.length, options });
      return [200, snapshotNow()];
    },
    'POST /v1/copy/pause': async (ctx) => control('pause', ctx),
    'POST /v1/copy/resume': async (ctx) => control('resume', ctx),
    'POST /v1/copy/stop': async (ctx) => control('stop', ctx),
    'GET /v1/model': async ({ url }) => {
      const id = modelId(url);
      const detail = await fromApp(() => bridge.model(id));
      if (!detail) throw new RemoteError('NOT_FOUND', 'No model of the source has that id. List them again with GET /v1/catalog.');
      return [200, projectDetail(detail, id)];
    },
    'GET /v1/model/scene': async ({ url }) => {
      const id = modelId(url);
      const fileId = url.searchParams.get('file') ?? '';
      if (!FILE_ID.test(fileId)) throw new RemoteError('BAD_REQUEST', 'Send one of the model’s viewable file ids: ?file=<id>.');
      if (!bridge.modelScene) throw new RemoteError('NOT_FOUND', 'This file has no Sketchfab settings.');
      const found = await fromApp(() => bridge.modelScene(id, fileId));
      return [200, projectScene(found, { secret: (s) => scrub(s) !== s })];
    },
    'POST /v1/copy/verify': async ({ device, ip }) => {
      if (!bridge?.status?.()?.pair) throw new RemoteError('NOT_CONNECTED', 'Nothing is connected on the computer.');
      const result = projectVerify(await bridge.verify());
      audit('copy-verify', device, { ip });
      return [200, result];
    },
    'GET /v1/runs': async () => [200, { runs: store.runs().slice(0, 20) }],
    'POST /v1/copy/retry': async ({ body, device, ip }) => {
      needPair();
      const run = await bridge.retry(body.ids ? [...new Set(body.ids)] : undefined);
      audit('copy-retry', device, { ip, models: body.ids?.length ?? 'failed' });
      return [200, { run: projectRun(run?.run ?? run, platformsNow()) }];
    },
    'POST /v1/copy/reset': async ({ device, ip }) => {
      needPair();
      await bridge.reset();
      audit('copy-reset', device, { ip });
      return [200, snapshotNow()];
    },
    'POST /v1/copy/practice': async ({ body }) => {
      needPair();
      return [200, projectDryRun(await fromApp(() => bridge.dryRun({ ids: body.ids, options: body.options ?? {} })))];
    },
    'GET /v1/destination/check': async () => (needPair(), [200, projectCheck(bridge.check())]),
    'POST /v1/destination/check': async ({ body }) => {
      needPair();
      return [200, projectCheck(await fromApp(() => bridge.startCheck({ libraryId: body.libraryId ?? null, refresh: body.refresh === true })))];
    },
    'POST /v1/destination/check/cancel': async () => (needPair(), [200, projectCheck(bridge.cancelCheck())]),
    'POST /v1/destination/match': async ({ body, device, ip }) => {
      needPair();
      const result = await fromApp(() => bridge.verdict(body)).catch((error) => {
        throw error?.code === 'NO_MODEL' ? new RemoteError('NOT_FOUND', error.message) : error;
      });
      audit('match-verdict', device, { ip, verdict: body.verdict });
      return [200, projectVerdict(result)];
    },
    'GET /v1/plan': async ({ url }) => {
      const libraryId = url.searchParams.get('libraryId');
      if (libraryId !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(libraryId)) throw new RemoteError('BAD_REQUEST', 'libraryId is a lepoly library id.');
      return [200, projectPlan(await fromApp(() => bridge.plan({ libraryId: libraryId ?? undefined, refresh: url.searchParams.get('refresh') === '1' })))];
    },
    'GET /v1/help': async () => [200, projectHelpIndex(await bridge.help())],
    'GET /v1/help/article': async ({ url }) => {
      const slug = url.searchParams.get('slug') ?? '';
      if (!/^[a-z0-9-]{1,64}$/.test(slug)) throw new RemoteError('BAD_REQUEST', 'Send an article’s slug from GET /v1/help: ?slug=<slug>.');
      const article = await bridge.helpArticle(slug);
      if (!article) throw new RemoteError('NOT_FOUND', 'No such help article.');
      return [200, projectHelpArticle(article)];
    },
    'GET /v1/window': async () => [200, projectWindow(await fromApp(() => bridge.downloadWindow()))],
    'POST /v1/window/restore': async ({ device, ip }) => {
      const result = await fromApp(() => bridge.restoreDownloads());
      audit('window-restore', device, { ip, restored: result?.restored?.length ?? 0, failed: result?.failed?.length ?? 0 });
      return [200, projectRestore(result)];
    },
    'POST /v1/window/plan': async ({ body }) => {
      needPair();
      return [200, projectSwitchPlan(await fromApp(() => bridge.switchPlan(body.ids)))];
    },
    // ---- accounts: only for a phone given the accounts scope on the computer ----
    'POST /v1/accounts/request': async ({ device, ip }) => {
      const already = scopesOf(device).includes('accounts');
      if (!already) {
        store.changeDevices((list) => list.map((d) => (d.id === device.id ? { ...d, requested: { ...(d.requested ?? {}), accounts: new Date(now()).toISOString() } } : d)));
        audit('scope-requested', device, { ip, scope: 'accounts' });
        setImmediate(changed);
      }
      return [200, { scopes: already ? scopesOf(device) : [], requested: already ? [] : ['accounts'] }];
    },
    'GET /v1/accounts': async () => [200, projectAccounts(await bridge.accounts())],
    'POST /v1/accounts/add': async (ctx) => {
      if (FOLDER_PROVIDERS.has(ctx.body.provider)) throw new RemoteError('FORBIDDEN', 'A folder on the computer is chosen on the computer, not from a phone.');
      const credentials = credentialsFrom(ctx);
      return accountAction('add', { provider: ctx.body.provider, credentials, ...pick(ctx.body, ['label', 'remember']) }, ctx, { provider: ctx.body.provider });
    },
    'POST /v1/accounts/update': async (ctx) => {
      const credentials = ctx.body.credentials || ctx.body.sealed ? credentialsFrom(ctx) : undefined;
      if (credentials) {
        const account = (await bridge.accounts()).accounts.find((a) => a.id === ctx.body.account);
        if (account && FOLDER_PROVIDERS.has(account.provider)) throw new RemoteError('FORBIDDEN', 'A folder on the computer is chosen on the computer, not from a phone.');
      }
      return accountAction('update', { account: ctx.body.account, ...(credentials ? { credentials } : {}), ...pick(ctx.body, ['label', 'remember']) }, ctx);
    },
    'POST /v1/accounts/test': async (ctx) => accountAction('test', { account: ctx.body.account }, ctx),
    'POST /v1/accounts/forget': async (ctx) => accountAction('forget', { account: ctx.body.account }, ctx),
    'POST /v1/accounts/use': async (ctx) => accountAction('use', { side: ctx.body.side, account: ctx.body.account, ...(ctx.body.options ? { options: ctx.body.options } : {}) }, ctx),
    'POST /v1/accounts/route': async (ctx) => accountAction('route', { source: ctx.body.source, destination: ctx.body.destination }, ctx),
    'POST /v1/accounts/swap': async (ctx) => accountAction('swap', {}, ctx),
    'POST /v1/accounts/disconnect': async ({ body, device, ip }) => {
      if (bridge?.status?.()?.busy) throw new RemoteError('BUSY', 'Pause the copy before disconnecting.');
      await fromApp(() => bridge.disconnect(body.side));
      audit('account-disconnect', device, { ip, side: body.side ?? 'both' });
      return [200, projectAccountResult({ ok: true }, await bridge.accounts())];
    },
    'POST /v1/unpair': async ({ device, ip }) => {
      revokeDevice(store, device.id, { by: 'phone' });
      audit('unpaired', device, { ip });
      setImmediate(() => {
        closeDevice(device.id, 'revoked');
        changed();
      });
      return [200, { ok: true }];
    },
  };


  // ---- a model's file and thumbnail: streamed, never read whole --------------------------------------

  /** The catalog id in ?id=, checked; and that a pair is connected. */
  function modelId(url) {
    if (!bridge?.status?.()?.pair) throw new RemoteError('NOT_CONNECTED', 'Connect where models come from and where they go on the computer first.');
    const id = url.searchParams.get('id');
    if (id === null || !MODEL_ID.test(id)) throw new RemoteError('BAD_REQUEST', 'Send a model’s id from GET /v1/catalog: ?id=<id>.');
    return id;
  }

  /** Runs an app call; a platform's own failure (lepoly, Sketchfab) becomes BAD_GATEWAY. */
  async function fromApp(work) {
    try {
      return await work();
    } catch (error) {
      if (error?.service && error.service !== 'app' && !ERRORS[error.code]) throw new RemoteError('BAD_GATEWAY', error.message);
      throw error;
    }
  }

  const tooLarge = (size, cap, what) => new RemoteError('TOO_LARGE', `${what} is ${(size / 1024 / 1024).toFixed(1)} MB; the phone is sent files up to ${Math.round(cap / 1024 / 1024)} MB. Open it on the computer.`, { sizeBytes: size, maxBytes: cap });
  const binaryHeaders = (type) => ({ 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-cache', 'content-security-policy': "default-src 'none'; sandbox" });
  const fresh = (req, tag) => String(req.headers['if-none-match'] ?? '').split(/\s*,\s*/).includes(tag);

  /** A file on this computer: 200, 206 for one byte range, 304 when the phone has it, 416 outside it. */
  async function sendLocal(req, res, { path, type, cap, ranges, what }) {
    let info;
    try {
      info = await stat(path);
    } catch {
      throw new RemoteError('FILE_MISSING', 'The file isn’t there any more.');
    }
    if (!info.isFile()) throw new RemoteError('FILE_MISSING', 'The file isn’t there any more.');
    if (info.size > cap) throw tooLarge(info.size, cap, what);
    const tag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
    const headers = { ...binaryHeaders(type), etag: tag, 'last-modified': new Date(info.mtimeMs).toUTCString(), 'accept-ranges': ranges ? 'bytes' : 'none' };
    if (fresh(req, tag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    let range = ranges ? parseRange(req.headers.range, info.size) : null;
    if (range && req.headers['if-range'] !== undefined && req.headers['if-range'] !== tag) range = null;
    if (range === 'unsatisfiable') throw Object.assign(new RemoteError('RANGE_NOT_SATISFIABLE', `The file has ${info.size} bytes.`, { sizeBytes: info.size }), { headers: { 'content-range': `bytes */${info.size}`, 'accept-ranges': 'bytes' } });
    const { start, end } = range ?? { start: 0, end: info.size - 1 };
    res.writeHead(range ? 206 : 200, { ...headers, 'content-length': String(Math.max(0, end - start + 1)), ...(range ? { 'content-range': `bytes ${start}-${end}/${info.size}` } : {}) });
    if (info.size === 0) return res.end();
    const stream = createReadStream(path, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  /** Streams a platform's response through, counting: never more than `cap` bytes. */
  function pipeCapped(body, res, cap) {
    let sent = 0;
    const stream = Readable.fromWeb(body);
    stream.on('data', (chunk) => {
      sent += chunk.length;
      if (sent > cap) {
        stream.destroy();
        res.destroy();
      }
    });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  /** A lepoly version's file, through this computer (the phone never gets the storage link). One byte range is passed on. */
  async function sendLepoly(req, res, file) {
    const tag = `"${file.tag.replace(/[^A-Za-z0-9_.-]/g, '')}"`;
    if (fresh(req, tag)) {
      res.writeHead(304, { ...binaryHeaders(file.type), etag: tag });
      return res.end();
    }
    if (file.packed) return sendLepolyPacked(res, file, tag);
    if (file.sizeBytes && file.sizeBytes > maxFileBytes) throw tooLarge(file.sizeBytes, maxFileBytes, 'This file');
    const asked = String(req.headers.range ?? '').trim();
    const forward = /^bytes=(\d+-\d*|-\d+)$/.test(asked) && (req.headers['if-range'] === undefined || req.headers['if-range'] === tag);
    const controller = new AbortController();
    res.on('close', () => !res.writableFinished && controller.abort());
    const get = async (range) => {
      try {
        return await fetchImpl(file.url, { headers: range ? { range } : {}, signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) return null;
        throw new RemoteError('BAD_GATEWAY', `Could not reach lepoly’s storage (${error.cause?.code ?? error.message}).`);
      }
    };
    // A file lepoly stored compressed (Content-Encoding) arrives decoded: its length isn't known ahead
    // and byte ranges would count the compressed bytes, so it is sent whole, without either.
    const encoded = (r) => !/^(identity)?$/i.test(String(r?.headers.get('content-encoding') ?? '').trim());
    let up = await get(forward ? asked : null);
    if (up && forward && encoded(up)) {
      await up.body?.cancel().catch(() => {});
      up = await get(null);
    }
    if (!up) return res.destroy();
    if (up.status === 416) {
      await up.body?.cancel().catch(() => {});
      throw Object.assign(new RemoteError('RANGE_NOT_SATISFIABLE', 'That byte range is outside the file.'), { headers: { 'content-range': up.headers.get('content-range') ?? 'bytes */*', 'accept-ranges': 'bytes' } });
    }
    if ((up.status !== 200 && up.status !== 206) || !up.body) {
      await up.body?.cancel().catch(() => {});
      throw new RemoteError('BAD_GATEWAY', `lepoly’s storage refused the download (${up.status}).`);
    }
    const length = encoded(up) ? null : Number(up.headers.get('content-length')) || null;
    const total = encoded(up) ? file.sizeBytes : up.status === 206 ? Number(/\/(\d+)$/.exec(up.headers.get('content-range') ?? '')?.[1]) || null : length;
    if (total && total > maxFileBytes) {
      await up.body.cancel().catch(() => {});
      throw tooLarge(total, maxFileBytes, 'This file');
    }
    res.writeHead(up.status, {
      ...binaryHeaders(file.type),
      etag: tag,
      'accept-ranges': !encoded(up) && (up.status === 206 || up.headers.get('accept-ranges') === 'bytes') ? 'bytes' : 'none',
      ...(length ? { 'content-length': String(length) } : {}),
      // Decoded on the way (no length ahead): the size lepoly listed, so the phone can show progress.
      ...(!length && total ? { 'x-expected-bytes': String(total) } : {}),
      ...(up.status === 206 ? { 'content-range': up.headers.get('content-range') } : {}),
    });
    pipeCapped(up.body, res, maxFileBytes);
  }

  /**
   * A lepoly original stored zipped ("name.glb.zip"), unpacked on the way: sent whole, without byte
   * ranges or a length, since only the zip's sizes are known ahead.
   */
  async function sendLepolyPacked(res, file, tag) {
    const controller = new AbortController();
    res.on('close', () => !res.writableFinished && controller.abort());
    let up;
    try {
      up = await fetchImpl(file.url, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) return res.destroy();
      throw new RemoteError('BAD_GATEWAY', `Could not reach lepoly’s storage (${error.cause?.code ?? error.message}).`);
    }
    if (!up.ok || !up.body) {
      await up.body?.cancel().catch(() => {});
      throw new RemoteError('BAD_GATEWAY', `lepoly’s storage refused the download (${up.status}).`);
    }
    const entry = await openZipEntry(Readable.fromWeb(up.body)).catch(() => null);
    const inner = String(entry?.name ?? '').toLowerCase();
    if (!entry || !(inner.endsWith('.glb') || inner.endsWith('.gltf'))) {
      entry?.stream.destroy();
      controller.abort();
      throw new RemoteError('EXPORT_NOT_READY', 'lepoly’s copy of this version can’t be shown here. On the computer, open it in the lepoly tab and use Get GLB.');
    }
    if (entry.size && entry.size > maxFileBytes) {
      entry.stream.destroy();
      controller.abort();
      throw tooLarge(entry.size, maxFileBytes, 'This file');
    }
    res.writeHead(200, { ...binaryHeaders(file.type), etag: tag, 'accept-ranges': 'none', ...(entry.size ? { 'x-expected-bytes': String(entry.size) } : {}) });
    let sent = 0;
    entry.stream.on('data', (chunk) => {
      sent += chunk.length;
      if (sent > maxFileBytes) {
        entry.stream.destroy();
        res.destroy();
      }
    });
    entry.stream.on('error', () => res.destroy());
    res.on('close', () => entry.stream.destroy());
    entry.stream.pipe(res);
  }

  /** A thumbnail on the platform, through this computer: https only, an image type, 10 MB at most. */
  async function sendImage(req, res, url) {
    const allowed = allowHttpImages ? /^https?:\/\//i : /^https:\/\//i;
    if (!allowed.test(url)) throw new RemoteError('NOT_FOUND', 'This model has no thumbnail the phone can load.');
    const signal = AbortSignal.timeout(15_000);
    let up;
    // Redirects are followed by hand: each one has to be https too.
    for (let hop = 0; ; hop++) {
      try {
        up = await fetchImpl(url, { signal, redirect: 'manual' });
      } catch (error) {
        throw new RemoteError('BAD_GATEWAY', `Could not load the thumbnail (${error.cause?.code ?? error.message}).`);
      }
      const location = up.status >= 300 && up.status < 400 ? up.headers.get('location') : null;
      if (!location) break;
      await up.body?.cancel().catch(() => {});
      url = URL.canParse(location, url) ? new URL(location, url).href : '';
      if (hop >= 3 || !allowed.test(url)) throw new RemoteError('BAD_GATEWAY', 'The thumbnail’s address redirects somewhere the computer won’t follow.');
    }
    const type = String(up.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!up.ok || !up.body || !IMAGE_TYPES.has(type)) {
      await up.body?.cancel().catch(() => {});
      throw new RemoteError('BAD_GATEWAY', up.ok ? 'The thumbnail isn’t a PNG, JPEG, WebP or GIF image.' : `The thumbnail couldn’t be loaded (${up.status}).`);
    }
    const length = Number(up.headers.get('content-length')) || null;
    if (length && length > MAX_THUMBNAIL_BYTES) {
      await up.body.cancel().catch(() => {});
      throw tooLarge(length, MAX_THUMBNAIL_BYTES, 'The thumbnail');
    }
    res.writeHead(200, { ...binaryHeaders(type), 'cache-control': 'private, max-age=3600', 'accept-ranges': 'none', ...(length ? { 'content-length': String(length) } : {}) });
    pipeCapped(up.body, res, MAX_THUMBNAIL_BYTES);
  }

  const STREAMS = {
    'GET /v1/model/file': async ({ url, req, res }) => {
      const id = modelId(url);
      const fileId = url.searchParams.get('file') ?? '';
      if (!FILE_ID.test(fileId)) throw new RemoteError('BAD_REQUEST', 'Send one of the model’s viewable file ids: ?file=<id>.');
      const file = await fromApp(() => bridge.modelFile(id, fileId));
      if (file.kind === 'lepoly') {
        if (!file.type) throw new RemoteError('NOT_VIEWABLE', 'The viewer opens GLB and glTF only.');
        return sendLepoly(req, res, { ...file, type: file.type });
      }
      const type = MODEL_EXT[extname(file.path ?? '').toLowerCase()];
      if (!type) throw new RemoteError('NOT_VIEWABLE', 'The viewer opens GLB and glTF only.');
      return sendLocal(req, res, { path: file.path, type, cap: maxFileBytes, ranges: true, what: 'This file' });
    },
    'GET /v1/env': async ({ url, req, res }) => {
      const preset = url.searchParams.get('preset') ?? '';
      const file = Object.hasOwn(ENV_FILES, preset) ? ENV_FILES[preset] : null;
      if (!file) throw new RemoteError('BAD_REQUEST', `preset is one of ${Object.keys(ENV_FILES).join(', ')}.`);
      return sendLocal(req, res, { path: fileURLToPath(new URL(`../web/env/${file}`, import.meta.url)), type: 'image/vnd.radiance', cap: MAX_ENV_BYTES, ranges: false, what: 'The lighting environment' });
    },
    'GET /v1/model/thumbnail': async ({ url, req, res }) => {
      const id = modelId(url);
      const size = url.searchParams.get('size') ?? 'small';
      if (size !== 'small' && size !== 'large') throw new RemoteError('BAD_REQUEST', 'size is small or large.');
      const thumb = await fromApp(() => bridge.modelThumbnail(id, size));
      if (thumb.kind === 'url') return sendImage(req, res, thumb.url);
      const type = IMAGE_EXT[extname(thumb.path ?? '').toLowerCase()];
      if (!type) throw new RemoteError('NOT_FOUND', 'This model has no thumbnail.');
      return sendLocal(req, res, { path: thumb.path, type, cap: MAX_THUMBNAIL_BYTES, ranges: false, what: 'The thumbnail' });
    },
  };

  function needPair() {
    if (!bridge?.status?.()?.pair) throw new RemoteError('NOT_CONNECTED', 'Connect where models come from and where they go on the computer first.');
  }
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  /** The values of a credentials object that are secret: every field but a bucket, region and the like. */
  const secretValues = (credentials) => Object.entries(credentials ?? {}).filter(([k, v]) => !PLAIN_FIELDS.has(k) && typeof v === 'string' && v.trim().length >= 4).map(([, v]) => v.trim());

  /**
   * The keys a phone sent: `credentials` as is (inside the pinned TLS connection), or `sealed`, an
   * envelope (./remote-envelope.js, direction p2d) holding { credentials }, opened with this phone's key.
   */
  function credentialsFrom({ body, device, res }) {
    if (!body.sealed) return body.credentials ?? {};
    const stored = store.devices().find((d) => d.id === device.id);
    let message;
    try {
      message = openEnvelope(Buffer.from(stored?.envelope?.p2d ?? '', 'base64url'), body.sealed, { dir: 'p2d', kid: device.id, after: stored?.p2dSeq ?? 0 });
    } catch (error) {
      throw new RemoteError('BAD_REQUEST', `The sealed credentials can’t be opened (${error.code ?? 'BAD_ENVELOPE'}).`);
    }
    store.changeDevices((list) => list.map((d) => (d.id === device.id ? { ...d, p2dSeq: body.sealed.seq } : d)));
    check('sealedCredentials', message);
    res.hidden = [...(res.hidden ?? []), ...secretValues(message.credentials)];
    return { ...(body.credentials ?? {}), ...message.credentials };
  }

  /** Runs an Accounts panel action; audits what was done (never a key) and answers with the list. */
  async function accountAction(action, args, { device, ip }, fields = {}) {
    let result;
    try {
      result = await bridge.accountAction(action, args);
    } catch (error) {
      audit(`account-${action}`, device, { ip, ok: false, ...fields, account: args.account });
      if (error?.code === 'UNKNOWN_ACCOUNT') throw new RemoteError('NOT_FOUND', error.message);
      throw await fromApp(() => Promise.reject(error)).catch((e) => e);
    }
    audit(`account-${action}`, device, { ip, ok: result?.ok !== false, ...fields, account: result?.account ?? args.account ?? undefined });
    setImmediate(changed);
    return [200, projectAccountResult(result, await bridge.accounts())];
  }

  async function control(action, { device, ip }) {
    if (!bridge?.status?.()?.pair) throw new RemoteError('NOT_CONNECTED', 'Nothing is connected on the computer.');
    const run = await bridge.control(action);
    audit(`copy-${action}`, device, { ip });
    return [200, { run: projectRun(run, platformsNow()) }];
  }

  // ---- pairing ----

  function pair(body, ip) {
    // Counted before anything is checked, so a flood is refused cheaply.
    const limited = (retry) => {
      if (!retry) return;
      store.audit('rate-limited', { what: 'pairing', ip });
      throw new RemoteError('RATE_LIMITED', 'Too many pairing tries. Wait a minute, then scan a new code.', { retryAfter: retry });
    };
    limited(limiter.wait(`pair:${ip}`, LIMITS.pairPerAddress));
    limited(limiter.wait(`pairfail:${ip}`, LIMITS.pairFailuresPerAddress));
    limiter.hit(`pair:${ip}`);
    if (body?.protocol !== PROTOCOL) throw new RemoteError('UNSUPPORTED_PROTOCOL', `This computer speaks ${PROTOCOLS.join(', ')}. Update Model Mover or the phone app.`);
    check('pairRequest', body);
    // Everything from here to the write is synchronous: two phones can't both use one offer.
    const offers = store.offers();
    const found = offers.find((o) => o.id === body.offer) ?? null;
    const given = sha256(body.code);
    const expected = found ? Buffer.from(found.codeHash, 'hex') : DUMMY;
    const right = expected.length === given.length && timingSafeEqual(expected, given) && Boolean(found);
    if (!right) {
      // The limit on wrong codes from anywhere is applied to wrong codes only, so that someone
      // else's flood can't stop the phone that has the code.
      limited(limiter.wait('pairfail:*', LIMITS.pairFailures));
      limiter.hit(`pairfail:${ip}`);
      limiter.hit('pairfail:*');
      if (found && !found.usedAt && !found.cancelled) {
        store.changeOffers((list) => list.map((o) => (o.id === found.id ? { ...o, failures: (o.failures ?? 0) + 1, cancelled: (o.failures ?? 0) + 1 >= WRONG_CODES_PER_OFFER ? 'too-many-tries' : o.cancelled ?? null } : o)), now());
      }
      store.audit('pair-failed', { ip, offer: found ? found.id : null, reason: 'wrong-code' });
      setImmediate(changed);
      throw new RemoteError('PAIRING_FAILED', 'That pairing code isn’t right. Make a new one on the computer and scan it again.');
    }
    if (found.usedAt) {
      store.audit('pair-failed', { ip, offer: found.id, reason: 'used' });
      throw new RemoteError('PAIRING_USED', 'This pairing code was already used. Make a new one on the computer.');
    }
    if (found.cancelled || Date.parse(found.expiresAt) <= now()) {
      store.audit('pair-failed', { ip, offer: found.id, reason: found.cancelled ? `cancelled:${found.cancelled}` : 'expired' });
      throw new RemoteError('PAIRING_EXPIRED', 'This pairing code has expired. Make a new one on the computer.');
    }
    if (!isPublicKey(body.publicKey)) throw new RemoteError('BAD_REQUEST', 'publicKey is not an X25519 public key.');
    if (store.devices().length >= MAX_DEVICES) throw new RemoteError('BUSY', `${MAX_DEVICES} phones are paired already. Remove one on the computer first.`);

    const id = newId();
    const token = `mmr1.${id}.${randomBytes(32).toString('base64url')}`;
    const keys = newKeyPair();
    let envelope;
    try {
      envelope = deriveKeys({ privateKey: keys.privateKey, peerPublicKey: body.publicKey, code: body.code, deviceId: id, computerPublicKey: keys.publicKey, phonePublicKey: body.publicKey });
    } catch {
      throw new RemoteError('BAD_REQUEST', 'publicKey can’t be used.');
    }
    const at = new Date(now()).toISOString();
    store.changeOffers((list) => list.map((o) => (o.id === found.id ? { ...o, usedAt: at, device: id } : o)), now());
    const device = {
      id,
      name: plainText(body.device.name).trim().slice(0, 64) || 'Phone',
      platform: body.device.platform,
      app: body.device.app ? plainText(body.device.app).slice(0, 64) : null,
      tokenHash: sha256(token).toString('hex'),
      pairedAt: at,
      lastSeenAt: at,
      address: ip,
      envelope: { alg: ENVELOPE_ALG, computerPublicKey: keys.publicKey, phonePublicKey: body.publicKey, d2p: envelope.d2p.toString('base64url'), p2d: envelope.p2d.toString('base64url') },
    };
    store.changeDevices((list) => [...list, device]);
    store.audit('paired', { device: id, name: device.name, platform: device.platform, ip, offer: found.id });
    if (offer?.id === found.id) offer = null;
    setImmediate(changed);
    return { protocol: PROTOCOL, device: { id, name: device.name }, token, computer: { id: store.computerId(), name }, envelope: { alg: ENVELOPE_ALG, publicKey: keys.publicKey } };
  }

  // ---- progress, as server-sent events ----

  function openStream(req, res, device) {
    const mine = [...streams].filter((s) => s.deviceId === device.id);
    if (mine.length >= MAX_STREAMS_PER_DEVICE) endStream(mine[0], null);
    if (streams.size >= MAX_STREAMS) return send(res, 503, errorBody('UNAVAILABLE', 'Too many open event streams.'));
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    const stream = { res, deviceId: device.id, ping: setInterval(() => res.write(': ping\n\n'), 20_000) };
    stream.ping.unref?.();
    streams.add(stream);
    write(stream, 'hello', snapshotNow());
    req.on('close', () => {
      clearInterval(stream.ping);
      streams.delete(stream);
    });
  }

  function write(stream, event, data) {
    stream.res.write(`event: ${event}\ndata: ${json(data)}\n\n`);
    if (stream.res.writableLength > MAX_STREAM_BACKLOG) endStream(stream, null);
  }

  function endStream(stream, reason) {
    clearInterval(stream.ping);
    streams.delete(stream);
    try {
      if (reason) write(stream, 'revoked', { reason });
      stream.res.end();
    } catch {}
    setImmediate(() => stream.res.socket?.destroy());
  }

  /** The app's events, as the phone sees them; runs are also kept in runs.json. */
  function onAppEvent(event, data) {
    if (event !== 'run' && event !== 'items') return;
    if (event === 'run') {
      const run = projectRun(data, platformsNow());
      if (run?.id && lastRunStatus.get(run.id) !== run.status) {
        lastRunStatus.set(run.id, run.status);
        try {
          store.saveRuns([run, ...store.runs().filter((r) => r.id !== run.id)]);
        } catch {}
      }
      for (const stream of streams) write(stream, 'run', run);
    } else {
      const items = (Array.isArray(data) ? data : []).slice(0, 5000).map(projectItem);
      for (const stream of streams) write(stream, 'items', items);
    }
  }
  if (bridge?.subscribe) unsubscribe = bridge.subscribe(onAppEvent);

  // ---- other processes: the CLI turns it on or off, or revokes a device ----

  const onConfig = () => {
    const enabled = store.config().enabled;
    if (enabled && !listening) start().catch(() => {}).finally(changed);
    else if (!enabled && listening) {
      // Turned off by another process: its open code stops working too.
      cancelOffers(store, { by: 'app', now: now() });
      offer = null;
      stop('remote-off').finally(changed);
    }
  };
  const onDevices = () => closeRevoked();
  const onOffers = () => changed();
  if (watch) {
    store.ensureDir();
    watchFile(store.paths.config, { interval: 1000 }, onConfig).unref?.();
    watchFile(store.paths.devices, { interval: 1000 }, onDevices).unref?.();
    watchFile(store.paths.offers, { interval: 1000 }, onOffers).unref?.();
  }

  /** Stops listening and watching (the app is quitting, or a test is done). The setting stays. */
  async function close() {
    unwatchFile(store.paths.config, onConfig);
    unwatchFile(store.paths.devices, onDevices);
    unwatchFile(store.paths.offers, onOffers);
    unsubscribe?.();
    await stop('remote-off');
  }

  /** Gives a paired phone a scope or takes it back (the app's Phone remote section). */
  function setScope(deviceId, scope, on, { by = 'app' } = {}) {
    if (!setDeviceScope(store, deviceId, scope, on, { by })) throw new RemoteError('NOT_FOUND', 'No paired device has that id.');
    changed();
    return state();
  }

  return {
    store,
    state,
    setScope,
    enable,
    disable,
    resume,
    createOffer,
    cancelOffer,
    revoke,
    close,
    on: (event, fn) => events.on(event, fn),
    off: (event, fn) => events.off(event, fn),
    get listening() {
      return listening;
    },
    get pin() {
      return cert?.pin ?? null;
    },
  };
}

/** The app's own routes for the Phone remote section (on 127.0.0.1, behind the session secret). */
export function remoteRoutes(remote) {
  const wrap = (work) => async (body) => {
    try {
      return await work(body ?? {});
    } catch (error) {
      if (error instanceof RemoteError) return { ...remote.state(), ok: false, error: error.message };
      throw error;
    }
  };
  return {
    'GET /api/remote': async () => remote.state(),
    'POST /api/remote/enable': wrap(async (body) => (body.on === false ? remote.disable() : remote.enable())),
    'POST /api/remote/offer': wrap(async () => (remote.createOffer(), remote.state())),
    'POST /api/remote/offer/cancel': wrap(async () => remote.cancelOffer()),
    'POST /api/remote/revoke': wrap(async (body) => remote.revoke(String(body.device ?? ''))),
    'POST /api/remote/scope': wrap(async (body) => remote.setScope(String(body.device ?? ''), String(body.scope ?? ''), body.on === true)),
  };
}

/** For the app when it was started without a remote folder (the tests): the section says so. */
export const unavailableRoutes = () => ({
  'GET /api/remote': async () => ({ available: false, enabled: false, listening: false, devices: [], offer: null }),
});
