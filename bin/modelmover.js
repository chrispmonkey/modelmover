#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price

// Node 22 is the oldest maintained release. Older ones can also forward a key when a download is
// redirected to another host, so stop early with a clear message instead.
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`Model Mover needs Node.js 22 or newer; this is ${process.version}. Get it at https://nodejs.org.`);
  process.exit(1);
}
// Static imports would load (and could fail on) every module before the check above runs, so the
// rest is loaded only once the version is known to be good.
const { spawn } = await import('node:child_process');
const { existsSync } = await import('node:fs');
const { parseArgs } = await import('node:util');
const { createApp, ENV_KEY_NAMES } = await import('../src/server.js');
const { createKeychain, keychainDisabled, savedNames, withSavedKeys } = await import('../src/keychain.js');
const { PROVIDERS, LepolyProvider } = await import('../src/providers/index.js');
const { Sketchfab } = await import('../src/sketchfab.js');
const { Lepoly } = await import('../src/lepoly.js');
const { Migrator, FORMATS, canonicalFromMove } = await import('../src/migrator.js');
const { MatchVerdicts, appStateDir, legacyRecordDirs, recordsDir: recordsDirFor, remoteDir: remoteDirFor } = await import('../src/state.js');
const { findRunning, removeRuntimeSync, runtimePath, writeRuntime } = await import('../src/runtime.js');
const { findCopies, lookAtDestination, matchLine, pairKey } = await import('../src/detect.js');
const { defaultOutDir, formatBytes } = await import('../src/util.js');
const { preflight } = await import('../src/plans.js');
const { optimizerAvailable } = await import('../src/optimize.js');
const { findThree } = await import('../src/viewer.js');
const { LEGACY, UsageError, pickPair, runList: runPairList, runTransfer, chooseModels, concurrencyOf, useSavedAccounts, recoverWindow, windowSummary, windowLine, runRestoreDownloads, windowDisclosure } = await import('../src/cli.js');
const { guardSignals } = await import('../src/download-window.js');
const { redactor } = await import('../src/mcp.js');

