// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The command line for any pair but Sketchfab → lepoly (that one keeps the migrator in bin/).
// Pure helpers first (tested on their own), then the commands, which print and set the exit code.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { PROVIDERS, createProvider } from './providers/index.js';
import { Transfer } from './transfer.js';
import { formatBytes, endpointKey } from './util.js';
import { DISCLOSURE, DownloadWindow, guardSignals, readCredits, seconds, switchBackSteps, switchPlan } from './download-window.js';
import { MatchVerdicts } from './state.js';
import { pairKey } from './detect.js';

/** A mistake in the command: exit code 2, and the message says what to change. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.code = 'USAGE';
    this.exitCode = 2;
  }
}

export const LEGACY = { from: 'sketchfab', to: 'lepoly' };

/** The pair the options name, checked against what each provider can be. */
export function pickPair(args, { listing = false } = {}) {
  // With neither --from nor --to, the original pair (Sketchfab → lepoly), so older scripts keep
  // working. With only one, the other isn't guessed: copying somewhere unasked is worse than asking.
  // `list` reads the source only, so --from alone is enough there.
  if ((args.from === undefined) !== (args.to === undefined) && !(listing && args.to === undefined)) {
    throw new UsageError(args.from === undefined ? 'Say where the models come from with --from as well (modelmover --help lists the platforms).' : 'Say where the models go with --to as well (modelmover --help lists the platforms).');
  }
  const defaulted = args.from === undefined && args.to === undefined;
  const from = String(args.from ?? LEGACY.from).toLowerCase();
  const to = String(args.to ?? LEGACY.to).toLowerCase();
  for (const [flag, id] of [['--from', from], ['--to', to]]) {
    if (!PROVIDERS[id]) throw new UsageError(`Unknown ${flag} "${id}". Use ${Object.keys(PROVIDERS).join(', ')}.`);
  }
  if (!PROVIDERS[from].capabilities.source) throw new UsageError(`${PROVIDERS[from].name} can’t be where models come from.`);
  if (!PROVIDERS[to].capabilities.destination) throw new UsageError(`${PROVIDERS[to].name} can’t be where models go.`);
  return { from, to, legacy: from === LEGACY.from && to === LEGACY.to, defaulted };
}

const expand = (path) => resolve(path.replace(/^~(?=$|[\\/])/, homedir()));
const list = (value) => String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * The adapter config for one side, from the options and the environment. Credentials only ever
 * come from the environment, so they stay out of shell history. Throws UsageError when one is missing.
 */
