// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Model Mover as an MCP server (Model Context Protocol), over stdio.
//
// - JSON-RPC 2.0, one message per line on stdin/stdout. stdout carries protocol messages only:
//   everything else (console.log included) goes to stderr.
// - Keys come only from the environment, exactly as on the command line. No tool takes a key as an
//   argument, and any key's value that might appear in a result is replaced by "[redacted]".
// - Reading is free; copying is one explicit tool (start_copy), which runs in the background and is
//   followed with copy_status. plan_copy is the practice run. Nothing ever deletes from a source, and
//   publishing (Sketchfab, Thingiverse) happens only when asked for.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { PROVIDERS } from './providers/index.js';
import { ENV_CREDENTIALS } from './server.js';
import { UsageError, connectSource, pickPair, prepareTransfer } from './cli.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// ---- what each platform needs besides its keys (the CLI's flag names, without "--") ------------

/** The settings a tool may pass, with the type and what each is for. Never a key or a secret. */
export const SETTINGS = {
  'from-dir': ['string', 'Local folder or Fab as the source: the folder (or a .zip) to read.'],
  'to-dir': ['string', 'Local folder as the destination: the folder to write into (made if missing).'],
  library: ['string', 'Lepoly as the destination: the library, made if none has that name. As the source: only these libraries (comma-separated).'],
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
const modelsSchema = { type: 'array', items: { type: 'string' }, description: 'Only these models, by id or exact name (from list_models). All of them when left out.', maxItems: 1000 };

// ---- the tools ---------------------------------------------------------------------------------

export const TOOLS = [
  {
    name: 'list_platforms',
    title: 'List platforms',
    description: 'Every platform Model Mover can copy from and to, and whether its keys are set in the server\'s environment. Call this first to see which pairs can be used.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_models',
    title: 'List models',
    description: 'The models on one platform, as a source: id, name and size. Only the user\'s own models (never purchases or likes). Results come in pages.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: sourceIds, description: 'The platform to list.' },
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
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'start_copy',
    title: 'Copy models',
    description: 'Starts copying models from one platform to another, in the background, and returns a job id at once; follow it with copy_status. A copy, never a move: nothing on the source is deleted or changed. Models already copied by an earlier run are skipped, so running it again is safe. New models arrive as drafts, unpublished or private unless settings.publish is true. Only one copy runs at a time. Ask the user before calling this.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', enum: sourceIds, description: 'Where the models are now.' },
        to: { type: 'string', enum: destinationIds, description: 'Where the copies go.' },
        models: modelsSchema,
        settings: settingsSchema,
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'copy_status',
    title: 'Copy status',
    description: 'How a copy is going: counts, bytes moved, and each failed model with what to do about it. Without a job id, lists every copy this server has run. wait_seconds waits for the copy to finish (up to 60 s) before answering, so you can poll less often.',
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
];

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

// ---- the server -------------------------------------------------------------------------------

/**
 * Creates the request handler. `send` receives each outgoing message (an object). Exposed for tests;
 * runMcpServer() wires it to stdio.
 */
export function createMcpServer({ env = process.env, outDir = env.MODELMOVER_OUT || join(homedir(), 'modelmover-export'), send, log = (text) => process.stderr.write(`${text}\n`) } = {}) {
  const redact = redactor(env);
  const jobs = new Map(); // job id → { id, pair, transfer, startedAt, error }
  let initialized = false;

  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });

  /** A tool result: the data as structuredContent, and the same as JSON text for older clients. */
  const result = (data, isError = false) => {
    const text = redact(JSON.stringify(data, null, 2));
    return { content: [{ type: 'text', text }], structuredContent: JSON.parse(text), ...(isError ? { isError: true } : {}) };
  };

  const argsFor = ({ from, to, settings = {} }) => {
    const args = { ...settings, out: outDir };
    if (from) args.from = from;
    if (to) args.to = to;
    for (const [name, [type]] of Object.entries(SETTINGS)) if (type === 'boolean' && args[name] === undefined) args[name] = false;
    return args;
  };

  const tools = {
    async list_platforms() {
      const platforms = platformIds.map((id) => {
        const p = PROVIDERS[id];
        const fields = Object.values(ENV_CREDENTIALS[id] ?? {}); // each field: the variables that can hold it
        let keys = fields.map((names) => names.join(' or '));
        let keysSet = fields.every((names) => names.some((name) => env[name]?.trim()));
        if (id === 'dropbox') {
          keys = ['DROPBOX_REFRESH_TOKEN and DROPBOX_APP_KEY (and DROPBOX_APP_SECRET), or DROPBOX_ACCESS_TOKEN'];
          keysSet = Boolean((env.DROPBOX_REFRESH_TOKEN?.trim() && env.DROPBOX_APP_KEY?.trim()) || env.DROPBOX_ACCESS_TOKEN?.trim());
        }
        return { id, name: p.name, summary: p.summary, source: p.capabilities.source ? p.asSource : null, destination: p.capabilities.destination ? p.asDestination : null, keys, keysSet };
      });
      return { platforms, note: 'Keys are read from the environment the MCP server runs in (see "Your keys" in the README, and docs/help/keys.md). Platforms with keysSet false need them added there, then the server restarted.' };
    },

    async list_models({ platform, settings, offset = 0, limit = 100 }) {
      const source = await connectSource(platform, argsFor({ from: platform, settings }), env);
      const models = await source.listModels();
      const page = models.slice(offset, offset + limit).map((m) => ({ id: m.sourceId, name: m.name, sizeBytes: m.sizeBytes ?? null, url: m.url ?? null, tags: m.tags ?? [], license: m.license ?? null }));
      return { platform: source.name, scope: source.scope ?? null, total: models.length, offset, models: page, nextOffset: offset + page.length < models.length ? offset + page.length : null };
    },

    async plan_copy({ from, to, models, settings }) {
      const pair = pickPair({ from, to });
      const args = { ...argsFor({ from, to, settings }), 'dry-run': true };
      const prepared = await prepareTransfer(pair, args, { env, log });
      const chosen = pickModels(prepared.models, models);
      const report = await prepared.transfer.dryRun(chosen, prepared.options);
      const rows = report.models.slice(0, 200).map((m) => ({ id: m.sourceId, name: m.name, sizeBytes: m.sizeBytes ?? null, action: { transfer: 'copy', skip: 'skip', fail: 'refuse' }[m.action], reason: m.reason, warnings: (m.warnings ?? []).map((w) => w.text) }));
      return {
        from: report.source,
        to: { ...report.destination, ...(prepared.library ? { library: prepared.library.name } : {}) },
        totals: report.totals,
        fields: report.fields,
        staysBehind: report.dropped,
        models: rows,
        ...(report.models.length > rows.length ? { more: report.models.length - rows.length } : {}),
        note: 'Nothing was downloaded or uploaded.',
      };
    },

    async start_copy({ from, to, models, settings }) {
      const running = [...jobs.values()].find((j) => j.transfer?.busy);
      if (running) throw new UsageError(`A copy is already running (${running.id}). Wait for it with copy_status, or stop it with stop_copy.`);
      const pair = pickPair({ from, to });
      const prepared = await prepareTransfer(pair, argsFor({ from, to, settings }), { env, log });
      const chosen = pickModels(prepared.models, models);
      // A copy stopped at a limit would carry on by itself later, and its models processing are still
      // followed: stop it, so two copies never write the same records (this one carries on its work).
      for (const j of jobs.values()) if (j.transfer.status === 'blocked') j.transfer.stop();
      const id = randomUUID();
      const job = { id, from: prepared.source.name, to: prepared.destination.name, transfer: prepared.transfer, startedAt: new Date().toISOString() };
      jobs.set(id, job);
      prepared.transfer.on('error', (error) => (job.error = error.message));
      await prepared.transfer.start(chosen, prepared.options);
      log(`Copy ${id}: ${chosen.length} models from ${job.from} to ${job.to}.`);
      return { job_id: id, ...status(job), next: 'Call copy_status with this job_id (wait_seconds up to 60) until status is done or blocked.' };
    },

    async copy_status({ job_id, wait_seconds = 0 }) {
      if (!job_id) return { copies: [...jobs.values()].map((j) => ({ job_id: j.id, from: j.from, to: j.to, startedAt: j.startedAt, status: j.transfer.summary().status })) };
      const job = jobs.get(job_id);
      if (!job) throw new UsageError(`No copy has the id ${job_id}. copy_status without a job_id lists them.`);
      if (wait_seconds > 0 && job.transfer.status === 'running') {
        await Promise.race([job.transfer.settled(), new Promise((r) => setTimeout(r, wait_seconds * 1000).unref?.())]);
      }
      return { job_id, ...status(job) };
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
    const failed = items.filter((i) => i.stage === 'failed').slice(0, 50).map((i) => ({ name: i.name, error: i.error?.explained ? `${i.error.explained.title}. ${i.error.explained.action}` : `${i.error?.code ?? 'ERROR'}: ${i.error?.message ?? 'failed'}` }));
    const done = s.status === 'done' || (!job.transfer.busy && s.counts.queued === 0 && !s.blocked);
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
      records: join(resolve(outDir), 'transfers.json'),
    };
  }

  async function callTool(id, params) {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
    let input;
    try {
      input = checkInput(tool.inputSchema, params.arguments);
    } catch (error) {
      if (error instanceof InvalidParams) return reply(id, result({ error: error.message }, true));
      throw error;
    }
    try {
      reply(id, result(await tools[tool.name](input)));
    } catch (error) {
      // Errors the model can act on (a missing key, a wrong folder, a refused token) come back as tool
      // results, so it can tell the user or try again; they are not protocol errors.
      log(redact(`${tool.name}: ${error.code ?? error.name}: ${error.message}`));
      reply(id, result({ error: error.message, ...(error.code ? { code: error.code } : {}) }, true));
    }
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
      return; // notifications/cancelled and others: nothing to answer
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
            'Model Mover copies a user\'s own 3D models between platforms (Sketchfab, Lepoly, Thingiverse, Google Drive, S3 and more). Start with list_platforms to see which have keys set. Before copying, run plan_copy and show the user what would happen; call start_copy only once they agree, then follow it with copy_status. Copies never delete or change anything on the source.',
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
export async function runMcpServer({ env = process.env } = {}) {
  // stdout is the protocol channel: anything printed by mistake would corrupt it.
  const toStderr = (...parts) => process.stderr.write(`${parts.map(String).join(' ')}\n`);
  console.log = toStderr;
  console.info = toStderr;
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const server = createMcpServer({ env, send: write });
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
}