const HELP = `
modelmover: copy your own 3D models between platforms, folders and storage
(Sketchfab, lepoly, Scenario, echo3D, Thingiverse, MyMiniFactory, Unity, Cesium ion, Autodesk APS,
Hugging Face, Google Drive, Dropbox, S3; from Polycam, Fab, Meshy, Tripo, Rodin; to CGTrader as drafts)
(The old command name, sketchfab-to-lepoly, still works.)

Usage
  modelmover                          Open the app in your browser (recommended)
  modelmover list                     List the source's models, their ids and sizes
  modelmover migrate                  Copy models from the source to the destination
  modelmover mcp                      Run as an MCP server on stdin/stdout, for AI assistants
                                      (copies in --out or MODELMOVER_OUT, default ~/modelmover-export)
  modelmover keys [list]              The accounts whose keys are saved in this computer's keychain
  modelmover keys rename <account> <name>
                                      Give a saved account (its id or name) another name
  modelmover keys forget <account|platform>
                                      Remove saved keys (keys forget-all: every one)
  modelmover restore-downloads        Switch back Sketchfab models a run made downloadable and couldn't
                                      switch back (it also happens by itself before the next run)
  modelmover upgrade                  Sketchfab → lepoly: send the full-quality files of optimized models
  modelmover remove --models <id,…> --yes
                                      Sketchfab → lepoly: delete those moved models from lepoly
  modelmover remote [status|on|off|pair|devices|revoke <id|name>]
                                      Phone remote: watch and control copies from a phone on the same
                                      Wi-Fi. pair shows a QR code to scan; revoke removes a phone

Choosing the pair (give both; with neither, the original pair --from sketchfab --to lepoly)
  --from <provider>, --to <provider>  sketchfab, lepoly, scenario, polycam (source only), echo3d, fab (source only),
                                      cgtrader (destination only), aps, huggingface, cesium,
                                      meshy, tripo, rodin (sources only), gdrive, dropbox, unity, thingiverse, myminifactory,
                                      local or s3
  --from-dir <path>, --to-dir <path>  The folder for a local side (a .zip can be read)
  --s3-bucket <name>                  The bucket for an s3 side
  --s3-endpoint <url>                 The endpoint (leave out for AWS)
  --s3-region <region>                The region (auto for R2)
  --s3-prefix <prefix>                The folder inside the bucket
  --scenario-project <proj_…>         The Scenario project, when the key reaches several
  --thingiverse-category <name>       Thingiverse destination: category for new things (default Other)
  --unity-project <id>                The Unity project, when the service account reaches several
  --unity-collection <path[,path]>    Unity source: only these collections
  --gdrive-folder <path|id|link>      The Google Drive folder (default: the top of My Drive)
  --dropbox-path </path>              The Dropbox folder (default: the top)
  --meshy-previews                    Meshy source: also copy Text to 3D previews that were refined
  --tripo-days <n>, --rodin-days <n>  How far back to look (default 9 and 8; files are kept 7 days)
  --cesium-gltf                       Cesium ion destination: keep models as glTF, not 3D Tiles
  --aps-bucket <key>, --aps-prefix <prefix>
                                      The APS OSS bucket (--aps-create-bucket, --aps-region to make it)
  --hf-repo <owner/name>              The Hugging Face repo (--hf-type dataset|model, --hf-prefix, --hf-branch)
  --cgtrader-category <slug>, --cgtrader-subcategory <slug>
                                      CGTrader destination: where the drafts go
  --cgtrader-license <license>        royalty_free (default), editorial or custom
  --cgtrader-price <usd>              0 (free) by default
  --library <id|slug|name>            lepoly destination: the library (created if none has that name)
                                      lepoly source: only these libraries (comma-separated)
  --publish, --private                Sketchfab destination: publish once processed; make it private.
                                      Thingiverse destination: --publish publishes new things

Keys (from the environment or a .env file in this folder, never from options; or saved in the
keychain from the app's "Remember on this computer". The environment wins over a saved key.)
  --source-account <name|id>          The saved account to copy from, when several are saved for that
  --destination-account <name|id>     platform (and the one to copy to); see \`modelmover keys list\`.
                                      With one saved account, it is used. Its settings (an S3 bucket,
                                      endpoint, region and prefix…) are used too; an option given wins.
  --no-keychain                       Don't read or save keys in the keychain (or MODELMOVER_NO_KEYCHAIN=1)
  SKETCHFAB_API_TOKEN                 https://sketchfab.com/settings/password (API token)
  LEPOLY_API_KEY                      In lepoly: space settings → API keys (edit or manage to upload)
  S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
  SCENARIO_API_KEY, SCENARIO_API_SECRET  In Scenario: the project's API settings
  POLYCAM_API_TOKEN                   In the Polycam dashboard: API Keys (Enterprise plan)
  ECHO3D_API_KEY, ECHO3D_CLIENT_ID, ECHO3D_CLIENT_SECRET
                                      In the echo3D console: the collection's API details
  CGTRADER_ACCESS_TOKEN               From a CGTrader OAuth application
  APS_CLIENT_ID, APS_CLIENT_SECRET    From your app in the APS developer portal
  HF_TOKEN                            Hugging Face: Settings → Access Tokens
  THINGIVERSE_TOKEN, MYMINIFACTORY_TOKEN
                                      User access tokens, copied from the address bar after approving your app
  UNITY_KEY_ID, UNITY_SECRET_KEY, UNITY_ORGANIZATION_ID
                                      A Unity Cloud service account's key, and your organization id
  GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GDRIVE_REFRESH_TOKEN
                                      An OAuth client and a refresh token from the OAuth Playground
  DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, DROPBOX_APP_SECRET
                                      Or DROPBOX_ACCESS_TOKEN for a short run
  MESHY_API_KEY, TRIPO_API_KEY, RODIN_API_KEY
                                      From each generator's API keys page
  CESIUM_ION_TOKEN                    Cesium ion → Access Tokens (assets:list, :read, :write)

Moving
  --dry-run                 Print the practice run: what would move, be skipped or fail, and what each
                            field becomes. Nothing is downloaded or uploaded.
  --models <id|name,…>      Only these models (ids from \`list\`, or exact names)
  --temporarily-downloadable
                            Beta, Sketchfab source only. Models Sketchfab won't let you download are made
                            downloadable just for this copy, one at a time, and switched back right after
                            their own download. While switched (seconds), anyone who can see the model can
                            download it. Each switch back uses a Sketchfab view-only credit on plans that
                            count them. Off by default; the practice run (--dry-run) changes nothing.
  --format <format>         Sketchfab: glb (default), source, gltf, usdz. lepoly: original (default), glb
  --yes                     Don't ask before copying (any pair but Sketchfab → lepoly asks in a terminal),
                            and confirm \`remove\`
  --wait                    At a daily limit, wait and carry on (default: stop)
  --concurrency <n>         Models in flight (default 3 for Sketchfab → lepoly, 2 otherwise; at most 4)
  --out <dir>               Where local copies go (default ./modelmover-export)
  --copy-again              Copy models found already on the destination too (each becomes a new copy)
  --no-check                Don't look at the destination for models already copied; only the records
                            on this computer say what is there
  MODELMOVER_STATE_DIR      Where Model Mover keeps its records of what was copied (default: the app-data
                            folder, ~/Library/Application Support/Model Mover on a Mac, %APPDATA%\\Model Mover
                            on Windows, ~/.local/state/modelmover on Linux)
  --no-tags                 Don't add tags to descriptions
  --no-collections          Don't recreate collections
  --no-keep                 Sketchfab → lepoly: don't keep a copy of each file on this computer
  --optimize                Sketchfab → lepoly: send a lighter GLB now (textures ≤ 2048 px, simplified
                            meshes), keep the full-quality file here, send it later with \`upgrade\`
  --port <n>                Port for the app (default 4949)
  MODELMOVER_TOKEN          A fixed session secret for the app's link, for automation (default: a new
                            random one each start). Make it long and random; anyone with it can use the app.
  --no-open                 Don't open the browser
  --new                     Start another copy of the app even when one is already running (by default,
                            \`modelmover\` opens the one that runs)
  --remote                  Turn Phone remote on (it stays on until turned off; see modelmover remote)
  --remote-port <n>         The port Phone remote listens on (default 47470)

Exit code: 0 when every model arrived, 1 when some failed or the move stopped, 2 for a mistake in the command.
`;