export function sideConfig(side, id, args, env = process.env) {
  const flag = (name) => `--${side === 'source' ? 'from' : 'to'}-${name}`;
  if (id === 'sketchfab') {
    const token = env.SKETCHFAB_API_TOKEN || env.SKETCHFAB_TOKEN;
    if (!token) throw new UsageError('Set SKETCHFAB_API_TOKEN (or put it in a .env file).');
    return side === 'destination' ? { token, publish: args.publish === true, private: args.private === true } : { token };
  }
  if (id === 'lepoly') {
    const key = env.LEPOLY_API_KEY;
    if (!key) throw new UsageError('Set LEPOLY_API_KEY (or put it in a .env file).');
    if (side === 'source') return { key, libraryIds: args.library ? list(args.library) : null };
    return { key, includeTags: args['no-tags'] !== true };
  }
  if (id === 'scenario') {
    const apiKey = env.SCENARIO_API_KEY;
    const apiSecret = env.SCENARIO_API_SECRET;
    if (!apiKey || !apiSecret) throw new UsageError('Set SCENARIO_API_KEY and SCENARIO_API_SECRET (or put them in a .env file).');
    const projectId = args['scenario-project'] || env.SCENARIO_PROJECT_ID || null;
    return { apiKey, apiSecret, ...(projectId ? { projectId } : {}) };
  }
  if (id === 'polycam') {
    const token = env.POLYCAM_API_TOKEN;
    if (!token) throw new UsageError('Set POLYCAM_API_TOKEN (or put it in a .env file).');
    return { token };
  }
  if (id === 'echo3d') {
    const apiKey = env.ECHO3D_API_KEY;
    const clientId = env.ECHO3D_CLIENT_ID;
    const clientSecret = env.ECHO3D_CLIENT_SECRET;
    if (!apiKey || !clientId || !clientSecret) throw new UsageError('Set ECHO3D_API_KEY, ECHO3D_CLIENT_ID and ECHO3D_CLIENT_SECRET (or put them in a .env file).');
    return { apiKey, clientId, clientSecret };
  }
  if (id === 'thingiverse') {
    const token = env.THINGIVERSE_TOKEN;
    if (!token) throw new UsageError('Set THINGIVERSE_TOKEN (or put it in a .env file).');
    return side === 'destination' ? { token, publish: args.publish === true, ...(args['thingiverse-category'] ? { category: args['thingiverse-category'] } : {}) } : { token };
  }
  if (id === 'myminifactory') {
    const token = env.MYMINIFACTORY_TOKEN;
    if (!token) throw new UsageError('Set MYMINIFACTORY_TOKEN (or put it in a .env file).');
    return { token };
  }
  if (id === 'unity') {
    const keyId = env.UNITY_KEY_ID;
    const secretKey = env.UNITY_SECRET_KEY;
    const organizationId = env.UNITY_ORGANIZATION_ID;
    if (!keyId || !secretKey || !organizationId) throw new UsageError('Set UNITY_KEY_ID, UNITY_SECRET_KEY and UNITY_ORGANIZATION_ID (or put them in a .env file).');
    const projectId = args['unity-project'] || env.UNITY_PROJECT_ID || null;
    const collections = side === 'source' && args['unity-collection'] ? [].concat(args['unity-collection']).flatMap((v) => String(v).split(',')).map((v) => v.trim()).filter(Boolean) : [];
    return { keyId, secretKey, organizationId, ...(projectId ? { projectId } : {}), ...(collections.length ? { collections } : {}) };
  }
  if (id === 'gdrive') {
    const clientId = env.GDRIVE_CLIENT_ID;
    const clientSecret = env.GDRIVE_CLIENT_SECRET;
    const refreshToken = env.GDRIVE_REFRESH_TOKEN;
    if (!clientId || !clientSecret || !refreshToken) throw new UsageError('Set GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET and GDRIVE_REFRESH_TOKEN (or put them in a .env file).');
    const folder = args['gdrive-folder'] ?? env.GDRIVE_FOLDER ?? '';
    return { clientId, clientSecret, refreshToken, ...(folder ? { folder } : {}) };
  }
  if (id === 'dropbox') {
    const { DROPBOX_REFRESH_TOKEN: refreshToken, DROPBOX_APP_KEY: appKey, DROPBOX_APP_SECRET: appSecret, DROPBOX_ACCESS_TOKEN: accessToken } = env;
    if (!(refreshToken && appKey) && !accessToken) throw new UsageError('Set DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY and DROPBOX_APP_SECRET, or DROPBOX_ACCESS_TOKEN for a short run (or put them in a .env file).');
    const path = args['dropbox-path'] ?? env.DROPBOX_PATH ?? '';
    return { ...(refreshToken && appKey ? { refreshToken, appKey, ...(appSecret ? { appSecret } : {}) } : { accessToken }), ...(path ? { path } : {}) };
  }
  if (id === 'meshy') {
    const apiKey = env.MESHY_API_KEY;
    if (!apiKey) throw new UsageError('Set MESHY_API_KEY (or put it in a .env file).');
    return { apiKey, ...(args['meshy-previews'] === true ? { includePreviews: true } : {}) };
  }
  if (id === 'tripo' || id === 'rodin') {
    const name = id.toUpperCase();
    const apiKey = env[`${name}_API_KEY`];
    if (!apiKey) throw new UsageError(`Set ${name}_API_KEY (or put it in a .env file).`);
    const days = args[`${id}-days`];
    if (days !== undefined && !(Number(days) > 0)) throw new UsageError(`--${id}-days is a number of days, more than 0.`);
    return { apiKey, ...(days !== undefined ? { days: Number(days) } : {}) };
  }
  if (id === 'cesium') {
    const token = env.CESIUM_ION_TOKEN;
    if (!token) throw new UsageError('Set CESIUM_ION_TOKEN (or put it in a .env file).');
    return side === 'destination' ? { token, keepGltf: args['cesium-gltf'] === true } : { token };
  }
  if (id === 'aps') {
    const clientId = env.APS_CLIENT_ID;
    const clientSecret = env.APS_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw new UsageError('Set APS_CLIENT_ID and APS_CLIENT_SECRET (or put them in a .env file).');
    const bucket = args['aps-bucket'] || env.APS_BUCKET;
    if (!bucket) throw new UsageError('Name the bucket with --aps-bucket <key>.');
    if (!/^[-_.a-z0-9]{3,128}$/.test(bucket)) throw new UsageError('A bucket key is 3 to 128 lower-case letters, digits, hyphens, underscores and dots.');
    return {
      clientId,
      clientSecret,
      bucket,
      ...(args['aps-prefix'] ? { prefix: args['aps-prefix'] } : {}),
      ...(side === 'destination' && args['aps-create-bucket'] === true ? { createBucket: true } : {}),
      ...(args['aps-region'] ? { region: args['aps-region'] } : {}),
    };
  }
  if (id === 'huggingface') {
    const token = env.HF_TOKEN || env.HUGGING_FACE_HUB_TOKEN;
    if (!token) throw new UsageError('Set HF_TOKEN (or put it in a .env file).');
    const repo = args['hf-repo'] || env.HF_REPO;
    if (!repo) throw new UsageError('Name the repo with --hf-repo <owner/name>.');
    if (!/^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(repo)) throw new UsageError('--hf-repo is owner/name, such as ann/3d-models.');
    const repoType = args['hf-type'] || 'dataset';
    if (!['dataset', 'model'].includes(repoType)) throw new UsageError('--hf-type is dataset or model.');
    return { token, repo, repoType, ...(args['hf-prefix'] ? { prefix: args['hf-prefix'] } : {}), ...(args['hf-branch'] ? { branch: args['hf-branch'] } : {}) };
  }
  if (id === 'cgtrader') {
    const token = env.CGTRADER_ACCESS_TOKEN;
    if (!token) throw new UsageError('Set CGTRADER_ACCESS_TOKEN (or put it in a .env file).');
    const category = args['cgtrader-category'];
    const subcategory = args['cgtrader-subcategory'];
    if (!category || !subcategory) throw new UsageError('Name where the models go with --cgtrader-category <slug> and --cgtrader-subcategory <slug>, such as furniture and chair.');
    const price = args['cgtrader-price'] === undefined ? 0 : Number(args['cgtrader-price']);
    if (!Number.isFinite(price) || price < 0) throw new UsageError('--cgtrader-price is a number of dollars, 0 or more.');
    return { token, category, subcategory, license: args['cgtrader-license'] || 'royalty_free', price };
  }
  if (id === 'fab') {
    if (!args['from-dir']) throw new UsageError('Name your Fab export folder with --from-dir <path>.');
    return { path: expand(args['from-dir']) };
  }
  if (id === 'local') {
    const dir = side === 'source' ? args['from-dir'] : args['to-dir'];
    if (!dir) throw new UsageError(`Name the folder with ${flag('dir')} <path>.`);
    return { path: expand(dir) };
  }
  if (id === 's3') {
    const accessKeyId = env.S3_ACCESS_KEY_ID;
    const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
    if (!accessKeyId || !secretAccessKey) throw new UsageError('Set S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (or put them in a .env file).');
    if (!args['s3-bucket']) throw new UsageError('Name the bucket with --s3-bucket <name>.');
    const bucket = args['s3-bucket'];
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new UsageError('Bucket names are 3 to 63 lower-case letters, digits, dots and hyphens.');
    if (args['s3-endpoint'] && !/^https?:\/\/[^\s/]+/.test(args['s3-endpoint'])) throw new UsageError('--s3-endpoint is a web address, such as https://<account>.r2.cloudflarestorage.com.');
    return {
      accessKeyId,
      secretAccessKey,
      bucket,
      ...(args['s3-endpoint'] ? { endpoint: args['s3-endpoint'] } : {}),
      ...(args['s3-region'] ? { region: args['s3-region'] } : {}),
      ...(args['s3-prefix'] ? { prefix: args['s3-prefix'] } : {}),
    };
  }
  throw new UsageError(`Unknown provider "${id}".`);
}

