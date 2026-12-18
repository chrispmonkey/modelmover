// The MCP server's progress notifications and cancellation (MCP 2025-11-25: utilities/progress and
// utilities/cancellation), with a fake Transfer whose models arrive one every few milliseconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMcpServer } from '../src/mcp.js';
import { checked } from './json-schema.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A Transfer stand-in: start() queues `n` models, one of which is done every `stepMs`. */
function fakeTransfer(n, stepMs) {
  const items = new Map();
  let status = 'idle';
  let timer;
  const waiters = [];
  const startedAt = new Date().toISOString();
  let finishedAt = null;
  const settle = () => waiters.splice(0).forEach((resolve) => resolve(t.summary()));
  const t = {
    items,
    stops: 0,
    get status() {
      return status;
    },
    get busy() {
      return status === 'running';
    },
    on() {},
    async start(models) {
      for (const m of models) items.set(m.sourceId, { key: m.sourceId, name: m.name, stage: 'queued', sizeBytes: 100 });
      status = 'running';
      timer = setInterval(() => {
        const next = [...items.values()].find((i) => i.stage === 'queued');
        if (next) next.stage = 'done';
        if (![...items.values()].some((i) => i.stage === 'queued')) {
          clearInterval(timer);
          status = 'done';
          finishedAt = new Date().toISOString();
          settle();
        }
      }, stepMs);
    },
    stop() {
      t.stops++;
      clearInterval(timer);
      if (status === 'running') {
        status = 'paused';
        settle();
      }
    },
    settled: () => (['done', 'paused', 'blocked'].includes(status) ? Promise.resolve(t.summary()) : new Promise((r) => waiters.push(r))),
    summary() {
      const counts = { queued: 0, downloading: 0, uploading: 0, processing: 0, done: 0, failed: 0, skipped: 0 };
      for (const i of items.values()) counts[i.stage]++;
      return { status, blocked: null, total: items.size, counts, totalBytes: items.size * 100, downloadedBytes: counts.done * 100, uploadedBytes: counts.done * 100, startedAt, finishedAt };
    },
  };
  return t;
}

function server({ n = 10, stepMs = 40, sketchfab } = {}) {
  const sent = [];
  const transfers = [];
  const prepare = async () => {
    const transfer = fakeTransfer(n, stepMs);
    transfers.push(transfer);
    const models = Array.from({ length: n }, (_, i) => ({ sourceId: `m${i}`, name: `Model ${i}` }));
    return { source: { name: 'Local folder' }, destination: { name: 'Local folder' }, library: null, models, transfer, options: {} };
  };
  const s = createMcpServer({ env: {}, outDir: '/tmp/never-written', log: () => {}, prepare, sketchfab, send: (m) => sent.push({ at: Date.now(), ...m }) });
  let next = 0;
  /** Sends a tools/call; resolves with its response, or null if none came within `ms`. */
  const call = (name, args, { token, ms = 10_000 } = {}) => {
    const id = ++next;
    const answer = new Promise((resolve) => {
      const started = Date.now();
      const look = setInterval(() => {
        const r = sent.find((m) => m.id === id);
        if (r || Date.now() - started > ms) {
          clearInterval(look);
          resolve(r ? checked(name, r.result) : null);
        }
      }, 5);
    });
    s.handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, ...(token !== undefined ? { _meta: { progressToken: token } } : {}) } });
    return { id, answer };
  };
  const cancel = (requestId, reason) => s.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, ...(reason ? { reason } : {}) } });
  const progressOf = (token) => sent.filter((m) => m.method === 'notifications/progress' && m.params.progressToken === token);
  return { sent, transfers, call, cancel, progressOf, jobs: s.jobs };
}
const COPY = { from: 'local', to: 'local', settings: { 'from-dir': '/tmp/a', 'to-dir': '/tmp/b' } };