if (existsSync('.env') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {}
}

let parsed;
try {
  parsed = parseArgs({
  allowPositionals: true,
  options: {
    library: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    'from-dir': { type: 'string' },
    'to-dir': { type: 'string' },
    's3-bucket': { type: 'string' },
    's3-endpoint': { type: 'string' },
    's3-region': { type: 'string' },
    's3-prefix': { type: 'string' },
    'scenario-project': { type: 'string' },
    'cesium-gltf': { type: 'boolean', default: false },
    'thingiverse-category': { type: 'string' },
    'unity-project': { type: 'string' },
    'unity-collection': { type: 'string', multiple: true },
    'gdrive-folder': { type: 'string' },
    'dropbox-path': { type: 'string' },
    'meshy-previews': { type: 'boolean', default: false },
    'tripo-days': { type: 'string' },
    'rodin-days': { type: 'string' },
    'aps-bucket': { type: 'string' },
    'aps-prefix': { type: 'string' },
    'aps-region': { type: 'string' },
    'aps-create-bucket': { type: 'boolean', default: false },
    'hf-repo': { type: 'string' },
    'hf-type': { type: 'string' },
    'hf-prefix': { type: 'string' },
    'hf-branch': { type: 'string' },
    'cgtrader-category': { type: 'string' },
    'cgtrader-subcategory': { type: 'string' },
    'cgtrader-license': { type: 'string' },
    'cgtrader-price': { type: 'string' },
    publish: { type: 'boolean', default: false },
    private: { type: 'boolean', default: false },
    format: { type: 'string' },
    models: { type: 'string' },
    out: { type: 'string' },
    'no-keep': { type: 'boolean', default: false },
    'no-tags': { type: 'boolean', default: false },
    'no-collections': { type: 'boolean', default: false },
    optimize: { type: 'boolean', default: false },
    wait: { type: 'boolean', default: false },
    yes: { type: 'boolean', default: false },
    concurrency: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'copy-again': { type: 'boolean', default: false },
    'no-check': { type: 'boolean', default: false },
    'temporarily-downloadable': { type: 'boolean', default: false },
    port: { type: 'string', default: '4949' },
    'no-open': { type: 'boolean', default: false },
    new: { type: 'boolean', default: false },
    remote: { type: 'boolean', default: false },
    'remote-port': { type: 'string' },
    'no-keychain': { type: 'boolean', default: false },
    'source-account': { type: 'string' },
    'destination-account': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
} catch (error) {
  console.error(`${error.message}\nRun with --help for the options.`);
  process.exit(2);
}
const { values: args, positionals } = parsed;
const outGiven = args.out !== undefined;
args.out ??= defaultOutDir();
// What was copied is remembered in one folder per user, whatever folder this was started from; older
// versions kept it in the copies folder, so those records are brought in from where they may be.
const RECORDS = recordsDirFor(process.env);
const LEGACY_DIRS = legacyRecordDirs({ outDir: args.out });

const command = positionals[0] ?? 'app';
// The OS keychain, for keys saved from the app. Off with --no-keychain or MODELMOVER_NO_KEYCHAIN=1.
const keychain = args['no-keychain'] || keychainDisabled(process.env) ? null : createKeychain();

/**
 * The environment, with the keys of the saved account each side uses added where it has none (it
 * always wins); the options get that account's settings where none was given (--s3-bucket…).
 */
async function keyEnv(pair = LEGACY) {
  const saved = await withSavedKeys(process.env, keychain, ENV_KEY_NAMES);
  savedKeys = Object.values(saved.choices ?? {}).flatMap((list) => list.flatMap((a) => Object.values(a.credentials ?? {})));
  if (saved.error) console.error(dim(`Saved keys weren't read: ${saved.error}`));
  for (const [id, error] of Object.entries(saved.errors)) console.error(dim(`Saved keys for ${PROVIDERS[id]?.name ?? id} weren't read: ${error}`));
  const { env, args: chosen } = useSavedAccounts(pair, args, saved, ENV_KEY_NAMES);
  Object.assign(args, chosen);
  return { env, sources: saved.sources };
}
const dim = (text) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);
const bold = (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);

// The keys of saved accounts, once read: hidden from error messages like the environment's.
let savedKeys = [];

/** Sketchfab → lepoly's clients. `list` reads Sketchfab only, so it doesn't need the lepoly key. */
async function keys({ lepolyToo = true } = {}) {
  const { env } = await keyEnv();
  const sketchfabToken = env.SKETCHFAB_API_TOKEN || env.SKETCHFAB_TOKEN;
  const lepolyKey = env.LEPOLY_API_KEY;
  if (!lepolyToo && sketchfabToken) return { sketchfab: new Sketchfab(sketchfabToken), lepoly: null };
  if (!lepolyToo) throw new UsageError('Set SKETCHFAB_API_TOKEN (or put it in a .env file). Run with --help for details.');
  if (!sketchfabToken || !lepolyKey) {
    // No --from or --to: the original Sketchfab → lepoly pair, which needs both keys. Without them,
    // the likelier mistake is a missing --from/--to, so say that first.
    if (args.from === undefined && args.to === undefined) throw new UsageError('Say which platforms to copy between: --from <platform> --to <platform> (modelmover --help lists them). Without them, the original pair, Sketchfab → lepoly, is used, which needs SKETCHFAB_API_TOKEN and LEPOLY_API_KEY.');
    throw new UsageError('Set SKETCHFAB_API_TOKEN and LEPOLY_API_KEY (or put them in a .env file). Run with --help for details.');
  }
  return { sketchfab: new Sketchfab(sketchfabToken), lepoly: new Lepoly(lepolyKey) };
}

function openBrowser(url) {
  const [cmd, cmdArgs] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).unref();
  } catch {}
}

