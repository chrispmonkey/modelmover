// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Model Mover as an MCP server (Model Context Protocol), over stdio.
//
// - JSON-RPC 2.0, one message per line on stdin/stdout. stdout carries protocol messages only:
//   everything else (console.log included) goes to stderr.
// - Keys come from the environment, exactly as on the command line, or from the OS keychain where the
//   app saved them ("Remember on this computer"; the environment wins, --no-keychain turns it off).
//   No tool takes a key as an argument, and any key's value that might appear in a result is replaced
//   by "[redacted]".
// - Reading is free; copying is one explicit tool (start_copy), which runs in the background and is
//   followed with copy_status. plan_copy is the practice run. Nothing ever deletes from a source, and
//   publishing (Sketchfab, Thingiverse) happens only when asked for.
// - Saved accounts: list_accounts names them (never a key), and settings["source-account"] /
//   ["destination-account"] choose one by name or id, as --source-account does on the command line.
// - The keychain is first read on the first tool call, never for initialize or tools/list (a locked
//   keychain can take seconds to answer, or ask for a password). Its list of accounts is kept, read
//   again only on list_accounts { refresh: true } or for an account a tool names that isn't known yet
//   (at most every 10 s); an account saved in the app since the start has its keys read when used.
// - Every tool has an outputSchema; its result's structuredContent matches it, and the same JSON is in
//   a text block for older clients. A failed call (isError) carries the text only.
// - A tools/call with _meta.progressToken gets notifications/progress (at most four a second, always
//   increasing); notifications/cancelled stops the request and nothing is sent for it. Cancelling a
//   start_copy that waits stops the copy, as stop_copy does. MCP tasks (2025-11-25, experimental) aren't
//   offered: start_copy + copy_status already work that way.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { PROVIDERS } from './providers/index.js';
import { ENV_CREDENTIALS, ENV_KEY_NAMES } from './server.js';
import { withSavedKeys } from './keychain.js';
import { UsageError, checkDestination, connectSource, pickPair, prepareTransfer, recoverWindow, useSavedAccounts } from './cli.js';
import { legacyRecordDirs, remoteDir as remoteDirFor } from './state.js';
import { RemoteStore, publicDevice, revokeDevice } from './remote.js';
import { DISCLOSURE, DownloadWindow, FIX_HELP, guardSignals, readCredits, switchBackSteps, switchPlan } from './download-window.js';
import { Sketchfab } from './sketchfab.js';
import { formatBytes } from './util.js';
import { SCENE_FORMAT, fromSketchfabOptions } from '../web/sketchfab-scene.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// ---- what each platform needs besides its keys (the CLI's flag names, without "--") ------------

/** The settings a tool may pass, with the type and what each is for. Never a key or a secret. */
export const SETTINGS = {
  'from-dir': ['string', 'Local folder or Fab as the source: the folder (or a .zip) to read.'],
  'to-dir': ['string', 'Local folder as the destination: the folder to write into (made if missing).'],
  library: ['string', 'lepoly as the destination: the library, made if none has that name. As the source: only these libraries (comma-separated).'],
  's3-bucket': ['string', 'S3-compatible storage: the bucket.'],
  's3-endpoint': ['string', 'S3-compatible storage: the endpoint (leave out for AWS).'],
  's3-region': ['string', 'S3-compatible storage: the region ("auto" for Cloudflare R2).'],
  's3-prefix': ['string', 'S3-compatible storage: the folder in the bucket.'],
  'scenario-project': ['string', 'Scenario: the project id (proj_…), when the key reaches several.'],
  'cesium-gltf': ['boolean', 'Cesium ion as the destination: keep models as glTF instead of tiling them as 3D Tiles.'],
  'thingiverse-category': ['string', 'Thingiverse as the destination: the category for new things (default Other).'],
  'unity-project': ['string', 'Unity Asset Manager: the project id, when the service account reaches several.'],
  'unity-collection': ['string', 'Unity Asset Manager as the source: only these collections (comma-separated paths).'],
  'gdrive-folder': ['string', 'Google Drive: a folder path, id or link (default: the top of My Drive).'],
  'dropbox-path': ['string', 'Dropbox: a folder such as /3D/Models (default: the top).'],
  'meshy-previews': ['boolean', 'Meshy as the source: also copy Text to 3D previews that were later refined.'],
  'tripo-days': ['string', 'Tripo as the source: how many days back to look (default 9).'],
  'rodin-days': ['string', 'Hyper3D Rodin as the source: how many days back to look (default 8).'],
  'aps-bucket': ['string', 'Autodesk Platform Services: the bucket key.'],
  'aps-prefix': ['string', 'Autodesk Platform Services: the folder in the bucket.'],
  'aps-region': ['string', 'Autodesk Platform Services: the region for a new bucket.'],
  'aps-create-bucket': ['boolean', 'Autodesk Platform Services as the destination: make the bucket if it does not exist.'],
  'hf-repo': ['string', 'Hugging Face: the repo, as owner/name.'],
  'hf-type': ['string', 'Hugging Face: "dataset" (default) or "model".'],
  'hf-prefix': ['string', 'Hugging Face: a folder in the repo.'],
  'hf-branch': ['string', 'Hugging Face: the branch (default main).'],
  'cgtrader-category': ['string', 'CGTrader as the destination: the category slug, such as furniture.'],
  'cgtrader-subcategory': ['string', 'CGTrader as the destination: the subcategory slug, such as chair.'],
  'cgtrader-license': ['string', 'CGTrader as the destination: royalty_free (default), editorial or custom.'],
  'cgtrader-price': ['string', 'CGTrader as the destination: the price in USD (default 0, free).'],
  format: ['string', 'The file format to copy, where the source offers a choice (such as glb, source, obj, original).'],
  publish: ['boolean', 'Sketchfab or Thingiverse as the destination: publish once processed. Off by default: models arrive as drafts or unpublished.'],
  private: ['boolean', 'Sketchfab as the destination: make the models private (needs Sketchfab Pro or higher).'],
  'no-tags': ['boolean', 'Leave tags out of descriptions where the destination has no tag field.'],
  'no-collections': ['boolean', 'Do not recreate collections on the destination.'],
  concurrency: ['string', 'How many models move at once, 1 to 4 (default 2).'],
  'source-account': ['string', 'The saved account (its name or id) to copy from, when several are saved for that platform in this computer\'s keychain. Its settings, such as an S3 bucket, are used where none is given.'],
  'destination-account': ['string', 'The saved account (its name or id) to copy to, when several are saved for that platform. Its settings are used where none is given.'],
};

const settingsSchema = {
  type: 'object',
  description: 'Where to read or write on each side, and how to copy, as the command line\'s options without "--". Keys are never passed here: they come from the environment the server runs in.',
  properties: Object.fromEntries(Object.entries(SETTINGS).map(([name, [type, description]]) => [name, { type, description }])),
  additionalProperties: false,
};
const platformIds = Object.keys(PROVIDERS);
const sourceIds = platformIds.filter((id) => PROVIDERS[id].capabilities.source);
const destinationIds = platformIds.filter((id) => PROVIDERS[id].capabilities.destination);
const SKETCHFAB_UID = /^[a-f0-9]{32}$/i;
const accountSetting = (side) => ({ type: 'string', description: SETTINGS[`${side}-account`][1] });
const temporarilySchema = {
  type: 'boolean',
  default: false,
  description:
    'Beta, Sketchfab source only. Changes the source for a moment: each selected model Sketchfab won\'t let the owner download is made downloadable just before its own download and switched back right after (one at a time, usually seconds each). While switched, anyone who can see the model on Sketchfab can download it. Never touches store, private, password-protected or draft models, or ones already downloadable; each switch back uses a Sketchfab view-only credit on plans that count them. Off unless the user explicitly asks for it after being told this. ' + DISCLOSURE.join(' '),
};
const modelsSchema = { type: 'array', items: { type: 'string' }, description: 'Only these models, by id or exact name (from list_models). All of them when left out.', maxItems: 1000 };

// ---- what each tool returns (outputSchema) ------------------------------------------------------

