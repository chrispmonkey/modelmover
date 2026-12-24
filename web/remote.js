// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Phone remote, in the Accounts panel: turn it on or off, show the pairing QR code with its
// countdown, and list the paired phones with Remove and “Can change accounts”. The server side is src/remote.js; this page
// talks to it through /api/remote/* on this computer only.
//
// The QR code holds a one-time code. It is drawn here from the address the app gives and never sent
// anywhere else; it stops working once a phone uses it, after two minutes, or on Cancel.

import { h, svg, api, withPending, confirmDialog } from '/ui.js';
import { helpLink } from '/help.js';
import { loadInto, remoteSkeleton } from '/loading.js';
import { encodeQr, qrToSvg } from '/qr.js';

const ICON_PHONE = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="4.75" y="1.75" width="8.5" height="14.5" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7.5 13.5h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const PLATFORM = { ios: 'iPhone or iPad', android: 'Android', other: 'Phone' };

const ago = (iso) => {
  if (!iso) return null;
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};
const countdown = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * The Phone remote card. `say(text)` announces changes to screen readers. Returns { el, stop }:
 * the card refreshes itself while it is in the page; stop() ends that.
 */
export function phoneRemoteCard({ say = () => {} } = {}) {
  let state = null;
  let problem = '';
  let timer = null;
  const el = h('section', { class: 'acct-card remote-card', 'aria-labelledby': 'remote-title' });

  const head = () => h('div', { class: 'acct-card-head' }, svg(ICON_PHONE), h('h3', { id: 'remote-title', text: 'Phone remote' }));

  function load() {
    const body = h('div', { class: 'remote-body remote-last' });
    el.replaceChildren(head(), body);
    return loadInto(body, {
      status: 'Loading Phone remote…',
      placeholder: remoteSkeleton,
      load: () => api('/api/remote'),
      render: (next) => {
        state = next;
        draw();
      },
      // A 404 here means the running Model Mover is older than this page (it started before Phone
      // remote was added): only a restart brings the routes in.
      failed: (error) => (error.status === 404 ? 'This copy of Model Mover started before Phone remote was added. Quit it and start it again to use it.' : `Phone remote couldn’t load: ${error.message}`),
    });
  }

  async function act(button, pending, path, body, after) {
    problem = '';
    try {
      const next = await withPending(button, pending, () => api(path, body ?? {}));
      if (next?.ok === false) problem = next.error;
      state = next;
      draw();
      if (!problem && after) after(next);
    } catch (error) {
      problem = error.message;
      draw();
    }
  }

  function draw() {
    if (!state) return;
    if (!state.available) {
      return el.replaceChildren(head(), h('div', { class: 'remote-body remote-last' }, h('p', { class: 'remote-note', text: 'Not available in this copy of Model Mover. Start it with modelmover (or the desktop app) to use a phone remote.' })));
    }
    const box = h('input', { type: 'checkbox', role: 'switch', id: 'remote-on', checked: state.enabled, 'aria-describedby': 'remote-on-d' });
    box.checked = state.enabled;
    box.addEventListener('change', async () => {
      box.disabled = true;
      problem = '';
      el.querySelector('.remote-toggle .t')?.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), box.checked ? ' Turning on…' : ' Turning off…');
      try {
        state = await api('/api/remote/enable', { on: box.checked });
        if (state.ok === false) problem = state.error;
        say(state.listening ? 'Phone remote is on.' : 'Phone remote is off.');
      } catch (error) {
        problem = error.message;
      }
      draw();
      el.querySelector('#remote-on')?.focus();
    });
    const toggle = h(
      'label',
      { class: 'acct-toggle remote-toggle', for: 'remote-on' },
      box,
      h('span', { class: 'acct-switch-ui', 'aria-hidden': 'true' }),
      h(
        'span',
        {},
        h('span', { class: 't', text: state.enabled ? 'On' : 'Off' }),
        h('span', { class: 'd', id: 'remote-on-d', text: state.listening ? `Listening on this computer’s Wi-Fi (${state.addresses.join(', ')})` : state.enabled ? 'Not listening yet' : 'Nothing listens for phones' }),
      ),
    );

    const parts = [h('div', { class: 'acct-card-head' }, svg(ICON_PHONE), h('h3', { id: 'remote-title', text: 'Phone remote' }))];
    const body = h('div', { class: 'remote-body' });
    parts.push(body);
    body.append(
      h('p', { class: 'remote-note' }, 'Watch and control copies from your phone while it’s on the ', h('b', { text: 'same Wi-Fi' }), ' as this computer. Your keys stay here: the phone sees model names and progress, and can start, pause or stop a copy. Nothing else.'),
      toggle,
    );
    if (problem || state.error) body.append(h('p', { class: 'error-text', role: 'alert', text: problem || state.error }));

    if (state.listening) {
      const offer = state.offer;
      if (offer) body.append(qrBlock(offer));
      else {
        const pair = h('button', { class: 'btn btn-dark remote-pair', type: 'button', text: 'Pair a phone' });
        pair.addEventListener('click', () => act(pair, 'Making a code…', '/api/remote/offer', {}, () => (say('Scan the code with the Model Mover app on your phone. It works once, for 2 minutes.'), el.querySelector('.remote-qr')?.focus())));
        body.append(h('div', { class: 'remote-actions' }, pair));
      }
    }
    if (state.devices?.length) parts.push(...state.devices.map(deviceRow));
    else if (state.enabled) parts.push(h('p', { class: 'remote-empty hint', text: 'No phone is paired yet.' }));
    parts.push(h('p', { class: 'remote-foot hint' }, helpLink('phone-remote', 'How Phone remote works, and keeping it safe')));
    // A refresh redraws the card: focus stays on the same control (a phone's Remove, the switch).
    const active = el.contains(document.activeElement) ? document.activeElement : null;
    const key = active && (active.id || active.getAttribute('aria-label') || active.textContent);
    el.replaceChildren(...parts);
    if (key) [...el.querySelectorAll('button, input, a, [tabindex]')].find((n) => (n.id || n.getAttribute('aria-label') || n.textContent) === key)?.focus();
  }

  function qrBlock(offer) {
    const left = Date.parse(offer.expiresAt) - Date.now();
    const qr = encodeQr(offer.uri, { ecl: 'M' });
    const picture = svg(qrToSvg(qr, { border: 4, dark: '#000', light: '#fff' }));
    picture.setAttribute('role', 'img');
    picture.setAttribute('aria-label', 'Pairing QR code');
    const cancel = h('button', { class: 'btn btn-secondary', type: 'button', text: 'Cancel' });
    cancel.addEventListener('click', () => act(cancel, 'Cancelling…', '/api/remote/offer/cancel', {}, () => say('The code was cancelled.')));
    return h(
      'div',
      { class: 'remote-offer' },
      h('div', { class: 'remote-qr', tabindex: '-1' }, picture),
      h(
        'div',
        { class: 'remote-offer-text' },
        h('p', { class: 'remote-step', text: 'Open the Model Mover app on your phone and scan this code.' }),
        h('p', { class: 'hint' }, 'The phone must be on the same Wi-Fi as this computer. The code works once and stops in ', h('b', { class: 'remote-countdown', 'aria-live': 'off', text: countdown(left) }), '.'),
        h('p', { class: 'hint' }, 'The phone checks it’s talking to this computer: ', h('code', { class: 'remote-fp', text: `${state.fingerprint}…` })),
        h('div', { class: 'remote-actions' }, cancel),
      ),
    );
  }

  function deviceRow(d) {
    const meta = [PLATFORM[d.platform] ?? 'Phone', d.connected ? 'connected now' : d.lastSeenAt ? `last seen ${ago(d.lastSeenAt)}` : null, d.pairedAt ? `paired ${new Date(d.pairedAt).toLocaleDateString()}` : null].filter(Boolean).join(' · ');
    const remove = h('button', { class: 'btn btn-text acct-edit', type: 'button', text: 'Remove', 'aria-label': `Remove ${d.name}` });
    remove.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: `Remove ${d.name}?`,
        body: h('p', { text: 'It stops reaching this computer at once. To use it again, pair it again here.' }),
        action: 'Remove phone',
        pending: 'Removing…',
        work: async () => {
          const next = await api('/api/remote/revoke', { device: d.id });
          if (next.ok === false) throw new Error(next.error);
          state = next;
        },
      });
      if (!ok) return;
      draw();
      say(`Removed ${d.name}.`);
      el.querySelector('#remote-on')?.focus();
    });
    return h(
      'div',
      { class: 'remote-device-block' },
      h(
        'div',
        { class: 'acct-row remote-device' },
        h('span', { class: 'acct-av', 'aria-hidden': 'true' }, svg(ICON_PHONE)),
        h('span', { class: 'acct-row-text' }, h('b', { text: d.name }), h('span', { class: 'acct-row-meta', text: meta })),
        d.connected ? h('span', { class: 'pill pill-ready', text: 'Connected' }) : null,
        remove,
      ),
      accountsToggle(d),
    );
  }

  /**
   * "Can change accounts": off until the person turns it on here (the phone may ask; it shows as
   * "asks to"). With it on, the phone can add, change, test, use and forget platform accounts.
   */
  function accountsToggle(d) {
    const on = (d.scopes ?? []).includes('accounts');
    const asks = !on && (d.requested ?? []).includes('accounts');
    const id = `remote-scope-${d.id}`;
    const input = h('input', { type: 'checkbox', id, role: 'switch', ...(on ? { checked: true } : {}) });
    input.addEventListener('change', async () => {
      const want = input.checked;
      if (want) {
        const ok = await confirmDialog({
          title: `Let ${d.name} change accounts?`,
          body: h('div', {}, h('p', { text: 'It can then add platform keys to this computer, change, test and forget accounts, and choose which account each side uses. Keys travel from the phone to this computer only; the phone never sees a key again.' }), h('p', { text: 'It can also point an S3 storage account at another server. Your saved secret key is never sent there (the phone has to send one with the new address), but later copies go wherever the account points.' }), h('p', { text: 'It still can’t add folders or storage on your own network, publish or delete anything. Turn this off at any time.' })),
          action: 'Allow',
          tone: 'primary',
          pending: 'Allowing…',
          work: async () => {
            const next = await api('/api/remote/scope', { device: d.id, scope: 'accounts', on: true });
            if (next.ok === false) throw new Error(next.error);
            state = next;
          },
        });
        if (!ok) input.checked = false;
        else say(`${d.name} can change accounts.`);
        return draw();
      }
      await act(input, 'Turning off…', '/api/remote/scope', { device: d.id, scope: 'accounts', on: false }, () => say(`${d.name} can no longer change accounts.`));
    });
    return h(
      'div',
      { class: 'remote-scope' },
      h('label', { for: id, class: 'remote-scope-label' }, input, ' Can change accounts'),
      asks ? h('span', { class: 'pill', text: 'Asks to' }) : null,
    );
  }

  // While the card is in the page: the countdown every second, and the state every 2 seconds while a
  // code is shown (to see the phone pair), else every 10.
  let ticks = 0;
  timer = setInterval(() => {
    if (!el.isConnected) return;
    ticks++;
    const offer = state?.offer;
    const counter = el.querySelector('.remote-countdown');
    if (offer && counter) {
      const left = Date.parse(offer.expiresAt) - Date.now();
      counter.textContent = countdown(left);
      if (left <= 0) {
        state.offer = null;
        draw();
        say('The pairing code expired.');
      }
    }
    if (ticks % (offer ? 2 : 10) === 0) {
      const had = new Set((state?.devices ?? []).map((d) => d.id));
      api('/api/remote')
        .then((next) => {
          const paired = (next.devices ?? []).find((d) => !had.has(d.id));
          const changed = JSON.stringify(next) !== JSON.stringify(state);
          state = next;
          if (changed) draw();
          if (paired) say(`Paired with ${paired.name}.`);
        })
        .catch(() => {});
    }
  }, 1000);

  load();
  return { el, stop: () => clearInterval(timer) };
}
