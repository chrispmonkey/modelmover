// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// `modelmover remote …`: the phone remote from the command line (./remote.js).
//
//   remote [status]        whether it is on, where it listens, the paired phones
//   remote on | off        turns it on or off (kept; a running app follows within a second)
//   remote pair            shows a pairing QR code in the terminal and waits for the phone (2 minutes)
//   remote devices         the paired phones
//   remote revoke <id|name> removes a phone; its connections close at once
//
// Everything goes through the remote's files in the state folder, which the running app watches, so
// this works whether the app was started from a terminal or the desktop app. Pairing needs the app
// running with Phone remote on (it is the app that answers the phone).

import { DEFAULT_REMOTE_PORT, RemoteStore, cancelOffers, makeOffer, pairingUri, pinWords, publicDevice, revokeDevice } from './remote.js';
import { encodeQr, qrToTerminal } from '../web/qr.js';

export class RemoteUsageError extends Error {
  constructor(message) {
    super(message);
    this.code = 'USAGE';
    this.exitCode = 2;
  }
}

const USAGE = 'Use remote status, remote on, remote off, remote pair, remote devices or remote revoke <id|name>.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const when = (iso) => (iso ? new Date(iso).toLocaleString() : 'never');

/** Waits up to `ms` for check() to be true; resolves whether it became true. */
async function until(check, ms, step = 200) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) if (check()) return true;
  return check();
}

/**
 * Runs one `remote` action. `print` and `dim` write lines; `signal` (an AbortSignal) ends a wait
 * (Ctrl+C); `onOffer(uri)` sees the pairing URI (the tests act as the phone with it; it is not
 * printed as text, only as the QR code). Resolves with the exit code.
 */
export async function runRemoteCommand({ action = 'status', target, dir, port = null, print = console.log, dim = (t) => t, signal, now = () => Date.now(), waitMs = 2500, onOffer } = {}) {
  const store = new RemoteStore(dir);
  const config = store.config();
  const listener = store.listener();
  const devices = store.devices();

  if (action === 'status') {
    print(`Phone remote is ${config.enabled ? 'on' : 'off'}.`);
    if (listener) print(`The running app listens at ${listener.addresses.map((a) => `${a}:${listener.port}`).join(', ')} (certificate ${pinWords(listener.pin)}…).`);
    else if (config.enabled) print(dim('No running Model Mover is listening. Start it with: modelmover'));
    print(devices.length ? `${devices.length === 1 ? '1 phone is' : `${devices.length} phones are`} paired (modelmover remote devices).` : 'No phone is paired yet (modelmover remote pair).');
    return 0;
  }

  if (action === 'on') {
    const wanted = port === null || port === undefined ? null : Number(port);
    if (wanted !== null && (!Number.isInteger(wanted) || wanted < 1024 || wanted > 65535)) throw new RemoteUsageError('--remote-port is a number from 1024 to 65535.');
    store.setConfig({ enabled: true, ...(wanted ? { port: wanted } : {}) });
    store.audit('remote-on', { by: 'cli' });
    const live = await until(() => store.listener(), waitMs);
    if (live) {
      const l = store.listener();
      print(`Phone remote is on: the running app listens at ${l.addresses.map((a) => `${a}:${l.port}`).join(', ')}.`);
      print(dim('Pair a phone with: modelmover remote pair (or in the app: Accounts → Phone remote).'));
    } else {
      print(`Phone remote is on. It starts with Model Mover (modelmover), on port ${wanted ?? config.port ?? DEFAULT_REMOTE_PORT} of this computer's Wi-Fi address.`);
    }
    return 0;
  }

  if (action === 'off') {
    store.setConfig({ enabled: false });
    cancelOffers(store, { by: 'cli', now: now() });
    store.audit('remote-off', { by: 'cli' });
    const stopped = listener ? await until(() => !store.listener(), waitMs) : true;
    print(stopped ? 'Phone remote is off. Paired phones stay paired; they can’t reach this computer until it is on again.' : 'Phone remote is off; the running app will stop listening in a moment.');
    return 0;
  }

  if (action === 'devices') {
    if (!devices.length) {
      print('No phone is paired. Pair one with: modelmover remote pair');
      return 0;
    }
    for (const d of devices.map((x) => publicDevice(x))) print(`${d.id}  ${d.name}${dim(`  ${d.platform} · paired ${when(d.pairedAt)} · last seen ${when(d.lastSeenAt)}`)}`);
    print(dim('Remove one with: modelmover remote revoke <id or name>'));
    return 0;
  }

  if (action === 'revoke') {
    if (!target) throw new RemoteUsageError('Say which phone: modelmover remote revoke <id or name> (see modelmover remote devices).');
    const named = devices.filter((d) => d.name.toLowerCase() === String(target).toLowerCase());
    if (!devices.some((d) => d.id === target) && named.length > 1) throw new RemoteUsageError(`${named.length} phones are called "${target}": ${named.map((d) => d.id).join(', ')}. Revoke one by its id.`);
    const device = revokeDevice(store, target, { by: 'cli' });
    if (!device) throw new RemoteUsageError(`No paired phone has the id or name "${target}". See them with: modelmover remote devices`);
    print(`Removed ${device.name}. It can’t reach this computer any more${listener ? '; its connections are closed' : ''}.`);
    return 0;
  }

  if (action === 'pair') {
    if (!config.enabled) throw new RemoteUsageError('Phone remote is off. Turn it on first: modelmover remote on (then keep Model Mover running).');
    if (!listener) throw new RemoteUsageError('No running Model Mover is listening for phones. Start it (modelmover, or modelmover --remote), then run this again.');
    const offer = makeOffer(store, { by: 'cli', now: now() });
    const uri = pairingUri({ hosts: listener.addresses, port: listener.port, pin: listener.pin, code: offer.code, offer: offer.id, expiresAt: offer.expiresAt, name: listener.name });
    onOffer?.(uri);
    print('');
    print(qrToTerminal(encodeQr(uri, { ecl: 'M' }), { border: 4 }));
    print('Scan this with the Model Mover app on your phone (same Wi-Fi as this computer).');
    print(dim(`It works once, for 2 minutes. Certificate ${pinWords(listener.pin)}…`));
    print(dim('Press Ctrl+C to cancel.'));
    const found = () => store.offers().find((o) => o.id === offer.id);
    const done = await new Promise((resolve) => {
      const timer = setInterval(() => {
        const o = found();
        if (o?.usedAt) return finish('paired', o);
        if (!o || o.cancelled) return finish(o?.cancelled === 'too-many-tries' ? 'tries' : 'cancelled');
        if (now() >= offer.expiresAt) return finish('expired');
      }, 300);
      const onAbort = () => finish('aborted');
      signal?.addEventListener('abort', onAbort, { once: true });
      function finish(result, o) {
        clearInterval(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ result, offer: o });
      }
    });
    if (done.result === 'paired') {
      const device = store.devices().find((d) => d.id === done.offer.device);
      print(`Paired with ${device?.name ?? 'a phone'}.`);
      return 0;
    }
    if (done.result === 'aborted' || done.result === 'expired') cancelOffers(store, { by: 'cli', now: now() });
    print(
      {
        aborted: 'Cancelled: that code no longer works.',
        expired: 'The code expired. Run modelmover remote pair again for a new one.',
        tries: 'The code was cancelled after wrong tries. Run modelmover remote pair again.',
        cancelled: 'The code was replaced or cancelled (a new one was made, or Phone remote was turned off).',
      }[done.result],
    );
    return 1;
  }

  throw new RemoteUsageError(USAGE);
}