const T = {
  str: { type: 'string' },
  strOrNull: { type: ['string', 'null'] },
  int: { type: 'integer' },
  num: { type: 'number' },
  bool: { type: 'boolean' },
  strings: { type: 'array', items: { type: 'string' } },
};
/** An object with these properties; all required unless `optional` names them. */
const shape = (properties, optional = [], extra = {}) => ({ type: 'object', properties, required: Object.keys(properties).filter((k) => !optional.includes(k)), ...extra });
const copyAgainSchema = { type: 'boolean', default: false, description: 'Copy models found already on the destination too (copied.how exact or probable): each becomes a new copy. Off by default: those are left out and listed. Models the records say were copied are always skipped.' };
// Whether a model is already on the destination, and as what.
const copiedSchema = {
  type: ['object', 'null'],
  description:
    'Whether the model is already on the destination, or null. how: "record" (this computer\'s records say a run copied it), "marked" (the user marked it as copied), "exact" (found on the destination: the copy names this model as where it came from) or "probable" (found there with the same name, and size when both are known; strength strong or weak). destId and destUrl say which model there. Tell the user about probable ones: they are a guess.',
  properties: { how: { type: 'string', enum: ['record', 'marked', 'exact', 'probable'] }, destId: T.strOrNull, destName: T.strOrNull, destUrl: T.strOrNull, reason: T.strOrNull, strength: { type: 'string', enum: ['strong', 'weak'] } },
};
const sideSchema = shape({ id: T.str, name: T.str, scope: { type: ['string', 'null'] } }, ['scope']);
const copySchema = (more = {}, optionalMore = []) =>
  shape(
    {
      ...more,
      from: T.str,
      to: T.str,
      status: { type: 'string', description: 'idle, running, blocked (at a limit), paused (stopped) or done.' },
      finished: { type: 'boolean', description: 'true once nothing more will happen without another start_copy.' },
      total: T.int,
      counts: shape({ queued: T.int, downloading: T.int, uploading: T.int, processing: T.int, done: T.int, failed: T.int, skipped: T.int }, [], { additionalProperties: T.int }),
      bytes: shape({ total: T.num, downloaded: T.num, uploaded: T.num }),
      startedAt: T.strOrNull,
      finishedAt: T.strOrNull,
      blocked: { type: 'string', description: 'Why the copy stopped at a limit, and what to do.' },
      downloadWindow: {
        type: 'object',
        description: 'With temporarily_downloadable: how many models were made downloadable for a moment and switched back, how long they were downloadable, and any left downloadable (with the Sketchfab page to switch each back; restore_downloads retries).',
      },
      recovered: { type: 'object', description: 'Models an earlier run left downloadable on Sketchfab, switched back before this copy started: { restored, failed }.' },
      failed: { type: 'array', items: shape({ name: T.str, error: T.str }), description: 'Up to 50 failed models, each with what to do about it.' },
      error: T.str,
      stoppedBy: { type: 'string', description: '"cancelled" when the request that waited for it was cancelled.' },
      records: { type: 'string', description: 'The file that records what went where.' },
    },
    ['blocked', 'failed', 'error', 'stoppedBy', 'downloadWindow', 'recovered', ...optionalMore],
  );

export const OUTPUT_SCHEMAS = {
  list_platforms: shape({
    platforms: {
      type: 'array',
      items: shape(
        {
          id: T.str,
          name: T.str,
          summary: T.str,
          source: { type: ['string', 'null'], description: 'What it gives as a source, or null when it can\'t be one.' },
          destination: { type: ['string', 'null'], description: 'What it takes as a destination, or null.' },
          keys: { ...T.strings, description: 'The environment variables for its keys (empty: it needs none).' },
          keysSet: T.bool,
          keysFrom: { type: ['string', 'null'], enum: ['env', 'keychain', null] },
          account: { type: 'string', description: 'The saved account used when none is named.' },
          savedAccounts: T.int,
          chooseAccount: T.bool,
        },
        ['account', 'savedAccounts', 'chooseAccount'],
      ),
    },
    note: T.str,
  }),
  list_accounts: shape({
    accounts: {
      type: 'array',
      items: shape(
        {
          id: { type: ['string', 'null'], description: 'The saved account\'s id (null for keys from the environment).' },
          name: T.strOrNull,
          platform: T.str,
          platformName: T.str,
          who: T.strOrNull,
          origin: { type: 'string', enum: ['keychain', 'env'] },
          status: T.str,
          savedAt: T.strOrNull,
          usedWithoutNaming: T.bool,
          problem: T.str,
          variables: T.strings,
        },
        ['savedAt', 'usedWithoutNaming', 'problem', 'variables'],
      ),
    },
    keychain: shape({ on: T.bool, where: T.strOrNull, available: T.bool, readAt: T.strOrNull, note: T.str, error: T.str }, ['where', 'available', 'readAt', 'note', 'error']),
    refreshed: { type: 'boolean', description: 'Whether the keychain\'s list was read for this call.' },
    note: T.str,
  }),
  list_models: shape({
    platform: T.str,
    scope: T.strOrNull,
    total: T.int,
    offset: T.int,
    models: { type: 'array', items: shape({ id: T.str, name: T.str, sizeBytes: { type: ['number', 'null'] }, url: T.strOrNull, tags: T.strings, license: { description: 'The license, as the platform gives it, or null.' }, copied: copiedSchema }, ['copied']) },
    nextOffset: { type: ['integer', 'null'], description: 'The offset of the next page, or null on the last.' },
    destination: { type: 'object', description: 'With to: the destination looked at, how many models it holds (looked), and error when it could not be listed.' },
  }, ['destination']),
  get_sketchfab_scene: shape({ uid: T.str, format: { type: 'string', enum: [SCENE_FORMAT] }, scene: { type: ['object', 'null'], description: `A ${SCENE_FORMAT} scene (docs/viewer-scene.md), or null.` }, reason: T.str }, ['reason']),
  plan_copy: shape(
    {
      from: sideSchema,
      to: { ...sideSchema, properties: { ...sideSchema.properties, library: T.str } },
      totals: shape({ models: T.int, transfer: T.int, skip: T.int, fail: T.int, bytes: T.num, temporary: { type: 'integer', description: 'With temporarily_downloadable: how many would be made downloadable for a moment. A practice run changes nothing.' } }, ['bytes', 'temporary']),
      fields: { type: 'object', description: 'For each field: how many are kept, changed, moved, put in model.json or left behind, and what it becomes.', additionalProperties: { type: 'object' } },
      staysBehind: T.strings,
      models: { type: 'array', items: shape({ id: T.str, name: T.str, sizeBytes: { type: ['number', 'null'] }, action: { type: 'string', enum: ['copy', 'skip', 'refuse'] }, reason: T.strOrNull, warnings: T.strings, copied: copiedSchema }, ['copied']) },
      destinationCheck: { type: 'object', description: 'The look at the destination for models already there: looked (how many it holds), found (exact, probable), error when it could not be listed.' },
      more: { type: 'integer', description: 'How many models past the first 200 are not listed.' },
      leftDownloadable: { type: 'array', items: { type: 'object' }, description: 'Models an earlier run left downloadable on Sketchfab: call restore_downloads.' },
      downloadWindow: shape(
        {
          disclosure: { ...T.strings, description: 'What temporarily_downloadable changes on the Sketchfab account. Tell the user all of it before using it.' },
          count: T.int,
          credits: { type: ['object', 'null'], description: 'The account\'s view-only credits: { remaining, renewsAt }, or null when unknown.' },
          creditsError: T.strOrNull,
          switching: { type: 'integer', description: 'How many would be switched: at most one per credit left, the first in copy order.' },
          leftOut: { ...T.strings, description: 'Models that would stay "No download" for lack of credits.' },
          unlicensed: { ...T.strings, description: 'Models with no license: each is lent CC BY-NC-ND for its moment, which anyone who downloads it then keeps.' },
          lines: { ...T.strings, description: 'The same, in sentences to show the user.' },
        },
        [],
      ),
      note: T.str,
    },
    ['more', 'leftDownloadable', 'downloadWindow', 'destinationCheck'],
  ),
  start_copy: copySchema({ job_id: T.str, next: T.str, leftOut: { type: 'array', items: shape({ id: T.str, name: T.str, copied: copiedSchema }), description: 'Models found already on the destination and so not copied (copy_again copies them).' } }, ['leftOut']),
  copy_status: {
    anyOf: [
      shape({ copies: { type: 'array', items: shape({ job_id: T.str, from: T.str, to: T.str, startedAt: T.str, status: T.str }) } }),
      copySchema({ job_id: T.str }),
    ],
  },
  stop_copy: copySchema({ job_id: T.str, note: T.str }),
  restore_downloads: shape({
    restored: { type: 'array', items: shape({ uid: T.str, name: T.str }) },
    failed: { type: 'array', items: shape({ uid: T.str, name: T.str, editUrl: T.str, error: T.strOrNull, steps: { type: 'string', description: 'How the user can switch it back by hand on Sketchfab.' } }, ['error', 'steps']) },
    note: T.str,
  }),
};
// The phone remote: listing the paired phones and removing one. Pairing and turning the remote on are
// not tools: pairing needs a person at the computer (the code is on its screen) and a phone in hand,
// and turning it on opens a network listener, which a person should decide. Listing reads names
// and dates only; revoking only takes access away (the worst it can do is make someone pair again).
const deviceSchema = shape({ id: T.str, name: T.str, platform: T.str, app: T.strOrNull, pairedAt: T.strOrNull, lastSeenAt: T.strOrNull });
OUTPUT_SCHEMAS.list_phone_remotes = shape({ enabled: { type: 'boolean', description: 'Whether Phone remote is turned on.' }, listening: { type: 'boolean', description: 'Whether a running Model Mover is listening for phones now.' }, devices: { type: 'array', items: deviceSchema }, note: T.str });
OUTPUT_SCHEMAS.revoke_phone_remote = shape({ revoked: shape({ id: T.str, name: T.str }), note: T.str });