async function runApp() {
  // One app per user: when one already runs (and answers), open it instead of starting a second copy
  // on the next port. --new starts one anyway. See src/runtime.js.
  const runtime = runtimePath(appStateDir(process.env));
  const running = await findRunning(runtime).catch(() => null);
  if (running && !args.new) {
    console.log(`\n  ${bold('Model Mover')} is already running on port ${running.port}${args['no-open'] ? '. Open it from this link:' : ', so it opens in your browser instead of a second copy.'}`);
    if (args['no-open']) console.log(`  ${bold(running.link)}`);
    else openBrowser(running.link);
    console.log(dim('  To start another copy anyway, add --new.\n'));
    return;
  }
  const app = createApp({ outDir: args.out, recordsDir: RECORDS, legacyDirs: LEGACY_DIRS, concurrency: concurrencyOf(args.concurrency, 3), keychain, remote: { dir: remoteDirFor(process.env), port: args['remote-port'] ? Number(args['remote-port']) : null } });
  const env = await app.connectFromEnv().catch(() => null);
  const saved = await app.loadSaved({ check: true }).catch(() => null);
  const { link, port } = await app.listen(Number(args.port) || 4949);
  // Ctrl+C or a stop switches back what a copy left downloadable, then exits normally, so the file
  // below is removed. Before the file and the link: either one invites a stop.
  guardSignals();
  // Say where this one runs, for the next `modelmover` (a copy started with --new beside a running
  // one leaves the file to that one). The file is removed when this process exits.
  if (!running) {
    await writeRuntime(runtime, { port, token: new URL(link).searchParams.get('token') })
      .then(() => process.on('exit', () => removeRuntimeSync(runtime)))
      .catch((error) => console.error(dim(`  Couldn’t note that Model Mover runs (${error.message}); a second \`modelmover\` will start another copy.`)));
  }
  // The link carries this launch's session secret: it is printed here and opened, nowhere else.
  console.log(`\n  ${bold('Model Mover')} is running. Open it from this link (only this link works, until it stops):\n  ${bold(link)}`);
  if (process.env.MODELMOVER_TOKEN?.trim() && process.env.MODELMOVER_TOKEN.trim().length < 32) console.log(dim('  MODELMOVER_TOKEN is short. Use a long random value, such as the output of: openssl rand -base64 32'));
  if (env?.ok) console.log(dim(`  Connected with the keys from your environment (${env.session.sketchfab.username} → ${env.session.lepoly.space?.name}).`));
  else if (env && !env.ok) console.log(dim(`  The keys in your environment were refused: ${Object.values(env.errors).join(' ')}`));
  if (saved?.loaded.length) console.log(dim(`  Using keys saved ${keychain.where} for ${savedNames(saved.loaded, PROVIDERS)}.`));
  for (const [id, error] of Object.entries(saved?.errors ?? {})) console.log(dim(`  Saved keys for ${PROVIDERS[id]?.name ?? id} weren't read: ${error}`));
  if (!findThree()) console.log(dim('  The 3D viewer is off: it needs the optional package three. Run npm install in the app folder, then start again.'));
  // Phone remote: on with --remote, or already on from before (it came back on in listen()).
  const remote = args.remote ? await app.remote.enable({ by: 'cli' }).catch((error) => ({ error: error.message })) : app.remote.state();
  if (remote.listening) console.log(dim(`  Phone remote is on (${remote.addresses.map((a) => `${a}:${remote.port}`).join(', ')}). Pair a phone in Accounts → Phone remote, or: modelmover remote pair`));
  else if (args.remote || remote.enabled) console.log(dim(`  Phone remote didn't start: ${remote.error}`));
  console.log(dim('  Keep this window open while models move. Press Ctrl+C to stop.\n'));
  if (!args['no-open']) openBrowser(link);
  const recovered = await app.recoverDownloads().catch((error) => ({ restored: [], failed: [], error: error.message }));
  if (recovered.restored.length) console.error(`  Switched back ${recovered.restored.length === 1 ? '1 Sketchfab model' : `${recovered.restored.length} Sketchfab models`} an earlier run left downloadable: ${recovered.restored.map((r) => r.name).join(', ')}.`);
  for (const f of recovered.failed) console.error(`  ! ${f.name} is still downloadable on Sketchfab (${f.error}). ${f.steps}`);
}