test('start_copy with a progressToken: increasing progress, at most four a second, all before the answer', async () => {
  const s = server({ n: 10, stepMs: 40 });
  const { id, answer } = s.call('start_copy', { ...COPY, wait_seconds: 10 }, { token: 'copy-1' });
  const r = await answer;
  assert.equal(r.isError, undefined, JSON.stringify(r));
  assert.equal(r.data.finished, true);
  assert.equal(r.data.counts.done, 10);
  const progress = s.progressOf('copy-1');
  assert.ok(progress.length >= 2, `${progress.length} notifications`);
  for (let i = 1; i < progress.length; i++) {
    assert.ok(progress[i].params.progress > progress[i - 1].params.progress, 'progress always increases');
    assert.ok(progress[i].at - progress[i - 1].at >= 240, `at most four a second (${progress[i].at - progress[i - 1].at} ms apart)`);
  }
  assert.ok(progress.every((p) => p.params.total === 10 && typeof p.params.message === 'string'));
  assert.equal(progress.at(-1).params.progress, 10, 'the last one says all arrived');
  const answeredAt = s.sent.findIndex((m) => m.id === id);
  assert.ok(s.sent.findLastIndex((m) => m.method === 'notifications/progress') < answeredAt, 'none after the answer');

  // Without a token: no notifications, and without wait_seconds the answer comes at once.
  const quick = await s.call('start_copy', COPY).answer;
  assert.equal(quick.data.finished, false);
  assert.equal(s.sent.filter((m) => m.method === 'notifications/progress' && m.params.progressToken !== 'copy-1').length, 0);
});

test('cancelling a start_copy that waits stops the copy as stop_copy does, and nothing is answered', async () => {
  const s = server({ n: 50, stepMs: 30 });
  const { id, answer } = s.call('start_copy', { ...COPY, wait_seconds: 30 }, { token: 7, ms: 1000 });
  await sleep(200);
  s.cancel(id, 'the user changed their mind');
  const cancelledAt = s.sent.length;
  assert.equal(await s.call('copy_status', {}).answer.then((r) => r.data.copies.length), 1);
  await sleep(400);
  const response = await answer;
  assert.equal(response, null, 'no response for a cancelled request');
  assert.equal(s.sent.slice(cancelledAt).some((m) => m.method === 'notifications/progress' && m.params.progressToken === 7), false, 'no progress after the cancel');
  const [transfer] = s.transfers;
  assert.equal(transfer.stops, 1, 'stopped through the same path as stop_copy');
  const job = [...s.jobs.keys()][0];
  const status = (await s.call('copy_status', { job_id: job }).answer).data;
  assert.deepEqual([status.status, status.finished, status.stoppedBy], ['paused', true, 'cancelled']);
  assert.ok(status.counts.done > 0 && status.counts.done < 50, 'what arrived stays; the rest waits');

  // Cancels for unknown, finished or already-cancelled requests are ignored.
  s.cancel(id);
  s.cancel(9999);
  s.cancel(undefined);
  const again = await s.call('stop_copy', { job_id: job }).answer;
  assert.equal(again.data.status, 'paused');
});

test('cancelling a copy_status wait only stops the wait: the copy carries on', async () => {
  const s = server({ n: 15, stepMs: 30 });
  const started = await s.call('start_copy', COPY).answer;
  const { id, answer } = s.call('copy_status', { job_id: started.data.job_id, wait_seconds: 30 }, { token: 'wait', ms: 300 });
  await sleep(120);
  s.cancel(id);
  assert.equal(await answer.then(() => s.sent.find((m) => m.id === id)), undefined);
  assert.equal(s.transfers[0].stops, 0);
  const done = await s.call('copy_status', { job_id: started.data.job_id, wait_seconds: 10 }).answer;
  assert.deepEqual([done.data.status, done.data.counts.done], ['done', 15]);
});

test('cancelling a read: nothing is answered and its request to the platform is aborted', async () => {
  let signal;
  const sketchfab = () => ({
    viewerOptions: (uid, options) =>
      new Promise((resolve, reject) => {
        signal = options.signal;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });
  const s = createMcpServer({ env: { SKETCHFAB_API_TOKEN: 'sf-token-value-123' }, log: () => {}, sketchfab, send: (m) => sent.push(m) });
  const sent = [];
  s.handle({ jsonrpc: '2.0', id: 'r1', method: 'tools/call', params: { name: 'get_sketchfab_scene', arguments: { uid: 'a'.repeat(32) }, _meta: { progressToken: 'scene' } } });
  await sleep(30);
  s.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'r1' } });
  await sleep(50);
  assert.equal(signal.aborted, true);
  assert.equal(sent.some((m) => m.id === 'r1'), false);
  assert.ok(sent.filter((m) => m.method === 'notifications/progress').length <= 1);
});
