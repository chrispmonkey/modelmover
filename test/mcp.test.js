// The MCP server, driven over stdio as a client would: handshake, tools, a real local → local copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { checkInput, redactor, TOOLS } from '../src/mcp.js';
import { checked } from './json-schema.js';

function startServer(env, cwd) {
  const child = spawn(process.execPath, [new URL('../bin/modelmover.js', import.meta.url).pathname, 'mcp'], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  const lines = [];
  createInterface({ input: child.stdout }).on('line', (line) => {
    lines.push(line);
    const message = JSON.parse(line); // every stdout line must be JSON-RPC
    waiting.get(message.id)?.(message);
  });
  let next = 0;
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);
  const raw = (text) =>
    new Promise((resolve) => {
      waiting.set(null, resolve);
      child.stdin.write(`${text}\n`);
    });
  const call = async (name, args) => checked(name, (await request('tools/call', { name, arguments: args })).result);
  const close = () => new Promise((resolve) => (child.once('exit', resolve), child.stdin.end()));
  return { request, notify, raw, call, close, lines };
}

test('MCP: handshake, tools, a practice run and a real copy, keys never shown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-mcp-'));
  try {
    for (const name of ['Rusty Barrel', 'Desk Lamp']) {
      await mkdir(join(dir, 'models'), { recursive: true });
      await writeFile(join(dir, 'models', `${name}.glb`), Buffer.from(`glTF ${name}`));
    }
    const secret = 'poly_this-is-a-secret-token';
    // MODELMOVER_NO_KEYCHAIN: the test never reads the keychain of the person running it.
    const env = { PATH: process.env.PATH, HOME: dir, POLYCAM_API_TOKEN: secret, MODELMOVER_OUT: join(dir, 'records'), MODELMOVER_NO_KEYCHAIN: '1' };
    const s = startServer(env, dir);

    const init = await s.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18', 'answers with the version the client asked for');
    assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
    assert.equal(init.result.serverInfo.name, 'modelmover');
    s.notify('notifications/initialized');

    const unknownVersion = await s.request('initialize', { protocolVersion: '1999-01-01', capabilities: {} });
    assert.equal(unknownVersion.result.protocolVersion, '2025-11-25', 'offers its latest when it doesn’t know the asked one');
    assert.deepEqual((await s.request('ping')).result, {});
    assert.equal((await s.request('resources/list')).error.code, -32601);
    assert.equal((await s.raw('{not json')).error.code, -32700);

    const { tools } = (await s.request('tools/list')).result;
    assert.deepEqual(tools.map((t) => t.name), ['list_platforms', 'list_accounts', 'list_models', 'get_sketchfab_scene', 'plan_copy', 'start_copy', 'copy_status', 'stop_copy', 'restore_downloads', 'list_phone_remotes', 'revoke_phone_remote']);
    assert.ok(tools.every((t) => t.inputSchema.type === 'object' && t.outputSchema?.type === 'object' && t.annotations && t.description), 'every tool has input and output schemas, annotations and a description');
    assert.equal(tools.find((t) => t.name === 'start_copy').annotations.readOnlyHint, false);
    const settingNames = Object.keys(tools.find((t) => t.name === 'start_copy').inputSchema.properties.settings.properties);
    assert.equal(settingNames.some((name) => /token|secret|password|key/i.test(name)), false, 'no tool takes a key');

    const platforms = await s.call('list_platforms', {});
    const polycam = platforms.structuredContent.platforms.find((p) => p.id === 'polycam');
    assert.equal(polycam.keysSet, true);
    assert.equal(platforms.structuredContent.platforms.find((p) => p.id === 'lepoly').keysSet, false);
    assert.equal(JSON.stringify(platforms).includes(secret), false);

    const bad = await s.call('list_models', { platform: 'local', settings: { 'from-dir': join(dir, 'models'), password: 'x' } });
    assert.equal(bad.isError, true, 'unknown settings are refused as a tool error the model can read');
    assert.match(bad.data.error, /password is not a known option/);

    const listed = await s.call('list_models', { platform: 'local', settings: { 'from-dir': join(dir, 'models') }, limit: 1 });
    assert.equal(listed.structuredContent.total, 2);
    assert.equal(listed.structuredContent.models.length, 1);
    assert.equal(listed.structuredContent.nextOffset, 1);

    const missingKey = await s.call('list_models', { platform: 'meshy' });
    assert.equal(missingKey.isError, true);
    assert.match(missingKey.data.error, /MESHY_API_KEY/);

    const settings = { 'from-dir': join(dir, 'models'), 'to-dir': join(dir, 'backup') };
    const plan = await s.call('plan_copy', { from: 'local', to: 'local', settings });
    assert.equal(plan.isError, undefined, JSON.stringify(plan));
    assert.equal(plan.structuredContent.totals.transfer, 2);
    assert.deepEqual(plan.structuredContent.models.map((m) => m.action), ['copy', 'copy']);
    assert.deepEqual(await readdir(join(dir, 'backup')).catch(() => []), [], 'the practice run copies nothing (connecting only checks the folder can be written)');

    const started = await s.call('start_copy', { from: 'local', to: 'local', settings, models: ['Desk Lamp'] });
    assert.equal(started.isError, undefined, JSON.stringify(started));
    const job = started.structuredContent.job_id;
    let status = (await s.call('copy_status', { job_id: job, wait_seconds: 10 })).structuredContent;
    assert.equal(status.status, 'done', JSON.stringify(status));
    assert.equal(status.counts.done, 1);
    assert.deepEqual(await readdir(join(dir, 'backup')), ['Desk-Lamp']);

    const again = await s.call('start_copy', { from: 'local', to: 'local', settings });
    status = (await s.call('copy_status', { job_id: again.structuredContent.job_id, wait_seconds: 10 })).structuredContent;
    assert.deepEqual([status.counts.done, status.counts.skipped], [1, 1], 'what arrived before is skipped');
    assert.equal((await s.call('copy_status', {})).structuredContent.copies.length, 2);
    assert.equal((await s.call('copy_status', { job_id: 'nope' })).isError, true);

    await s.close();
    assert.equal(s.lines.some((line) => line.includes(secret)), false, 'no key on stdout');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MCP: input checking and redaction', () => {
  const plan = TOOLS.find((t) => t.name === 'plan_copy').inputSchema;
  assert.throws(() => checkInput(plan, { from: 'local' }), /to is required/);
  assert.throws(() => checkInput(plan, { from: 'cgtrader', to: 'local' }), /must be one of/);
  assert.throws(() => checkInput(plan, { from: 'local', to: 'local', settings: { publish: 'yes' } }), /must be a boolean/);
  assert.throws(() => checkInput(plan, { from: 'local', to: 'local', models: 'a' }), /must be a list/);
  assert.doesNotThrow(() => checkInput(plan, { from: 'local', to: 'lepoly', settings: { library: 'x' } }));
  const redact = redactor({ HF_TOKEN: 'hf_abcdefgh', HOME: '/home/someone', S3_ACCESS_KEY_ID: 'AKIDEXAMPLE' });
  assert.equal(redact('token hf_abcdefgh at /home/someone, AKIDEXAMPLE'), 'token [redacted] at /home/someone, [redacted]');
});
