#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createApp } from '../src/server.js';
import { Sketchfab } from '../src/sketchfab.js';
import { Lepoly } from '../src/lepoly.js';
import { Migrator, FORMATS } from '../src/migrator.js';
import { formatBytes } from '../src/util.js';
import { explainLimit, preflight } from '../src/plans.js';
import { optimizerAvailable } from '../src/optimize.js';
import { findThree } from '../src/viewer.js';

const HELP = `
sketchfab-to-lepoly — move your 3D models from Sketchfab to Lepoly

Usage
  sketchfab-to-lepoly                 Open the app in your browser (recommended)
  sketchfab-to-lepoly list            List your Sketchfab models
  sketchfab-to-lepoly migrate         Move models without the browser
  sketchfab-to-lepoly upgrade         Send the full-quality files of optimized models (new versions)
  sketchfab-to-lepoly remove --models <uid,…> --yes
                                      Delete those moved models from Lepoly (local copies stay)

Keys (read from the environment, or a .env file in this folder)
  SKETCHFAB_API_TOKEN   https://sketchfab.com/settings/password  (API token)
  LEPOLY_API_KEY        In Lepoly: space settings → API keys (an edit or manage key)

Options
  --library <id|slug|name>  Lepoly library to move into (migrate; created if no library has that name)
  --format <glb|source|gltf|usdz>
                            Which Sketchfab file to send (default glb)
  --models <uid,uid,…>      Only these models (default: all)
  --out <dir>               Where to keep copies and the manifest (default ./sketchfab-export)
  --no-keep                 Don't keep a copy of each file on this computer
  --no-tags                 Don't add tags to descriptions
  --no-collections          Don't recreate Sketchfab collections
  --optimize                Send a lighter GLB now (textures ≤ 2048 px, simplified meshes) and keep
                            the full-quality file here; send it later with \`upgrade\`
  --wait                    When Lepoly's daily limit is reached, wait and carry on (default: stop)
  --yes                     Confirm \`remove\`
  --concurrency <n>         Models in flight at once (default 3)
  --dry-run                 Show what would move, change nothing
  --port <n>                Port for the app (default 4949)
  --no-open                 Don't open the browser
`;

if (existsSync('.env') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {}
}

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    library: { type: 'string' },
    format: { type: 'string', default: 'glb' },
    models: { type: 'string' },
    out: { type: 'string', default: './sketchfab-export' },
    'no-keep': { type: 'boolean', default: false },
    'no-tags': { type: 'boolean', default: false },
    'no-collections': { type: 'boolean', default: false },
    optimize: { type: 'boolean', default: false },
    wait: { type: 'boolean', default: false },
    yes: { type: 'boolean', default: false },
    concurrency: { type: 'string', default: '3' },
    'dry-run': { type: 'boolean', default: false },
    port: { type: 'string', default: '4949' },
    'no-open': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const command = positionals[0] ?? 'app';
const dim = (text) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);
const bold = (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);

function keys() {
  const sketchfabToken = process.env.SKETCHFAB_API_TOKEN || process.env.SKETCHFAB_TOKEN;
  const lepolyKey = process.env.LEPOLY_API_KEY;
  if (!sketchfabToken || !lepolyKey) {
    console.error('Set SKETCHFAB_API_TOKEN and LEPOLY_API_KEY (or put them in a .env file). Run with --help for details.');
    process.exit(1);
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
  const app = createApp({ outDir: args.out, concurrency: Number(args.concurrency) || 3 });
  const env = await app.connectFromEnv().catch(() => null);
  const { url } = await app.listen(Number(args.port) || 4949);
  console.log(`\n  ${bold('Sketchfab → Lepoly')} is running at ${bold(url)}`);
  if (env?.ok) console.log(dim(`  Connected with the keys from your environment (${env.session.sketchfab.username} → ${env.session.lepoly.space?.name}).`));
  else if (env && !env.ok) console.log(dim(`  The keys in your environment were refused: ${Object.values(env.errors).join(' ')}`));
  if (!findThree()) console.log(dim('  The 3D viewer is off: it needs the optional package three. Run npm install in the app folder, then start again.'));
  console.log(dim('  Keep this window open while models move. Press Ctrl+C to stop.\n'));
  if (!args['no-open']) openBrowser(url);
}

async function runList() {
  const { sketchfab } = keys();
  const models = await sketchfab.listModels();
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
    console.error(`Choose a library with --library. Yours: ${libraries.map((l) => `${l.slug} (${l.name})`).join(', ') || 'none yet'}`);
    process.exit(1);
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
  if (!FORMATS[args.format]) throw new Error(`Unknown --format ${args.format}. Use glb, source, gltf or usdz.`);
  const [me, key] = await Promise.all([sketchfab.me(), lepoly.keyInfo()]);
  if (!key.scopes?.includes('asset.create')) throw new Error('This Lepoly key can only read. Create a key with the edit or manage preset.');
  const library = await resolveLibrary(lepoly);
  let models = await sketchfab.listModels();
  if (args.models) {
    const wanted = new Set(args.models.split(',').map((s) => s.trim()));
    models = models.filter((m) => wanted.has(m.uid));
  }
  if (args.optimize && !optimizerAvailable()) throw new Error('--optimize needs the optional dependencies: run `npm install` in the app folder.');
  const format = args.optimize ? 'glb' : args.format;
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, concurrency: Number(args.concurrency) || 3 });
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
  if (run.collections?.made?.length) console.log(dim(`Collections: ${run.collections.made.map((c) => `${c.name} (${c.assets})`).join(', ')}`));
  if (run.heldBack?.count) console.log(`Full quality waits for ${run.heldBack.count} models (${formatBytes(run.heldBack.bytes)}). Send it with: sketchfab-to-lepoly upgrade`);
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
  const migrator = new Migrator({ sketchfab, lepoly, outDir: args.out, concurrency: Number(args.concurrency) || 3 });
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
  if (!args.models) throw new Error('Name the models to remove: --models <uid,uid,…> (see `list`).');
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

if (args.help || command === 'help') {
  console.log(HELP);
} else {
  const run = { app: runApp, list: runList, migrate: runMigrate, upgrade: runUpgrade, remove: runRemove }[command];
  if (!run) {
    console.error(`Unknown command "${command}".\n${HELP}`);
    process.exit(1);
  }
  run().catch((error) => {
    console.error(`\n${error.code ? `${error.code}: ` : ''}${error.message}`);
    process.exit(1);
  });
}
