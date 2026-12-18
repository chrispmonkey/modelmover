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

// Each entry also carries what the onboarding shows: a one-line summary, what it is as a source and
// as a destination, and a guide to its credentials (where to get them, what they must allow, links to
// the exact settings pages, and the help article: docs/help/<help>.md). `required` fields must be
// filled; `pattern` is checked in the browser before anything is sent, `problem` says what is wrong.
export const PROVIDERS = {
  sketchfab: {
    id: 'sketchfab',
    name: 'Sketchfab',
    summary: 'Your models on sketchfab.com, drafts and private ones included.',
    asSource: 'Your own models and collections (never purchases or likes)',
    asDestination: 'New models on your account, as drafts',
    capabilities: SKETCHFAB_CAPABILITIES,
    credentials: [
      { name: 'token', label: 'API token', secret: true, required: true, pattern: '^\\S{20,}$', problem: 'An API token is one long word with no spaces. Copy it again from Settings → Password & API.', help: 'connect-sketchfab', placeholder: '32 letters and digits' },
    ],
    options: [
      { name: 'publish', label: 'Publish once processed', type: 'boolean', default: false, side: 'destination' },
      { name: 'private', label: 'Private (Pro plans and up)', type: 'boolean', default: false, side: 'destination' },
    ],
    guide: {
      steps: [
        { text: 'Sign in to Sketchfab and open Settings → Password & API.', link: { href: 'https://sketchfab.com/settings/password', label: 'Open Sketchfab settings' } },
        { text: 'Under API token, copy the token.' },
        { text: 'Paste it below. It stays in the program running on this computer.' },
      ],
      scope: 'The token can read your models and upload new ones. The app only reads unless Sketchfab is where models go, and never deletes or unpublishes anything there.',
      help: 'connect-sketchfab',
    },
    create: (config) => new SketchfabProvider(config),
  },
  lepoly: {
    id: 'lepoly',
    name: 'Lepoly',
    summary: 'The libraries of a Lepoly space.',
    asSource: 'Every asset of the libraries your key reaches, and their collections',
    asDestination: 'New assets in the library you choose',
    capabilities: LEPOLY_CAPABILITIES,
    credentials: [
      { name: 'key', label: 'API key', secret: true, required: true, pattern: '^lp_\\S+$', problem: 'A Lepoly API key starts with lp_. Copy the whole key; Lepoly shows it once.', help: 'connect-lepoly', placeholder: 'lp_…' },
    ],
    options: [
      { name: 'libraryId', label: 'Library (destination)', type: 'string', side: 'destination' },
      { name: 'libraryIds', label: 'Libraries to read (source; all if empty)', type: 'string[]', side: 'source' },
    ],
    guide: {
      steps: [
        { text: 'In Lepoly, open your space’s settings, then API keys.', link: { href: 'https://lepoly.com/app', label: 'Open Lepoly' } },
        { text: 'Create a key. To copy models into Lepoly choose the edit or manage preset; to copy models out, read is enough.' },
        { text: 'Copy the key (it starts with lp_) and paste it below. Lepoly shows it only once.' },
      ],
      scope: 'As a source the key only needs to read. As a destination it needs edit or manage, which can upload. Nothing in Lepoly is deleted unless you ask for it in the Lepoly library tab.',
      help: 'connect-lepoly',
    },
    create: (config) => new LepolyProvider(config),
  },
  local: {
    id: 'local',
    name: 'Local folder',
    summary: 'A folder on this computer, or a .zip to read from.',
    asSource: 'Every model file under a folder, or inside a .zip',
    asDestination: 'One folder per model, with a model.json',
    capabilities: LOCAL_CAPABILITIES,
    credentials: [
      { name: 'path', label: 'Folder (or .zip to read from)', secret: false, required: true, help: 'connect-local', placeholder: '~/3D models' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Type or paste the full path of a folder, such as ~/Documents/3D or C:\\Users\\you\\3D.' },
        { text: 'As a source, every model file under it is found, with the textures and sidecars beside it. A .zip is unpacked to a temporary folder and read the same way.' },
        { text: 'As a destination, each model gets a folder of its own. The folder is created if it doesn’t exist.' },
      ],
      scope: 'Nothing to sign in to. The app reads and writes only inside the folder you give it.',
      help: 'connect-local',
    },
    create: (config) => new LocalProvider(config),
  },
  s3: {
    id: 's3',
    name: 'S3-compatible storage',
    summary: 'A bucket on AWS S3, Cloudflare R2, Backblaze B2 or MinIO.',
    asSource: 'Model folders, or loose model files, under a bucket and prefix',
    asDestination: 'One folder per model under the prefix, with a model.json',
    capabilities: S3_CAPABILITIES,
    credentials: [
      { name: 'accessKeyId', label: 'Access key ID', secret: false, required: true, pattern: '^\\S{8,}$', problem: 'The access key ID is one word with no spaces.', help: 'connect-s3' },
      { name: 'secretAccessKey', label: 'Secret access key', secret: true, required: true, pattern: '^\\S{8,}$', problem: 'The secret is one word with no spaces. It is shown once when the key is made.', help: 'connect-s3' },
      { name: 'endpoint', label: 'Endpoint (empty for AWS)', secret: false, pattern: '^https?://[^\\s/]+', problem: 'The endpoint is a web address, such as https://<account>.r2.cloudflarestorage.com.', help: 'connect-s3', placeholder: 'https://…' },
      { name: 'region', label: 'Region (auto for R2)', secret: false, pattern: '^[a-z0-9-]+$', problem: 'A region is lower-case letters, digits and hyphens, such as eu-west-1 or auto.', help: 'connect-s3', placeholder: 'us-east-1' },
      { name: 'bucket', label: 'Bucket', secret: false, required: true, pattern: '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$', problem: 'Bucket names are 3 to 63 lower-case letters, digits, dots and hyphens.', help: 'connect-s3' },
      { name: 'prefix', label: 'Folder prefix (optional)', secret: false, help: 'connect-s3', placeholder: 'models/' },
    ],
    options: [],
    variants: [
      { id: 'aws', label: 'AWS S3', endpoint: '', region: 'us-east-1', note: 'Leave the endpoint empty and set the bucket’s region.', link: { href: 'https://console.aws.amazon.com/iam/home#/users', label: 'Open the IAM console' } },
      { id: 'r2', label: 'Cloudflare R2', endpoint: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com', region: 'auto', note: 'The endpoint, with your account id, is on the R2 API tokens page. Region is auto.', link: { href: 'https://dash.cloudflare.com/?to=/:account/r2/api-tokens', label: 'Open R2 API tokens' } },
      { id: 'b2', label: 'Backblaze B2', endpoint: 'https://s3.us-west-004.backblazeb2.com', region: 'us-west-004', note: 'The endpoint is on the bucket’s details page; the region is the part after “s3.”.', link: { href: 'https://secure.backblaze.com/app_keys.htm', label: 'Open B2 App Keys' } },
      { id: 'other', label: 'MinIO or another', endpoint: '', region: '', note: 'Any storage that speaks the S3 API: give its endpoint and region.' },
    ],
    guide: {
      steps: [
        { text: 'Create an access key limited to one bucket, with read and write (AWS: an IAM user; R2: an API token with Object Read & Write; B2: an application key with Read and Write).' },
        { text: 'Copy the access key ID and the secret access key. The secret is shown once.' },
        { text: 'Fill in the bucket, and the endpoint and region for anything but AWS.' },
      ],
      scope: 'As a source the key needs to list and read objects. As a destination it also needs to write them; the app deletes only stale files inside a model folder it is rewriting.',
      help: 'connect-s3',
    },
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
