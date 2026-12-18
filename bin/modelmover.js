#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price

// Node 22 is the oldest maintained release. Older ones can also forward a key when a download is
// redirected to another host, so stop early with a clear message instead.
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`Model Mover needs Node.js 22 or newer; this is ${process.version}. Get it at https://nodejs.org.`);
  process.exit(1);
}
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createApp } from '../src/server.js';
import { Sketchfab } from '../src/sketchfab.js';
import { Lepoly } from '../src/lepoly.js';
import { Migrator, FORMATS } from '../src/migrator.js';
import { defaultOutDir, formatBytes } from '../src/util.js';
import { explainLimit, preflight } from '../src/plans.js';
import { optimizerAvailable } from '../src/optimize.js';
import { findThree } from '../src/viewer.js';
import { UsageError, pickPair, runList as runPairList, runTransfer, chooseModels, concurrencyOf } from '../src/cli.js';

const HELP = `
modelmover: copy your own 3D models between platforms, folders and storage
(Sketchfab, Lepoly, Scenario, echo3D, Thingiverse, MyMiniFactory, Unity, Cesium ion, Autodesk APS,
Hugging Face, Google Drive, Dropbox, S3; from Polycam, Fab, Meshy, Tripo, Rodin; to CGTrader as drafts)
(The old command name, sketchfab-to-lepoly, still works.)

Usage
  modelmover                          Open the app in your browser (recommended)
  modelmover list                     List the source's models, their ids and sizes
  modelmover migrate                  Copy models from the source to the destination
  modelmover mcp                      Run as an MCP server on stdin/stdout, for AI assistants
  modelmover upgrade                  Sketchfab → Lepoly: send the full-quality files of optimized models
  modelmover remove --models <id,…> --yes
                                      Sketchfab → Lepoly: delete those moved models from Lepoly

Choosing the pair (default: --from sketchfab --to lepoly)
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
  --library <id|slug|name>            Lepoly destination: the library (created if none has that name)
                                      Lepoly source: only these libraries (comma-separated)
  --publish, --private                Sketchfab destination: publish once processed; make it private.
                                      Thingiverse destination: --publish publishes new things

Keys (from the environment or a .env file in this folder, never from options)
  SKETCHFAB_API_TOKEN                 https://sketchfab.com/settings/password (API token)
  LEPOLY_API_KEY                      In Lepoly: space settings → API keys (edit or manage to upload)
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
  --format <format>         Sketchfab: glb (default), source, gltf, usdz. Lepoly: original (default), glb
  --yes                     Don't ask before copying (any pair but Sketchfab → Lepoly asks in a terminal),
                            and confirm \`remove\`
  --wait                    At a daily limit, wait and carry on (default: stop)
  --concurrency <n>         Models in flight (default 3 for Sketchfab → Lepoly, 2 otherwise; at most 4)
  --out <dir>               Where local copies and the records go (default ./modelmover-export)
  --no-tags                 Don't add tags to descriptions
  --no-collections          Don't recreate collections
  --no-keep                 Sketchfab → Lepoly: don't keep a copy of each file on this computer
  --optimize                Sketchfab → Lepoly: send a lighter GLB now (textures ≤ 2048 px, simplified
                            meshes), keep the full-quality file here, send it later with \`upgrade\`
  --port <n>                Port for the app (default 4949)
  --no-open                 Don't open the browser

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
    port: { type: 'string', default: '4949' },
    'no-open': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
} catch (error) {
  console.error(`${error.message}\nRun with --help for the options.`);
  process.exit(2);
}
const { values: args, positionals } = parsed;
args.out ??= defaultOutDir();

const command = positionals[0] ?? 'app';
const dim = (text) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);
const bold = (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);

function keys() {
  const sketchfabToken = process.env.SKETCHFAB_API_TOKEN || process.env.SKETCHFAB_TOKEN;
  const lepolyKey = process.env.LEPOLY_API_KEY;
  if (!sketchfabToken || !lepolyKey) {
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
  const app = createApp({ outDir: args.out, concurrency: concurrencyOf(args.concurrency, 3) });
  const env = await app.connectFromEnv().catch(() => null);
  const { url } = await app.listen(Number(args.port) || 4949);
  console.log(`\n  ${bold('Model Mover')} is running at ${bold(url)}`);
  if (env?.ok) console.log(dim(`  Connected with the keys from your environment (${env.session.sketchfab.username} → ${env.session.lepoly.space?.name}).`));
  else if (env && !env.ok) console.log(dim(`  The keys in your environment were refused: ${Object.values(env.errors).join(' ')}`));
  if (!findThree()) console.log(dim('  The 3D viewer is off: it needs the optional package three. Run npm install in the app folder, then start again.'));
  console.log(dim('  Keep this window open while models move. Press Ctrl+C to stop.\n'));
  if (!args['no-open']) openBrowser(url);
}

async function runList() {
  const { sketchfab } = keys();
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
  const { sketchfab, lepoly } = keys();
  args.format ??= 'glb';
  if (!FORMATS[args.format]) throw new UsageError(`Unknown --format ${args.format}. Use glb, source, gltf or usdz.`);
  const [me, key] = await Promise.all([sketchfab.me(), lepoly.keyInfo()]);
  if (!key.scopes?.includes('asset.create')) throw new Error('This Lepoly key can only read. Create a key with the edit or manage preset.');
  const library = await resolveLibrary(lepoly);
  let models = await sketchfab.listModels();
  models = chooseModels(models, args.models, (m) => m.uid);
  if (args.optimize && !optimizerAvailable()) throw new UsageError('--optimize needs the optional dependencies: run `npm install` in the app folder.');
  const format = args.optimize ? 'glb' : args.format;
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, concurrency: concurrencyOf(args.concurrency, 3) });
  await migrator.loadManifest();
  const pending = models.filter((m) => !migrator.migratedEntry(m.uid, library.id));
  const sizes = pending.map((m) => ({ sizeBytes: m.archives[format]?.size ?? m.archives.glb?.size ?? 0 }));
  const bytes = sizes.reduce((sum, f) => sum + f.sizeBytes, 0);
  console.log(`\n${bold(`${me.username}`)} on Sketchfab → ${bold(library.name)} in ${key.space?.name ?? 'Lepoly'}`);
  console.log(`${models.length} models, ${pending.length} to move (${formatBytes(bytes)} as ${FORMATS[format].label}${args.optimize ? ', before optimizing' : ''}), ${models.length - pending.length} already there.`);
  const plan = library.id === '(new)' ? null : await lepoly.plan(library.id).catch(() => null);
  if (plan) {
    const limits = [plan.storageBytes && `${formatBytes(plan.storageBytes)} storage`, plan.maxUploadBytes && `${formatBytes(plan.maxUploadBytes)} per file`, plan.modelsPerDay && `${plan.modelsPerDay} models a day`].filter(Boolean);
    console.log(dim(`Lepoly ${plan.name} plan${limits.length ? `: ${limits.join(', ')}` : ''}.`));
    let notes = preflight(plan, sizes);
    if (args.optimize) notes = notes.filter((n) => n.code !== 'PLAN_UPLOAD_TOO_LARGE' && n.code !== 'PLAN_STORAGE_QUOTA_EXCEEDED');
    for (const note of notes) console.log(`${note.level === 'info' ? dim('·') : '!'} ${note.text}`);
    if (notes.some((n) => n.level === 'stop') && !args['dry-run']) {
      process.exitCode = 1;
      return;
    }
  }
  console.log('');
  if (args['dry-run']) {
    for (const m of pending) console.log(`  would move  ${m.name}`);
    return;
  }

  const width = String(models.length).length;
  let finished = 0;
  const seen = new Map();
  migrator.on('items', (items) => {
    for (const item of items) {
      if (seen.get(item.uid) === item.stage) continue;
      seen.set(item.uid, item.stage);
      if (['done', 'skipped', 'failed'].includes(item.stage)) {
        finished++;
        const mark = item.stage === 'failed' ? '✗' : item.stage === 'skipped' ? '–' : '✓';
        const tail =
          item.stage === 'failed'
            ? `  ${item.error.explained ? `${item.error.explained.title}. ${item.error.explained.action}` : `${item.error.code}: ${item.error.message}`}`
            : item.stage === 'skipped'
              ? dim('  already in Lepoly')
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
    }),
  );
  const c = run.counts;
  console.log(`\n${bold(`${c.done} moved`)}, ${c.skipped} already there, ${c.failed} failed.`);
  report(run);
  if (run.collections?.made?.length) console.log(dim(`Collections: ${run.collections.made.map((c) => (Number.isFinite(c.models ?? c.assets) ? `${c.name} (${c.models ?? c.assets})` : c.name)).join(', ')}`));
  if (run.heldBack?.count) console.log(`Full quality waits for ${run.heldBack.count} models (${formatBytes(run.heldBack.bytes)}). Send it with: modelmover upgrade`);
  console.log(dim(`Manifest: ${migrator.manifestPath}`));
  process.exitCode = c.failed || run.blocked ? 1 : 0;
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
  const { sketchfab, lepoly } = keys();
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, concurrency: concurrencyOf(args.concurrency, 3) });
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
  const { sketchfab, lepoly } = keys();
  if (!args.models) throw new UsageError('Name the models to remove: --models <uid,uid,…> (see `list`).');
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out });
  await migrator.loadManifest();
  const uids = args.models.split(',').map((s) => s.trim());
  const known = uids.filter((uid) => migrator.manifest.items[uid]);
  if (!known.length) throw new Error(`None of these models is in ${migrator.manifestPath}.`);
  for (const uid of known) console.log(`  ${migrator.manifest.items[uid].name}  ${dim(migrator.manifest.items[uid].viewerUrl ?? '')}`);
  if (!args.yes) {
    console.log(`\nThis deletes ${known.length === 1 ? 'this asset' : `these ${known.length} assets`} from Lepoly, with all ${known.length === 1 ? 'its' : 'their'} versions. It can't be undone. Add --yes to do it.`);
    process.exitCode = 1;
    return;
  }
  const { removed, failed } = await migrator.removeFromLepoly(known);
  console.log(`\n${bold(`${removed.length} removed from Lepoly`)}${failed.length ? `, ${failed.length} failed` : ''}. Local copies stay in ${migrator.outDir}.`);
  for (const f of failed) console.log(`✗ ${f.uid}  ${f.explained?.title ?? f.code}: ${f.message}`);
  process.exitCode = failed.length ? 1 : 0;
}