async function runList() {
  const { sketchfab } = await keys({ lepolyToo: false });
  const models = await sketchfab.listModels();
  args.format ??= 'glb';
  let total = 0;
  for (const model of models) {
    const size = model.archives[args.format]?.size ?? model.archives.glb?.size ?? 0;
    total += size;
    console.log(`${model.uid}  ${formatBytes(size).padStart(8)}  ${model.name}${model.available ? '' : dim('  (no download)')}`);
  }
  console.log(dim(`\n${models.length} models, ${formatBytes(total)} as ${FORMATS[args.format]?.label ?? args.format}`));
}

async function resolveLibrary(lepoly) {
  const libraries = await lepoly.libraries();
  if (!args.library) {
    if (libraries.length === 1) return libraries[0];
    throw new UsageError(`Choose a library with --library. Yours: ${libraries.map((l) => `${l.slug} (${l.name})`).join(', ') || 'none yet'}`);
  }
  const wanted = args.library.toLowerCase();
  const found = libraries.find((l) => l.id === args.library || l.slug === wanted || l.name.toLowerCase() === wanted);
  if (found) return found;
  if (args['dry-run']) return { id: '(new)', name: args.library, slug: wanted };
  console.log(dim(`Creating the library "${args.library}"…`));
  return lepoly.createLibrary(args.library, 'Models moved from Sketchfab.');
}