// outputSchema's root must be an object schema: copy_status's two shapes go under it.
OUTPUT_SCHEMAS.copy_status = { type: 'object', ...OUTPUT_SCHEMAS.copy_status };

// ---- the tools ---------------------------------------------------------------------------------

export const TOOLS = [
  {
    name: 'list_platforms',
    title: 'List platforms',
    description: 'Every platform Model Mover can copy from and to, whether its keys are set, and where they come from (the server\'s environment, or saved in this computer\'s keychain). Never the keys themselves. Call this first to see which pairs can be used.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_accounts',
    title: 'List saved accounts',
    description: 'The accounts saved in this computer\'s keychain (the app\'s "Remember on this computer"), and the platforms whose keys come from the server\'s environment: for each, its id, nickname, platform, who it is (when the platform says), where its keys come from (origin: keychain or env) and its status. Never a key. With several saved accounts for one platform, name one in settings["source-account"] or settings["destination-account"] (its name or id) on list_models, plan_copy and start_copy.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: platformIds, description: 'Only this platform\'s accounts.' },
        refresh: { type: 'boolean', default: false, description: 'Read the keychain\'s list again (at most every 10 s), for accounts saved or changed in the app since. Without it, the list read first is used.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_models',
    title: 'List models',
    description: 'The models on one platform, as a source: id, name and size. Only the user\'s own models (never purchases or likes). Results come in pages. With to, each model also says whether it is already on that destination (copied: from this computer\'s records, or found by looking there, exactly or probably) and as which model there.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: sourceIds, description: 'The platform to list.' },
        to: { type: 'string', enum: destinationIds, description: 'A destination to check: each model gets copied (null when it isn\'t there). Reads only.' },
        settings: settingsSchema,
        offset: { type: 'integer', minimum: 0, default: 0, description: 'Skip this many models (for the next page).' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100, description: 'At most this many models.' },
      },
      required: ['platform'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_sketchfab_scene',
    title: 'Sketchfab scene settings',
    description: `A Sketchfab model's 3D settings from Sketchfab's editor (camera, background, lights, environment, post-processing effects, materials), converted to Model Mover's scene format, ${SCENE_FORMAT} (docs/viewer-scene.md). Reads only. Needs the Sketchfab key; works for the key owner's models and others it can see. Sketchfab doesn't document where these settings come from, so a model can come back with none (scene: null and a reason). Copies don't carry these settings: this is for showing or comparing a model's look.`,
    inputSchema: {
      type: 'object',
      properties: {
        uid: { type: 'string', description: 'The Sketchfab model id: 32 letters and digits, as in the model\'s address (list_models with platform sketchfab lists them).' },
        settings: { type: 'object', description: 'Which saved Sketchfab account to read with, when several are saved.', properties: { 'source-account': accountSetting('source') }, additionalProperties: false },
      },
      required: ['uid'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'plan_copy',
    title: 'Practice run',
    description: 'What a copy would do, without downloading or uploading anything: for each model, whether it would be copied, skipped (already there) or refused and why, plus what each field becomes on the destination. Run this before start_copy and show the user the result.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', enum: sourceIds, description: 'Where the models are now.' },
        to: { type: 'string', enum: destinationIds, description: 'Where the copies go.' },
        models: modelsSchema,
        settings: settingsSchema,
        temporarily_downloadable: { ...temporarilySchema, description: 'Count the models start_copy with temporarily_downloadable would make downloadable for a moment. The practice run itself changes nothing.' },
        copy_again: copyAgainSchema,
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'start_copy',
    title: 'Copy models',
    description: 'Starts copying models from one platform to another, in the background, and returns a job id; follow it with copy_status. With wait_seconds, it answers when the copy is over or that time is up, sending progress if the call has a progressToken; cancelling that call stops the copy as stop_copy does. A copy, never a move: nothing on the source is deleted or unpublished, and nothing is changed unless temporarily_downloadable is true, which changes Sketchfab models for a moment (see it). Models already copied by an earlier run are skipped, so running it again is safe. New models arrive as drafts, unpublished or private unless settings.publish is true. Only one copy runs at a time. Ask the user before calling this, and before setting temporarily_downloadable tell them how many models it would switch, the credits it uses and the licenses it lends (plan_copy’s downloadWindow says), and what it changes on their Sketchfab account: ' + DISCLOSURE.join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', enum: sourceIds, description: 'Where the models are now.' },
        to: { type: 'string', enum: destinationIds, description: 'Where the copies go.' },
        models: modelsSchema,
        settings: settingsSchema,
        temporarily_downloadable: temporarilySchema,
        copy_again: copyAgainSchema,
        wait_seconds: { type: 'integer', minimum: 0, maximum: 3600, default: 0, description: 'Wait up to this long for the copy to finish before answering (0: answer at once).' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'copy_status',
    title: 'Copy status',
    description: 'How a copy is going: counts, bytes moved, and each failed model with what to do about it. Without a job id, lists every copy this server has run. wait_seconds waits for the copy to finish (up to 60 s) before answering, so you can poll less often, with progress when the call has a progressToken; cancelling the call only stops the wait.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: 'The id start_copy returned.' },
        wait_seconds: { type: 'integer', minimum: 0, maximum: 60, default: 0, description: 'Wait up to this long for the copy to finish.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'stop_copy',
    title: 'Stop a copy',
    description: 'Stops a running copy after the models already on their way. What already arrived stays; start_copy with the same pair later carries on where it stopped.',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string', description: 'The id start_copy returned.' } },
      required: ['job_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'restore_downloads',
    title: 'Switch back downloadable models',
    description: 'Switches back Sketchfab models that a copy with temporarily_downloadable made downloadable and could not switch back (a crash, a stop, Sketchfab refusing at the time), as the journal in the records folder lists them. Each is put back exactly as it was (not downloadable, its license) and checked. Safe to call any number of times; start_copy from Sketchfab does it first by itself.',
    inputSchema: {
      type: 'object',
      properties: { settings: { type: 'object', description: 'Which saved Sketchfab account to use, when several are saved.', properties: { 'source-account': accountSetting('source') }, additionalProperties: false } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'list_phone_remotes',
    title: 'List paired phones',
    description: 'The phones paired with Model Mover\'s Phone remote on this computer (they can watch and start, pause or stop copies from the same Wi-Fi): id, name, platform, when paired and last seen; and whether Phone remote is on. Never a token. Pairing a phone or turning Phone remote on can only be done by the person at the computer (the app\'s Accounts → Phone remote, or `modelmover remote pair`).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'revoke_phone_remote',
    title: 'Remove a paired phone',
    description: 'Removes a phone from Phone remote (by the id or exact name list_phone_remotes gives). It can no longer reach this computer, and a running app closes its connections at once. It only takes access away; pairing it again needs the person at the computer. Confirm with the user first.',
    inputSchema: { type: 'object', properties: { device: { type: 'string', description: 'The phone\'s id, or its exact name.' } }, required: ['device'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
].map((tool) => ({ ...tool, outputSchema: OUTPUT_SCHEMAS[tool.name] }));

// ---- input checking (the subset of JSON Schema the tools use) -----------------------------------

class InvalidParams extends Error {}

export function checkInput(schema, value, path = 'arguments') {
  if (schema.type === 'object') {
    if (value === undefined) value = {};
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidParams(`${path} must be an object.`);
    for (const name of schema.required ?? []) if (value[name] === undefined) throw new InvalidParams(`${path}.${name} is required.`);
    for (const [name, v] of Object.entries(value)) {
      const prop = schema.properties?.[name];
      if (!prop) {
        if (schema.additionalProperties === false) throw new InvalidParams(`${path}.${name} is not a known option.`);
        continue;
      }
      checkInput(prop, v, `${path}.${name}`);
    }
    return value;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) throw new InvalidParams(`${path} must be a list.`);
    if (schema.maxItems && value.length > schema.maxItems) throw new InvalidParams(`${path} has more than ${schema.maxItems} items.`);
    value.forEach((v, i) => checkInput(schema.items, v, `${path}[${i}]`));
    return value;
  }
  if (schema.type === 'integer' && !Number.isInteger(value)) throw new InvalidParams(`${path} must be a whole number.`);
  if (schema.type === 'integer' && ((schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum))) {
    throw new InvalidParams(`${path} must be from ${schema.minimum} to ${schema.maximum}.`);
  }
  if ((schema.type === 'string' || schema.type === 'boolean') && typeof value !== schema.type) throw new InvalidParams(`${path} must be a ${schema.type}.`);
  if (schema.enum && !schema.enum.includes(value)) throw new InvalidParams(`${path} must be one of: ${schema.enum.join(', ')}.`);
  return value;
}

/** The models named by id or exact name, or all of them. Names may contain commas. */
function pickModels(models, wanted) {
  if (!wanted?.length) return models;
  const missing = wanted.filter((w) => !models.some((m) => m.sourceId === w || m.name === w));
  if (missing.length) throw new UsageError(`No model has the id or name ${missing.map((m) => `"${m}"`).join(', ')}. list_models shows them.`);
  return models.filter((m) => wanted.includes(m.sourceId) || wanted.includes(m.name));
}

// ---- secrets ----------------------------------------------------------------------------------

const SECRET_NAME = /(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL)/i;

/** Replaces the value of every key-like environment variable with "[redacted]". */
export function redactor(env) {
  const secrets = Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && typeof value === 'string' && value.trim().length >= 6)
    .map(([, value]) => value.trim())
    .sort((a, b) => b.length - a.length);
  return (text) => secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), text);
}

/**
 * A command-line message in this server's words: "--s3-bucket" is settings["s3-bucket"], `modelmover
 * keys list` is list_accounts, and keys go in the server's environment, not a .env file of the shell.
 */
export function inMcpWords(message) {
  return message
    .replace(/(?<![\w-])--([a-z][a-z0-9-]*)/g, (whole, name) => (SETTINGS[name] ? `settings["${name}"]` : whole))
    .replace(/(See (the saved ones|them) with: )?modelmover keys list/g, 'list_accounts shows the saved ones')
    .replace(/See them with: modelmover list/g, 'list_models shows them.')
    .replace(/ \(or put (it|them) in a \.env file\)/g, " in the MCP server's environment (its config's \"env\"), then restart it");
}

// ---- the server -------------------------------------------------------------------------------

const REREAD_MS = 10_000; // the keychain's list of accounts is read again at most this often
const PROGRESS_MS = 250; // at most four progress notifications a second

/** Raised when a request was cancelled: nothing is sent for it. */
class Cancelled extends Error {}

/**
 * Creates the request handler. `send` receives each outgoing message (an object). Exposed for tests;
 * runMcpServer() wires it to stdio.
 *
 *   env        the server's environment (its keys win over every saved account)
 *   loadKeys   resolves with what keychain.js withSavedKeys returns. Called on the first tool call,
 *              never for initialize or tools/list, so a keychain that asks or is locked can't hold up
 *              the handshake; tool calls wait for it.
 *   keychain   keychain.js's keychain, or null when turned off. Its list of accounts (no keys) is read
 *              once and kept; it is read again only for list_accounts { refresh: true } or when a tool
 *              names an account that isn't known yet (at most every 10 s), and an account saved since
 *              then has its keys read only when a tool uses it.
 *   sketchfab  makes the Sketchfab client get_sketchfab_scene uses (tests pass a fake).
 *   prepare    cli.js prepareTransfer (tests pass one with a fake Transfer).
 * keySources / keyAccounts / keyChoices: keys already merged into `env` (without loadKeys).
 */
// `recordsDir`: where the copy records live (runMcpServer passes the per-user folder of ./state.js,
// the app's and the CLI's too); without it, outDir. `legacyDirs`: where older versions kept them.
export function createMcpServer({ env = process.env, keySources = {}, keyAccounts = {}, keyChoices = {}, loadKeys = null, keychain = null, sketchfab = (token) => new Sketchfab(token), prepare = prepareTransfer, outDir = env.MODELMOVER_OUT || join(homedir(), 'modelmover-export'), recordsDir = null, remoteDir = null, legacyDirs = [], send, log = (text) => process.stderr.write(`${text}\n`), now = () => Date.now() } = {}) {
  const records = resolve(recordsDir ?? outDir);
  const prepareWith = (pair, args, options) => prepare(pair, args, { ...options, recordsDir: records, legacyDirs });
  // The download window's journal: with the records, adopting any an older version left in an export folder.
  const windowOf = (options = {}) => DownloadWindow.for(records, { outDir, legacyDirs: [outDir, ...legacyDirs], ...options });
  const baseEnv = { ...env }; // the environment as given: rebuilt keys start from it
  let keys = { env, sources: keySources, accounts: keyAccounts, choices: keyChoices, errors: {}, error: null };
  let index = null; // the keychain's saved accounts ({ id, provider, label, who, savedAt }), once read
  let indexError = null;
  let lastRead = -Infinity;

  // Every key ever held is hidden, saved accounts' included, and stays hidden after a re-read.
  const secrets = new Map();
  const remember = () => {
    for (const [name, value] of Object.entries(keys.env)) secrets.set(`ENV ${name}`, value);
    for (const list of Object.values(keys.choices)) for (const a of list) for (const [field, value] of Object.entries(a.credentials ?? {})) secrets.set(`KEY ${a.id} ${field}`, value);
  };
  let redact = (text) => text;
  const rebuildRedactor = () => {
    remember();
    // The names say "KEY", so redactor() treats every one as a secret (a short value is left alone).
    redact = redactor(Object.fromEntries([...secrets].filter(([name, v]) => typeof v === 'string' && (name.startsWith('KEY ') || SECRET_NAME.test(name))).map(([name, v]) => [`KEY ${name}`, v])));
  };
  rebuildRedactor();

  let ready = null;
  const keysReady = () =>
    (ready ??= loadKeys
      ? Promise.resolve()
          .then(loadKeys)
          .then(
            (saved) => {
              keys = { env: saved.env, sources: saved.sources ?? {}, accounts: saved.accounts ?? {}, choices: saved.choices ?? {}, errors: saved.errors ?? {}, error: saved.error ?? null };
              rebuildRedactor();
            },
            (error) => (keys = { ...keys, error: `The saved keys weren't read: ${error?.message ?? error}` }),
          )
      : Promise.resolve());

  const envSets = (id) => Object.values(ENV_KEY_NAMES[id] ?? {}).some((vars) => vars.some((name) => baseEnv[name]?.trim()));
  const matches = (wanted) => (a) => a.id === wanted || (a.label ?? '').toLowerCase() === String(wanted).toLowerCase();

  /** The environment again, with the newest loaded saved account of each platform it doesn't set. */
  function rebuildKeys() {
    if (!loadKeys) return; // keys were merged by the caller
    const merged = { ...baseEnv };
    const sources = {};
    const accounts = {};
    for (const id of Object.keys(ENV_KEY_NAMES)) if (envSets(id)) sources[id] = 'env';
    for (const [id, list] of Object.entries(keys.choices)) {
      list.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
      if (sources[id] === 'env' || !list.length) continue;
      let used = false;
      for (const [field, vars] of Object.entries(ENV_KEY_NAMES[id] ?? {})) {
        if (!list[0].credentials?.[field]) continue;
        merged[vars[0]] = list[0].credentials[field];
        used = true;
      }
      if (used) {
        sources[id] = 'keychain';
        accounts[id] = { id: list[0].id, label: list[0].label };
      }
    }
    keys = { ...keys, env: merged, sources, accounts };
    rebuildRedactor();
  }

  /** Reads the keychain's list of accounts (no keys), at most every 10 s, so a bad name can't hammer it. */
  async function readIndex() {
    if (!keychain) return false;
    if (now() - lastRead < REREAD_MS) return false;
    lastRead = now();
    const available = await keychain.available().catch(() => false);
    const listed = available ? await keychain.list() : { ok: false, error: 'There is no keychain Model Mover can use on this computer.' };
    if (!listed.ok) {
      indexError = listed.error ?? 'The keychain didn’t answer.';
      return false;
    }
    index = listed.accounts ?? [];
    indexError = null;
    // Forgotten in the app: no longer offered. Renamed: the new name works.
    const ids = new Map(index.map((a) => [a.id, a]));
    for (const [id, list] of Object.entries(keys.choices)) keys.choices[id] = list.filter((c) => ids.has(c.id)).map((c) => ({ ...c, label: ids.get(c.id).label ?? null }));
    rebuildKeys();
    return true;
  }

  /** Reads one saved account's keys, saved since the server started. */
  async function loadAccount(entry) {
    const r = await keychain.load(entry.id);
    if (!r.ok || !r.account) {
      keys.errors[entry.id] = r.error ?? 'Its keys are no longer in the keychain.';
      return;
    }
    delete keys.errors[entry.id];
    (keys.choices[entry.provider] ??= []).push({ id: r.account.id, label: r.account.label ?? null, savedAt: r.account.savedAt ?? null, credentials: { ...r.account.credentials } });
    log(`Read the keys of the saved ${PROVIDERS[entry.provider]?.name ?? entry.provider} account ${entry.label ?? entry.id}.`);
  }

  /**
   * Before a tool uses a platform's saved account: when the one named (or, unnamed, any for a platform
   * with no keys at all) isn't known yet, look in the list of accounts, read it again if it isn't
   * there (at most every 10 s), and read that account's keys. The environment always wins.
   */
  async function ensureAccounts(sides) {
    if (!keychain || !loadKeys) return;
    let changed = false;
    for (const [id, wanted] of sides) {
      if (!id || !Object.keys(ENV_KEY_NAMES[id] ?? {}).length || envSets(id)) continue;
      const known = keys.choices[id] ?? [];
      if (wanted ? known.some(matches(wanted)) : known.length) continue;
      const fresh = () => (index ?? []).filter((a) => a.provider === id && (!wanted || matches(wanted)(a)) && !known.some((c) => c.id === a.id));
      if (!fresh().length) await readIndex();
      const found = fresh();
      // A name two accounts share is left to useSavedAccounts, which says so.
      for (const entry of found) await loadAccount(entry);
      changed ||= found.length > 0;
    }
    if (changed) rebuildKeys();
  }
  const sidesOf = (pair, settings = {}) => {
    if (pair.from === pair.to) return [[pair.from, settings['source-account'] ?? settings['destination-account']]];
    return [[pair.from, settings['source-account']], [pair.to, settings['destination-account']]];
  };

  // The keys and settings of the saved account each side uses (one named, or the only one).
  const savedFor = (pair, args) => useSavedAccounts(pair, args, { env: keys.env, sources: keys.sources, choices: keys.choices }, ENV_KEY_NAMES, { pinEndpoint: true });
  const jobs = new Map(); // job id → { id, from, to, transfer, startedAt, error }
  const inflight = new Map(); // request id → { controller, progress, cancelled }
  let initialized = false;

  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });

  /** A tool result: the data as structuredContent (it matches the tool's outputSchema), and as JSON text for older clients. */
  const result = (data) => {
    const text = redact(JSON.stringify(data, null, 2));
    return { content: [{ type: 'text', text }], structuredContent: JSON.parse(text) };
  };
  /** A failed tool call: text only, so a client checking outputSchema has nothing to check. */
  const failure = (data) => ({ content: [{ type: 'text', text: redact(JSON.stringify(data, null, 2)) }], isError: true });

  /**
   * notifications/progress for one request with a progressToken: each one's progress is larger than
   * the last's, at most four a second, and none after the response (close() sends what is pending).
   */
  function progressFor(token) {
    if (token === undefined || token === null || (typeof token !== 'string' && typeof token !== 'number')) return null;
    let last = -Infinity;
    let sentAt = -Infinity;
    let pending = null;
    let timer = null;
    let closed = false;
    const flush = () => {
      timer = null;
      if (!pending || closed) return;
      send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, ...pending } });
      sentAt = now();
      pending = null;
    };
    return {
      report(progress, total, message) {
        if (closed || !(progress > last)) return;
        last = progress;
        pending = { progress, ...(Number.isFinite(total) && total > 0 ? { total } : {}), ...(message ? { message: redact(message) } : {}) };
        const wait = sentAt + PROGRESS_MS - now();
        if (wait <= 0) flush();
        else timer ??= setTimeout(flush, wait);
        timer?.unref?.();
      },
      /** Sends what is pending (keeping to four a second), then nothing more: await it before answering. */
      async close() {
        if (timer) clearTimeout(timer);
        timer = null;
        const wait = sentAt + PROGRESS_MS - now();
        if (pending && wait > 0) await new Promise((r) => setTimeout(r, wait));
        flush();
        closed = true;
      },
      cancel() {
        if (timer) clearTimeout(timer);
        closed = true;
      },
    };
  }

  /** Progress every second while a read runs (no total: how long it has taken so far). */
  function heartbeat(ctx, what) {
    if (!ctx.progress) return () => {};
    const started = now();
    ctx.progress.report(0, undefined, `${what}…`);
    const timer = setInterval(() => {
      const seconds = Math.round((now() - started) / 1000);
      ctx.progress.report(seconds, undefined, `${what}… ${seconds} s`);
    }, 1000);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /** Waits for a copy to settle, up to `seconds`, sending its progress; resolves 'settled', 'timeout' or 'cancelled'. */
  async function waitForCopy(job, seconds, ctx) {
    const report = () => {
      if (!ctx.progress) return;
      const s = job.transfer.summary();
      const finished = s.counts.done + s.counts.skipped + s.counts.failed;
      const bytes = s.totalBytes ? `, ${formatBytes(s.uploadedBytes)} of ${formatBytes(s.totalBytes)}` : '';
      ctx.progress.report(finished, s.total, `${finished} of ${s.total}: ${s.counts.done} copied, ${s.counts.skipped} already there, ${s.counts.failed} failed${bytes}`);
    };
    report();
    if (seconds <= 0 || job.transfer.status !== 'running') return 'settled';
    const ticker = setInterval(report, PROGRESS_MS);
    ticker.unref?.();
    let timer;
    let onAbort;
    try {
      return await Promise.race([
        job.transfer.settled().then(() => 'settled'),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve('timeout'), seconds * 1000);
          timer.unref?.();
        }),
        new Promise((resolve) => {
          onAbort = () => resolve('cancelled');
          if (ctx.signal.aborted) onAbort();
          else ctx.signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      clearInterval(ticker);
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      report();
    }
  }

  const argsFor = ({ from, to, settings = {}, temporarily_downloadable = false }) => {
    const args = { ...settings, out: outDir, 'temporarily-downloadable': temporarily_downloadable === true };
    if (from) args.from = from;
    if (to) args.to = to;
    for (const [name, [type]] of Object.entries(SETTINGS)) if (type === 'boolean' && args[name] === undefined) args[name] = false;
    return args;
  };
  const checkCancelled = (ctx) => {
    if (ctx.signal.aborted) throw new Cancelled();
  };

  /** One look at the destination for copies of `models` (cli.js checkDestination), or null when it can't be had. */
  async function lookFor(prepared, models, ctx) {
    if (typeof prepared.transfer?.checkDestination !== 'function') return null;
    try {
      return await checkDestination({ ...prepared, models }, { log, signal: ctx?.signal });
    } catch (error) {
      if (error.code === 'CHECK_CANCELLED') throw new Cancelled();
      return { matches: new Map(), looked: 0, error: error.message };
    }
  }
  const copiedOut = (c) => (c ? { how: c.how, destId: c.destId ?? null, destName: c.destName ?? null, destUrl: c.destUrl ?? null, ...(c.reason ? { reason: c.reason } : {}), ...(c.strength ? { strength: c.strength } : {}) } : null);
  const checkOut = (found) => {
    const counts = { exact: 0, probable: 0 };
    for (const m of found.matches.values()) counts[m.kind]++;
    return { looked: found.looked ?? 0, found: counts, ...(found.capped ? { capped: true } : {}), ...(found.unavailable ? { unavailable: true } : {}), ...(found.error ? { error: found.error } : {}) };
  };

  const tools = {
    async list_platforms() {
      const platforms = platformIds.map((id) => {
        const p = PROVIDERS[id];
        const fields = Object.values(ENV_CREDENTIALS[id] ?? {}); // each field: the variables that can hold it
        const { env } = keys;
        let names = fields.map((list) => list.join(' or '));
        let keysSet = fields.every((list) => list.some((name) => env[name]?.trim()));
        if (id === 'dropbox') {
          names = ['DROPBOX_REFRESH_TOKEN and DROPBOX_APP_KEY (and DROPBOX_APP_SECRET), or DROPBOX_ACCESS_TOKEN'];
          keysSet = Boolean((env.DROPBOX_REFRESH_TOKEN?.trim() && env.DROPBOX_APP_KEY?.trim()) || env.DROPBOX_ACCESS_TOKEN?.trim());
        }
        // A folder (local, Fab) needs no key: ready, with nowhere for keys to come from.
        const keysFrom = keysSet && names.length ? keys.sources[id] ?? 'env' : null;
        const saved = keys.choices[id]?.length ?? 0;
        return {
          id,
          name: p.name,
          summary: p.summary ?? '',
          source: p.capabilities.source ? p.asSource ?? '' : null,
          destination: p.capabilities.destination ? p.asDestination ?? '' : null,
          keys: names,
          keysSet,
          keysFrom,
          ...(keysFrom === 'keychain' && keys.accounts[id] ? { account: keys.accounts[id].label ?? keys.accounts[id].id } : {}),
          ...(saved > 1 && keysFrom === 'keychain' ? { savedAccounts: saved, chooseAccount: true } : {}),
        };
      });
      return { platforms, note: 'Keys are read from the environment the MCP server runs in, or from keys saved in this computer\'s keychain with the app\'s "Remember on this computer" (the environment wins). keysFrom says which, never the value. Platforms with keysSet false need keys added in one of those places: keys in the environment need a restart, and an account saved in the app later is found when a tool names it or after list_accounts with refresh: true. Where chooseAccount is true, several accounts are saved: list_accounts names them, and settings["source-account"] or ["destination-account"] picks one. See docs/help/keys.md.' };
    },

    async list_accounts({ platform, refresh = false } = {}) {
      const wanted = (id) => !platform || id === platform;
      const accounts = [];
      let keychainInfo;
      let refreshed = false;
      if (!keychain) keychainInfo = { on: false, note: 'Saved keys are turned off for this server (--no-keychain or MODELMOVER_NO_KEYCHAIN).' };
      else {
        // The list is kept once read: macOS asks at most once for it, and again only when asked to.
        if (index === null || refresh) refreshed = await readIndex();
        const waitSeconds = Math.ceil((lastRead + REREAD_MS - now()) / 1000);
        keychainInfo = {
          on: true,
          where: keychain.where ?? null,
          available: index !== null,
          readAt: Number.isFinite(lastRead) ? new Date(lastRead).toISOString() : null,
          ...(refresh && !refreshed && !indexError && waitSeconds > 0 ? { note: `The list was read less than 10 seconds ago; ask again in ${waitSeconds} s to read it anew.` } : {}),
          ...(indexError || keys.error ? { error: indexError ?? keys.error } : {}),
        };
        for (const a of index ?? []) {
          if (!wanted(a.provider)) continue;
          const choices = keys.choices[a.provider] ?? [];
          const loaded = choices.some((c) => c.id === a.id);
          const several = (index ?? []).filter((b) => b.provider === a.provider).length > 1;
          const status = keys.errors[a.id] ? 'unreadable' : envSets(a.provider) ? 'environment wins' : loaded ? 'ready' : 'ready: its keys are read when a tool first uses it';
          accounts.push({
            id: a.id,
            name: a.label ?? null,
            platform: a.provider,
            platformName: PROVIDERS[a.provider]?.name ?? a.provider,
            who: a.who ?? null,
            origin: 'keychain',
            status,
            savedAt: a.savedAt ?? null,
            ...(status.startsWith('ready') ? { usedWithoutNaming: !several } : {}),
            ...(keys.errors[a.id] ? { problem: keys.errors[a.id] } : {}),
          });
        }
      }
      for (const id of platformIds) {
        if (!envSets(id) || !wanted(id)) continue;
        const variables = Object.values(ENV_KEY_NAMES[id] ?? {}).flat().filter((name) => baseEnv[name]?.trim());
        accounts.push({ id: null, name: null, platform: id, platformName: PROVIDERS[id].name, who: null, origin: 'env', status: 'ready', variables, usedWithoutNaming: true });
      }
      return {
        accounts,
        keychain: keychainInfo,
        refreshed,
        note: 'Never a key. The environment wins over saved accounts. A saved account with usedWithoutNaming false is one of several for its platform: name it (its name or id) in settings["source-account"] or settings["destination-account"]. This list is kept after it is first read; refresh: true reads it again (at most every 10 s), and an account saved in the app since is found when a tool names it.',
      };
    },

    async list_models({ platform, to, settings, offset = 0, limit = 100 }, ctx) {
      if (to) {
        // Against a destination: the records, and one look at what is there (reads only).
        const pair = pickPair({ from: platform, to });
        await ensureAccounts(sidesOf(pair, settings));
        const keyed = savedFor(pair, { ...argsFor({ from: platform, to, settings }), 'dry-run': true });
        const stop = heartbeat(ctx, `Listing the models on ${PROVIDERS[platform].name} and looking in ${PROVIDERS[to].name}`);
        try {
          const prepared = await prepareWith(pair, keyed.args, { env: keyed.env, log });
          checkCancelled(ctx);
          await prepared.transfer.loadManifest();
          const found = await lookFor(prepared, prepared.models, ctx);
          const all = prepared.models;
          const copiedOf = (m) => {
            const entry = prepared.transfer.entry(m);
            if (entry && ['done', 'processing'].includes(entry.state)) return { how: entry.markedByHand ? 'marked' : 'record', destId: entry.destId ?? null, destName: entry.name ?? null, destUrl: entry.url ?? null };
            const match = found?.matches.get(String(m.sourceId));
            return match ? copiedOut({ how: match.kind, ...match }) : null;
          };
          const page = all.slice(offset, offset + limit).map((m) => ({ id: String(m.sourceId), name: String(m.name ?? ''), sizeBytes: Number.isFinite(m.sizeBytes) ? m.sizeBytes : null, url: m.url ?? null, tags: (m.tags ?? []).map(String), license: m.license ?? null, copied: copiedOf(m) }));
          return { platform: prepared.source.name, scope: prepared.source.scope ?? null, total: all.length, offset, models: page, nextOffset: offset + page.length < all.length ? offset + page.length : null, destination: { name: prepared.destination.name, scope: prepared.destination.scope ?? null, ...(found ? checkOut(found) : {}) } };
        } finally {
          stop();
        }
      }
      await ensureAccounts([[platform, settings?.['source-account']]]);
      const keyed = savedFor({ from: platform, to: null }, argsFor({ from: platform, settings }));
      const stop = heartbeat(ctx, `Listing the models on ${PROVIDERS[platform].name}`);
      try {
        const source = await connectSource(platform, keyed.args, keyed.env);
        checkCancelled(ctx);
        const models = await source.listModels();
        const page = models.slice(offset, offset + limit).map((m) => ({ id: String(m.sourceId), name: String(m.name ?? ''), sizeBytes: Number.isFinite(m.sizeBytes) ? m.sizeBytes : null, url: m.url ?? null, tags: (m.tags ?? []).map(String), license: m.license ?? null }));
        return { platform: source.name, scope: source.scope ?? null, total: models.length, offset, models: page, nextOffset: offset + page.length < models.length ? offset + page.length : null };
      } finally {
        stop();
      }
    },

    async get_sketchfab_scene({ uid, settings = {} }, ctx) {
      if (!SKETCHFAB_UID.test(uid)) throw new UsageError('uid is a Sketchfab model id: 32 letters and digits, as in the model\'s address. list_models with platform sketchfab lists them.');
      await ensureAccounts([['sketchfab', settings['source-account']]]);
      const keyed = savedFor({ from: 'sketchfab', to: null }, { ...settings });
      const token = keyed.env.SKETCHFAB_API_TOKEN || keyed.env.SKETCHFAB_TOKEN;
      if (!token) throw new UsageError('Set SKETCHFAB_API_TOKEN (or put it in a .env file).');
      const id = uid.toLowerCase();
      let options;
      try {
        options = await sketchfab(token).viewerOptions(id, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]) });
      } catch (error) {
        if (error?.status === 404) return { uid: id, format: SCENE_FORMAT, scene: null, reason: 'Sketchfab has no 3D settings for this model, or the key can\'t see it.' };
        throw error;
      }
      if (!options) return { uid: id, format: SCENE_FORMAT, scene: null, reason: 'Sketchfab sent no 3D settings for this model.' };
      return { uid: id, format: SCENE_FORMAT, scene: fromSketchfabOptions(options) };
    },

    async plan_copy({ from, to, models, settings, temporarily_downloadable = false, copy_again = false }, ctx) {
      const pair = pickPair({ from, to });
      await ensureAccounts(sidesOf(pair, settings));
      const keyed = savedFor(pair, { ...argsFor({ from, to, settings, temporarily_downloadable }), 'dry-run': true });
      const stop = heartbeat(ctx, `Planning ${PROVIDERS[from].name} → ${PROVIDERS[to].name}`);
      try {
        const prepared = await prepareWith(pair, keyed.args, { env: keyed.env, log });
        checkCancelled(ctx);
        const chosen = pickModels(prepared.models, models);
        const found = await lookFor(prepared, chosen, ctx);
        const report = await prepared.transfer.dryRun(chosen, { ...prepared.options, copyAgain: copy_again === true });
        const left = prepared.source.id === 'sketchfab' ? (await windowOf().report()).pending : [];
        let windowPlan = null;
        if (report.totals.temporary) {
          const byId = new Map(chosen.map((m) => [String(m.sourceId), m]));
          const toSwitch = report.models.filter((r) => r.temporary).map((r) => ({ name: String(r.name ?? ''), license: byId.get(String(r.sourceId))?.license ?? null }));
          const plan = switchPlan(toSwitch, await readCredits(prepared.source.client));
          windowPlan = { disclosure: DISCLOSURE, count: plan.count, credits: plan.credits, creditsError: plan.creditsError, switching: plan.switching, leftOut: plan.leftOut, unlicensed: plan.unlicensed, lines: plan.lines };
        }
        const rows = report.models.slice(0, 200).map((m) => ({ id: String(m.sourceId), name: String(m.name ?? ''), sizeBytes: Number.isFinite(m.sizeBytes) ? m.sizeBytes : null, action: { transfer: 'copy', skip: 'skip', fail: 'refuse' }[m.action], reason: m.reason ?? null, warnings: (m.warnings ?? []).map((w) => String(w.text)), copied: copiedOut(m.copied) }));
        return {
          from: report.source,
          to: { ...report.destination, ...(prepared.library ? { library: prepared.library.name } : {}) },
          totals: report.totals,
          fields: report.fields,
          staysBehind: report.dropped,
          models: rows,
          ...(report.models.length > rows.length ? { more: report.models.length - rows.length } : {}),
          ...(left.length ? { leftDownloadable: left } : {}),
          ...(windowPlan ? { downloadWindow: windowPlan } : {}),
          ...(found ? { destinationCheck: checkOut(found) } : {}),
          note: `Nothing was downloaded, uploaded or changed.${found?.matches.size ? ` ${found.matches.size} found already on the destination by looking there (copied.how exact or probable) ${copy_again ? 'would be copied again' : 'would be left out'}; tell the user, especially about probable ones, which are a guess. copy_again copies them anyway.` : ''}${windowPlan ? ` With temporarily_downloadable, start_copy would make up to ${windowPlan.switching} of these downloadable on Sketchfab for a moment each, then switch them back. ${windowPlan.lines.join(' ')} Before using it, tell the user everything in downloadWindow.disclosure.` : ''}${left.length ? ` ${left.length} Sketchfab models an earlier run left downloadable are listed in leftDownloadable: call restore_downloads.` : ''}`,
        };
      } finally {
        stop();
      }
    },

    async start_copy({ from, to, models, settings, temporarily_downloadable = false, copy_again = false, wait_seconds = 0 }, ctx) {
      const running = [...jobs.values()].find((j) => j.transfer?.busy);
      if (running) throw new UsageError(`A copy is already running (${running.id}). Wait for it with copy_status, or stop it with stop_copy.`);
      const pair = pickPair({ from, to });
      await ensureAccounts(sidesOf(pair, settings));
      const keyed = savedFor(pair, argsFor({ from, to, settings, temporarily_downloadable }));
      const prepared = await prepareWith(pair, keyed.args, { env: keyed.env, log });
      let chosen = pickModels(prepared.models, models);
      // Found on the destination already (not in the records): left out and said, unless copy_again.
      const found = copy_again === true ? null : await lookFor(prepared, chosen, ctx);
      const leftOut = [];
      if (found?.matches.size) {
        await prepared.transfer.loadManifest();
        for (const m of chosen) {
          const match = found.matches.get(String(m.sourceId));
          if (match && !prepared.transfer.entry(m)) leftOut.push({ id: String(m.sourceId), name: String(m.name ?? ''), copied: copiedOut({ how: match.kind, ...match }) });
        }
        const out = new Set(leftOut.map((m) => m.id));
        chosen = chosen.filter((m) => !out.has(String(m.sourceId)));
      }
      // What an earlier run left downloadable is switched back before anything else.
      const recovered = prepared.source.id === 'sketchfab' && prepared.source.client ? await recoverWindow(outDir, prepared.source.client, { log }) : null;
      if (prepared.options.temporarilyDownloadable) guardSignals({ log });
      // Cancelled while connecting: nothing starts.
      checkCancelled(ctx);
      // A copy stopped at a limit would carry on by itself later, and its models processing are still
      // followed: stop it, so two copies never write the same records (this one carries on its work).
      for (const j of jobs.values()) if (j.transfer.status === 'blocked') j.transfer.stop();
      const id = randomUUID();
      const job = { id, from: prepared.source.name, to: prepared.destination.name, transfer: prepared.transfer, startedAt: new Date().toISOString(), recovered };
      jobs.set(id, job);
      prepared.transfer.on('error', (error) => (job.error = error.message));
      await prepared.transfer.start(chosen, prepared.options);
      log(`Copy ${id}: ${chosen.length} models from ${job.from} to ${job.to}.`);
      if ((await waitForCopy(job, wait_seconds, ctx)) === 'cancelled') {
        // The request was cancelled: the same as stop_copy. The models on their way finish or are
        // abandoned before anything is written for them; what arrived stays, nothing is deleted.
        job.transfer.stop();
        job.stoppedBy = 'cancelled';
        log(`Copy ${id}: stopped, its request was cancelled.`);
        throw new Cancelled();
      }
      return { job_id: id, ...status(job), ...(leftOut.length ? { leftOut: leftOut.slice(0, 200) } : {}), next: `${status(job).finished ? 'The copy is over: see counts and failed.' : 'Call copy_status with this job_id (wait_seconds up to 60) until finished is true.'}${leftOut.length ? ` ${leftOut.length} found already on the destination were left out (leftOut); tell the user. copy_again copies them.` : ''}` };
    },

    async copy_status({ job_id, wait_seconds = 0 }, ctx) {
      if (!job_id) return { copies: [...jobs.values()].map((j) => ({ job_id: j.id, from: j.from, to: j.to, startedAt: j.startedAt, status: j.transfer.summary().status })) };
      const job = jobs.get(job_id);
      if (!job) throw new UsageError(`No copy has the id ${job_id}. copy_status without a job_id lists them.`);
      // Cancelling a wait only stops waiting: the copy carries on (stop_copy stops it).
      if ((await waitForCopy(job, wait_seconds, ctx)) === 'cancelled') throw new Cancelled();
      return { job_id, ...status(job) };
    },

    async restore_downloads({ settings = {} } = {}) {
      const win = windowOf();
      const pending = await win.pending();
      if (!pending.length) return { restored: [], failed: [], note: 'Nothing to switch back: no model made downloadable by Model Mover is left.' };
      await ensureAccounts([['sketchfab', settings['source-account']]]);
      const keyed = savedFor({ from: 'sketchfab', to: null }, { ...settings });
      const token = keyed.env.SKETCHFAB_API_TOKEN || keyed.env.SKETCHFAB_TOKEN;
      if (!token) throw new UsageError('Set SKETCHFAB_API_TOKEN (or save the Sketchfab account in the app) to switch these models back.');
      windowOf({ client: sketchfab(token) }); // a new client: who it is is asked again
      const result = await win.restoreAll();
      const failed = result.failed.map((f) => ({ uid: f.uid, name: String(f.name), editUrl: f.editUrl, error: f.error ?? null, ...(f.steps ? { steps: f.steps } : {}) }));
      return {
        restored: result.restored.map((r) => ({ uid: r.uid, name: String(r.name) })),
        failed,
        note: failed.length ? `${failed.length} still downloadable: tell the user, and give each model's steps to switch it back by hand on Sketchfab (${FIX_HELP.doc}), or call this again later.` : 'Every model is back as it was.',
      };
    },

    async list_phone_remotes() {
      if (!remoteDir) throw new UsageError('Phone remote isn\'t available to this server.');
      const store = new RemoteStore(remoteDir);
      const devices = store.devices().map((d) => {
        const { connected, ...rest } = publicDevice(d);
        return rest;
      });
      return { enabled: store.config().enabled, listening: Boolean(store.listener()), devices, note: devices.length ? 'revoke_phone_remote removes one (ask the user first).' : 'No phone is paired. The user pairs one in the app (Accounts → Phone remote) or with `modelmover remote pair`.' };
    },

    async revoke_phone_remote({ device }) {
      if (!remoteDir) throw new UsageError('Phone remote isn\'t available to this server.');
      const store = new RemoteStore(remoteDir);
      const named = store.devices().filter((d) => d.name.toLowerCase() === String(device).toLowerCase());
      if (!store.devices().some((d) => d.id === device) && named.length > 1) throw new UsageError(`${named.length} phones are called "${device}": use one of their ids (${named.map((d) => d.id).join(', ')}).`);
      const removed = revokeDevice(store, device, { by: 'mcp' });
      if (!removed) throw new UsageError(`No paired phone has the id or name "${device}". list_phone_remotes lists them.`);
      return { revoked: { id: removed.id, name: removed.name }, note: 'Removed. A running Model Mover closes its connections within a second; to use it again, the user pairs it again at the computer.' };
    },

    async stop_copy({ job_id }) {
      const job = jobs.get(job_id);
      if (!job) throw new UsageError(`No copy has the id ${job_id}.`);
      if (job.transfer.busy) job.transfer.stop();
      return { job_id, ...status(job), note: 'What already arrived stays. Run start_copy with the same pair to carry on.' };
    },
  };

  function status(job) {
    const s = job.transfer.summary();
    const items = [...job.transfer.items.values()];
    const failed = items.filter((i) => i.stage === 'failed').slice(0, 50).map((i) => ({ name: String(i.name ?? ''), error: i.error?.explained ? `${i.error.explained.title}. ${i.error.explained.action}` : `${i.error?.code ?? 'ERROR'}: ${i.error?.message ?? 'failed'}` }));
    // Over: done, or stopped (stop_copy, a cancel), but not waiting out a limit to carry on by itself.
    const done = s.status === 'done' || (!job.transfer.busy && !s.blocked);
    return {
      from: job.from,
      to: job.to,
      status: s.status,
      finished: done,
      total: s.total,
      counts: s.counts,
      bytes: { total: s.totalBytes, downloaded: s.downloadedBytes, uploaded: s.uploadedBytes },
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      ...(s.blocked ? { blocked: s.blocked.explained ? `${s.blocked.explained.title}. ${s.blocked.explained.action}` : `${s.blocked.code}: ${s.blocked.message}` } : {}),
      ...(failed.length ? { failed } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(job.stoppedBy ? { stoppedBy: job.stoppedBy } : {}),
      ...(s.downloadWindow ? { downloadWindow: s.downloadWindow } : {}),
      ...(job.recovered ? { recovered: { restored: job.recovered.restored, failed: job.recovered.failed } } : {}),
      records: job.transfer.manifestPath ?? join(records, 'transfers.json'),
    };
  }

  async function callTool(id, params) {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
    let input;
    try {
      input = checkInput(tool.inputSchema, params.arguments);
    } catch (error) {
      if (error instanceof InvalidParams) return reply(id, failure({ error: error.message }));
      throw error;
    }
    const controller = new AbortController();
    const ctx = { signal: controller.signal, progress: progressFor(params?._meta?.progressToken), cancelled: false };
    const entry = { ctx, controller };
    inflight.set(id, entry);
    // A cancelled request stops waiting at once; what it started stops by its own path (see start_copy).
    const cancelled = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new Cancelled()), { once: true }));
    cancelled.catch(() => {});
    try {
      const work = keysReady().then(() => tools[tool.name](input, ctx));
      work.catch(() => {}); // after a cancel, its end is nobody's business
      const data = await Promise.race([work, cancelled]);
      if (ctx.cancelled) return;
      await ctx.progress?.close();
      if (ctx.cancelled) return;
      reply(id, result(data));
    } catch (error) {
      // A cancelled request gets no response at all (MCP: cancellation).
      if (ctx.cancelled || error instanceof Cancelled) return;
      await ctx.progress?.close();
      // Errors the model can act on (a missing key, a wrong folder, a refused token) come back as tool
      // results, so it can tell the user or try again; they are not protocol errors.
      log(redact(`${tool.name}: ${error.code ?? error.name}: ${error.message}`));
      reply(id, failure({ error: inMcpWords(String(error.message)), ...(error.code ? { code: error.code } : {}) }));
    } finally {
      inflight.delete(id);
    }
  }

  /** notifications/cancelled: stops that request, if it is still running. Unknown or finished ids are ignored. */
  function cancel(params) {
    const entry = inflight.get(params?.requestId);
    if (!entry || entry.ctx.cancelled) return;
    entry.ctx.cancelled = true;
    entry.ctx.progress?.cancel();
    log(`Request ${params.requestId} cancelled${params.reason ? `: ${redact(String(params.reason))}` : ''}.`);
    entry.controller.abort();
  }

  /** Handles one incoming message (already parsed). */
  async function handle(message) {
    if (Array.isArray(message) || typeof message !== 'object' || message === null || message.jsonrpc !== '2.0') {
      return fail(message?.id ?? null, -32600, 'Invalid Request: one JSON-RPC 2.0 message per line.');
    }
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;
    if (!method) return; // a response to something we never send
    if (!isRequest) {
      if (method === 'notifications/initialized') initialized = true;
      if (method === 'notifications/cancelled') cancel(params);
      return; // others: nothing to answer
    }
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return reply(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'modelmover', title: 'Model Mover', version: VERSION },
          instructions:
            'Model Mover copies a user\'s own 3D models between platforms (Sketchfab, lepoly, Thingiverse, Google Drive, S3 and more). Start with list_platforms to see which have keys set (list_accounts names the saved accounts, when a platform has several). Before copying, run plan_copy and show the user what would happen; call start_copy only once they agree, then follow it with copy_status (or give start_copy wait_seconds and a progressToken to follow it in one call). Copies never delete or change anything on the source.',
        });
      }
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: TOOLS });
      case 'tools/call':
        if (!initialized) log('tools/call before notifications/initialized; answering anyway.');
        return callTool(id, params);
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  }

  return { handle, jobs };
}

