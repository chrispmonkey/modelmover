// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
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
// @property {string} id              'sketchfab' · 'lepoly' · 'local' · 's3' · 'scenario' · 'polycam' · 'echo3d' · 'fab' · 'cgtrader' · 'aps' · 'huggingface' · 'cesium' · 'meshy' · 'tripo' · 'rodin' · 'gdrive' · 'dropbox' · 'unity' · 'thingiverse' · 'myminifactory'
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
import { ScenarioProvider, SCENARIO_CAPABILITIES } from './scenario.js';
import { PolycamProvider, POLYCAM_CAPABILITIES } from './polycam.js';
import { Echo3DProvider, ECHO3D_CAPABILITIES } from './echo3d.js';
import { FabProvider, FAB_CAPABILITIES } from './fab.js';
import { CGTraderProvider, CGTRADER_CAPABILITIES } from './cgtrader.js';
import { APSProvider, APS_CAPABILITIES } from './aps.js';
import { HuggingFaceProvider, HUGGINGFACE_CAPABILITIES } from './huggingface.js';
import { CesiumProvider, CESIUM_CAPABILITIES } from './cesium.js';
import { MeshyProvider, MESHY_CAPABILITIES } from './meshy.js';
import { TripoProvider, TRIPO_CAPABILITIES } from './tripo.js';
import { RodinProvider, RODIN_CAPABILITIES } from './rodin.js';
import { GoogleDriveProvider, GDRIVE_CAPABILITIES } from './gdrive.js';
import { DropboxProvider, DROPBOX_CAPABILITIES } from './dropbox.js';
import { UnityProvider, UNITY_CAPABILITIES } from './unity.js';
import { ThingiverseProvider, THINGIVERSE_CAPABILITIES } from './thingiverse.js';
import { MyMiniFactoryProvider, MYMINIFACTORY_CAPABILITIES } from './myminifactory.js';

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
      scope: 'The token can read your models, change their settings and upload new ones. The app only reads unless Sketchfab is where models go, or you turn on the Beta “Make them downloadable just for this copy”, which switches a model’s downloads on for a moment and back. It never deletes or unpublishes anything there.',
      help: 'connect-sketchfab',
    },
    create: (config) => new SketchfabProvider(config),
  },
  lepoly: {
    id: 'lepoly',
    name: 'lepoly',
    summary: 'The libraries of a lepoly space.',
    asSource: 'Every asset of the libraries your key reaches, and their collections',
    asDestination: 'New assets in the library you choose',
    capabilities: LEPOLY_CAPABILITIES,
    credentials: [
      { name: 'key', label: 'API key', secret: true, required: true, pattern: '^lp_\\S+$', problem: 'A lepoly API key starts with lp_. Copy the whole key; lepoly shows it once.', help: 'connect-lepoly', placeholder: 'lp_…' },
    ],
    options: [
      { name: 'libraryId', label: 'Library (destination)', type: 'string', side: 'destination' },
      { name: 'libraryIds', label: 'Libraries to read (source; all if empty)', type: 'string[]', side: 'source' },
    ],
    guide: {
      steps: [
        { text: 'In lepoly, open your space’s settings, then API keys.', link: { href: 'https://lepoly.com/app', label: 'Open lepoly' } },
        { text: 'Create a key. To copy models into lepoly choose the edit or manage preset; to copy models out, read is enough.' },
        { text: 'Copy the key (it starts with lp_) and paste it below. lepoly shows it only once.' },
      ],
      scope: 'As a source the key only needs to read. As a destination it needs edit or manage, which can upload. Nothing in lepoly is deleted unless you ask for it in the lepoly library tab.',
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
  scenario: {
    id: 'scenario',
    name: 'Scenario',
    summary: 'The 3D assets of a Scenario project.',
    asSource: 'The project’s 3D assets and their collections (not its images, video or audio)',
    asDestination: 'New 3D assets in the project',
    capabilities: SCENARIO_CAPABILITIES,
    credentials: [
      { name: 'apiKey', label: 'API key', secret: false, required: true, pattern: '^\\S{8,}$', problem: 'The API key is one word with no spaces. Copy it again from Scenario’s API page.', help: 'connect-scenario' },
      { name: 'apiSecret', label: 'API secret', secret: true, required: true, pattern: '^\\S{8,}$', problem: 'The secret is one word with no spaces. Scenario shows it once, when the key is made.', help: 'connect-scenario' },
      { name: 'projectId', label: 'Project id (if the key reaches several)', secret: false, pattern: '^\\S+$', problem: 'A project id is one word, such as proj_…', help: 'connect-scenario', placeholder: 'proj_…' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In Scenario, open the project, then its API settings, and create an API key.', link: { href: 'https://app.scenario.com', label: 'Open Scenario' } },
        { text: 'Copy the API key and the API secret. The secret is shown once.' },
        { text: 'Paste both below. If the key reaches several projects, add the project id too (it starts with proj_).' },
      ],
      scope: 'The key can read and create assets in its project. The app only reads unless Scenario is where models go, and never deletes anything there.',
      help: 'connect-scenario',
    },
    create: (config) => new ScenarioProvider(config),
  },
  polycam: {
    id: 'polycam',
    name: 'Polycam',
    summary: 'The captures of a Polycam workspace (Enterprise API).',
    asSource: 'Every capture with a mesh, exported as GLB (or OBJ, FBX, USDZ, STL, DAE, PLY)',
    asDestination: 'Not possible: Polycam’s API can’t take finished models',
    capabilities: POLYCAM_CAPABILITIES,
    credentials: [
      { name: 'token', label: 'API token', secret: true, required: true, pattern: '^poly_\\S+$', problem: 'A Polycam API token starts with poly_. Copy the whole token; Polycam shows it once.', help: 'connect-polycam', placeholder: 'poly_…' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Polycam’s API comes with an Enterprise plan and its API add-on. Ask Polycam to turn it on if it isn’t.', link: { href: 'https://poly.cam/docs/api', label: 'Polycam API docs' } },
        { text: 'In the Polycam dashboard, open API Keys and create a token. It starts with poly_ and is shown once.' },
        { text: 'Paste it below. It stays in the program running on this computer.' },
      ],
      scope: 'The token reads the captures of its workspace and asks Polycam to export them. Nothing in Polycam is changed.',
      help: 'connect-polycam',
    },
    create: (config) => new PolycamProvider(config),
  },
  echo3d: {
    id: 'echo3d',
    name: 'echo3D',
    summary: 'The 3D models of an echo3D collection.',
    asSource: 'Every 3D model of the collection, as GLB (or the original upload, or USDZ)',
    asDestination: 'New 3D entries in the collection, with name, description and tags',
    capabilities: ECHO3D_CAPABILITIES,
    credentials: [
      { name: 'apiKey', label: 'Collection API key', secret: false, required: true, pattern: '^\\S+$', problem: 'The API key is one word, such as some-words-1234. It is on the collection’s API details.', help: 'connect-echo3d', placeholder: 'some-words-1234' },
      { name: 'clientId', label: 'API client id', secret: false, required: true, pattern: '^\\S+$', problem: 'The client id is one word with no spaces.', help: 'connect-echo3d' },
      { name: 'clientSecret', label: 'API client secret', secret: true, required: true, pattern: '^\\S+$', problem: 'The client secret is one word with no spaces. echo3D shows it once.', help: 'connect-echo3d' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In the echo3D console, open Collections & Sharing, then the collection’s API details, and copy its API key.', link: { href: 'https://console.echo3d.com', label: 'Open the echo3D console' } },
        { text: 'In the same place, open API clients and create one. Copy the client id and the client secret; the secret is shown once.' },
        { text: 'Paste all three below. They stay in the program running on this computer.' },
      ],
      scope: 'An API client acts as the account that made it, in every collection that account reaches. The app only works in the collection whose key you give, only reads unless echo3D is where models go, and never deletes anything there.',
      help: 'connect-echo3d',
    },
    create: (config) => new Echo3DProvider(config),
  },
  fab: {
    id: 'fab',
    name: 'Fab (export folder)',
    summary: 'Assets you exported from Fab in the Epic Games Launcher.',
    asSource: 'Every model file in your Fab export folder (Fab has no API, so export them first)',
    asDestination: 'Not possible: Fab has no API to publish with',
    capabilities: FAB_CAPABILITIES,
    credentials: [
      { name: 'path', label: 'Fab export folder', secret: false, required: true, help: 'connect-fab', placeholder: '~/Documents/Fab exports' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In the Epic Games Launcher, open Fab, then settings (the gear), and set an Export Location.', link: { href: 'https://dev.epicgames.com/documentation/fab/exporting-assets-from-fab-in-launcher', label: 'Fab export guide' } },
        { text: 'In your Fab library, select the assets (Ctrl or Cmd+click for several), choose Custom (disk location) as the export target and a format such as GLB or FBX, then Export.' },
        { text: 'Type the Export Location below. Most Fab assets are someone else’s work: copy them for your own projects and backups, not to share or sell.' },
      ],
      scope: 'Nothing to sign in to. The app only reads the folder you give it.',
      help: 'connect-fab',
    },
    create: (config) => new FabProvider(config),
  },
  cgtrader: {
    id: 'cgtrader',
    name: 'CGTrader',
    summary: 'New drafts on your CGTrader account (destination only).',
    asSource: 'Not possible: CGTrader’s API can’t list your own models',
    asDestination: 'New drafts in the category you choose, never published',
    capabilities: CGTRADER_CAPABILITIES,
    // Category, license and price are asked with the token: the connect step checks them against CGTrader.
    credentials: [
      { name: 'token', label: 'Access token', secret: true, required: true, pattern: '^\\S{10,}$', problem: 'The access token is one long word with no spaces. Get it from your CGTrader OAuth application.', help: 'connect-cgtrader' },
      { name: 'category', label: 'Category slug', secret: false, required: true, pattern: '^[a-z0-9-]+$', problem: 'A category slug is lower-case letters, digits and hyphens, such as furniture.', help: 'connect-cgtrader', placeholder: 'furniture' },
      { name: 'subcategory', label: 'Subcategory slug', secret: false, required: true, pattern: '^[a-z0-9-]+$', problem: 'A subcategory slug is lower-case letters, digits and hyphens, such as chair.', help: 'connect-cgtrader', placeholder: 'chair' },
      { name: 'license', label: 'License (royalty_free, editorial or custom)', secret: false, pattern: '^(royalty_free|editorial|custom)$', problem: 'Use royalty_free, editorial or custom.', help: 'connect-cgtrader', placeholder: 'royalty_free' },
      { name: 'price', label: 'Price in USD (empty or 0 = free)', secret: false, pattern: '^\\d+(\\.\\d{1,2})?$', problem: 'A price is a number of dollars, such as 0 or 19.99.', help: 'connect-cgtrader', placeholder: '0' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Sign in to CGTrader and create an OAuth application.', link: { href: 'https://www.cgtrader.com/oauth/applications/new', label: 'Open CGTrader OAuth applications' } },
        { text: 'Authorize it with your account and exchange the code for an access token, as CGTrader’s API overview shows.', link: { href: 'https://api.cgtrader.com/docs/overview.html', label: 'CGTrader API overview' } },
        { text: 'Paste the access token below, and choose the category and subcategory the models go in. If a slug is wrong, the app lists the right ones.' },
      ],
      scope: 'The token acts as your account. The app only creates drafts and adds files and images to them: it never publishes or deletes anything. CGTrader’s API docs are old, so do a practice run, then copy one model, first.',
      help: 'connect-cgtrader',
    },
    create: (config) => new CGTraderProvider(config),
  },
  aps: {
    id: 'aps',
    name: 'Autodesk Platform Services',
    summary: 'A bucket in APS Object Storage (OSS) that your APS app owns.',
    asSource: 'Model folders, or loose model files, under a bucket and prefix',
    asDestination: 'One folder per model under the prefix, with a model.json',
    capabilities: APS_CAPABILITIES,
    credentials: [
      { name: 'clientId', label: 'Client ID', secret: false, required: true, pattern: '^\\S{8,}$', problem: 'The client ID is one word with no spaces. Copy it from your app in the APS developer portal.', help: 'connect-aps' },
      { name: 'clientSecret', label: 'Client secret', secret: true, required: true, pattern: '^\\S{8,}$', problem: 'The client secret is one word with no spaces.', help: 'connect-aps' },
      { name: 'bucket', label: 'Bucket key', secret: false, required: true, pattern: '^[-_.a-z0-9]{3,128}$', problem: 'A bucket key is 3 to 128 lower-case letters, digits, hyphens, underscores and dots.', help: 'connect-aps' },
      { name: 'prefix', label: 'Folder prefix (optional)', secret: false, help: 'connect-aps', placeholder: 'models/' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In the APS developer portal, open Applications and create or pick an app with the Data Management API.', link: { href: 'https://aps.autodesk.com/myapps', label: 'Open APS applications' } },
        { text: 'Copy the Client ID and Client Secret.' },
        { text: 'Fill in a bucket key your app owns, and a prefix if you like. To have the bucket made for you, use the command line with --aps-create-bucket.' },
      ],
      scope: 'The app signs in as your APS application (no user sign-in), so it reaches only buckets that application owns, not ACC or BIM 360 projects. It deletes only stale files inside a model folder it is rewriting.',
      help: 'connect-aps',
    },
    create: (config) => new APSProvider(config),
  },
  huggingface: {
    id: 'huggingface',
    name: 'Hugging Face',
    summary: 'A dataset or model repo on the Hugging Face Hub.',
    asSource: 'Model folders, or loose model files, in a repo (and under a folder of it)',
    asDestination: 'One folder per model with a model.json, one commit each; a missing repo is made private',
    capabilities: HUGGINGFACE_CAPABILITIES,
    credentials: [
      { name: 'token', label: 'Access token', secret: true, required: true, pattern: '^hf_\\S+$', problem: 'A Hugging Face token starts with hf_. Copy it again from Settings → Access Tokens.', help: 'connect-huggingface', placeholder: 'hf_…' },
      { name: 'repo', label: 'Repo (owner/name)', secret: false, required: true, pattern: '^(https://huggingface\\.co/(datasets/)?)?[A-Za-z0-9][\\w.-]*/[\\w.-]+/?$', problem: 'Name the repo as owner/name, such as ann/3d-models.', help: 'connect-huggingface', placeholder: 'you/3d-models' },
      { name: 'repoType', label: 'Repo type (dataset or model)', secret: false, pattern: '^(dataset|model)$', problem: 'Use dataset or model.', help: 'connect-huggingface', placeholder: 'dataset' },
      { name: 'prefix', label: 'Folder in the repo (optional)', secret: false, help: 'connect-huggingface', placeholder: 'models/' },
      { name: 'branch', label: 'Branch (optional)', secret: false, pattern: '^[^\\s~^:?*\\[\\\\]+$', problem: 'A branch name has no spaces.', help: 'connect-huggingface', placeholder: 'main' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'On Hugging Face, open Settings → Access Tokens and create a token: Read to copy models out, Write (or fine-grained with write on the repo) to copy them in.', link: { href: 'https://huggingface.co/settings/tokens', label: 'Open Access Tokens' } },
        { text: 'Copy the token (it starts with hf_). It is shown once.' },
        { text: 'Name the repo as owner/name. If it doesn’t exist, it is made, private, on the first copy.' },
      ],
      scope: 'A write token can change every repo you own. The app works only in the repo you name, only reads unless Hugging Face is where models go, and deletes only stale files inside a model folder it is rewriting.',
      help: 'connect-huggingface',
    },
    create: (config) => new HuggingFaceProvider(config),
  },
  cesium: {
    id: 'cesium',
    name: 'Cesium ion',
    summary: 'The assets of a Cesium ion account.',
    asSource: 'Your own glTF assets, as GLB (3D Tiles, terrain and imagery have no model file to copy)',
    asDestination: 'New assets made from each model, tiled as 3D Tiles (or kept as glTF)',
    capabilities: CESIUM_CAPABILITIES,
    credentials: [
      { name: 'token', label: 'Access token', secret: true, required: true, pattern: '^\\S{20,}$', problem: 'An ion access token is one long word with no spaces. Copy it again from Access Tokens.', help: 'connect-cesium', placeholder: 'eyJ…' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Sign in to Cesium ion and open Access Tokens, then Create token.', link: { href: 'https://ion.cesium.com/tokens', label: 'Open ion Access Tokens' } },
        { text: 'Turn on the scopes assets:list and assets:read, plus assets:write to copy models into ion. Leave it on All assets.' },
        { text: 'Copy the token and paste it below. The Default Token won’t work: it can’t list assets.' },
      ],
      scope: 'The token reads your assets and, with assets:write, makes new ones. The app never changes or deletes an asset already in ion; it only deletes one it just made if its upload fails.',
      help: 'connect-cesium',
    },
    create: (config) => new CesiumProvider(config),
  },
  meshy: {
    id: 'meshy',
    name: 'Meshy',
    summary: 'The models you generated with Meshy’s API, while Meshy still keeps them.',
    asSource: 'Finished Text to 3D, Image to 3D, Multi-Image, Remesh and Retexture tasks, as GLB (or FBX, OBJ, USDZ, STL, 3MF)',
    asDestination: 'Not possible: Meshy’s API makes models but can’t take finished ones',
    capabilities: MESHY_CAPABILITIES,
    credentials: [
      { name: 'apiKey', label: 'API key', secret: true, required: true, pattern: '^msy_\\S+$', problem: 'A Meshy API key starts with msy_. Copy the whole key; Meshy shows it once.', help: 'connect-meshy', placeholder: 'msy_…' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Sign in to Meshy and open the API Keys page of the Developer Platform.', link: { href: 'https://www.meshy.ai/developers/keys', label: 'Open Meshy API keys' } },
        { text: 'Click Create API Key, name it, and copy the key. It starts with msy_ and is shown once.' },
        { text: 'Paste it below. Meshy keeps generated files 3 days (14 on a Studio team), so copy recent models soon.' },
      ],
      scope: 'The key reads the account’s tasks and their files. The app never creates tasks or spends credits.',
      help: 'connect-meshy',
    },
    create: (config) => new MeshyProvider(config),
  },
  tripo: {
    id: 'tripo',
    name: 'Tripo',
    summary: 'The models one Tripo API key generated, while Tripo still keeps them.',
    asSource: 'Every successful task with a model file, as Tripo made it (usually GLB)',
    asDestination: 'Not possible: Tripo’s API makes models but can’t take finished ones',
    capabilities: TRIPO_CAPABILITIES,
    credentials: [
      { name: 'apiKey', label: 'API key', secret: true, required: true, pattern: '^\\S{10,}$', problem: 'The API key is one long word with no spaces. Copy it again from the Tripo API console.', help: 'connect-tripo' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Sign in to the Tripo API console and open API Keys.', link: { href: 'https://developers.tripo3d.ai/en/keys', label: 'Open Tripo API keys' } },
        { text: 'Copy the key you generated your models with. Tripo lists each key’s tasks separately.' },
        { text: 'Paste it below. Tripo keeps generated files 7 days, so copy recent models soon.' },
      ],
      scope: 'The key reads its own tasks and their files. The app never creates tasks or spends credits.',
      help: 'connect-tripo',
    },
    create: (config) => new TripoProvider(config),
  },
  rodin: {
    id: 'rodin',
    name: 'Hyper3D Rodin',
    summary: 'The models your Hyper3D account generated through the Rodin API, while Rodin still keeps them.',
    asSource: 'Recent tasks that have a model file, as generated (GLB preferred)',
    asDestination: 'Not possible: Rodin’s API makes models but can’t take finished ones',
    capabilities: RODIN_CAPABILITIES,
    credentials: [
      { name: 'apiKey', label: 'API key', secret: true, required: true, pattern: '^\\S{10,}$', problem: 'The API key is one long word with no spaces. Copy it again from the Hyper3D API dashboard.', help: 'connect-rodin' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Sign in to Hyper3D and open the API dashboard.', link: { href: 'https://hyper3d.ai', label: 'Open Hyper3D' } },
        { text: 'Create an API key and copy it.' },
        { text: 'Paste it below. Rodin keeps generated models 7 days, so copy recent models soon.' },
      ],
      scope: 'The key reads the account’s usage history and downloads its results. The app never starts a generation or spends credits.',
      help: 'connect-rodin',
    },
    create: (config) => new RodinProvider(config),
  },
  gdrive: {
    id: 'gdrive',
    name: 'Google Drive',
    summary: 'A folder in your My Drive.',
    asSource: 'Model folders, or loose model files, under a folder you own (not Docs, not files shared with you)',
    asDestination: 'One folder per model under the folder, with a model.json',
    capabilities: GDRIVE_CAPABILITIES,
    credentials: [
      { name: 'clientId', label: 'OAuth client id', secret: false, required: true, pattern: '^\\S+\\.apps\\.googleusercontent\\.com$', problem: 'A client id ends in .apps.googleusercontent.com. Copy it from the Cloud console’s Clients page.', help: 'connect-gdrive', placeholder: '…apps.googleusercontent.com' },
      { name: 'clientSecret', label: 'OAuth client secret', secret: true, required: true, pattern: '^\\S{8,}$', problem: 'The client secret is one word with no spaces.', help: 'connect-gdrive', placeholder: 'GOCSPX-…' },
      { name: 'refreshToken', label: 'Refresh token', secret: true, required: true, pattern: '^\\S{20,}$', problem: 'A refresh token is one long word with no spaces, often starting 1//. Copy it again from the OAuth Playground.', help: 'connect-gdrive', placeholder: '1//…' },
      { name: 'folder', label: 'Folder path or link (empty: My Drive)', secret: false, help: 'connect-gdrive', placeholder: '3D/Models' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In the Google Cloud console, enable the Google Drive API, add yourself as a test user, and create a Web application OAuth client with https://developers.google.com/oauthplayground as a redirect URI.', link: { href: 'https://console.cloud.google.com/auth/clients', label: 'Open Google Auth Platform' } },
        { text: 'In the OAuth 2.0 Playground, use your own client (gear icon), authorize the scope https://www.googleapis.com/auth/drive, and exchange the code for tokens.', link: { href: 'https://developers.google.com/oauthplayground', label: 'Open the OAuth Playground' } },
        { text: 'Paste the client id, client secret and refresh token below, and the folder to use.' },
      ],
      scope: 'The token can read and write your whole Drive. The app works only inside the folder you give, reads only files you own, and never deletes for good: replaced files go to the Drive trash. In Testing, Google ends refresh tokens after 7 days.',
      help: 'connect-gdrive',
    },
    create: (config) => new GoogleDriveProvider(config),
  },
  dropbox: {
    id: 'dropbox',
    name: 'Dropbox',
    summary: 'A folder in your Dropbox.',
    asSource: 'Model folders, or loose model files, under a folder',
    asDestination: 'One folder per model under the folder, with a model.json',
    capabilities: DROPBOX_CAPABILITIES,
    credentials: [
      { name: 'refreshToken', label: 'Refresh token (or leave empty and give an access token)', secret: true, pattern: '^\\S{20,}$', problem: 'A refresh token is one long word with no spaces.', help: 'connect-dropbox' },
      { name: 'appKey', label: 'App key (with a refresh token)', secret: false, pattern: '^[a-z0-9]{8,}$', problem: 'The app key is lower-case letters and digits, on the app’s Settings tab.', help: 'connect-dropbox' },
      { name: 'appSecret', label: 'App secret (with a refresh token)', secret: true, pattern: '^[a-z0-9]{8,}$', problem: 'The app secret is lower-case letters and digits, on the app’s Settings tab.', help: 'connect-dropbox' },
      { name: 'accessToken', label: 'Access token (short runs only)', secret: true, pattern: '^\\S{20,}$', problem: 'An access token is one long word, often starting sl.', help: 'connect-dropbox', placeholder: 'sl.…' },
      { name: 'path', label: 'Folder (empty: the top)', secret: false, help: 'connect-dropbox', placeholder: '/3D/Models' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In the Dropbox App Console, create an app with Scoped access (App folder, or Full Dropbox to read models already elsewhere), and tick files.metadata.read, files.content.read and files.content.write.', link: { href: 'https://www.dropbox.com/developers/apps', label: 'Open the App Console' } },
        { text: 'For a long run, get a refresh token (see the help article) and paste it with the app key and secret. For a short one, Generate an access token on the Settings tab.' },
        { text: 'Give the folder to use, such as /3D/Models.' },
      ],
      scope: 'The token reaches the app folder, or the whole Dropbox. The app works only inside the folder you give; files it replaces go to Dropbox’s Deleted files, where they can be restored.',
      help: 'connect-dropbox',
    },
    create: (config) => new DropboxProvider(config),
  },
  unity: {
    id: 'unity',
    name: 'Unity Asset Manager',
    summary: 'The 3D models of a Unity Cloud Asset Manager project.',
    asSource: 'The project’s 3D Model assets and their collections (not its audio, video or images)',
    asDestination: 'New 3D Model assets in the project, with name, description, tags and collections',
    capabilities: UNITY_CAPABILITIES,
    credentials: [
      { name: 'keyId', label: 'Service account key id', secret: false, required: true, pattern: '^\\S{8,}$', problem: 'The key id is one word with no spaces. Copy it again from Administration → Service accounts.', help: 'connect-unity' },
      { name: 'secretKey', label: 'Secret key', secret: true, required: true, pattern: '^\\S{8,}$', problem: 'The secret key is one word with no spaces. Unity shows it once, when the key is added.', help: 'connect-unity' },
      { name: 'organizationId', label: 'Organization id', secret: false, required: true, pattern: '^[A-Za-z0-9-]+$', problem: 'The organization id is digits (and sometimes letters), from Administration → Organization.', help: 'connect-unity' },
      { name: 'projectId', label: 'Project id (if the account reaches several)', secret: false, pattern: '^\\S+$', problem: 'A project id is one word, such as e5a3ca16-13c7-….', help: 'connect-unity' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In the Unity Cloud dashboard, open Administration → Service accounts, create one and add a key.', link: { href: 'https://cloud.unity.com', label: 'Open Unity Cloud' } },
        { text: 'Copy the key id and the secret key (shown once). Give the account an Asset Manager role in the project: Viewer to read, Contributor to copy models in.' },
        { text: 'Paste them below with the organization id. If the account reaches several projects, add the project id too.' },
      ],
      scope: 'The service account reads, and as a destination creates, assets in its project. The app never deletes anything there.',
      help: 'connect-unity',
    },
    create: (config) => new UnityProvider(config),
  },
  thingiverse: {
    id: 'thingiverse',
    name: 'Thingiverse',
    summary: 'Your things on thingiverse.com, unpublished ones included.',
    asSource: 'Your own things with every file (never likes, collections or makes)',
    asDestination: 'New unpublished things, with files, image, tags and license',
    capabilities: THINGIVERSE_CAPABILITIES,
    credentials: [
      { name: 'token', label: 'User access token', secret: true, required: true, pattern: '^\\S{16,}$', problem: 'The token is one word with no spaces: the part after access_token= in the address bar.', help: 'connect-thingiverse' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'Create a Thingiverse app (any name) with the redirect URI https://localhost/, and copy its Client ID.', link: { href: 'https://www.thingiverse.com/apps/create', label: 'Create a Thingiverse app' } },
        { text: 'Open https://www.thingiverse.com/login/oauth/authorize?client_id=CLIENT_ID&response_type=token and approve.' },
        { text: 'Copy the token after access_token= in the address bar and paste it below. The App Token won’t do.' },
      ],
      scope: 'The token acts as you. The app only reads unless Thingiverse is where models go, leaves new things unpublished unless you ask, and deletes only a thing it made itself when an upload fails partway.',
      help: 'connect-thingiverse',
    },
    create: (config) => new ThingiverseProvider(config),
  },
  myminifactory: {
    id: 'myminifactory',
    name: 'MyMiniFactory',
    summary: 'The objects you designed on myminifactory.com.',
    asSource: 'Your own objects with every file (never likes, purchases or subscriptions)',
    asDestination: 'New private objects, with files, image, tags and license',
    capabilities: MYMINIFACTORY_CAPABILITIES,
    credentials: [
      { name: 'token', label: 'User access token', secret: true, required: true, pattern: '^\\S{16,}$', problem: 'The token is one word with no spaces: the part after access_token= in the address bar. It lasts about six hours.', help: 'connect-myminifactory' },
    ],
    options: [],
    guide: {
      steps: [
        { text: 'In your MyMiniFactory account settings, create an API client with the redirect https://localhost/, and copy its client id.', link: { href: 'https://www.myminifactory.com', label: 'Open MyMiniFactory' } },
        { text: 'Open https://auth.myminifactory.com/web/authorize?client_id=CLIENT_ID&redirect_uri=https://localhost/&response_type=token&state=x and approve.' },
        { text: 'Copy the token after access_token= in the address bar and paste it below. It lasts about six hours.' },
      ],
      scope: 'The token acts as you. The app only reads unless MyMiniFactory is where models go, makes new objects private, and never deletes anything there.',
      help: 'connect-myminifactory',
    },
    create: (config) => new MyMiniFactoryProvider(config),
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

/** Every source → destination pair that works (a provider can be both, e.g. lepoly library → another library). */
export function supportedPairs() {
  const pairs = [];
  for (const from of Object.values(PROVIDERS)) {
    if (!from.capabilities.source) continue;
    for (const to of Object.values(PROVIDERS)) if (to.capabilities.destination) pairs.push({ from: from.id, to: to.id });
  }
  return pairs;
}

export { SketchfabProvider, LepolyProvider, LocalProvider, S3Provider, ScenarioProvider, PolycamProvider, Echo3DProvider, FabProvider, CGTraderProvider, APSProvider, HuggingFaceProvider, CesiumProvider, MeshyProvider, TripoProvider, RodinProvider, GoogleDriveProvider, DropboxProvider, UnityProvider, ThingiverseProvider, MyMiniFactoryProvider };
