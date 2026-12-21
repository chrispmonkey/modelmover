// One app per user: the runtime file (user-only, pid + port + token), checked before it is used, and
// the CLI opening the running app instead of starting a second copy (--new starts one anyway).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { answers, findRunning, isAlive, parseRuntime, privateFile, readRuntime, removeRuntimeSync, runtimePath, writeRuntime } from '../src/runtime.js';

const BIN = fileURLToPath(new URL('../bin/modelmover.js', import.meta.url));
const TOKEN = 'runtime-test-secret-abcdefghijklmnopqrstuvwxyz012345';
const POSIX = process.platform !== 'win32';
const DEAD = 2 ** 22 + 12345; // above every pid_max default: no such process

async function scratch(work) {
  const dir = await mkdtemp(join(tmpdir(), 'mm-runtime-'));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('runtimePath: running.json in the state folder', () => {
  assert.equal(runtimePath('/x/Model Mover'), join('/x/Model Mover', 'running.json'));
});

test('parseRuntime accepts only a whole record', () => {
  assert.deepEqual(parseRuntime(JSON.stringify({ pid: 12, port: 4949, token: TOKEN, startedAt: 'now' })), { pid: 12, port: 4949, token: TOKEN, startedAt: 'now' });
  for (const bad of ['', 'null', '[]', '{"pid":1,"port":4949}', JSON.stringify({ pid: -1, port: 4949, token: TOKEN }), JSON.stringify({ pid: 1, port: 70000, token: TOKEN }), JSON.stringify({ pid: 1, port: 4949, token: 'a b' }), JSON.stringify({ pid: 1.5, port: 4949, token: TOKEN })]) {
    assert.equal(parseRuntime(bad), null, bad);
  }
});

test('writeRuntime: mode 0600 in a 0700 folder, read back whole', { skip: !POSIX && 'POSIX modes' }, async () => {
  await scratch(async (dir) => {
    const path = runtimePath(join(dir, 'state'));
    await writeRuntime(path, { pid: 4242, port: 47420, token: TOKEN });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(join(dir, 'state'))).mode & 0o777, 0o700);
    const { record } = await readRuntime(path);
    assert.equal(record.pid, 4242);
    assert.equal(record.port, 47420);
    assert.equal(record.token, TOKEN);
    // Written again: replaced whole, no temporary file left.
    await writeRuntime(path, { pid: 4243, port: 47421, token: TOKEN });
    assert.equal((await readRuntime(path)).record.pid, 4243);
    const { readdir } = await import('node:fs/promises');
    assert.deepEqual(await readdir(join(dir, 'state')), ['running.json']);
    await assert.rejects(writeRuntime(path, { pid: 1, port: 0, token: TOKEN }));
  });
});

test('a runtime file others can read, or a link, is not trusted', { skip: !POSIX && 'POSIX modes' }, async () => {
  await scratch(async (dir) => {
    const path = runtimePath(dir);
    await writeFile(path, JSON.stringify({ pid: process.pid, port: 47420, token: TOKEN }), { mode: 0o644 });
    await chmod(path, 0o644);
    assert.deepEqual(await readRuntime(path), { unsafe: true });
    await chmod(path, 0o600);
    assert.ok((await readRuntime(path)).record);
    const link = join(dir, 'link.json');
    await symlink(path, link);
    assert.deepEqual(await readRuntime(link), { unsafe: true });
    // Another user's file.
    const { lstat } = await import('node:fs/promises');
    assert.equal(privateFile(await lstat(path), { uid: process.getuid() + 1 }), false);
    assert.equal(privateFile(await lstat(path), { uid: process.getuid() }), true);
  });
});

test('isAlive: this process yes, a pid nobody has no', () => {
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(DEAD), false);
});

test('findRunning: a dead process’s file is stale and removed; an unreadable one too', async () => {
  await scratch(async (dir) => {
    const path = runtimePath(dir);
    await writeRuntime(path, { pid: DEAD, port: 47420, token: TOKEN });
    assert.equal(await findRunning(path, { probe: async () => true }), null);
    assert.equal(existsSync(path), false);
    await writeFile(path, '{not json', { mode: 0o600 });
    assert.equal(await findRunning(path), null);
    assert.equal(existsSync(path), false);
    assert.equal(await findRunning(path), null, 'no file: nothing runs');
  });
});

test('findRunning: alive but not answering is not used, and the file is left', async () => {
  await scratch(async (dir) => {
    const path = runtimePath(dir);
    await writeRuntime(path, { pid: 4242, port: 47420, token: TOKEN });
    assert.equal(await findRunning(path, { alive: () => true, probe: async () => false }), null);
    assert.ok(existsSync(path));
    // Its own file is never "another app".
    assert.equal(await findRunning(path, { alive: () => true, probe: async () => true, self: 4242 }), null);
    const found = await findRunning(path, { alive: () => true, probe: async () => true });
    assert.equal(found.port, 47420);
    assert.equal(found.link, `http://localhost:47420/?token=${TOKEN}`);
  });
});