// The settings a saved account carries besides its keys (the bucket, the endpoint…), and the option
// each one stands for. An option given on the command line wins over the saved value.
const SAVED_SETTINGS = {
  s3: { bucket: 's3-bucket', endpoint: 's3-endpoint', region: 's3-region', prefix: 's3-prefix' },
  scenario: { projectId: 'scenario-project' },
  unity: { projectId: 'unity-project' },
  aps: { bucket: 'aps-bucket', prefix: 'aps-prefix' },
  huggingface: { repo: 'hf-repo', repoType: 'hf-type', prefix: 'hf-prefix', branch: 'hf-branch' },
  gdrive: { folder: 'gdrive-folder' },
  dropbox: { path: 'dropbox-path' },
  cgtrader: { category: 'cgtrader-category', subcategory: 'cgtrader-subcategory', license: 'cgtrader-license', price: 'cgtrader-price' },
};

/**
 * Picks the saved account each side of `pair` uses, and puts its keys in the environment and its
 * settings in the options (where no option was given). `saved` is what keychain.js withSavedKeys
 * returns; `names` maps each platform's fields to the variables that hold them. The environment wins:
 * a platform it sets takes nothing saved. One saved account is used as it is; with several, the
 * command must name one (--source-account / --destination-account <name|id>). Resolves the
 * environment and the options to use: { env, args }. Throws UsageError when the choice is unclear.
 */