/** Runs the server on stdin/stdout until stdin closes. */
export async function runMcpServer({ env = process.env, keychain = null, recordsDir = null } = {}) {
  // stdout is the protocol channel: anything printed by mistake would corrupt it.
  const toStderr = (...parts) => process.stderr.write(`${parts.map(String).join(' ')}\n`);
  console.log = toStderr;
  console.info = toStderr;
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  // Keys saved in the keychain join the environment where it has none; the redactor then hides them
  // too. Read on the first tool call, so the handshake never waits for (or prompts from) the keychain.
  const loadKeys = async () => {
    const saved = await withSavedKeys(env, keychain, ENV_KEY_NAMES);
    if (saved.error) toStderr(`Saved keys weren't read: ${saved.error}`);
    for (const [id, error] of Object.entries(saved.errors)) toStderr(`Saved keys for ${id} weren't read: ${error}`);
    return saved;
  };
  const outDir = env.MODELMOVER_OUT || join(homedir(), 'modelmover-export');
  const server = createMcpServer({ env, loadKeys, keychain, send: write, recordsDir, remoteDir: remoteDirFor(env), legacyDirs: legacyRecordDirs({ outDir }) });
  // Said at start-up: Sketchfab models an earlier copy left downloadable (switched back by
  // restore_downloads, or by the next start_copy from Sketchfab).
  DownloadWindow.for(recordsDir ?? outDir, { outDir, legacyDirs: legacyRecordDirs({ outDir }) })
    .pending()
    .then((left) => left.length && toStderr(`${left.length} Sketchfab model(s) an earlier copy made downloadable are not switched back yet: ${left.map((e) => e.name).join(', ')}. Call restore_downloads, or by hand: ${left.map((e) => `${e.name}: ${switchBackSteps(e)}`).join(' ')}`))
    .catch(() => {});
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set();
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    const work = server.handle(message).catch((error) => {
      toStderr(`Internal error: ${error.stack ?? error.message}`);
      if (message?.id !== undefined && message?.id !== null) write({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error' } });
    });
    pending.add(work);
    work.finally(() => pending.delete(work));
  }
  // stdin closed: the client is shutting the server down. Stop any copy after the models on their way;
  // what arrived stays, and start_copy with the same pair carries on next time.
  for (const job of server.jobs.values()) if (job.transfer.busy) job.transfer.stop();
  await Promise.allSettled(pending);
  // Anything a copy made downloadable is switched back before the server goes.
  await Promise.allSettled(DownloadWindow.all().map((win) => win.restoreAll()));
}