async function runMigrate() {
  const { sketchfab, lepoly } = await keys();
  args.format ??= 'glb';
  if (!FORMATS[args.format]) throw new UsageError(`Unknown --format ${args.format}. Use glb, source, gltf or usdz.`);
  const [me, key] = await Promise.all([sketchfab.me(), lepoly.keyInfo()]);
  if (!key.scopes?.includes('asset.create')) throw new Error('This lepoly key can only read. Create a key with the edit or manage preset.');
  const library = await resolveLibrary(lepoly);
  let models = await sketchfab.listModels();
  models = chooseModels(models, args.models, (m) => m.uid);
  if (args.optimize && !optimizerAvailable()) throw new UsageError('--optimize needs the optional dependencies: run `npm install` in the app folder.');
  const format = args.optimize ? 'glb' : args.format;
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, recordsDir: RECORDS, legacyDirs: LEGACY_DIRS, concurrency: concurrencyOf(args.concurrency, 3) });
  await migrator.loadManifest();
  await recoverWindow({ recordsDir: RECORDS, outDir: args.out, legacyDirs: LEGACY_DIRS }, sketchfab);
  const switching = args['temporarily-downloadable'];
  // Copies already in the library that the records don't know (made elsewhere, or by hand): found by
  // looking, said, and left out unless --copy-again.
  let found = new Map();
  if (!args['no-check'] && library.id !== '(new)') {
    console.log(dim('Checking what’s already in lepoly…'));
    try {
      const looked = await lookAtDestination(new LepolyProvider({ client: lepoly, libraryId: library.id, checkPlan: false }), { libraryId: library.id });
      const rejected = await new MatchVerdicts(RECORDS).rejected(pairKey({ id: 'sketchfab', scope: me.username ?? me.uid }, { id: 'lepoly' }, library.id));
      found = findCopies(looked.index, models.filter((m) => !migrator.migratedEntry(m.uid, library.id)).map(canonicalFromMove), { sourceProvider: 'sketchfab', rejected });
    } catch (error) {
      console.log(dim(`Couldn’t look in lepoly (${error.message}); only the records on this computer say what is already there.`));
    }
  }
  if (args['copy-again']) found = new Map();
  models = models.filter((m) => !found.has(m.uid));
  const pending = models.filter((m) => !migrator.migratedEntry(m.uid, library.id));
  // Not downloadable: refused, or with the Beta flag, made downloadable for a moment (public, published ones only).
  const locked = pending.filter((m) => !m.available);
  const switchable = locked.filter((m) => !m.isPrivate && !m.forSale && m.publishedAt);
  const sizes = pending.map((m) => ({ sizeBytes: m.archives[format]?.size ?? m.archives.glb?.size ?? 0 }));
  const bytes = sizes.reduce((sum, f) => sum + f.sizeBytes, 0);
  console.log(`\n${bold(`${me.username}`)} on Sketchfab → ${bold(library.name)} in ${key.space?.name ?? 'lepoly'}`);
  console.log(`${models.length + found.size} models, ${pending.length} to move (${formatBytes(bytes)} as ${FORMATS[format].label}${args.optimize ? ', before optimizing' : ''}), ${models.length - pending.length + found.size} already there.`);
  if (found.size) {
    console.log(`Found in ${library.name}, so left out (--copy-again moves them anyway):`);
    for (const [uid, match] of found) console.log(`  ${uid}  ${dim(matchLine(match, 'lepoly'))}`);
  }
  const plan = library.id === '(new)' ? null : await lepoly.plan(library.id).catch(() => null);
  if (plan) {
    const limits = [plan.storageBytes && `${formatBytes(plan.storageBytes)} storage`, plan.maxUploadBytes && `${formatBytes(plan.maxUploadBytes)} per file`, plan.modelsPerDay && `${plan.modelsPerDay} models a day`].filter(Boolean);
    console.log(dim(`lepoly ${plan.name} plan${limits.length ? `: ${limits.join(', ')}` : ''}.`));
    let notes = preflight(plan, sizes);
    if (args.optimize) notes = notes.filter((n) => n.code !== 'PLAN_UPLOAD_TOO_LARGE' && n.code !== 'PLAN_STORAGE_QUOTA_EXCEEDED');
    for (const note of notes) console.log(`${note.level === 'info' ? dim('·') : '!'} ${note.text}`);
    if (notes.some((n) => n.level === 'stop') && !args['dry-run']) {
      process.exitCode = 1;
      return;
    }
  }
  if (locked.length && !switching) console.log(dim(`${locked.length} can't be downloaded from Sketchfab and will fail; --temporarily-downloadable makes them downloadable for a moment each (Beta).`));
  let windowPlan = null;
  if (switching && switchable.length) {
    console.log(`Up to ${switchable.length} models will be made downloadable on Sketchfab for a moment each, then switched back.\n`);
    const disclosure = await windowDisclosure(switchable.map((m) => ({ name: m.name, license: m.license })), sketchfab);
    windowPlan = disclosure.plan;
    for (const line of disclosure.lines) console.log(line);
  }
  console.log('');
  if (args['dry-run']) {
    for (const m of pending) console.log(`  ${!m.available ? (switching && switchable.includes(m) ? 'would switch' : "can't go    ") : 'would move  '}  ${m.name}`);
    if (switching) console.log(dim(`\n${switchable.length} would be made downloadable for a moment each. A practice run changes nothing.`));
    return;
  }
  if (switching && switchable.length) {
    guardSignals();
    if (!args.yes && process.stdin.isTTY) {
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question(`Make up to ${windowPlan.switching} models downloadable for a moment each, then switch them back? [y/N] `).finally(() => rl.close());
      if (!/^y(es)?$/i.test(answer.trim())) {
        console.log('Nothing moved.');
        process.exitCode = 1;
        return;
      }
    }
  }

  const width = String(models.length).length;
  let finished = 0;
  const seen = new Map();
  const windowSeen = new Map();
  migrator.on('items', (items) => {
    for (const item of items) {
      if (item.window && windowSeen.get(item.uid) !== item.window) {
        windowSeen.set(item.uid, item.window);
        const line = windowLine(item);
        if (line) console.log(dim(line));
      }
      if (seen.get(item.uid) === item.stage) continue;
      seen.set(item.uid, item.stage);
      if (['done', 'skipped', 'failed'].includes(item.stage)) {
        finished++;
        const mark = item.stage === 'failed' ? '✗' : item.stage === 'skipped' ? '–' : '✓';
        const tail =
          item.stage === 'failed'
            ? `  ${item.error.explained ? `${item.error.explained.title}. ${item.error.explained.action}` : `${item.error.code}: ${item.error.message}`}`
            : item.stage === 'skipped'
              ? dim('  already in lepoly')
              : dim(`  ${item.optimized ? `${formatBytes(item.optimized.fromBytes)} → ${formatBytes(item.optimized.toBytes)} optimized` : `${formatBytes(item.sizeBytes)} ${item.format}`}`);
        console.log(`${String(finished).padStart(width)}/${models.length}  ${mark} ${item.name}${tail}`);
      }
    }
  });
  const run = await untilSettled(migrator, () =>
    migrator.start(models, {
      libraryId: library.id,
      format,
      keepFiles: !args['no-keep'],
      includeTags: !args['no-tags'],
      mapCollections: !args['no-collections'],
      quality: args.optimize ? 'optimized' : 'full',
      plan,
      temporarilyDownloadable: switching,
    }),
  );
  const c = run.counts;
  console.log(`\n${bold(`${c.done} moved`)}, ${c.skipped} already there, ${c.failed} failed.`);
  report(run);
  if (run.collections?.made?.length) console.log(dim(`Collections: ${run.collections.made.map((c) => (Number.isFinite(c.models ?? c.assets) ? `${c.name} (${c.models ?? c.assets})` : c.name)).join(', ')}`));
  if (run.heldBack?.count) console.log(`Full quality waits for ${run.heldBack.count} models (${formatBytes(run.heldBack.bytes)}). Send it with: modelmover upgrade`);
  for (const line of windowSummary(run.downloadWindow)) console.log(line);
  console.log(dim(`Manifest: ${migrator.manifestPath}`));
  process.exitCode = c.failed || run.blocked || run.downloadWindow?.leftDownloadable ? 1 : 0;
}

