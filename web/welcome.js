// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The desktop app's setup page: what the system may ask about, why, and a button for each thing that
// makes it ask, so no question comes before its explanation. Shown on the first run and from
// Help → Permissions and Setup. Every item is optional, and nothing is on until its button is pressed.
// Only the desktop app serves /api/desktop; anywhere else this page goes back to the app.

import { h, api, withPending, plural } from '/ui.js';
import { loadInto } from '/loading.js';

const SYSTEM = {
  darwin: { name: 'your Mac', os: 'macOS', keys: 'your Mac’s Keychain' },
  win32: { name: 'your PC', os: 'Windows', keys: 'Windows Credential Manager' },
  linux: { name: 'your computer', os: 'your system', keys: 'your system keyring' },
};

const KEYS_ASK = {
  darwin: 'macOS normally asks nothing. If your Keychain is locked, it asks for your password to unlock it.',
  win32: 'Windows asks nothing.',
  linux: 'If your keyring is locked, your system asks for its password.',
};
const NOTIFY_ASK = {
  darwin: 'The first notification makes macOS ask whether Model Mover may send them.',
  win32: 'Windows allows them without asking. You can turn them off in Settings.',
  linux: 'Your desktop shows them without asking.',
};
const REMOTE_ASK = {
  darwin: 'Usually nothing. If your Mac’s firewall is on, it may ask whether Model Mover can accept incoming connections.',
  win32: 'Windows Defender Firewall asks whether to allow Model Mover on your network. Allow private networks; a public one isn’t needed.',
  linux: 'Nothing is asked. If you run a firewall, you may need to open the port yourself.',
};

/** One thing: what and why, what the system will ask, and its controls with a line that says how it went. */
function item({ id, title, tag, why, asks, controls = [], status }) {
  const said = h('p', { class: 'welcome-status', role: 'status', id: `${id}-status` }, status ?? '');
  const say = (text) => {
    said.textContent = text;
  };
  const el = h(
    'section',
    { class: 'welcome-item', 'aria-labelledby': `${id}-title` },
    h('div', { class: 'welcome-head' }, h('h2', { id: `${id}-title`, text: title }), h('span', { class: 'welcome-tag', text: tag })),
    h('p', { text: why }),
    h('p', { class: 'welcome-asks' }, h('strong', { text: 'What you’ll be asked: ' }), asks),
    controls.length ? h('div', { class: 'welcome-actions' }, controls) : null,
    said,
  );
  return { el, say };
}

/** A button that runs `work`, busy while it does; says what went wrong, and takes the new label `work` gives. */
function action(label, pending, describedBy, work, say, kind = 'btn') {
  const button = h('button', { type: 'button', class: kind, 'aria-describedby': `${describedBy}-title` }, label);
  button.addEventListener('click', async () => {
    try {
      const next = await withPending(button, pending, work);
      if (typeof next === 'string') button.textContent = next;
    } catch (error) {
      say(`That didn’t work: ${error.message}`);
    }
    // A disabled button loses focus: give it back, unless the person has moved on.
    if (button.isConnected && document.activeElement === document.body) button.focus();
  });
  return button;
}

const act = (name) => api('/api/desktop', { action: name });

function keysItem(session, words, platform) {
  const saved = session.keychain?.saved?.length ?? 0;
  const status = !session.keychain?.available ? 'No keychain Model Mover can use here: keys stay in memory only.' : saved ? `${plural(saved, 'account')} saved.` : 'Nothing is saved yet.';
  return item({
    id: 'keys',
    title: 'Your platform keys',
    tag: 'Your choice',
    why: `To copy your models, Model Mover needs a key for each platform. Tick Remember when you connect one and it is kept in ${words.keys}, so you don’t paste it again. Leave it unticked and it is forgotten when you quit.`,
    asks: KEYS_ASK[platform],
    status,
  }).el;
}

function notifyItem(platform) {
  let say;
  const test = action('Send a test notification', 'Sending…', 'notify', async () => {
    const { notification } = await act('notify');
    say(
      {
        sent: 'Sent. If nothing appeared, notifications for Model Mover are off.',
        refused: 'The system refused it: notifications for Model Mover are off.',
        unsupported: 'This computer can’t show notifications.',
        unknown: 'Asked. If a question appeared, answer it, then send another.',
      }[notification],
    );
  }, (text) => say(text));
  const settings = platform === 'linux' ? null : action('Open notification settings', 'Opening…', 'notify', () => act('notification-settings'), (text) => say(text), 'btn btn-text');
  const made = item({
    id: 'notify',
    title: 'Notifications',
    tag: 'Optional',
    why: 'Tells you when a copy you left running in the background has ended, and when an update is ready.',
    asks: NOTIFY_ASK[platform],
    controls: [test, settings].filter(Boolean),
  });
  say = made.say;
  return made.el;
}

