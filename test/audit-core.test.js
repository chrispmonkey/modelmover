// The transfer queue and the MCP server at their edges, against in-memory providers: a rate limit
// while a model processes, a retry while the last model processes, a stop followed at once by a
// resume, and the MCP server's guard against two copies writing the same records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from '../src/http.js';
import { Transfer } from '../src/transfer.js';
import { createMcpServer } from '../src/mcp.js';

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

function fakeSource(download) {
  return {
    id: 'fsrc',
    name: 'FakeSource',
    scope: 'me',
    account: { id: 'me' },
    capabilities: { source: true, formats: { out: ['glb'] } },
    download: download ?? (async () => ({ format: 'glb', main: 'a.glb', files: [{ path: 'a.glb', sizeBytes: 10 }] })),
  };
}

function fakeDestination({ upload, waitReady } = {}) {
  const dest = {
    id: 'fdst',
    name: 'FakeDest',
    scope: 'there',
    uploads: [],
    capabilities: { destination: true, idempotent: true, formats: { in: ['glb'] } },
    mapFields: () => ({ fields: [], warnings: [], payload: null }),
    upload:
      upload ??
      (async (pkg, model) => {
        dest.uploads.push(model.sourceId);
        return { id: `d-${model.sourceId}`, url: null, pending: true };
      }),
    waitReady: waitReady ?? (async () => ({ processing: 'ready' })),
  };
  return dest;
}

const model = (id) => ({ sourceId: id, name: `Model ${id}`, sizeBytes: 10, collections: [] });