/** Starts a run and resolves when it ends, or stops on a limit (unless --wait and the limit lifts by itself). */
function untilSettled(migrator, start) {
  return new Promise((resolve, reject) => {
    let announced = null;
    migrator.on('run', (run) => {
      if (run.status === 'done' || run.status === 'paused') return resolve(run);
      if (run.status !== 'blocked') return;
      if (args.wait && run.blocked?.autoResumeAt) {
        if (announced !== run.blocked.autoResumeAt) {
          announced = run.blocked.autoResumeAt;
          console.log(dim(`${run.blocked.explained?.title ?? run.blocked.code}. Trying again at ${new Date(run.blocked.autoResumeAt).toLocaleTimeString()}…`));
        }
        return;
      }
      migrator.clearAutoResume();
      resolve(run);
    });
    Promise.resolve(start()).catch(reject);
  }).finally(() => migrator.flush());
}

function report(run) {
  if (!run.blocked) return;
  const explained = run.blocked.explained;
  if (explained) {
    console.log(`\n${bold(explained.title)}. ${explained.detail}\n${explained.action}`);
    if (explained.upgrade) console.log(dim(`Plans: ${explained.upgrade.url}`));
    if (explained.waits && !args.wait) console.log(dim('Add --wait to keep going by itself, or run the same command again later.'));
  } else {
    console.log(`Stopped: ${run.blocked.code}: ${run.blocked.message}\nRun the same command again to continue.`);
  }
}

async function runUpgrade() {
  const { sketchfab, lepoly } = await keys();
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, recordsDir: RECORDS, legacyDirs: LEGACY_DIRS, concurrency: concurrencyOf(args.concurrency, 3) });
  await migrator.loadManifest();
  const waiting = migrator.heldBack();
  if (!waiting.count) {
    console.log(`No full-quality files wait in ${migrator.manifestPath}.`);
    return;
  }
  const uids = args.models ? args.models.split(',').map((s) => s.trim()) : undefined;
  const libraryId = Object.values(migrator.manifest.items).find((e) => e.heldBack)?.libraryId;
  const plan = libraryId ? await lepoly.plan(libraryId).catch(() => null) : null;
  console.log(`Sending full quality for ${uids?.length ?? waiting.count} models (${formatBytes(waiting.bytes)} in all) as new versions…\n`);
  migrator.on('items', (items) => {
    for (const item of items) {
      if (item.stage === 'done') console.log(`✓ ${item.name}`);
      if (item.stage === 'failed') console.log(`✗ ${item.name}  ${item.error.explained?.title ?? item.error.code}: ${item.error.message}`);
    }
  });
  const run = await untilSettled(migrator, () => migrator.startUpgrade(uids, { plan }));
  console.log(`\n${bold(`${run.counts.done} upgraded`)}, ${run.counts.failed} failed.`);
  report(run);
  process.exitCode = run.counts.failed || run.blocked ? 1 : 0;
}

async function runRemove() {
  const { sketchfab, lepoly } = await keys();
  if (!args.models) throw new UsageError('Name the models to remove: --models <uid,uid,…> (see `list`).');
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, recordsDir: RECORDS, legacyDirs: LEGACY_DIRS });
  await migrator.loadManifest();
  const uids = args.models.split(',').map((s) => s.trim());
  const known = uids.filter((uid) => migrator.manifest.items[uid]);
  if (!known.length) throw new Error(`None of these models is in ${migrator.manifestPath}.`);
  for (const uid of known) console.log(`  ${migrator.manifest.items[uid].name}  ${dim(migrator.manifest.items[uid].viewerUrl ?? '')}`);
  if (!args.yes) {
    console.log(`\nThis deletes ${known.length === 1 ? 'this asset' : `these ${known.length} assets`} from lepoly, with all ${known.length === 1 ? 'its' : 'their'} versions. It can't be undone. Add --yes to do it.`);
    process.exitCode = 1;
    return;
  }
  const { removed, failed } = await migrator.removeFromLepoly(known);
  console.log(`\n${bold(`${removed.length} removed from lepoly`)}${failed.length ? `, ${failed.length} failed` : ''}. Local copies stay in ${migrator.outDir}.`);
  for (const f of failed) console.log(`✗ ${f.uid}  ${f.explained?.title ?? f.code}: ${f.message}`);
  process.exitCode = failed.length ? 1 : 0;
}

