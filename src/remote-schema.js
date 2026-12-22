// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The phone remote's contract, modelmover-remote/1, as JSON Schemas (draft 2020-12 keywords, a small
// subset: see ./json-schema.js). docs/remote-protocol.md explains it in words; this file is what a
// phone app validates against. The computer checks every request body with these schemas and the
// tests check every response.
//
//   node src/remote-schema.js > modelmover-remote-1.json   writes them all as one JSON document.
//
// Compatibility (see the spec): within version 1, fields may be added to responses and events, and
// new endpoints and events may appear; nothing is removed or changes meaning. A phone ignores fields
// and events it doesn't know. Requests are strict (additionalProperties: false), so a phone sending a
// field the computer doesn't know gets 400 instead of having it silently ignored.

import { pathToFileURL } from 'node:url';

export const PROTOCOL = 'modelmover-remote/1';
export const PROTOCOLS = [PROTOCOL];
export const URI_SCHEME = 'modelmover';
export const ENVELOPE_ALG = 'X25519-HKDF-SHA256-A256GCM';

const B64URL = '^[A-Za-z0-9_-]+$';
const ID = '^[A-Za-z0-9_-]{22}$'; // 16 random bytes, base64url
const KEY32 = '^[A-Za-z0-9_-]{43}$'; // 32 bytes, base64url
const str = (maxLength, extra = {}) => ({ type: 'string', maxLength, ...extra });
const obj = (properties, required = Object.keys(properties), extra = {}) => ({ type: 'object', properties, required, ...extra });
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const time = { type: 'string', maxLength: 40, description: 'An ISO 8601 date and time, in UTC.' };
const int0 = { type: 'integer', minimum: 0 };
const strings = (maxItems, maxLength) => ({ type: 'array', items: str(maxLength), maxItems });
const ACCOUNT_ID = '^[A-Za-z0-9_-]{1,64}$';
const SIDE = { type: 'string', enum: ['source', 'destination'] };
const runs = { type: 'array', maxItems: 10, items: obj({ text: str(2000), bold: { type: 'boolean' } }, ['text']), description: 'Runs of text; bold ones are shown bold.' };

