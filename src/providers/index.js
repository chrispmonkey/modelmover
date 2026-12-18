// The provider registry: every place a 3D model can come from or go to, behind one adapter contract.
//
//   import { createProvider } from './providers/index.js';
//   const from = createProvider('lepoly', { key, libraryIds: ['…'] });
//   const to = createProvider('s3', { accessKeyId, secretAccessKey, endpoint, bucket, prefix });
//   await Promise.all([from.connect(), to.connect()]);
//   const transfer = new Transfer({ source: from, destination: to, stateDir });
//
// ## The adapter contract
//
// @typedef {object} Capabilities
// @property {boolean} source        can list and download models
// @property {boolean} destination   can take models
// @property {{in: string[], out: string[]}} formats
//           in:  file extensions it takes ('.glb', … or '*' for anything)
//           out: what download({ format }) can be asked for ('glb', 'original', 'as stored'…)
// @property {{name, description, tags, license, categories, collections, versions, visibility, thumbnail, noAI: boolean}} metadata
//           which canonical fields have a field of their own there (the rest go in the description
//           footer and, for folder layouts, model.json)
// @property {boolean} idempotent    a retried upload can't make a duplicate
// @property {number|null} maxFileBytes  largest single upload (known after connect() for plan-bound platforms)
// @property {'token'|'keys'|'folder'} auth
//
// @typedef {object} Provider
// @property {string} id              'sketchfab' · 'lepoly' · 'local' · 's3'
// @property {string} name
// @property {Capabilities} capabilities
// @property {string} scope           where in the platform (library, bucket/prefix, folder, account): part of manifest keys
// @property {() => Promise<object>} connect   checks the credentials; resolves with account info ({ id, name, … })
//
// Source side (capabilities.source):
// @property {(opts?) => Promise<CanonicalModel[]>} listModels   the signed-in owner's models only
// @property {(opts?) => Promise<{id, name, description, modelIds: string[]}[]>} [collections]
// @property {(model: CanonicalModel, opts: {dir, format?, accept?, onProgress?(done, total), signal?}) => Promise<ModelPackage>} download
//           writes into `dir` (a work folder the pipeline owns and cleans) or hands back files where
//           they already are (Local); `accept` is the destination's formats.in, to choose a format it takes
//
// Destination side (capabilities.destination):
// @property {(model: CanonicalModel, opts?) => {payload, fields: MappingRow[], warnings: {code, text}[]}} mapFields
//           what each field becomes there, used by both the dry run and upload(): the report is the request
// @property {(pkg: ModelPackage, model: CanonicalModel, opts: {onProgress?, signal?, idempotencyKey?, workDir}) => Promise<{id, url, pending: boolean}>} upload
// @property {(result, opts: {onTick?, signal?}) => Promise<{id, url}>} [waitReady]   follows processing when upload() says pending
// @property {(id: string) => Promise<boolean>} [exists]
// @property {(id: string) => Promise<void>} [removeModel]
// @property {(collections: {name, description, destIds: string[]}[]) => Promise<{made}>} [ensureCollections]
// @property {(model, {since}) => Promise<{id, url, pending}|null>} [findUploaded]   for non-idempotent uploads whose answer was lost
//
// The canonical model record (CanonicalModel) and the package (ModelPackage) are documented in
// ./metadata.js.

import { SketchfabProvider, SKETCHFAB_CAPABILITIES } from './sketchfab.js';
import { LepolyProvider, LEPOLY_CAPABILITIES } from './lepoly.js';
import { LocalProvider, LOCAL_CAPABILITIES } from './local.js';
import { S3Provider, S3_CAPABILITIES } from './s3.js';

export const PROVIDERS = {
  sketchfab: {
    id: 'sketchfab',
    name: 'Sketchfab',
    capabilities: SKETCHFAB_CAPABILITIES,
    credentials: [{ name: 'token', label: 'API token', secret: true, help: 'https://sketchfab.com/settings/password' }],
    options: [
      { name: 'publish', label: 'Publish once processed', type: 'boolean', default: false },
      { name: 'private', label: 'Private (Pro plans and up)', type: 'boolean', default: false },
    ],
    create: (config) => new SketchfabProvider(config),
  },
  lepoly: {
    id: 'lepoly',
    name: 'Lepoly',
    capabilities: LEPOLY_CAPABILITIES,
    credentials: [{ name: 'key', label: 'API key', secret: true, help: 'Lepoly → your space’s settings → API keys (edit or manage preset to upload)' }],
    options: [
      { name: 'libraryId', label: 'Library (destination)', type: 'string' },
      { name: 'libraryIds', label: 'Libraries to read (source; all if empty)', type: 'string[]' },
    ],
    create: (config) => new LepolyProvider(config),
  },
  local: {
    id: 'local',
    name: 'Local folder',
    capabilities: LOCAL_CAPABILITIES,
    credentials: [{ name: 'path', label: 'Folder (or .zip to read from)', secret: false }],
    options: [],
    create: (config) => new LocalProvider(config),
  },
  s3: {
    id: 's3',
    name: 'S3-compatible storage',
    capabilities: S3_CAPABILITIES,
    credentials: [
      { name: 'accessKeyId', label: 'Access key ID', secret: false },
      { name: 'secretAccessKey', label: 'Secret access key', secret: true },
      { name: 'endpoint', label: 'Endpoint (empty for AWS)', secret: false },
      { name: 'region', label: 'Region (auto for R2)', secret: false },
      { name: 'bucket', label: 'Bucket', secret: false },
      { name: 'prefix', label: 'Folder prefix (optional)', secret: false },
    ],
    options: [],
    create: (config) => new S3Provider(config),
  },
};

/** A provider adapter, not yet connected. */
export function createProvider(id, config = {}) {
  const entry = PROVIDERS[id];
  if (!entry) throw new Error(`Unknown provider "${id}". Known: ${Object.keys(PROVIDERS).join(', ')}.`);
  return entry.create(config);
}

/** The providers, for a picker: id, name, what they can be, the fields to ask for. No functions. */
export function listProviders() {
  return Object.values(PROVIDERS).map(({ create, ...info }) => info);
}

/** Every source → destination pair that works (a provider can be both, e.g. Lepoly library → another library). */
export function supportedPairs() {
  const pairs = [];
  for (const from of Object.values(PROVIDERS)) {
    if (!from.capabilities.source) continue;
    for (const to of Object.values(PROVIDERS)) if (to.capabilities.destination) pairs.push({ from: from.id, to: to.id });
  }
  return pairs;
}

export { SketchfabProvider, LepolyProvider, LocalProvider, S3Provider };