/** `keys`: the accounts saved in the keychain (never their keys), renaming and forgetting them. */
async function runKeys() {
  const [action = 'list', target, ...rest] = positionals.slice(1);
  const USAGE = 'Use keys list, keys rename <account> <name>, keys forget <account|platform> or keys forget-all.';
  if (!['list', 'rename', 'forget', 'forget-all'].includes(action)) throw new UsageError(USAGE);
  if (action === 'rename' && !rest.length) throw new UsageError('Give the account and its new name: modelmover keys rename <account> <name>.');
  if (action === 'forget' && !target) throw new UsageError('Name what to forget: modelmover keys forget <account|platform> (see modelmover keys list).');
  if (!keychain) throw new UsageError('The keychain is turned off for this run (--no-keychain or MODELMOVER_NO_KEYCHAIN).');
  if (!(await keychain.available())) throw new Error(`This computer has no keychain Model Mover can use (${keychain.store}). Keys in the environment or a .env file still work.`);
  const list = await keychain.list();
  if (!list.ok) throw new Error(list.error);
  const name = (a) => `${PROVIDERS[a.provider]?.name ?? a.provider}${a.label ? ` (${a.label})` : ''}`;
  // An account's id or name, or a platform: all of its saved accounts.
  const pick = () => {
    const lower = String(target ?? '').toLowerCase();
    const byId = list.accounts.filter((a) => a.id === target);
    const found = byId.length ? byId : list.accounts.filter((a) => a.provider === lower || (a.label ?? '').toLowerCase() === lower);
    if (!target || !found.length) throw new UsageError(`No saved account has the id or name "${target ?? ''}", and it isn't a platform with saved accounts. See them with: modelmover keys list`);
    return found;
  };
  if (action === 'list') {
    if (!list.accounts.length) return console.log(`No keys are saved ${keychain.where}. Tick "Remember on this computer" when connecting in the app to save one.`);
    const envWins = (provider) => Object.values(ENV_KEY_NAMES[provider] ?? {}).flat().some((v) => process.env[v]?.trim());
    for (const a of list.accounts) {
      const notes = [a.who && `${a.who}`, a.savedAt && `saved ${new Date(a.savedAt).toLocaleString()}`, envWins(a.provider) && 'not used: the environment sets this platform\'s keys'].filter(Boolean);
      console.log(`${a.id}  ${a.provider.padEnd(14)}  ${a.label ?? ''}${notes.length ? dim(`  ${notes.join(' · ')}`) : ''}`);
    }
    return console.log(dim(`\nSaved ${keychain.where}. The environment wins over them. With several accounts for one platform, choose with --source-account or --destination-account <name|id>.`));
  }
  if (action === 'rename') {
    const found = pick();
    if (found.length > 1) throw new UsageError(`"${target}" is ${found.length} saved accounts: ${found.map((a) => `${a.id}${a.label ? ` (${a.label})` : ''}`).join(', ')}. Rename one by its id.`);
    const [account] = found;
    const result = await keychain.rename(account.id, rest.join(' '));
    if (!result.ok) throw new Error(result.error);
    return console.log(`Renamed ${account.id} to ${rest.join(' ')}.`);
  }
  if (action === 'forget') {
    for (const account of pick()) {
      const result = await keychain.forget(account.id);
      if (!result.ok) throw new Error(result.error);
      console.log(`Forgot ${name(account)}.`);
    }
    return;
  }
  if (action === 'forget-all') {
    const result = await keychain.forgetAll();
    if (!result.ok) throw new Error(result.error);
    return console.log(`Forgot every key saved ${keychain.where}.`);
  }
  throw new UsageError(USAGE);
}

async function main() {
  if (args.help || command === 'help') return console.log(HELP);
  if (command === 'mcp') {
    // An MCP server on stdin/stdout, for AI assistants. Records go where --out (or MODELMOVER_OUT) says.
    const { runMcpServer } = await import('../src/mcp.js');
    return runMcpServer({ env: { ...process.env, ...(outGiven ? { MODELMOVER_OUT: args.out } : {}) }, keychain, recordsDir: RECORDS });
  }
  if (command === 'keys') return runKeys();
  if (command === 'remote') {
    const { runRemoteCommand } = await import('../src/remote-cli.js');
    const [action, target] = positionals.slice(1);
    const controller = new AbortController();
    process.once('SIGINT', () => controller.abort());
    process.exitCode = await runRemoteCommand({ action, target, dir: remoteDirFor(process.env), port: args['remote-port'] ?? null, dim, signal: controller.signal });
    return;
  }
  if (command === 'restore-downloads') {
    const { sketchfab } = await keys({ lepolyToo: false });
    process.exitCode = await runRestoreDownloads({ recordsDir: RECORDS, outDir: args.out, legacyDirs: LEGACY_DIRS }, sketchfab);
    return;
  }
  const commands = { app: runApp, list: runList, migrate: runMigrate, upgrade: runUpgrade, remove: runRemove };
  if (!commands[command]) throw new UsageError(`Unknown command "${command}". Use app, list, migrate, upgrade, remove, restore-downloads, keys, remote or mcp (--help shows them all).`);
  if (command === 'app') return runApp();
  const pair = pickPair(args, { listing: command === 'list' });
  if (pair.legacy) return commands[command]();
  if (command === 'upgrade' || command === 'remove') throw new UsageError(`\`${command}\` is for Sketchfab → lepoly only.`);
  const { env } = await keyEnv(pair);
  if (command === 'list') return runPairList(pair, args, env);
  process.exitCode = await runTransfer(pair, args, env, { recordsDir: RECORDS, legacyDirs: LEGACY_DIRS });
}

main().catch((error) => {
  // No key in an error message, should a service ever echo one back.
  const redact = redactor({ ...process.env, ...Object.fromEntries(savedKeys.map((v, i) => [`SAVED_KEY_${i}`, v])) });
  console.error(redact(`\n${error.code && error.code !== 'USAGE' ? `${error.code}: ` : ''}${error.message}`));
  process.exit(error.exitCode ?? 1);
});