const within = (promise, ms, what) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}: still not settled after ${ms} ms`)), ms).unref())]);

test('a rate limit while the last model processes: no hang, and the model is not sent twice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  try {
    let polls = 0;
    const destination = fakeDestination({
      waitReady: async () => {
        if (polls++ === 0) throw new ApiError('FakeDest', 429, 'RATE_LIMITED', 'Slow down.', { retryAfter: 0.05 });
        return { processing: 'ready' };
      },
    });
    const transfer = new Transfer({ source: fakeSource(), destination, stateDir: dir, concurrency: 1 });
    await transfer.start([model('m1')], { mapCollections: false });
    const summary = await within(transfer.settled(), 3000, 'the run');
    assert.equal(summary.status, 'done');
    assert.equal(summary.counts.done, 1);
    assert.deepEqual(destination.uploads, ['m1'], 'uploaded once: the copy already there is followed again, not sent again');
    const manifest = JSON.parse(await readFile(join(dir, 'transfers.json'), 'utf8'));
    assert.equal(Object.values(manifest.transfers)[0]['fdst|there'].state, 'done');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('retry while the last model still processes: the retried model moves and the run ends', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  try {
    const ready = deferred();
    let downloads = 0;
    const source = fakeSource(async (m) => {
      if (m.sourceId === 'bad' && downloads++ === 0) throw new ApiError('FakeSource', 500, 'SERVER_ERROR', 'Oops.');
      return { format: 'glb', main: 'a.glb', files: [{ path: 'a.glb', sizeBytes: 10 }] };
    });
    const destination = fakeDestination({ waitReady: () => ready.promise });
    const transfer = new Transfer({ source, destination, stateDir: dir, concurrency: 1 });
    await transfer.start([model('slow'), model('bad')], { mapCollections: false });
    // Wait until "bad" has failed and the one worker has gone, with "slow" still processing.
    for (let i = 0; i < 200 && !(transfer.items.get('fsrc|me|bad').stage === 'failed' && transfer.activeWorkers === 0); i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(transfer.items.get('fsrc|me|bad').stage, 'failed');
    transfer.retry();
    ready.resolve({ processing: 'ready' });
    const summary = await within(transfer.settled(), 3000, 'the run');
    assert.equal(summary.status, 'done');
    assert.equal(summary.counts.done, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop, then resume at once: a model whose step outlived the stop goes back to the queue, not to failed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  try {
    const gate = deferred();
    let calls = 0;
    // A download that doesn't watch the signal (it finishes what it started).
    const source = fakeSource(async () => {
      if (calls++ === 0) await gate.promise;
      return { format: 'glb', main: 'a.glb', files: [{ path: 'a.glb', sizeBytes: 10 }] };
    });
    const destination = fakeDestination({
      upload: async (pkg, m, { signal }) => {
        signal.throwIfAborted();
        destination.uploads.push(m.sourceId);
        return { id: `d-${m.sourceId}`, pending: false };
      },
    });
    const transfer = new Transfer({ source, destination, stateDir: dir, concurrency: 1 });
    await transfer.start([model('m1')], { mapCollections: false });
    await new Promise((r) => setTimeout(r, 10));
    transfer.stop();
    transfer.resume();
    gate.resolve();
    const summary = await within(transfer.settled(), 3000, 'the run');
    assert.equal(summary.counts.failed, 0, JSON.stringify([...transfer.items.values()].map((i) => i.error)));
    assert.equal(summary.counts.done, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop, then resume at once while a model processes: its record is kept, so it is not sent again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-audit-'));
  try {
    const gate = deferred();
    let polls = 0;
    // Processing that answers once more after the stop (its poll was already on its way).
    const destination = fakeDestination({
      waitReady: async (result, { signal }) => {
        if (polls++ === 0) {
          await gate.promise;
          signal.throwIfAborted();
        }
        return { processing: 'ready' };
      },
    });
    const transfer = new Transfer({ source: fakeSource(), destination, stateDir: dir, concurrency: 1 });
    await transfer.start([model('m1')], { mapCollections: false });
    for (let i = 0; i < 200 && transfer.items.get('fsrc|me|m1').stage !== 'processing'; i++) await new Promise((r) => setTimeout(r, 5));
    transfer.stop();
    transfer.resume();
    gate.resolve();
    const summary = await within(transfer.settled(), 3000, 'the run');
    assert.equal(summary.counts.done, 1);
    assert.deepEqual(destination.uploads, ['m1'], 'sent once');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- MCP ----------------------------------------------------------------------------------------

async function mcpWithFolders() {
  const dir = await mkdtemp(join(tmpdir(), 'mm-audit-mcp-'));
  await mkdir(join(dir, 'in'), { recursive: true });
  await writeFile(join(dir, 'in', 'stool.stl'), Buffer.alloc(40, 3));
  const sent = [];
  const logged = [];
  const server = createMcpServer({ env: { MODELMOVER_OUT: join(dir, 'state'), SOME_API_KEY: 'sekret-value-123' }, send: (m) => sent.push(m), log: (t) => logged.push(t) });
  let next = 0;
  const call = async (name, args) => {
    const id = ++next;
    await server.handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return sent.find((m) => m.id === id).result;
  };
  return { dir, server, call, logged };
}

test('MCP: a new copy stops an earlier one that waits to resume by itself, so two never write the same records', async () => {
  const { dir, server, call } = await mcpWithFolders();
  try {
    const settings = { 'from-dir': join(dir, 'in'), 'to-dir': join(dir, 'out') };
    const first = await call('start_copy', { from: 'local', to: 'local', settings });
    const job = server.jobs.get(first.structuredContent.job_id);
    await job.transfer.settled();
    // The first copy hit a daily limit and will carry on by itself later.
    job.transfer.setStatus('blocked');
    job.transfer.autoResumeTimer = setTimeout(() => job.transfer.resume(), 60_000);
    const second = await call('start_copy', { from: 'local', to: 'local', settings });
    assert.equal(second.isError, undefined, JSON.stringify(second.structuredContent));
    assert.equal(job.transfer.autoResumeTimer, null, 'the earlier copy no longer resumes by itself');
    assert.notEqual(job.transfer.status, 'blocked');
    await server.jobs.get(second.structuredContent.job_id).transfer.settled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MCP: a copy still organizing collections is not reported finished', async () => {
  const { dir, server, call } = await mcpWithFolders();
  try {
    const settings = { 'from-dir': join(dir, 'in'), 'to-dir': join(dir, 'out') };
    const started = await call('start_copy', { from: 'local', to: 'local', settings });
    const job = server.jobs.get(started.structuredContent.job_id);
    await job.transfer.settled();
    job.transfer.status = 'organizing';
    const status = await call('copy_status', { job_id: job.id });
    assert.equal(status.structuredContent.finished, false);
    job.transfer.status = 'done';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MCP: a key that shows up in an error is redacted in the log too, not only in the result', async () => {
  const { dir, call, logged } = await mcpWithFolders();
  try {
    const result = await call('list_models', { platform: 'local', settings: { 'from-dir': join(dir, 'sekret-value-123') } });
    assert.equal(result.isError, true);
    assert.doesNotMatch(result.content[0].text, /sekret-value-123/);
    assert.ok(logged.length, 'the error was logged');
    for (const line of logged) assert.doesNotMatch(line, /sekret-value-123/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