function remoteItem(remote, platform, words) {
  let say;
  let on = remote.enabled;
  const describe = (r) => (r.error ? r.error : r.listening ? 'On. Pair a phone in Accounts → Phone remote.' : r.enabled ? 'Turned on, but not listening yet.' : 'Off.');
  const label = () => (on ? 'Turn off Phone remote' : 'Turn on Phone remote');
  const button = action(label(), 'Working…', 'remote', async () => {
    const next = await api('/api/remote/enable', { on: !on });
    on = next.enabled;
    say(describe(next));
    return label();
  }, (text) => say(text));
  const made = item({
    id: 'remote',
    title: 'Phone remote',
    tag: 'Optional',
    why: `Lets a phone you pair watch and control copies while it’s on the same Wi-Fi. While it’s on, ${words.name} accepts connections from your local network. Leave it off if you don’t want that.`,
    asks: REMOTE_ASK[platform],
    controls: [button],
    status: describe(remote),
  });
  say = made.say;
  return made.el;
}

function foldersItem(desktop) {
  let say;
  const describe = (d) => {
    if (!d.folders) return d.oldRecords ? 'Model Mover looks there.' : 'Not looking there.';
    const refused = d.folders.filter((f) => f.access === 'refused').map((f) => f.name);
    return refused.length ? `Not allowed: ${refused.join(', ')}. You can change this in System Settings.` : 'Done. Records found there are brought in from now on; restart Model Mover to see them at once.';
  };
  const look = action('Look in these folders', 'Waiting for your answer…', 'folders', async () => say(describe(await act('old-records'))), (text) => say(text));
  const settings = action('Open folder settings', 'Opening…', 'folders', () => act('folder-settings'), (text) => say(text), 'btn btn-text');
  const made = item({
    id: 'folders',
    title: 'Records from the command-line version',
    tag: 'Optional',
    why: 'If an earlier command-line version of Model Mover saved copies in your Downloads, Desktop or Documents folder, its records say what was already copied, so it isn’t copied twice. If you never used it, skip this.',
    asks: 'macOS asks once for each of the three folders.',
    controls: [look, settings],
    status: describe(desktop),
  });
  say = made.say;
  return made.el;
}

function render(app, { desktop, session, remote }) {
  const platform = SYSTEM[desktop.platform] ? desktop.platform : 'linux';
  const words = SYSTEM[platform];
  const failed = h('p', { class: 'error-text', role: 'alert' });
  const leave = (label, kind) =>
    action(label, 'Opening…', 'welcome', async () => {
      await act('done');
      location.assign('/');
    }, (text) => (failed.textContent = text), kind);
  const title = h('h1', { id: 'welcome-title', tabindex: '-1', text: `What Model Mover may ask ${words.name}` });
  app.replaceChildren(
    h(
      'div',
      { class: 'welcome' },
      title,
      h('p', { class: 'welcome-lede', text: `Model Mover copies your 3D models and runs entirely on ${words.name}. Nothing below is needed to start, and nothing is turned on until you press its button. ${words.os} asks you itself, and only you can answer.` }),
      h('p', {}, leave('Skip for now', 'btn btn-text')),
      keysItem(session, words, platform),
      notifyItem(platform),
      remote.available ? remoteItem(remote, platform, words) : null,
      platform === 'darwin' ? foldersItem(desktop) : null,
      h(
        'section',
        { class: 'welcome-rest', 'aria-labelledby': 'rest-title' },
        h('h2', { id: 'rest-title', text: 'Asked only if you do it' }),
        h('p', { text: `If you choose a folder to copy from or to in a protected place, or set up storage on your local network, ${words.os} may ask then.` }),
        h('p', { text: 'Model Mover never asks for your camera, microphone, location, contacts, screen recording, accessibility control or to start when you log in.' }),
      ),
      h('div', { class: 'welcome-done' }, leave('Continue to Model Mover', 'btn btn-primary'), h('p', { class: 'hint', text: 'Come back any time from Help → Permissions and Setup.' })),
      failed,
    ),
  );
  title.focus({ preventScroll: true });
}

export async function mountWelcome(app) {
  await loadInto(app, {
    status: 'Opening setup…',
    load: async () => {
      const desktop = await api('/api/desktop').catch((error) => {
        if (error.status === 404) location.replace('/');
        throw error;
      });
      const [session, remote] = await Promise.all([api('/api/session'), api('/api/remote')]);
      return { desktop, session, remote };
    },
    render: (found) => render(app, found),
    failed: (error) => `Setup didn’t open. (${error.message})`,
  });
}