export function useSavedAccounts(pair, args, saved, names, { pinEndpoint = false } = {}) {
  const env = { ...(saved?.env ?? {}) };
  const out = { ...args };
  const sides = pair.from === pair.to ? [[pair.from, ['source-account', 'destination-account']]] : [[pair.from, ['source-account']], [pair.to, ['destination-account']]];
  for (const [id, flags] of sides) {
    if (!id || !PROVIDERS[id]) continue;
    const name = PROVIDERS[id].name;
    const given = [...new Set(flags.map((f) => args[f]).filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()))];
    if (given.length > 1) throw new UsageError(`Both sides are ${name}, and the command line uses one ${name} account for both: give one --source-account or --destination-account.`);
    const wanted = given[0];
    const flag = flags.find((f) => args[f]) ?? flags[0];
    const options = saved?.choices?.[id] ?? [];
    const vars = Object.values(names[id] ?? {}).flat();
    if (!vars.length) {
      // A folder (local, Fab): no keys, so nothing is ever saved for it.
      if (wanted) throw new UsageError(`${name} needs no keys, so it has no saved accounts: leave out --${flag}.`);
      continue;
    }
    if (saved?.sources?.[id] === 'env') {
      if (wanted) throw new UsageError(`The ${name} keys come from the environment (${vars.filter((v) => env[v]).join(', ')}), which wins over saved accounts. Unset them to use the saved account "${wanted}".`);
      continue;
    }
    const listing = options.map((a) => `${a.label ? `"${a.label}" ` : ''}(${a.id})`).join(', ');
    if (!options.length) {
      if (wanted) throw new UsageError(`No ${name} account is saved on this computer, so --${flag} has nothing to choose from. See the saved ones with: modelmover keys list`);
      continue;
    }
    let account = null;
    if (wanted) {
      const lower = wanted.toLowerCase();
      const found = options.filter((a) => a.id === wanted || (a.label ?? '').toLowerCase() === lower);
      if (found.length > 1) throw new UsageError(`${found.length} saved ${name} accounts are named "${wanted}". Give --${flag} the id instead: ${found.map((a) => a.id).join(', ')}.`);
      if (!found.length) throw new UsageError(`No saved ${name} account has the name or id "${wanted}". Saved: ${listing}.`);
      account = found[0];
    } else if (options.length > 1) {
      throw new UsageError(`${options.length} ${name} accounts are saved on this computer: ${listing}. Choose one with --${flag} <name|id>.`);
    } else account = options[0];
    // The MCP server: a tool's caller isn't the person, so it can't send saved keys somewhere else.
    if (pinEndpoint && id === 's3' && args['s3-endpoint'] && endpointKey(args['s3-endpoint']) !== endpointKey(account.credentials?.endpoint)) {
      throw new UsageError('The saved keys of this account are only sent to the endpoint saved with them: leave out --s3-endpoint. To use another endpoint, the person adds it as an account in the app.');
    }
    for (const v of vars) delete env[v];
    for (const [field, list] of Object.entries(names[id] ?? {})) if (account.credentials?.[field]) env[list[0]] = account.credentials[field];
    for (const [field, option] of Object.entries(SAVED_SETTINGS[id] ?? {})) {
      const value = account.credentials?.[field];
      if ((out[option] === undefined || out[option] === null || out[option] === '') && typeof value === 'string' && value) out[option] = value;
    }
  }
  return { env, args: out };
}

/** Both sides at once, with the checks that need both (one S3 side; a destination inside the source). */
export async function pairConfig(pair, args, env = process.env) {
  const source = sideConfig('source', pair.from, args, env);
  const destination = sideConfig('destination', pair.to, args, env);
  if (pair.from === 'scenario' && pair.to === 'scenario') throw new UsageError('The CLI takes one Scenario project (--scenario-project) for one side. Copy project to project through a local folder.');
  if (pair.from === 'cesium' && pair.to === 'cesium') throw new UsageError('The CLI takes one Cesium ion token (CESIUM_ION_TOKEN) for both sides, which would only duplicate the account’s assets.');
  if (pair.from === 'echo3d' && pair.to === 'echo3d') throw new UsageError('The CLI takes one echo3D collection (ECHO3D_API_KEY) for both sides. Copy collection to collection through a local folder.');
  for (const id of ['unity', 'thingiverse', 'myminifactory']) if (pair.from === id && pair.to === id) throw new UsageError(`The CLI takes one ${PROVIDERS[id].name} account for both sides, which would only duplicate it. Copy through a local folder instead.`);
  for (const id of ['gdrive', 'dropbox']) if (pair.from === id && pair.to === id) throw new UsageError(`The CLI takes one ${id === 'gdrive' ? 'Drive folder (--gdrive-folder)' : 'Dropbox folder (--dropbox-path)'} for one side. Copy folder to folder through a local folder.`);
  if (pair.from === 'aps' && pair.to === 'aps') throw new UsageError('The CLI takes one APS bucket (--aps-bucket) for one side. Copy bucket to bucket through a local folder.');
  if (pair.from === 'huggingface' && pair.to === 'huggingface') throw new UsageError('The CLI takes one repo (--hf-repo) for one side. Copy repo to repo through a local folder.');
  if (pair.from === 's3' && pair.to === 's3') throw new UsageError('The CLI takes one bucket (--s3-…) for one side. Copy bucket to bucket in the app, or through a local folder.');
  if (pair.from === 'local' || pair.from === 'fab') {
    const info = await stat(source.path).catch(() => null);
    if (!info) throw new UsageError(`There’s no folder or .zip at ${source.path}.`);
    if (info.isFile() && extname(source.path).toLowerCase() !== '.zip') throw new UsageError(`${source.path} is a file. Give the folder it is in, or a .zip.`);
  }
  if (pair.to === 'local') {
    if (extname(destination.path).toLowerCase() === '.zip') throw new UsageError('A .zip can only be read. Give --to-dir a folder; it is made if it doesn’t exist.');
    if ((await stat(destination.path).catch(() => null))?.isFile()) throw new UsageError(`${destination.path} is a file. Give --to-dir a folder.`);
    if ((pair.from === 'local' || pair.from === 'fab') && (destination.path === source.path || destination.path.startsWith(source.path + sep))) {
      throw new UsageError('Copy into a folder outside the source folder, or the copies would be read as new models.');
    }
  }
  return { source, destination };
}