/** Error codes, with the HTTP status each comes with. */
export const ERRORS = {
  BAD_REQUEST: [400, 'The body is not JSON, or doesn’t match the request schema.'],
  UNSUPPORTED_PROTOCOL: [400, 'The request names a protocol version this computer doesn’t speak.'],
  PAIRING_FAILED: [403, 'No pairing offer has that id and code.'],
  PAIRING_EXPIRED: [410, 'The pairing code is right but has expired (2 minutes).'],
  PAIRING_USED: [410, 'The pairing code is right but was already used.'],
  UNAUTHORIZED: [401, 'No device token, or one that isn’t (or is no longer) paired.'],
  FORBIDDEN: [403, 'The request came from a browser (it has Origin or Sec-Fetch-* headers), or from outside the local network; or it asks for what a phone may never do (choose a folder on the computer).'],
  SCOPE_REQUIRED: [403, 'The phone hasn’t been given the scope this endpoint needs (accounts): the person allows it on the computer.'],
  NOT_FOUND: [404, 'No such endpoint. Every route the protocol doesn’t name answers this, the app’s own /api routes included.'],
  METHOD_NOT_ALLOWED: [405, 'The endpoint exists, with another method.'],
  TOO_LARGE: [413, 'The body is over 16 KiB; or a model file (200 MB) or thumbnail (10 MB) is over what the phone is sent. sizeBytes and maxBytes say by how much.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'A body that isn’t application/json.'],
  RATE_LIMITED: [429, 'Too many tries; wait retryAfter seconds.'],
  NOT_CONNECTED: [409, 'No source and destination are connected on the computer.'],
  NO_LIBRARY: [400, 'The copy needs a lepoly library and none is chosen.'],
  NOTHING_SELECTED: [400, 'None of the ids is a model of the source.'],
  BUSY: [409, 'A copy is already running.'],
  UNAVAILABLE: [503, 'The phone remote is being turned off.'],
  FILE_MISSING: [404, 'The model’s file is no longer where the computer kept it.'],
  NOT_ON_COMPUTER: [409, 'The file isn’t on the computer yet (the Sketchfab original before it was ever downloaded). The phone never starts a platform download.'],
  EXPORT_NOT_READY: [409, 'lepoly hasn’t made a GLB of this version yet, and its original can’t be shown.'],
  NOT_VIEWABLE: [415, 'The file is not GLB or glTF.'],
  RANGE_NOT_SATISFIABLE: [416, 'The Range header asks for bytes outside the file; Content-Range says its size.'],
  BAD_GATEWAY: [502, 'A platform (lepoly, Sketchfab, a thumbnail host) failed or refused; the message says which.'],
  ERROR: [500, 'Something else went wrong; the message says what.'],
};

/** A sealed message (./remote-envelope.js): for a relay, and for keys a phone sends (accounts). */
const ENVELOPE = obj(
  {
    v: { type: 'integer', const: 1 },
    kid: str(64, { pattern: '^[A-Za-z0-9_-]{8,64}$', description: 'The device id.' }),
    dir: { type: 'string', enum: ['d2p', 'p2d'] },
    seq: { type: 'integer', minimum: 1 },
    iv: str(16, { pattern: '^[A-Za-z0-9_-]{16}$' }),
    ct: str(1_000_000, { pattern: B64URL, description: 'AES-256-GCM ciphertext, then the 16-byte tag.' }),
  },
  ['v', 'kid', 'dir', 'seq', 'iv', 'ct'],
  { additionalProperties: false },
);

const DEFS = {
  error: obj(
    {
      error: obj(
        {
          code: str(40, { pattern: '^[A-Z_]+$', description: `Known codes: ${Object.keys(ERRORS).join(', ')}. A phone treats an unknown code by its HTTP status.` }),
          message: str(500, { description: 'Plain words for a person. Never holds a key.' }),
          retryAfter: { type: 'integer', minimum: 1, maximum: 3600, description: 'With RATE_LIMITED: seconds to wait (also the Retry-After header).' },
          sizeBytes: { type: 'integer', minimum: 0, description: 'With TOO_LARGE and RANGE_NOT_SATISFIABLE: the file’s size.' },
          maxBytes: { type: 'integer', minimum: 0, description: 'With TOO_LARGE: the most the phone is sent.' },
        },
        ['code', 'message'],
      ),
    },
    ['error'],
  ),
  platform: obj(
    {
      provider: str(32, { pattern: '^[a-z0-9]+$', description: 'The platform id, such as sketchfab, lepoly, s3, local.' }),
      name: str(64, { description: 'Its display name, such as Sketchfab or Google Drive.' }),
    },
    ['provider', 'name'],
    { description: 'A connected platform, by name only: never an account, a key, or anything about a key.' },
  ),
  counts: obj(Object.fromEntries(['queued', 'downloading', 'uploading', 'processing', 'done', 'failed', 'skipped'].map((k) => [k, { type: 'integer', minimum: 0 }])), ['queued', 'downloading', 'uploading', 'processing', 'done', 'failed', 'skipped']),
  problem: obj({ code: str(64), message: str(500) }, ['code', 'message']),
  run: obj(
    {
      id: nullable(str(64, { description: 'The run’s start time; the same run keeps the same id.' })),
      status: str(32, { pattern: '^[a-z-]+$', description: 'idle, running, pausing, paused, organizing, done or blocked; a phone shows an unknown status as it is.' }),
      total: { type: 'integer', minimum: 0 },
      counts: ref('counts'),
      totalBytes: { type: 'integer', minimum: 0 },
      downloadedBytes: { type: 'integer', minimum: 0 },
      uploadedBytes: { type: 'integer', minimum: 0 },
      startedAt: nullable(time),
      finishedAt: nullable(time),
      blocked: nullable(ref('problem')),
      source: nullable(ref('platform')),
      destination: nullable(ref('platform')),
    },
    ['id', 'status', 'total', 'counts', 'totalBytes', 'downloadedBytes', 'uploadedBytes', 'startedAt', 'finishedAt', 'blocked', 'source', 'destination'],
  ),
  item: obj(
    {
      id: str(256),
      name: str(300),
      stage: str(32, { pattern: '^[a-z-]+$', description: 'queued, downloading, uploading, processing, done, failed or skipped.' }),
      progress: { type: 'number', minimum: 0, maximum: 1 },
      sizeBytes: nullable({ type: 'integer', minimum: 0 }),
      error: nullable(ref('problem')),
      url: nullable(str(2048, { pattern: '^https://', description: 'Where the copy is at the destination (its lepoly page, for one), once it has landed. Added in this version: optional for older computers.' })),
    },
    ['id', 'name', 'stage', 'progress', 'sizeBytes', 'error'],
  ),
  model: obj(
    {
      id: str(256),
      name: str(300),
      sizeBytes: nullable({ type: 'integer', minimum: 0 }),
      format: nullable(str(32)),
      thumbnail: nullable(str(2048, { pattern: '^https://', description: 'An https image the phone may load; local thumbnails are not offered.' })),
      available: { type: 'boolean', description: 'False when the source has no file to give for it.' },
      copied: { type: 'boolean', description: 'Already at this destination, by this computer’s records.' },
      switchable: { type: 'boolean', description: 'Sketchfab sources: downloads are off, but the Beta option can switch them on for this copy (so the model may be picked while the option is on). Optional: older computers leave it out.' },
      hasThumbnail: { type: 'boolean', description: 'A thumbnail is at /v1/model/thumbnail?id= (local ones too, which `thumbnail` leaves out). Optional: older computers leave it out.' },
    },
    ['id', 'name', 'sizeBytes', 'format', 'thumbnail', 'available', 'copied'],
  ),
  library: obj({ id: str(128), name: str(200) }, ['id', 'name']),
  match: obj({
    id: str(256, { description: 'The source model.' }),
    kind: { type: 'string', enum: ['exact', 'probable'], description: 'exact: “Already in” (the copy names this model); probable: “Probably in” (same name and size).' },
    strength: nullable({ type: 'string', enum: ['strong', 'weak'] }),
    destId: str(256),
    destName: nullable(str(300)),
    url: nullable(str(2048, { pattern: '^https://' })),
    reason: nullable(str(500)),
  }),
  check: obj({
    status: str(32, { pattern: '^[a-z-]+$', description: 'idle, checking, done, failed, cancelled or unavailable (the destination can’t be listed).' }),
    destination: nullable(ref('platform')),
    libraryId: nullable(str(128)),
    text: nullable(str(300, { description: 'While checking: “Checking what’s already in lepoly… 120 looked at”.' })),
    looked: int0,
    capped: { type: 'boolean' },
    at: nullable(time),
    error: nullable(str(500)),
    counts: obj({ exact: int0, probable: int0 }),
    matches: { type: 'array', items: ref('match'), maxItems: 5000 },
  }),
  plan: obj({ name: nullable(str(64)), tier: nullable(str(32)), storageBytes: nullable(int0), maxUploadBytes: nullable(int0), modelsPerDay: nullable(int0), overPlan: { type: 'boolean' }, unlimited: { type: 'boolean' } }),
  limit: obj({ provider: str(32), name: str(64), maxFileBytes: nullable(int0), planName: nullable(str(64)), plan: nullable(ref('plan')) }),
  windowModel: obj({ id: str(64), name: str(300), editUrl: nullable(str(2048, { pattern: '^https://' })) }),
  windowFailed: obj({ id: str(64), name: str(300), editUrl: nullable(str(2048, { pattern: '^https://' })), error: nullable(str(500)) }),
  windowTexts: obj({
    heading: str(100, { description: 'The section’s heading: “Models with no download”.' }),
    title: str(200, { description: 'The option’s label.' }),
    badge: str(20),
    detail: runs,
    switchable: { ...int0, description: 'Models the option could switch (downloads off, public, published, not for sale, not copied yet).' },
    noSwitch: nullable(str(1000, { description: 'Why the others can’t be switched, exactly as the app says it; null when none.' })),
    disclosureSummary: str(200),
    confirm: obj({ body: { type: 'array', items: runs, maxItems: 10 }, note: str(500) }),
  }),
  window: obj({
    pending: { type: 'array', items: ref('windowModel'), maxItems: 500, description: 'Models an earlier copy may have left downloadable: “Switch them back now”.' },
    restoring: { type: 'boolean' },
    lastRecovery: nullable(obj({ at: nullable(time), auto: { type: 'boolean' }, restored: { type: 'array', items: ref('windowModel'), maxItems: 500 }, failed: { type: 'array', items: ref('windowFailed'), maxItems: 500 } })),
    disclosure: { ...strings(20, 600), description: 'What the option changes on Sketchfab: a heading line, then “- Topic: …” lines.' },
    texts: ref('windowTexts'),
  }),
  account: obj({
    id: str(64, { pattern: ACCOUNT_ID }),
    provider: str(32),
    name: str(64, { description: 'The platform’s name.' }),
    label: str(80, { description: 'The account’s name in the app (a nickname, or who it is).' }),
    who: nullable(str(200, { description: 'Who it is on the platform (a user name, a bucket), when known. Never a folder on the computer.' })),
    status: { type: 'string', enum: ['ready', 'bad', 'unchecked'] },
    problem: nullable(str(500)),
    connected: { type: 'array', items: SIDE, maxItems: 2, description: 'The sides it is used for now.' },
    saved: { type: 'boolean', description: 'Kept in the computer’s keychain.' },
    fromEnvironment: { type: 'boolean', description: 'Read from the environment on the computer: can’t be changed or forgotten here.' },
    canSave: { type: 'boolean' },
    canSource: { type: 'boolean' },
    canDestination: { type: 'boolean' },
    models: nullable(int0),
    changeable: { type: 'boolean', description: 'Its keys can be changed from a phone (not a folder, not from the environment).' },
  }),
  platformForm: obj({
    provider: str(32),
    name: str(64),
    summary: nullable(str(300)),
    canSource: { type: 'boolean' },
    canDestination: { type: 'boolean' },
    fromPhone: { type: 'boolean', description: 'False for folders on the computer: added there only.' },
    fields: { type: 'array', maxItems: 10, items: obj({ name: str(64), label: str(100), secret: { type: 'boolean' }, required: { type: 'boolean' }, pattern: nullable(str(200)), problem: nullable(str(300)), placeholder: nullable(str(100)) }) },
    steps: { type: 'array', maxItems: 10, items: obj({ text: str(500), link: nullable(obj({ url: str(2048, { pattern: '^https://' }), label: str(100) })) }) },
    scope: nullable(str(1000)),
    help: nullable(str(64, { description: 'A help article’s slug (GET /v1/help/article?slug=).' })),
  }),
  copyOptions: obj(
    {
      format: str(32, { pattern: '^[a-z0-9-]+$' }),
      libraryId: str(128, { pattern: B64URL }),
      quality: { type: 'string', enum: ['full', 'optimized'], description: 'Sketchfab → lepoly only.' },
      includeTags: { type: 'boolean' },
      mapCollections: { type: 'boolean' },
      publish: { type: 'boolean' },
      private: { type: 'boolean' },
      temporarilyDownloadable: { type: 'boolean', description: 'The Beta option (Sketchfab sources). Send true only after showing its confirmation (POST /v1/window/plan) and the person agreeing. Off by default.' },
    },
    [],
    { additionalProperties: false, description: 'The same options the app on the computer checks, as its page sends them.' },
  ),
  sealedEnvelope: ENVELOPE,
  credentials: { type: 'object', additionalProperties: str(4096), description: 'The platform form’s fields, by name (see platforms[].fields). Strings only.' },
  viewable: obj(
    {
      id: str(32, { pattern: '^[a-z-]+$', description: 'original, held-back, optimized, lepoly or copy; send it as GET /v1/model/file?file=.' }),
      label: str(64, { description: 'Such as “Sketchfab original”, “Optimized”, “On lepoly v3”, “The copy”.' }),
      detail: nullable(str(200)),
      format: { type: 'string', enum: ['glb', 'gltf'] },
      sizeBytes: nullable({ type: 'integer', minimum: 0 }),
      onComputer: { type: 'boolean', description: 'On this computer (else streamed from lepoly through it). A Sketchfab original that is not is listed, and answers NOT_ON_COMPUTER.' },
      version: nullable({ type: 'integer', minimum: 1, description: 'The lepoly version number, for one in lepoly.' }),
      url: str(600, { pattern: '^/v1/model/file\\?', description: 'Its GET /v1/model/file path and query, on this remote.' }),
      scene: nullable(str(600, { pattern: '^/v1/model/scene\\?', description: 'Its GET /v1/model/scene path and query: the look the computer’s viewer draws this file with (the Sketchfab original’s Sketchfab settings); null for every other file. Added in this version: optional, so a phone also accepts computers that predate it.' })),
    },
    ['id', 'label', 'detail', 'format', 'sizeBytes', 'onComputer', 'version', 'url'],
  ),
  modelDetail: obj(
    {
      id: str(256, { description: 'The catalog id it was asked by.' }),
      kind: { type: 'string', enum: ['migrator', 'transfer'] },
      name: str(300),
      source: nullable(ref('platform')),
      destination: nullable(ref('platform')),
      description: str(10_000),
      author: nullable(str(300, { description: 'The credit the model carries (“Name (profile)”), when the source has one.' })),
      url: nullable(str(2048, { pattern: '^https://', description: 'The model on its platform.' })),
      createdAt: nullable(time),
      publishedAt: nullable(time),
      visibility: nullable({ type: 'string', enum: ['public', 'private', 'draft', 'unlisted'] }),
      faceCount: nullable({ type: 'integer', minimum: 0 }),
      vertexCount: nullable({ type: 'integer', minimum: 0 }),
      license: nullable(obj({ label: str(200), url: nullable(str(2048, { pattern: '^https://' })) })),
      tags: { type: 'array', items: str(100), maxItems: 100 },
      categories: { type: 'array', items: str(100), maxItems: 50 },
      collections: { type: 'array', items: str(200), maxItems: 100 },
      available: { type: 'boolean', description: 'False when the source has no file to give for it.' },
      sizeBytes: nullable({ type: 'integer', minimum: 0 }),
      format: nullable(str(32)),
      files: { type: 'array', maxItems: 200, items: obj({ format: nullable(str(32)), sizeBytes: nullable({ type: 'integer', minimum: 0 }), name: nullable(str(300, { description: 'A file name inside the model’s folder (a local source); never a path on the computer.' })) }), description: 'What the source holds or can hand over: Sketchfab’s archives, or a folder model’s files.' },
      thumbnails: { type: 'array', maxItems: 2, items: obj({ size: { type: 'string', enum: ['small', 'large'] }, url: str(600, { pattern: '^/v1/model/thumbnail\\?' }) }), description: 'Paths on this remote (GET /v1/model/thumbnail), never a platform link or a local path.' },
      switchable: { type: 'boolean', description: 'Sketchfab only: not downloadable now, but the Beta option can make it downloadable for its own copy.' },
      noSwitch: nullable(str(500, { description: 'Why the Beta option can’t switch this one, in the app’s words.' })),
      copy: obj(
        {
          status: str(32, { pattern: '^[a-z-]+$', description: 'not-copied, queued, downloading, uploading, processing, copied or failed.' }),
          url: nullable(str(2048, { pattern: '^https://', description: 'The copy at the destination (its lepoly page), when there is one.' })),
          copiedAt: nullable(time),
          quality: nullable({ type: 'string', enum: ['full', 'optimized'] }),
          markedByHand: { type: 'boolean' },
          error: nullable(ref('problem')),
        },
        ['status', 'url', 'copiedAt', 'quality', 'markedByHand', 'error'],
        { description: 'Its status at the connected destination.' },
      ),
      viewable: { type: 'array', items: ref('viewable'), maxItems: 8, description: 'The files the 3D viewer can show, in the app’s order.' },
    },
    ['id', 'kind', 'name', 'source', 'destination', 'description', 'author', 'url', 'createdAt', 'publishedAt', 'visibility', 'faceCount', 'vertexCount', 'license', 'tags', 'categories', 'collections', 'available', 'sizeBytes', 'format', 'files', 'thumbnails', 'switchable', 'noSwitch', 'copy', 'viewable'],
  ),
};

const MESSAGES = {
  helloResponse: obj(
    {
      protocol: { const: PROTOCOL, type: 'string' },
      protocols: { type: 'array', items: str(64), minItems: 1, description: 'Every version this computer speaks.' },
      app: { const: 'Model Mover', type: 'string' },
    },
    ['protocol', 'protocols', 'app'],
  ),
  pairRequest: obj(
    {
      protocol: { type: 'string', const: PROTOCOL },
      offer: str(22, { pattern: ID, description: 'The QR code’s o.' }),
      code: str(43, { pattern: KEY32, description: 'The QR code’s c.' }),
      device: obj(
        {
          name: str(64, { minLength: 1, description: 'What the computer lists it as, such as “Chris’s iPhone”.' }),
          platform: { type: 'string', enum: ['ios', 'android', 'other'] },
          app: str(64, { description: 'The phone app and its version, for the list of devices.' }),
        },
        ['name', 'platform'],
        { additionalProperties: false },
      ),
      publicKey: str(43, { pattern: KEY32, description: 'The phone’s X25519 public key, for the envelope.' }),
    },
    ['protocol', 'offer', 'code', 'device', 'publicKey'],
    { additionalProperties: false },
  ),
  pairResponse: obj({
    protocol: { type: 'string', const: PROTOCOL },
    device: obj({ id: str(22, { pattern: ID }), name: str(64) }),
    token: str(100, { pattern: '^mmr1\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}$', description: 'The device token. Keep it in the phone’s secure storage; it is shown once.' }),
    computer: obj({ id: str(22, { pattern: ID }), name: str(64) }),
    envelope: obj({ alg: { type: 'string', const: ENVELOPE_ALG }, publicKey: str(43, { pattern: KEY32 }) }),
  }),
  statusResponse: obj({
    protocol: { type: 'string', const: PROTOCOL },
    computer: obj({ id: str(22, { pattern: ID }), name: str(64) }),
    device: obj({ id: str(22, { pattern: ID }), name: str(64), scopes: { type: 'array', items: { type: 'string', enum: ['accounts'] }, maxItems: 4, description: 'What the person allowed this phone beyond watching and running copies. Added in this version: optional, so a phone also accepts computers that predate it.' } }, ['id', 'name']),
    pair: nullable(
      obj(
        {
          kind: { type: 'string', enum: ['migrator', 'transfer'], description: 'migrator: Sketchfab → lepoly with its extra options; transfer: any other pair.' },
          source: ref('platform'),
          destination: ref('platform'),
          libraryId: nullable(str(128)),
          libraries: { type: 'array', items: ref('library'), maxItems: 500, description: 'A lepoly destination’s libraries, when the computer has listed them.' },
          formats: { type: 'array', items: str(32), maxItems: 32, description: 'The formats the source can give.' },
          accounts: obj({ source: nullable(str(64, { pattern: ACCOUNT_ID })), destination: nullable(str(64, { pattern: ACCOUNT_ID })) }, ['source', 'destination'], { description: 'Which account each side uses (ids, as in GET /v1/accounts). Added in this version: optional.' }),
          summary: str(300, { description: 'What the route does, in one line ("A copy, not a move: …"). Added in this version: optional.' }),
        },
        ['kind', 'source', 'destination', 'libraryId', 'libraries', 'formats'],
      ),
    ),
    busy: { type: 'boolean' },
    run: nullable(ref('run')),
  }),
  catalogResponse: obj({
    models: { type: 'array', items: ref('model'), maxItems: 200 },
    page: { type: 'integer', minimum: 1 },
    perPage: { type: 'integer', minimum: 1, maximum: 200 },
    total: { type: 'integer', minimum: 0 },
    pages: { type: 'integer', minimum: 0 },
  }),
  copyStartRequest: obj(
    {
      ids: { type: 'array', items: str(256, { minLength: 1 }), minItems: 1, maxItems: 5000 },
      options: ref('copyOptions'),
    },
    ['ids'],
    { additionalProperties: false },
  ),
  emptyRequest: { type: 'object', properties: {}, additionalProperties: false, description: 'An empty object, or no body.' },
  copyResponse: obj({ run: nullable(ref('run')), items: { type: 'array', items: ref('item'), maxItems: 5000 } }),
  controlResponse: obj({ run: nullable(ref('run')) }),
  runsResponse: obj({ runs: { type: 'array', items: ref('run'), maxItems: 20, description: 'Newest first.' } }),
  modelDetailResponse: obj({ model: ref('modelDetail') }),
  sceneResponse: obj({
    scene: nullable({
      type: 'object',
      properties: { format: { type: 'string', const: 'modelmover/scene@1' } },
      required: ['format'],
      description: 'The look, in the computer viewer’s format (docs/viewer-scene.md). No link, key or Sketchfab id is in it.',
    }),
    reason: nullable(str(500, { description: 'Why there is no scene, in plain words; null with one.' })),
    none: { type: 'boolean', description: 'Sketchfab has no settings for this model: draw the normal look without a note.' },
  }),
  copyRetryRequest: obj({ ids: { type: 'array', items: str(256, { minLength: 1 }), minItems: 1, maxItems: 5000, description: 'Without ids: every failed item.' } }, [], { additionalProperties: false }),
  copyPracticeRequest: obj({ ids: { type: 'array', items: str(256, { minLength: 1 }), minItems: 1, maxItems: 5000 }, options: ref('copyOptions') }, ['ids'], { additionalProperties: false }),
  practiceResponse: obj({
    kind: { type: 'string', enum: ['migrator', 'transfer'] },
    totals: obj({ models: int0, transfer: int0, skip: int0, fail: int0, bytes: int0, temporary: nullable(int0) }),
    models: {
      type: 'array',
      maxItems: 5000,
      items: obj({
        id: str(256),
        name: str(300),
        sizeBytes: nullable(int0),
        action: { type: 'string', enum: ['transfer', 'skip', 'fail'] },
        reason: nullable(str(500)),
        temporary: { type: 'boolean', description: 'Would be made downloadable for a moment (the Beta option).' },
        copied: nullable(obj({ how: str(32), destName: nullable(str(300)), url: nullable(str(2048, { pattern: '^https://' })) })),
        warnings: strings(20, 300),
      }),
    },
    dropped: { ...strings(50, 64), description: 'Fields the destination has no place for.' },
    limits: obj({ source: nullable(ref('limit')), destination: nullable(ref('limit')) }),
  }),
  checkStartRequest: obj({ libraryId: str(128, { pattern: B64URL }), refresh: { type: 'boolean' } }, [], { additionalProperties: false }),
  checkResponse: ref('check'),
  matchRequest: obj(
    {
      id: str(256, { minLength: 1, description: 'The source model.' }),
      verdict: { type: 'string', enum: ['copied', 'not-same', 'undo'], description: 'copied: “Same model” (mark it as already there); not-same: “Not the same” (remembered); undo.' },
      destId: str(256, { minLength: 1, description: 'The match’s destId (needed but for undo).' }),
      destName: str(300),
      destUrl: str(2048, { pattern: '^https://' }),
      libraryId: str(128, { pattern: B64URL }),
    },
    ['id', 'verdict'],
    { additionalProperties: false },
  ),
  matchResponse: obj({ id: str(256), match: nullable(ref('match')), copied: { type: 'boolean' } }),
  planResponse: obj({ source: nullable(ref('limit')), destination: nullable(ref('limit')), lepoly: nullable(ref('plan')) }),
  helpIndexResponse: obj({ articles: { type: 'array', maxItems: 200, items: obj({ slug: str(64), title: str(200), group: nullable(str(64)), summary: nullable(str(500)) }) } }),
  helpArticleResponse: obj({ slug: str(64), title: str(200), group: nullable(str(64)), markdown: str(200_000, { description: 'The article in Markdown, as the app’s help shows it.' }) }),
  windowResponse: ref('window'),
  windowRestoreResponse: obj({ restored: { type: 'array', items: ref('windowModel'), maxItems: 500 }, failed: { type: 'array', items: ref('windowFailed'), maxItems: 500 }, needsSketchfab: { type: 'boolean' }, wrongAccount: { type: 'boolean' }, state: ref('window') }),
  windowPlanRequest: obj({ ids: { type: 'array', items: str(256, { minLength: 1 }), minItems: 1, maxItems: 5000, description: 'The models picked for the copy; only those the option would switch count.' } }, ['ids'], { additionalProperties: false }),
  windowPlanResponse: obj({
    count: int0,
    title: str(200),
    action: str(100),
    body: { type: 'array', items: runs, maxItems: 10 },
    lines: { ...strings(10, 1000), description: 'Credits, models left out, licenses lent: read from Sketchfab now.' },
    switching: int0,
    leftOut: strings(500, 300),
    unlicensed: strings(500, 300),
    credits: nullable(obj({ remaining: int0, renewsAt: nullable(time) })),
    disclosure: strings(20, 600),
    note: str(500),
  }),
  scopeRequestResponse: obj({ scopes: { type: 'array', items: { type: 'string', enum: ['accounts'] } }, requested: { type: 'array', items: { type: 'string', enum: ['accounts'] } } }),
  accountsResponse: obj({
    accounts: { type: 'array', items: ref('account'), maxItems: 200 },
    keychain: obj({ available: { type: 'boolean' } }),
    sides: obj({ source: nullable(str(64)), destination: nullable(str(64)) }),
    platforms: { type: 'array', items: ref('platformForm'), maxItems: 100 },
    recentRoutes: { type: 'array', items: obj({ source: str(64, { pattern: ACCOUNT_ID }), destination: str(64, { pattern: ACCOUNT_ID }) }, ['source', 'destination'], { additionalProperties: false }), maxItems: 5, description: 'Routes used lately on this computer, newest first, other than the one in use. Added in this version: optional.' },
  }, ['accounts', 'keychain', 'sides', 'platforms']),
  accountResultResponse: obj({
    ok: { type: 'boolean' },
    account: nullable(str(64)),
    error: nullable(str(500)),
    errors: nullable({ type: 'object', additionalProperties: str(500), description: 'What is wrong, by field or platform.' }),
    help: nullable(str(64)),
    accounts: { type: 'array', items: ref('account'), maxItems: 200 },
    keychain: obj({ available: { type: 'boolean' } }),
    sides: obj({ source: nullable(str(64)), destination: nullable(str(64)) }),
    platforms: { type: 'array', items: ref('platformForm'), maxItems: 100 },
    recentRoutes: { type: 'array', items: obj({ source: str(64, { pattern: ACCOUNT_ID }), destination: str(64, { pattern: ACCOUNT_ID }) }, ['source', 'destination'], { additionalProperties: false }), maxItems: 5, description: 'Routes used lately on this computer, newest first, other than the one in use. Added in this version: optional.' },
  }, ['ok', 'account', 'error', 'errors', 'help', 'accounts', 'keychain', 'sides', 'platforms']),
  accountAddRequest: obj(
    { provider: str(32, { pattern: '^[a-z0-9]+$' }), credentials: ref('credentials'), sealed: ref('sealedEnvelope'), label: str(80), remember: { type: 'boolean', description: 'Keep it in the computer’s keychain.' } },
    ['provider'],
    { additionalProperties: false, description: 'credentials, or sealed (an envelope holding { credentials }), or both.' },
  ),
  accountUpdateRequest: obj({ account: str(64, { pattern: ACCOUNT_ID }), credentials: ref('credentials'), sealed: ref('sealedEnvelope'), label: str(80), remember: { type: 'boolean' } }, ['account'], { additionalProperties: false, description: 'A field left out keeps its value.' }),
  accountRequest: obj({ account: str(64, { pattern: ACCOUNT_ID }) }, ['account'], { additionalProperties: false }),
  accountUseRequest: obj(
    {
      side: SIDE,
      account: str(64, { pattern: ACCOUNT_ID }),
      options: obj({ libraryId: str(128, { pattern: B64URL }), libraryIds: { type: 'array', items: str(128, { pattern: B64URL }), maxItems: 100 }, publish: { type: 'boolean' }, private: { type: 'boolean' } }, [], { additionalProperties: false }),
    },
    ['side', 'account'],
    { additionalProperties: false },
  ),
  accountRouteRequest: obj({ source: str(64, { pattern: ACCOUNT_ID }), destination: str(64, { pattern: ACCOUNT_ID }) }, ['source', 'destination'], { additionalProperties: false }),
  disconnectRequest: obj({ side: SIDE }, [], { additionalProperties: false, description: 'Without side: both.' }),
  sealedCredentials: obj({ credentials: ref('credentials') }, ['credentials'], { additionalProperties: false, description: 'The plaintext inside accountAddRequest.sealed / accountUpdateRequest.sealed.' }),
  verifyResponse: obj({
    total: { type: 'integer', minimum: 0, description: 'Models in the run.' },
    landed: { type: 'integer', minimum: 0, description: 'Copied (or already there).' },
    present: { type: 'integer', minimum: 0, description: 'Of those, found at the destination now.' },
    waiting: { type: 'integer', minimum: 0 },
    missing: { type: 'array', maxItems: 500, items: obj({ id: str(256), name: str(300) }), description: 'Landed, but no longer at the destination.' },
    unchecked: { type: 'array', maxItems: 500, items: obj({ id: str(256), name: str(300), message: str(500) }) },
    failed: { type: 'array', maxItems: 500, items: obj({ id: str(256), name: str(300), code: nullable(str(64)), message: nullable(str(500)) }) },
    checkedAt: time,
  }),
  unpairResponse: obj({ ok: { type: 'boolean', const: true } }),
  errorResponse: ref('error'),

  // ---- events on GET /v1/events (text/event-stream: `event: <name>` and `data: <JSON>`) ----
  helloEvent: obj({ run: nullable(ref('run')), items: { type: 'array', items: ref('item'), maxItems: 5000 } }),
  runEvent: ref('run'),
  itemsEvent: { type: 'array', items: ref('item'), maxItems: 5000 },
  revokedEvent: obj({ reason: { type: 'string', enum: ['revoked', 'remote-off'] } }),

  // ---- the pairing URI's query, as a phone parses it (each key once, h repeated) ----
  pairingUri: obj(
    {
      v: { type: 'string', const: '1' },
      h: { type: 'array', items: str(45, { pattern: '^[0-9a-fA-F:.]+$' }), minItems: 1, maxItems: 8, description: 'The computer’s LAN addresses (IPv4), in order to try.' },
      p: { type: 'integer', minimum: 1, maximum: 65535 },
      fp: str(43, { pattern: KEY32, description: 'SHA-256 of the computer’s TLS certificate (DER), base64url: the pin.' }),
      c: str(43, { pattern: KEY32, description: 'The one-time pairing code.' }),
      o: str(22, { pattern: ID, description: 'The offer id.' }),
      e: { type: 'integer', minimum: 0, description: 'When the code expires, in Unix seconds.' },
      n: str(64, { description: 'The computer’s name, to show while pairing.' }),
    },
    ['v', 'h', 'p', 'fp', 'c', 'o', 'e'],
  ),

  // ---- the envelope, for a relay (src/remote-envelope.js) ----
  envelope: ENVELOPE,
  envelopeRequest: obj(
    { type: { const: 'request', type: 'string' }, id: str(64), method: { type: 'string', enum: ['GET', 'POST'] }, path: str(512, { pattern: '^/v1/' }), body: {} },
    ['type', 'id', 'method', 'path'],
    { additionalProperties: false },
  ),
  envelopeResponse: obj({ type: { const: 'response', type: 'string' }, id: str(64), status: { type: 'integer', minimum: 100, maximum: 599 }, body: {} }, ['type', 'id', 'status', 'body']),
  envelopeEvent: obj({ type: { const: 'event', type: 'string' }, event: str(32), data: {} }, ['type', 'event', 'data']),
};

/** Every schema, each standalone (with the $defs it uses), by name. */
export const SCHEMAS = Object.fromEntries(
  Object.entries(MESSAGES).map(([name, schema]) => [
    name,
    { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `urn:modelmover:remote:1:${name}`, title: `${PROTOCOL} ${name}`, ...schema, $defs: DEFS },
  ]),
);

/**
 * The endpoints: method, path, whether a device token is needed, the scope the phone must have been
 * given on the computer (none: any paired phone), and the schemas of each side.
 */
export const ENDPOINTS = [
  { method: 'GET', path: '/v1/hello', auth: false, request: null, response: 'helloResponse', status: 200 },
  { method: 'POST', path: '/v1/pair', auth: false, request: 'pairRequest', response: 'pairResponse', status: 201 },
  { method: 'GET', path: '/v1/status', auth: true, request: null, response: 'statusResponse', status: 200 },
  { method: 'GET', path: '/v1/catalog', auth: true, request: null, response: 'catalogResponse', status: 200, query: { page: 'integer ≥ 1 (default 1)', perPage: 'integer 1–200 (default 50)', refresh: '1 to list the source again' } },
  { method: 'GET', path: '/v1/copy', auth: true, request: null, response: 'copyResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/start', auth: true, request: 'copyStartRequest', response: 'copyResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/pause', auth: true, request: 'emptyRequest', response: 'controlResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/resume', auth: true, request: 'emptyRequest', response: 'controlResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/stop', auth: true, request: 'emptyRequest', response: 'controlResponse', status: 200 },
  { method: 'GET', path: '/v1/runs', auth: true, request: null, response: 'runsResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/verify', auth: true, request: 'emptyRequest', response: 'verifyResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/retry', auth: true, request: 'copyRetryRequest', response: 'controlResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/reset', auth: true, request: 'emptyRequest', response: 'copyResponse', status: 200 },
  { method: 'POST', path: '/v1/copy/practice', auth: true, request: 'copyPracticeRequest', response: 'practiceResponse', status: 200 },
  { method: 'GET', path: '/v1/destination/check', auth: true, request: null, response: 'checkResponse', status: 200 },
  { method: 'POST', path: '/v1/destination/check', auth: true, request: 'checkStartRequest', response: 'checkResponse', status: 200 },
  { method: 'POST', path: '/v1/destination/check/cancel', auth: true, request: 'emptyRequest', response: 'checkResponse', status: 200 },
  { method: 'POST', path: '/v1/destination/match', auth: true, request: 'matchRequest', response: 'matchResponse', status: 200 },
  { method: 'GET', path: '/v1/plan', auth: true, request: null, response: 'planResponse', status: 200, query: { libraryId: 'a lepoly library (default: the first)', refresh: '1 to ask lepoly again' } },
  { method: 'GET', path: '/v1/help', auth: true, request: null, response: 'helpIndexResponse', status: 200 },
  { method: 'GET', path: '/v1/help/article', auth: true, request: null, response: 'helpArticleResponse', status: 200, query: { slug: 'an article’s slug (required)' } },
  { method: 'GET', path: '/v1/window', auth: true, request: null, response: 'windowResponse', status: 200 },
  { method: 'POST', path: '/v1/window/restore', auth: true, request: 'emptyRequest', response: 'windowRestoreResponse', status: 200 },
  { method: 'POST', path: '/v1/window/plan', auth: true, request: 'windowPlanRequest', response: 'windowPlanResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/request', auth: true, request: 'emptyRequest', response: 'scopeRequestResponse', status: 200 },
  { method: 'GET', path: '/v1/accounts', auth: true, scope: 'accounts', request: null, response: 'accountsResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/add', auth: true, scope: 'accounts', request: 'accountAddRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/update', auth: true, scope: 'accounts', request: 'accountUpdateRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/test', auth: true, scope: 'accounts', request: 'accountRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/forget', auth: true, scope: 'accounts', request: 'accountRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/use', auth: true, scope: 'accounts', request: 'accountUseRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/route', auth: true, scope: 'accounts', request: 'accountRouteRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/swap', auth: true, scope: 'accounts', request: 'emptyRequest', response: 'accountResultResponse', status: 200 },
  { method: 'POST', path: '/v1/accounts/disconnect', auth: true, scope: 'accounts', request: 'disconnectRequest', response: 'accountResultResponse', status: 200 },
  { method: 'GET', path: '/v1/model', auth: true, request: null, response: 'modelDetailResponse', status: 200, query: { id: 'a catalog model’s id (required)' } },
  { method: 'GET', path: '/v1/model/file', auth: true, request: null, response: null, status: 200, binary: 'model/gltf-binary or model/gltf+json; Range, ETag', query: { id: 'a catalog model’s id (required)', file: 'a viewable file’s id (required)' } },
  { method: 'GET', path: '/v1/model/scene', auth: true, request: null, response: 'sceneResponse', status: 200, query: { id: 'a catalog model’s id (required)', file: 'a viewable file’s id whose scene is not null (required)' } },
  { method: 'GET', path: '/v1/env', auth: true, request: null, response: null, status: 200, binary: 'image/vnd.radiance (a Radiance .hdr); ETag', query: { preset: 'hdri-studio, hdri-overcast or hdri-interior (required)' } },
  { method: 'GET', path: '/v1/model/thumbnail', auth: true, request: null, response: null, status: 200, binary: 'image/png, image/jpeg, image/webp or image/gif', query: { id: 'a catalog model’s id (required)', size: 'small (default) or large' } },
  { method: 'GET', path: '/v1/events', auth: true, request: null, response: null, status: 200, events: { hello: 'helloEvent', run: 'runEvent', items: 'itemsEvent', revoked: 'revokedEvent' } },
  { method: 'POST', path: '/v1/unpair', auth: true, request: 'emptyRequest', response: 'unpairResponse', status: 200 },
];

/** Everything, as one JSON document. */
export const bundle = () => ({ protocol: PROTOCOL, protocols: PROTOCOLS, envelope: ENVELOPE_ALG, errors: Object.fromEntries(Object.entries(ERRORS).map(([code, [status, meaning]]) => [code, { status, meaning }])), endpoints: ENDPOINTS, schemas: SCHEMAS });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(`${JSON.stringify(bundle(), null, 2)}\n`);