async function main() {
  if (args.help || command === 'help') return console.log(HELP);
  if (command === 'mcp') {
    // An MCP server on stdin/stdout, for AI assistants. Records go where --out (or MODELMOVER_OUT) says.
    const { runMcpServer } = await import('../src/mcp.js');
    return runMcpServer({ env: { ...process.env, ...(process.argv.some((a) => a === '--out' || a.startsWith('--out=')) ? { MODELMOVER_OUT: args.out } : {}) } });
  }
  const commands = { app: runApp, list: runList, migrate: runMigrate, upgrade: runUpgrade, remove: runRemove };
  if (!commands[command]) throw new UsageError(`Unknown command "${command}". Use app, list, migrate, upgrade, remove or mcp (--help shows them all).`);
  if (command === 'app') return runApp();
  const pair = pickPair(args);
  if (pair.legacy) return commands[command]();
  if (command === 'upgrade' || command === 'remove') throw new UsageError(`\`${command}\` is for Sketchfab → Lepoly only.`);
  if (command === 'list') return runPairList(pair, args);
  process.exitCode = await runTransfer(pair, args);
}

main().catch((error) => {
  console.error(`\n${error.code && error.code !== 'USAGE' ? `${error.code}: ` : ''}${error.message}`);
  process.exit(error.exitCode ?? 1);
});