/** The models --models names (ids or exact names), or all of them. Throws when a name matches nothing. */
export function chooseModels(models, wanted, idOf = (m) => m.sourceId) {
  if (!wanted) return models;
  const names = list(wanted);
  const chosen = [];
  const missing = [];
  for (const name of names) {
    const found = models.filter((m) => idOf(m) === name || m.name === name);
    if (found.length) chosen.push(...found);
    else missing.push(name);
  }
  if (missing.length) throw new UsageError(`No model has the id or name ${missing.map((m) => `"${m}"`).join(', ')}. See them with: modelmover list`);
  return [...new Map(chosen.map((m) => [idOf(m), m])).values()];
}

/** --format checked against what the source offers (its first is the default). */
export function chooseFormat(provider, format) {
  const formats = provider.capabilities.formats?.out ?? [];
  if (!format) return formats[0];
  if (!formats.includes(format)) throw new UsageError(`${provider.name} offers ${formats.join(', ') || 'one file'} for --format, not "${format}".`);
  return format;
}

export function concurrencyOf(value, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new UsageError('--concurrency is a whole number from 1 to 4.');
  return Math.min(n, 4);
}

// ---- the download window (Beta: --temporarily-downloadable) -------------------------------------

/** What the flag does, said before anything is copied (Beta): the same words as the app and MCP. */
export const WINDOW_WARNING = DISCLOSURE;

/**
 * Before the y/N: what it changes on Sketchfab, then the credits it may use against those left and
 * the models that would be lent a license. models: [{ name, license }] in copy order.
 * Resolves with { lines, plan }.
 */
export async function windowDisclosure(models, client) {
  const plan = switchPlan(models, await readCredits(client));
  return { plan, lines: ['Beta: ' + DISCLOSURE[0], ...DISCLOSURE.slice(1).map((l) => `  ${l}`), '', ...plan.lines] };
}

/**
 * The download window's journal: `where` is its folder (a string), or { recordsDir, outDir,
 * legacyDirs }: the per-user records folder, the export folder in use (where the readable record is
 * written too) and the folders an older version may have left a journal in (adopted).
 */
export function windowAt(where, client) {
  if (typeof where === 'string') return DownloadWindow.for(where, { client });
  const { recordsDir = null, outDir = null, legacyDirs = [] } = where ?? {};
  return DownloadWindow.for(recordsDir ?? outDir, { client, outDir, legacyDirs });
}

/**
 * Before a run from Sketchfab: switches back what an earlier run left downloadable (a crash, Ctrl+C,
 * a failed switch back), and says so on stderr. Resolves with the result, or null when nothing was left.
 */
export async function recoverWindow(where, client, { log = (text) => process.stderr.write(`${text}\n`) } = {}) {
  const win = windowAt(where, client);
  const pending = await win.pending();
  if (!pending.length) return null;
  log(`An earlier run left ${pending.length === 1 ? '1 Sketchfab model' : `${pending.length} Sketchfab models`} downloadable. Switching ${pending.length === 1 ? 'it' : 'them'} back…`);
  const result = await win.restoreAll();
  const back = result.restored.length;
  if (back) log(`Switched back ${back === 1 ? '1 model' : `${back} models`}: ${result.restored.map((r) => r.name).join(', ')}.`);
  for (const f of result.failed) log(`! ${f.name} is still downloadable on Sketchfab (${f.error}). ${f.steps}`);
  return result;
}

/** One line for the end of a run: how many were switched and switched back, and any left. */
export function windowSummary(stats) {
  if (!stats || (!stats.switched && !stats.leftDownloadable)) return [];
  const lines = [`${stats.restored} switched back, ${stats.leftDownloadable} left downloadable.${stats.longestMs !== null ? ` Each was downloadable for ${seconds(stats.averageMs)} on average (longest ${seconds(stats.longestMs)}).` : ''}`];
  for (const u of stats.unrestored ?? []) lines.push(`! ${u.name} is still downloadable on Sketchfab (${u.error}). ${u.steps ?? switchBackSteps({ uid: u.uid, url: u.editUrl })}`);
  if (stats.switched && stats.record) lines.push(`Record of every change made to Sketchfab: ${stats.record}`);
  return lines;
}

/** A progress line for a model's download window, or null for the quiet stages. */
export function windowLine(item) {
  if (item.window === 'opening') return `  ↺ ${item.name}: opening download…`;
  if (item.window === 'closing') return `  ↺ ${item.name}: switching back…`;
  if (item.window === 'closed') return `  ↺ ${item.name}: switched back after ${seconds(item.exposedMs)}`;
  if (item.window === 'left-open') return `  ! ${item.name}: still downloadable on Sketchfab. ${item.leftDownloadable?.steps ?? `Switch it back at ${item.leftDownloadable?.editUrl}`}`;
  return null;
}

