// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Saving keys in the operating system's own secure store, only when the user asks for it.
//
// No npm dependencies: each system's own command-line tool does the work, started with an argument
// list (never through a shell), with a time limit, and never with a secret in its arguments.
//
//   macOS    /usr/bin/security, the login keychain. Writing runs `security -i`, which reads its
//            commands from stdin; the command carries the secret as hex (-X), so it never appears in
//            the process list. (`-w` as the last argument also reads stdin, but it asks twice and
//            stored an empty password when fed from a pipe, so it isn't used.) Reading parses the
//            `password:` line of `find-generic-password -g`, which says whether the value is a quoted
//            string or hex; `-w` alone prints some values as hex with nothing to tell them apart.
//   Windows  Credential Manager (generic credentials, this user, this computer), through PowerShell
//            and the CredRead / CredWrite / CredDelete functions of advapi32. The script itself is in
//            the arguments (-EncodedCommand) and holds no secret; the request, secret included, goes
//            on stdin as base64, and a read comes back on stdout as base64.
//   Linux    secret-tool (libsecret, the Secret Service: GNOME Keyring, KWallet…). `store` reads the
//            secret from stdin; `lookup` prints it. A single trailing newline is dropped when reading,
//            as some versions add one; saved keys are trimmed, so none ends with a newline.
//
// What is stored, all under the service name "Model Mover". Several accounts per platform can be
// saved (three Sketchfab accounts, two Dropboxes), each under a random, stable id (acct-…):
//   <accountId>:<field>    one item per secret field (an API key, a client secret…), the value as is
//   index                  JSON: every saved account, with its platform, nickname, who it is (a user
//                          name or id, when the platform says), its fields that aren't secret (an
//                          access key id, a bucket, an endpoint, a region), which secret fields it
//                          has, and when it was saved. Listing needs this one read, and no search of
//                          the whole keychain. It is in the keychain too, not in a file. One item
//                          holds about 1,000 characters (a `security -i` line is 4 KB, as hex; a
//                          Credential Manager blob 2,560 bytes, as UTF-16), so a longer list is
//                          written in parts, index-<generation>-<n>, and `index` then holds only
//                          { parts, gen }. The parts go first and the head last, so a write cut short
//                          leaves the list as it was.
//
// Nothing here throws into its callers: every call resolves with { ok, … } and, when something went
// wrong, an `error` in plain English that never contains a secret or the tool's raw output.

import { spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

export const SERVICE = 'Model Mover';
const INDEX = 'index';
const ID = /^[a-z0-9-]{1,32}$/; // a provider
const ACCOUNT = /^acct-[a-z0-9]{6,32}$/; // a saved account
const FIELD = /^[A-Za-z0-9_]{1,64}$/;
const SERVICE_NAME = /^[A-Za-z0-9 ._-]{1,64}$/;
const MAX_OUTPUT = 1 << 20;
const SECRET_NAME = /(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL)/i;
const PART = 1000; // characters of the index per item (ASCII: see above)
const SECURITY_LINE = 4000; // `security -i` cuts a command line at 4,096 bytes, silently
const CRED_BLOB = 2560; // the largest Credential Manager secret, in bytes (UTF-16)

/** Where saved keys go, said the way the page says it ("Saved in your Mac's Keychain"). */
const WHERE = {
  darwin: { where: 'in your Mac’s Keychain', store: 'the macOS Keychain' },
  win32: { where: 'in Windows Credential Manager', store: 'Windows Credential Manager' },
  linux: { where: 'in your system keyring', store: 'the system keyring (Secret Service)' },
};

/** Whether saving keys is turned off for this run (`--no-keychain` or MODELMOVER_NO_KEYCHAIN=1). */
export const keychainDisabled = (env = process.env, argv = []) => argv.includes('--no-keychain') || /^(1|true|yes)$/i.test(String(env.MODELMOVER_NO_KEYCHAIN ?? '').trim());

/**
 * Runs a program with an argument list and optional stdin. Resolves, never rejects, with
 * { code, stdout, stderr } or { missing: true } (no such program) or { timedOut: true }.
 */
export function runTool(spawn, command, args, { input, timeoutMs, env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...(env ? { env } : {}) });
    } catch (error) {
      return resolve(error?.code === 'ENOENT' ? { missing: true } : { code: -1, stdout: '', stderr: '' });
    }
    const out = [];
    const err = [];
    let size = 0;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      finish({ timedOut: true });
    }, timeoutMs);
    // Not unref'd: it is cleared the moment the tool answers, and it must still fire when nothing else
    // (a stuck tool whose handle has gone, a fake in tests) keeps the process alive.
    const collect = (into) => (chunk) => {
      size += chunk.length;
      if (size <= MAX_OUTPUT) into.push(Buffer.from(chunk));
    };
    child.stdout?.on('data', collect(out));
    child.stderr?.on('data', collect(err));
    child.on('error', (error) => finish(error?.code === 'ENOENT' ? { missing: true } : { code: -1, stdout: '', stderr: '' }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    // A tool that exits before reading stdin closes the pipe: that is its answer, not a crash.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
}

// ---- macOS ---------------------------------------------------------------------------------------

const SECURITY = '/usr/bin/security';
const hex = (text) => Buffer.from(text, 'utf8').toString('hex');

/** The value of `find-generic-password -g`'s "password:" line: 0x<hex> "…", or "…", or nothing. */
export function parseSecurityPassword(stderr) {
  const line = String(stderr).split('\n').find((l) => l.startsWith('password:'));
  if (line === undefined) return null;
  const rest = line.slice('password:'.length).trim();
  const asHex = rest.match(/^0x([0-9A-Fa-f]*)(\s|$)/);
  if (asHex) return Buffer.from(asHex[1], 'hex').toString('utf8');
  if (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) return rest.slice(1, -1);
  return rest === '' ? '' : null;
}

function macBackend({ run, service }) {
  return {
    tool: SECURITY,
    async probe() {
      const r = await run(SECURITY, ['default-keychain']);
      return r.missing ? { ok: false, missing: true } : r.timedOut ? { ok: false, timedOut: true } : { ok: r.code === 0, code: r.code };
    },
    async get(account) {
      const r = await run(SECURITY, ['find-generic-password', '-s', service, '-a', account, '-g']);
      if (r.missing || r.timedOut) return r;
      if (r.code === 44) return { ok: true, value: null }; // not found
      if (r.code !== 0) return { code: r.code };
      const value = parseSecurityPassword(r.stderr);
      return value === null ? { code: 'UNREADABLE' } : { ok: true, value };
    },
    async set(account, value) {
      // One command on stdin. The names are checked to be plain words, so quoting them is enough;
      // the secret goes as hex, which needs no quoting at all.
      const command = `add-generic-password -U -s "${service}" -a "${account}" -l "${service}" -D "API key" -X ${hex(value)}\n`;
      // A longer line would be saved cut short, with no error: refuse it instead.
      if (Buffer.byteLength(command) > SECURITY_LINE) return { code: 'TOO_LONG' };
      const r = await run(SECURITY, ['-i'], { input: command });
      if (r.missing || r.timedOut) return r;
      return r.code === 0 ? { ok: true } : { code: r.code };
    },
    async remove(account) {
      const r = await run(SECURITY, ['delete-generic-password', '-s', service, '-a', account]);
      if (r.missing || r.timedOut) return r;
      return r.code === 0 || r.code === 44 ? { ok: true } : { code: r.code };
    },
  };
}

// ---- Windows -------------------------------------------------------------------------------------

// Reads one JSON request from stdin: { op: 'probe' | 'get' | 'set' | 'remove', target, value (base64
// of UTF-8) }. Exit 0 done (a read prints base64 of UTF-8), 3 not found, 1 anything else. The secret
// is stored as UTF-16, as Credential Manager and other programs expect.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $req = [Console]::In.ReadToEnd() | ConvertFrom-Json
  if ($req.op -eq 'probe') { exit 0 }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ModelMoverCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWrite(ref CREDENTIAL c, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredRead(string target, int type, int flags, out IntPtr c);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static int Write(string target, string user, byte[] blob) {
    var c = new CREDENTIAL(); c.Type = 1; c.TargetName = target; c.UserName = user; c.Persist = 2;
    c.CredentialBlobSize = blob.Length; c.CredentialBlob = Marshal.AllocHGlobal(Math.Max(blob.Length, 1));
    try { Marshal.Copy(blob, 0, c.CredentialBlob, blob.Length); return CredWrite(ref c, 0) ? 0 : Marshal.GetLastWin32Error(); }
    finally { for (int i = 0; i < blob.Length; i++) Marshal.WriteByte(c.CredentialBlob, i, 0); Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static byte[] Read(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) { int e = Marshal.GetLastWin32Error(); if (e == 1168) return null; throw new System.ComponentModel.Win32Exception(e); }
    try { var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL)); var b = new byte[c.CredentialBlobSize]; if (b.Length > 0) Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return b; }
    finally { CredFree(p); }
  }
  public static int Delete(string target) { if (CredDelete(target, 1, 0)) return 0; int e = Marshal.GetLastWin32Error(); return e == 1168 ? 0 : e; }
}
'@
  if ($req.op -eq 'get') {
    $b = [ModelMoverCred]::Read($req.target)
    if ($null -eq $b) { exit 3 }
    [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Text.Encoding]::Unicode.GetString($b))))
    exit 0
  }
  if ($req.op -eq 'set') {
    $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($req.value))
    $code = [ModelMoverCred]::Write($req.target, $req.user, [Text.Encoding]::Unicode.GetBytes($text))
    if ($code -ne 0) { exit 1 }
    exit 0
  }
  if ($req.op -eq 'remove') { if ([ModelMoverCred]::Delete($req.target) -ne 0) { exit 1 }; exit 0 }
  exit 1
} catch { exit 1 }
`;
const encodedCommand = (script) => Buffer.from(script, 'utf16le').toString('base64');

function windowsBackend({ run, service, env }) {
  const root = env.SystemRoot || env.windir || 'C:\\Windows';
  const powershell = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand(WINDOWS_SCRIPT)];
  const call = (request) => run(powershell, args, { input: JSON.stringify(request) });
  const target = (account) => `${service}/${account}`;
  return {
    tool: 'PowerShell',
    async probe() {
      const r = await call({ op: 'probe' });
      return r.missing ? { ok: false, missing: true } : r.timedOut ? { ok: false, timedOut: true } : { ok: r.code === 0, code: r.code };
    },
    async get(account) {
      const r = await call({ op: 'get', target: target(account) });
      if (r.missing || r.timedOut) return r;
      if (r.code === 3) return { ok: true, value: null };
      if (r.code !== 0) return { code: r.code };
      return { ok: true, value: Buffer.from(r.stdout.trim(), 'base64').toString('utf8') };
    },
    async set(account, value) {
      if (Buffer.byteLength(value, 'utf16le') > CRED_BLOB) return { code: 'TOO_LONG' };
      const r = await call({ op: 'set', target: target(account), user: account, value: Buffer.from(value, 'utf8').toString('base64') });
      if (r.missing || r.timedOut) return r;
      return r.code === 0 ? { ok: true } : { code: r.code };
    },
    async remove(account) {
      const r = await call({ op: 'remove', target: target(account) });
      if (r.missing || r.timedOut) return r;
      return r.code === 0 ? { ok: true } : { code: r.code };
    },
  };
}

// ---- Linux ---------------------------------------------------------------------------------------

function linuxBackend({ run, service }) {
  const attrs = (account) => ['service', service, 'account', account];
  return {
    tool: 'secret-tool',
    async probe() {
      // A lookup of something that isn't there: exit 1 and nothing said when the Secret Service
      // answers; an error message when there is none (no keyring daemon, no D-Bus session).
      const r = await run('secret-tool', ['lookup', ...attrs('probe')]);
      if (r.missing || r.timedOut) return { ok: false, ...r };
      return { ok: r.code === 0 || (r.code === 1 && !r.stderr.trim()), code: r.code };
    },
    async get(account) {
      const r = await run('secret-tool', ['lookup', ...attrs(account)]);
      if (r.missing || r.timedOut) return r;
      if (r.code === 1 && !r.stderr.trim()) return { ok: true, value: null };
      if (r.code !== 0) return { code: r.code };
      return { ok: true, value: r.stdout.replace(/\n$/, '') };
    },
    async set(account, value) {
      const r = await run('secret-tool', ['store', '--label', `${service} (${account})`, ...attrs(account)], { input: value });
      if (r.missing || r.timedOut) return r;
      return r.code === 0 ? { ok: true } : { code: r.code };
    },
    async remove(account) {
      const r = await run('secret-tool', ['clear', ...attrs(account)]);
      if (r.missing || r.timedOut) return r;
      return r.code === 0 || r.code === 1 ? { ok: true } : { code: r.code };
    },
  };
}

const BACKENDS = { darwin: macBackend, win32: windowsBackend, linux: linuxBackend };

// ---- the keychain --------------------------------------------------------------------------------

/**
 * The keychain for this computer.
 *   platform   process.platform (tests pick one)
 *   spawn      child_process.spawn, or a fake with the same shape (tests)
 *   service    the service name items are saved under ("Model Mover"; tests use another)
 *   timeoutMs  how long one call to the system tool may take
 *   disabled   true: nothing is read or saved, and available() is false
 */
export function createKeychain({ platform = process.platform, spawn = nodeSpawn, service = SERVICE, timeoutMs = 15000, disabled = false, env = process.env } = {}) {
  if (!SERVICE_NAME.test(service)) throw new Error('A keychain service name is letters, digits, spaces, dots, underscores and hyphens.');
  const words = WHERE[platform] ?? { where: 'on this computer', store: 'the system keychain' };
  const make = BACKENDS[platform];
  // The tools get this environment without anything key-like in it (a .env file's keys are in ours).
  const toolEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET_NAME.test(name)));
  const run = (command, args, options = {}) => runTool(spawn, command, args, { timeoutMs, env: toolEnv, ...options });
  const backend = make && !disabled ? make({ run, service, env }) : null;
  const seconds = Math.round(timeoutMs / 1000);

  /** A failed call, in plain English. Never the tool's own output, which could echo what it was given. */
  function explain(r, doing) {
    if (r?.missing) return `${words.store} can’t be used: ${backend?.tool ?? 'its tool'} isn’t on this computer.`;
    if (r?.code === 'TOO_LONG') return `This key is too long for ${words.store}, so it wasn’t saved. It is kept in memory only.`;
    if (r?.timedOut) return `${words.store} didn’t answer within ${seconds} seconds while ${doing}. It may be locked, or waiting for you to allow access.`;
    // `security` exits with the low byte of the Keychain's error: 36 is errSecInteractionNotAllowed,
    // 51 errSecAuthFailed.
    if (platform === 'darwin' && r?.code === 36) return `The Keychain is locked and can’t ask for your password here (as over SSH), so nothing was ${doing.startsWith('saving') ? 'saved' : 'read'}.`;
    if (platform === 'darwin' && r?.code === 51) return 'The Keychain didn’t allow it: access was denied, or the password wasn’t accepted.';
    return `${words.store} refused while ${doing} (code ${r?.code ?? 'unknown'}).`;
  }

  // One call at a time: the index is read, changed and written back.
  let queue = Promise.resolve();
  const serial = (work) => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };
  const safely = (work) => serial(async () => {
    try {
      return await work();
    } catch (error) {
      return { ok: false, error: `Something went wrong with ${words.store}: ${error?.message ?? error}` };
    }
  });

  let availability = null;
  async function available() {
    if (!backend) return false;
    availability ??= backend.probe().then((r) => Boolean(r.ok), () => false);
    return availability;
  }

  // The parts the index is written in now ({ gen, parts }), from the last read: removed once replaced.
  let written = null;
  const partName = (gen, i) => `${INDEX}-${gen}-${i}`;
  const headOf = (value) => {
    try {
      const head = JSON.parse(value);
      return head && !head.accounts && /^[a-f0-9]{8}$/.test(String(head.gen)) && Number.isInteger(head.parts) && head.parts > 0 && head.parts <= 1000 ? { gen: head.gen, parts: head.parts } : null;
    } catch {
      return null;
    }
  };

  async function readIndex() {
    written = null;
    const r = await backend.get(INDEX);
    if (!r.ok) return { ok: false, error: explain(r, 'reading the list of saved accounts') };
    const empty = { v: 2, accounts: {} };
    if (!r.value) return { ok: true, index: empty };
    let text = r.value;
    const head = headOf(text);
    if (head) {
      written = head;
      text = '';
      for (let i = 1; i <= head.parts; i++) {
        const part = await backend.get(partName(head.gen, i));
        if (!part.ok) return { ok: false, error: explain(part, 'reading the list of saved accounts') };
        if (part.value === null) return { ok: true, index: empty };
        text += part.value;
      }
    }
    try {
      const index = JSON.parse(text);
      return { ok: true, index: index && typeof index.accounts === 'object' && index.accounts ? index : empty };
    } catch {
      return { ok: true, index: empty };
    }
  }

  /** Writes the index: in one item when it fits, else in parts under a new generation, then the head. */
  async function writeIndex(index) {
    // ASCII only (\u escapes), so a character is a byte on every system and the parts are exact.
    const text = JSON.stringify(index).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const old = written;
    let head = null;
    if (text.length <= PART) {
      const w = await backend.set(INDEX, text);
      if (!w.ok) return w;
    } else {
      head = { gen: randomBytes(4).toString('hex'), parts: Math.ceil(text.length / PART) };
      for (let i = 1; i <= head.parts; i++) {
        const w = await backend.set(partName(head.gen, i), text.slice((i - 1) * PART, i * PART));
        if (!w.ok) {
          for (let j = 1; j <= i; j++) await backend.remove(partName(head.gen, j));
          return w;
        }
      }
      const w = await backend.set(INDEX, JSON.stringify({ v: 2, gen: head.gen, parts: head.parts }));
      if (!w.ok) {
        for (let j = 1; j <= head.parts; j++) await backend.remove(partName(head.gen, j));
        return w;
      }
    }
    written = head;
    if (old) for (let i = 1; i <= old.parts; i++) await backend.remove(partName(old.gen, i));
    return { ok: true };
  }

  const unavailable = () => ({ ok: false, error: backend ? `${words.store} isn’t available on this computer.` : disabled ? 'Saving keys is turned off for this run.' : 'This computer has no keychain Model Mover can use.' });
  const publicEntry = (id, e) => ({ id, provider: e.provider, label: e.label ?? null, who: e.who ?? null, savedAt: e.savedAt ?? null });
  const validEntry = ([id, e]) => ACCOUNT.test(id) && e && ID.test(String(e.provider));

  return {
    platform,
    where: words.where,
    store: words.store,
    available,

    /** The saved accounts: [{ id, provider, label, who, savedAt }], newest first. Never a value. */
    list: () =>
      safely(async () => {
        if (!(await available())) return { ...unavailable(), accounts: [] };
        const read = await readIndex();
        if (!read.ok) return { ...read, accounts: [] };
        const accounts = Object.entries(read.index.accounts).filter(validEntry).map(([id, e]) => publicEntry(id, e));
        return { ok: true, accounts: accounts.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt))) };
      }),

    /**
     * Saves one account: { id (made when missing), provider, label, who, credentials, plain }. `plain`
     * names the fields that aren't secret: they go in the index with the account; each other field is
     * an item of its own. Fields saved before and not given now are removed.
     */
    save: ({ id = newAccountId(), provider, label = null, who = null, credentials, plain = [] } = {}) =>
      safely(async () => {
        if (!ACCOUNT.test(String(id)) || !ID.test(String(provider))) return { ok: false, error: 'That isn’t an account Model Mover can save.' };
        if (!(await available())) return unavailable();
        const entries = Object.entries(credentials ?? {}).filter(([name, value]) => FIELD.test(name) && typeof value === 'string' && value !== '');
        const secret = entries.filter(([name]) => !plain.includes(name));
        const settings = Object.fromEntries(entries.filter(([name]) => plain.includes(name)));
        if (!secret.length) return { ok: false, error: 'There is no key to save for this account.' };
        const read = await readIndex();
        if (!read.ok) return read;
        const before = read.index.accounts[id]?.fields ?? [];
        for (const [name, value] of secret) {
          const r = await backend.set(`${id}:${name}`, value);
          if (!r.ok) return { ok: false, error: explain(r, 'saving the key') };
        }
        const fields = secret.map(([name]) => name);
        for (const old of before) if (!fields.includes(old) && FIELD.test(old)) await backend.remove(`${id}:${old}`);
        const savedAt = new Date().toISOString();
        read.index.accounts[id] = { provider, label: cleanLabel(label), who: who === null ? null : String(who).slice(0, 200), fields, settings, savedAt };
        const w = await writeIndex(read.index);
        if (!w.ok) return { ok: false, error: explain(w, 'saving the key') };
        return { ok: true, id, savedAt };
      }),

    /** Gives a saved account another nickname. */
    rename: (id, label) =>
      safely(async () => {
        if (!ACCOUNT.test(String(id))) return { ok: false, error: 'No saved account has that id.' };
        if (!(await available())) return unavailable();
        const read = await readIndex();
        if (!read.ok) return read;
        const entry = Object.hasOwn(read.index.accounts, id) ? read.index.accounts[id] : null;
        if (!entry) return { ok: false, error: 'No saved account has that id.' };
        entry.label = cleanLabel(label);
        const w = await writeIndex(read.index);
        return w.ok ? { ok: true } : { ok: false, error: explain(w, 'renaming the account') };
      }),

    /** One account: { ok, account: { id, provider, label, who, savedAt, credentials } | null }. */
    load: (id) =>
      safely(async () => {
        if (!ACCOUNT.test(String(id))) return { ok: true, account: null };
        if (!(await available())) return { ...unavailable(), account: null };
        const read = await readIndex();
        if (!read.ok) return { ...read, account: null };
        return loadOne(id, read.index.accounts[id]);
      }),

    /** Every saved account, with its credentials: { ok, accounts: [...], errors: { id: text } }. */
    loadAll: () =>
      safely(async () => {
        if (!(await available())) return { ...unavailable(), accounts: [], errors: {} };
        const read = await readIndex();
        if (!read.ok) return { ...read, accounts: [], errors: {} };
        const accounts = [];
        const errors = {};
        for (const [id, entry] of Object.entries(read.index.accounts).filter(validEntry)) {
          const one = await loadOne(id, entry);
          if (one.account) accounts.push(one.account);
          else if (!one.ok) errors[id] = one.error;
        }
        return { ok: true, accounts: accounts.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt))), errors };
      }),

    forget: (id) =>
      safely(async () => {
        if (!ACCOUNT.test(String(id))) return { ok: false, error: 'No saved account has that id.' };
        if (!(await available())) return unavailable();
        const read = await readIndex();
        if (!read.ok) return read;
        return forgetOne(read.index, id);
      }),

    forgetAll: () =>
      safely(async () => {
        if (!(await available())) return unavailable();
        const read = await readIndex();
        if (!read.ok) return read;
        const failed = [];
        for (const id of Object.keys(read.index.accounts)) {
          const r = await forgetOne(read.index, id);
          if (!r.ok) failed.push(r.error);
        }
        const parts = written;
        const r = await backend.remove(INDEX);
        if (!r.ok) failed.push(explain(r, 'removing the list of saved accounts'));
        else if (parts) for (let i = 1; i <= parts.parts; i++) await backend.remove(partName(parts.gen, i));
        return failed.length ? { ok: false, error: failed[0] } : { ok: true };
      }),
  };

  async function loadOne(id, entry) {
    if (!entry || !Array.isArray(entry.fields) || !ID.test(String(entry.provider))) return { ok: true, account: null };
    const credentials = {};
    for (const name of entry.fields) {
      if (!FIELD.test(name)) continue;
      const r = await backend.get(`${id}:${name}`);
      if (!r.ok) return { ok: false, account: null, error: explain(r, 'reading a saved key') };
      if (r.value === null) return { ok: false, account: null, error: `Part of a saved ${entry.provider} key is missing from ${words.store}. Connect the account again to save it anew.` };
      credentials[name] = r.value;
    }
    for (const [name, value] of Object.entries(entry.settings ?? {})) if (FIELD.test(name) && typeof value === 'string') credentials[name] ??= value;
    return { ok: true, account: { ...publicEntry(id, entry), credentials } };
  }

  async function forgetOne(index, id) {
    const entry = index.accounts[id];
    if (!entry) return { ok: true };
    for (const name of (entry.fields ?? []).filter((f) => FIELD.test(f))) {
      const r = await backend.remove(`${id}:${name}`);
      if (!r.ok) return { ok: false, error: explain(r, 'removing a saved key') };
    }
    delete index.accounts[id];
    const w = await writeIndex(index);
    return w.ok ? { ok: true } : { ok: false, error: explain(w, 'removing a saved key') };
  }
}

/** Saved accounts as the start-up line names them: "Sketchfab (Studio), lepoly". */
export const savedNames = (accounts, providers) => accounts.map((a) => `${providers[a.provider]?.name ?? a.provider}${a.label ? ` (${a.label})` : ''}`).join(', ');

/** A new account id: stable once made, random, and a plain word the tools take without quoting. */
export const newAccountId = () => `acct-${randomBytes(6).toString('hex')}`;
const cleanLabel = (label) => (typeof label === 'string' && label.trim() ? label.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 80) : null);

/**
 * The environment, with saved keys added for platforms it has none for. The environment always wins:
 * a platform with any of its variables set takes nothing from the keychain (accounts are never
 * mixed). With several saved accounts for one platform, the most recently saved is used. `names`
 * maps each provider's fields to the variables that can hold them (the first is set). Returns
 * { env, sources: { provider: 'env' | 'keychain' }, accounts: { provider: { id, label } }, errors, error?,
 * choices: { provider: [{ id, label, savedAt, credentials }] } }: `choices` holds every saved account
 * of a platform the environment doesn't set, newest first, settings (bucket, endpoint…) included, so
 * the command line can use the one named, or ask which when there are several (see cli.js).
 */
export async function withSavedKeys(env, keychain, names) {
  const sources = {};
  const accounts = {};
  const choices = {};
  const merged = { ...env };
  for (const [id, fields] of Object.entries(names)) if (Object.values(fields).some((vars) => vars.some((n) => env[n]?.trim()))) sources[id] = 'env';
  if (!keychain || !(await keychain.available())) return { env: merged, sources, accounts, choices, errors: {} };
  const all = await keychain.loadAll();
  for (const account of all.accounts ?? []) {
    const fields = names[account.provider];
    if (!fields || sources[account.provider] === 'env') continue; // the environment's
    (choices[account.provider] ??= []).push({ id: account.id, label: account.label ?? null, savedAt: account.savedAt ?? null, credentials: { ...account.credentials } });
    if (sources[account.provider]) continue; // a newer saved account's
    let used = false;
    for (const [field, vars] of Object.entries(fields)) {
      if (!account.credentials[field]) continue;
      merged[vars[0]] = account.credentials[field];
      used = true;
    }
    if (used) {
      sources[account.provider] = 'keychain';
      accounts[account.provider] = { id: account.id, label: account.label };
    }
  }
  // `error`: the list itself couldn't be read (a locked keychain, a tool that didn't answer).
  return { env: merged, sources, accounts, choices, errors: all.errors ?? {}, ...(all.ok === false && all.error ? { error: all.error } : {}) };
}