test('answers: only a Model Mover app that knows the token', async () => {
  await scratch(async (dir) => {
    const app = createApp({ outDir: dir, recordsDir: dir, env: {}, sessionToken: TOKEN });
    const { server, port } = await app.listen(47422);
    try {
      assert.equal(await answers(port, TOKEN), true);
      assert.equal(await answers(port, `${TOKEN}x`), false);
      // A port nothing listens on.
      server.close();
      await new Promise((r) => server.once('close', r));
      assert.equal(await answers(port, TOKEN), false);
    } finally {
      server.close();
    }
  });
});

test('removeRuntimeSync removes only this process’s own file', async () => {
  await scratch(async (dir) => {
    const path = runtimePath(dir);
    await writeRuntime(path, { pid: 4242, port: 47420, token: TOKEN });
    assert.equal(removeRuntimeSync(path, 4243), false);
    assert.ok(existsSync(path));
    assert.equal(removeRuntimeSync(path, 4242), true);
    assert.equal(existsSync(path), false);
    assert.equal(removeRuntimeSync(path, 4242), false, 'already gone');
  });
});

// ---- the CLI ------------------------------------------------------------------------------------

/** Starts `modelmover` with a scratch home and state folder, no keychain, no browser. */
function start(dir, args) {
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, MODELMOVER_STATE_DIR: join(dir, 'state'), MODELMOVER_NO_KEYCHAIN: '1' };
  const child = spawn(process.execPath, [BIN, '--no-open', '--out', join(dir, 'out'), ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  const until = (pattern, ms = 15000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${pattern}; got:\n${output}`)), ms);
      const check = () => {
        if (pattern.test(output)) {
          clearTimeout(timer);
          resolve(output);
        }
      };
      child.stdout.on('data', check);
      child.stderr.on('data', check);
      exited.then(() => setTimeout(check, 10));
      check();
    });
  return { child, exited, until, output: () => output };
}

test('modelmover: a second start opens the running one; --new starts another; the file goes on exit', { timeout: 60000 }, async () => {
  await scratch(async (dir) => {
    const path = runtimePath(join(dir, 'state'));
    const first = start(dir, ['--port', '47423']);
    try {
      await first.until(/is running/);
      const port = Number(first.output().match(/localhost:(\d+)\/\?token=/)[1]);
      assert.ok(port >= 47423 && port < 47430, `port ${port}`);
      // The runtime file: this process, its port and its token, user-only.
      const { record } = await readRuntime(path);
      assert.equal(record.pid, first.child.pid);
      assert.equal(record.port, port);
      assert.ok(first.output().includes(encodeURIComponent(record.token)));
      if (POSIX) assert.equal((await stat(path)).mode & 0o777, 0o600);

      // A second start: no second app, it points at the first one and exits.
      const second = start(dir, []);
      assert.deepEqual(await second.exited, { code: 0, signal: null });
      const said = second.output();
      assert.match(said, new RegExp(`already running on port ${port}`));
      assert.match(said, /--new/);
      assert.ok(said.includes(`localhost:${port}/?token=`), 'with --no-open, the running app’s link');

      // --new: a second app on the next free port; the file still names the first.
      const third = start(dir, ['--new', '--port', '47423']);
      try {
        await third.until(/is running/);
        assert.doesNotMatch(third.output(), /already running/);
        const thirdPort = Number(third.output().match(/localhost:(\d+)\/\?token=/)[1]);
        assert.notEqual(thirdPort, port);
        assert.equal((await readRuntime(path)).record.pid, first.child.pid);
      } finally {
        third.child.kill('SIGTERM');
        await third.exited;
      }
      assert.equal((await readRuntime(path)).record?.pid, first.child.pid, 'the --new copy left the first one’s file');

      // Stopping the first removes its file.
      first.child.kill('SIGTERM');
      await first.exited;
      assert.equal(existsSync(path), false);
    } finally {
      if (first.child.exitCode === null && first.child.signalCode === null) first.child.kill('SIGKILL');
    }
  });
});

test('modelmover: a stale runtime file (process gone) is ignored and replaced', { timeout: 60000 }, async () => {
  await scratch(async (dir) => {
    const path = runtimePath(join(dir, 'state'));
    await writeRuntime(path, { pid: DEAD, port: 47429, token: TOKEN });
    const app = start(dir, ['--port', '47426']);
    try {
      await app.until(/is running/);
      assert.doesNotMatch(app.output(), /already running/);
      const { record } = await readRuntime(path);
      assert.equal(record.pid, app.child.pid);
      assert.notEqual(record.token, TOKEN);
    } finally {
      app.child.kill('SIGTERM');
      await app.exited;
    }
    assert.equal(existsSync(path), false);
  });
});

test('the CLI help lists --new', async () => {
  const source = await readFile(BIN, 'utf8');
  assert.match(source, /--new\s+Start another copy of the app/);
});