/** `modelmover restore-downloads`: switches back every model the journal in --out says is left. */
export async function runRestoreDownloads(where, client) {
  const win = windowAt(where, client);
  const pending = await win.pending();
  if (!pending.length) {
    console.log(`Nothing to switch back: no model made downloadable by Model Mover is left (${win.path}).`);
    return 0;
  }
  const result = await recoverWindow(where, client, { log: (text) => console.log(text) });
  return result.failed.length ? 1 : 0;
}

// ---- commands --------------------------------------------------------------------------------

const tty = () => process.stdout.isTTY;
const dim = (text) => (tty() ? `\x1b[2m${text}\x1b[0m` : text);
const bold = (text) => (tty() ? `\x1b[1m${text}\x1b[0m` : text);

async function connected(side, id, config) {
  const provider = createProvider(id, config);
  try {
    await provider.connect();
  } catch (error) {
    error.message = `${provider.name} (${side}): ${error.message}`;
    throw error;
  }
  return provider;
}

const where = (provider) => `${provider.name}${provider.scope ? ` (${provider.scope})` : ''}`;

/** Connects one platform as a source (keys from `env`, the rest from `args`). */
export async function connectSource(id, args, env = process.env) {
  const config = sideConfig('source', id, args, env);
  if ((id === 'local' || id === 'fab') && !(await stat(config.path).catch(() => null))) throw new UsageError(`There’s no folder or .zip at ${config.path}.`);
  return connected('source', id, config);
}

/** `list` for any source but Sketchfab. `env` holds the keys (the environment, plus saved ones). */
export async function runList(pair, args, env = process.env) {
  const source = await connectSource(pair.from, args, env);
  const models = await source.listModels();
  let total = 0;
  for (const model of models) {
    total += model.sizeBytes ?? 0;
    const size = model.sizeBytes ? formatBytes(model.sizeBytes) : '?';
    console.log(`${model.sourceId}  ${size.padStart(8)}  ${model.name}`);
  }
  console.log(dim(`\n${models.length} models on ${where(source)}${total ? `, ${formatBytes(total)}` : ''}`));
}

async function lepolyLibrary(provider, wanted, dryRun, log = (text) => console.log(dim(text))) {
  const libraries = await provider.client.libraries();
  if (!wanted) {
    if (libraries.length === 1) return libraries[0];
    throw new UsageError(`Choose a library with --library. Yours: ${libraries.map((l) => `${l.slug} (${l.name})`).join(', ') || 'none yet'}`);
  }
  const lower = wanted.toLowerCase();
  const found = libraries.find((l) => l.id === wanted || l.slug === lower || l.name.toLowerCase() === lower);
  if (found) return found;
  if (dryRun) return { id: null, name: wanted, slug: lower };
  log(`Creating the library "${wanted}"…`);
  return provider.client.createLibrary(wanted, 'Models copied with modelmover.');
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

const ACTION = { transfer: 'would copy', skip: 'already there', probable: 'probably there', fail: 'can’t go' };
const actionOf = (m) => (m.action === 'skip' && m.copied?.how === 'probable' ? 'probable' : m.action);

function printDryRun(report) {
  const width = Math.max(...report.models.map((m) => ACTION[actionOf(m)].length));
  for (const m of report.models) {
    const size = m.sizeBytes ? formatBytes(m.sizeBytes) : '';
    console.log(`  ${ACTION[actionOf(m)].padEnd(width)}  ${m.name}${size ? dim(`  ${size}`) : ''}${m.reason ? `  ${m.reason}` : ''}`);
    for (const w of m.warnings ?? []) console.log(dim(`  ${' '.repeat(width)}  · ${w.text}`));
  }
  const fields = Object.entries(report.fields ?? {});
  if (fields.length) {
    console.log(`\n${bold('What each field becomes')}`);
    const pad = Math.max(...fields.map(([f]) => f.length));
    const HOW = { kept: 'kept', changed: 'adjusted', moved: 'moved', sidecar: 'in model.json', dropped: 'stays behind' };
    for (const [field, f] of fields) {
      const how = Object.keys(HOW).filter((k) => f[k] > 0).map((k) => `${HOW[k]} ${f[k]}`);
      console.log(`  ${field.padEnd(pad)}  ${(f.to ?? []).join(', ') || '—'}${how.length ? dim(`  ${how.join(', ')}`) : dim('  none of these models has one')}`);
    }
  }
  if (report.dropped?.length) console.log(dim(`\nStays behind (no place for it): ${report.dropped.join(', ')}`));
  const t = report.totals;
  console.log(`\n${t.transfer} would be copied${t.bytes ? ` (${formatBytes(t.bytes)})` : ''}, ${t.skip} already there, ${t.fail} can’t go. Nothing was downloaded or uploaded.`);
  const found = foundOnDestination(report);
  if (found.length) console.log(dim(`${found.length} of those already there were found by looking in the destination, not in this computer’s records. --copy-again copies them anyway.`));
  if (t.temporary) console.log(`${t.temporary} of them would be made downloadable on Sketchfab for a moment each, then switched back. A practice run changes nothing.`);
}

/** Rows of a practice run skipped because a copy was found on the destination (not in the records). */
export const foundOnDestination = (report) => report.models.filter((m) => m.action === 'skip' && ['exact', 'probable'].includes(m.copied?.how));

/**
 * Looks at the destination for copies of `models` (exact, or probable: ../detect.js), with what the
 * user said about earlier matches (matches.json in the records folder). Prints one line on the way.
 */
export async function checkDestination(prepared, { log = (text) => console.log(dim(text)), signal } = {}) {
  const { transfer, destination, models } = prepared;
  log(`Checking what’s already in ${destination.name}…`);
  const rejected = await new MatchVerdicts(transfer.recordsDir).rejected(pairKey(prepared.source, destination));
  const found = await transfer.checkDestination(models, { rejected, signal });
  if (found.error) log(`Couldn’t look in ${destination.name} (${found.error}); only the records on this computer say what is already there.`);
  else if (found.unavailable) log(`${destination.name} can’t be listed, so only the records on this computer say what is already there.`);
  return found;
}

/**
 * Connects both sides of a pair and readies a Transfer, without moving anything. Shared by `migrate`
 * and the MCP server. `env` holds the keys; `log` gets the few progress lines (never stdout for MCP).
 * `recordsDir`: where the copy records live (the per-user folder, ./state.js; default args.out);
 * `legacyDirs`: folders older versions kept them in.
 */
export async function prepareTransfer(pair, args, { env = process.env, log, recordsDir = null, legacyDirs = [] } = {}) {
  const configs = await pairConfig(pair, args, env);
  const dryRun = args['dry-run'] === true;
  const concurrency = concurrencyOf(args.concurrency, 2);

  const source = await connected('source', pair.from, configs.source);
  const format = chooseFormat(source, args.format);
  let library = null;
  if (pair.to === 'lepoly') {
    // The library is resolved before the plan is read, which needs it.
    const probe = await connected('destination', 'lepoly', { ...configs.destination, checkPlan: false });
    if (probe.account?.canUpload === false) throw new UsageError('This lepoly key can only read. Create a key with the edit or manage preset to copy into lepoly.');
    library = await lepolyLibrary(probe, args.library, dryRun, log);
    if (library.id) configs.destination.libraryId = library.id;
  }
  const destination = await connected('destination', pair.to, configs.destination);
  if (pair.to === 'sketchfab' && source.id === 'sketchfab') throw new UsageError('Sketchfab to Sketchfab is not a copy this tool makes.');

  let models = await source.listModels();
  models = chooseModels(models, args.models);
  const transfer = new Transfer({ source, destination, stateDir: args.out, recordsDir: recordsDir ?? args.out, legacyDirs, concurrency });
  if (args['temporarily-downloadable'] === true && pair.from !== 'sketchfab') throw new UsageError('--temporarily-downloadable is for copies from Sketchfab.');
  const options = {
    format,
    mapCollections: args['no-collections'] !== true,
    includeTags: args['no-tags'] !== true,
    ...(pair.to === 'sketchfab' ? { publish: args.publish === true, private: args.private === true } : {}),
    ...(args['temporarily-downloadable'] === true ? { temporarilyDownloadable: true } : {}),
  };
  return { source, destination, library, models, transfer, options, dryRun };
}

/** `migrate` for any pair but Sketchfab → lepoly. Resolves with the exit code. */
export async function runTransfer(pair, args, env = process.env, { recordsDir = null, legacyDirs = [] } = {}) {
  const prepared = await prepareTransfer(pair, args, { env, recordsDir, legacyDirs });
  const { source, destination, library, models, transfer, options, dryRun } = prepared;

  if (source.id === 'sketchfab') await recoverWindow({ recordsDir: recordsDir ?? args.out, outDir: args.out, legacyDirs }, source.client);
  if (options.temporarilyDownloadable && !dryRun) guardSignals();
  console.log(`\n${bold(where(source))} → ${bold(library ? `${library.name} in ${destination.name}` : where(destination))}`);
  if (destination.plan?.name) console.log(dim(`${destination.name} ${destination.plan.name} plan.`));
  if (args['no-check'] !== true) await checkDestination(prepared);
  const report = await transfer.dryRun(models, { ...options, copyAgain: args['copy-again'] === true });
  const todo = report.models.filter((m) => m.action === 'transfer');
  // Found by looking at the destination (not in the records): said here, and not sent again unless asked.
  const found = foundOnDestination(report);
  const leaveOut = new Set(found.map((m) => String(m.sourceId)));
  const byId = new Map(models.map((m) => [String(m.sourceId), m]));
  const toSwitch = options.temporarilyDownloadable ? report.models.filter((r) => r.temporary).map((r) => ({ name: r.name, license: byId.get(String(r.sourceId))?.license ?? null })) : [];
  if (dryRun) {
    console.log('');
    printDryRun(report);
    if (toSwitch.length) {
      console.log('');
      for (const line of (await windowDisclosure(toSwitch, source.client)).lines) console.log(line);
    }
    return 0;
  }
  console.log(`${models.length} models, ${todo.length} to copy${report.totals.bytes ? ` (${formatBytes(report.totals.bytes)})` : ''}, ${report.totals.skip} already there, ${report.totals.fail} can’t go.`);
  if (found.length) {
    console.log(`Found in ${destination.name}, so left out (--copy-again copies them anyway):`);
    for (const m of found) console.log(`  ${m.copied.how === 'exact' ? 'already there ' : 'probably there'}  ${m.name}  ${dim(m.reason ?? '')}`);
  }
  let plan = null;
  if (options.temporarilyDownloadable) {
    console.log(dim(`Nothing on ${source.name} is deleted or unpublished. ${report.totals.temporary ? `Up to ${report.totals.temporary} models will be made downloadable for a moment each.` : 'No selected model needs to be made downloadable.'}`));
    if (report.totals.temporary) {
      const disclosure = await windowDisclosure(toSwitch, source.client);
      plan = disclosure.plan;
      console.log('');
      for (const line of disclosure.lines) console.log(line);
      console.log('');
    }
  } else {
    console.log(dim(`A copy, not a move: nothing on ${source.name} is deleted, changed or unpublished${report.totals.fail ? ' (add --temporarily-downloadable to copy models Sketchfab won’t let you download)' : ''}.`));
  }
  if (!todo.length) return report.totals.fail ? 1 : 0;
  const switching = plan?.switching ? `, making up to ${plan.switching} downloadable for a moment each` : '';
  if (!args.yes && process.stdin.isTTY && !(await confirm(`Copy ${todo.length} models${switching}? [y/N] `))) {
    console.log('Nothing copied.');
    return 1;
  }
  console.log('');

  const width = String(models.length).length;
  let finished = 0;
  const seen = new Map();
  const windowSeen = new Map();
  transfer.on('items', (items) => {
    for (const item of items) {
      if (item.window && windowSeen.get(item.key) !== item.window) {
        windowSeen.set(item.key, item.window);
        const line = windowLine(item);
        if (line) console.log(dim(line));
      }
      if (seen.get(item.key) === item.stage) continue;
      seen.set(item.key, item.stage);
      if (!['done', 'skipped', 'failed'].includes(item.stage)) continue;
      finished++;
      const mark = item.stage === 'failed' ? '✗' : item.stage === 'skipped' ? '–' : '✓';
      const tail =
        item.stage === 'failed'
          ? `  ${item.error?.explained ? `${item.error.explained.title}. ${item.error.explained.action}` : `${item.error?.code}: ${item.error?.message}`}`
          : item.stage === 'skipped'
            ? dim(`  already in ${destination.name}`)
            : dim(`  ${item.sizeBytes ? formatBytes(item.sizeBytes) : ''}`);
      console.log(`${String(finished).padStart(width)}/${models.length}  ${mark} ${item.name}${tail}`);
    }
  });

  const keepAlive = setInterval(() => {}, 60_000); // the auto-resume timer doesn't hold the process open by itself
  let run;
  try {
    await transfer.start(models.filter((m) => !leaveOut.has(String(m.sourceId))), options);
    for (;;) {
      run = await transfer.settled();
      if (run.status === 'blocked' && args.wait && run.blocked?.autoResumeAt) {
        console.log(dim(`${run.blocked.explained?.title ?? run.blocked.code}. Trying again at ${new Date(run.blocked.autoResumeAt).toLocaleTimeString()}…`));
        await new Promise((r) => transfer.once('run', r));
        continue;
      }
      break;
    }
  } finally {
    transfer.clearAutoResume();
    clearInterval(keepAlive);
    transfer.flush();
  }

  const c = run.counts;
  console.log(`\n${bold(`${c.done} copied`)}, ${c.skipped} already there, ${c.failed} failed.`);
  if (run.blocked) {
    const e = run.blocked.explained;
    console.log(e ? `\n${bold(e.title)}. ${e.detail}\n${e.action}` : `Stopped: ${run.blocked.code}: ${run.blocked.message}\nRun the same command again to continue.`);
    if (e?.waits && !args.wait) console.log(dim('Add --wait to keep going by itself, or run the same command again later.'));
  }
  if (run.collections?.made?.length) console.log(dim(`Collections: ${run.collections.made.map((m) => (Number.isFinite(m.models) ? `${m.name} (${m.models})` : m.name)).join(', ')}`));
  for (const line of windowSummary(run.downloadWindow)) console.log(line);
  console.log(dim(`Records: ${transfer.manifestPath}`));
  return c.failed || run.blocked || run.downloadWindow?.leftDownloadable ? 1 : 0;
}
