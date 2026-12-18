// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The first run: where models come from, where they go, connecting each side with a guide, and a
// check before anything moves (limits, what travels, a practice run that uploads nothing). Picking,
// copying and verifying happen in the catalog (web/app.js), which carries on the same steps.

import { h, api, withPending, bytes, plural, svg, ICON_CHECK } from '/ui.js';
import { dropdown } from '/menu.js';
import { helpButton, helpLink } from '/help.js';
import { slugify } from '/markdown.js';

export const STEPS = [
  ['route', 'Route'],
  ['connect', 'Connect'],
  ['check', 'Check'],
  ['pick', 'Pick and copy'],
  ['verify', 'Verify'],
];

// The names docs/platforms.md gives each platform in its pair headings (for links into it).
const DOC_NAMES = { sketchfab: 'Sketchfab', lepoly: 'Lepoly', local: 'Local folder', s3: 'S3 / R2 / B2' };
export const pairAnchor = (from, to) => (from === to ? null : slugify(`${DOC_NAMES[from]} → ${DOC_NAMES[to]}`));

/** The five steps, with the current one marked; done steps can be revisited when `go` is given. */
export function stepper(current, go) {
  const at = STEPS.findIndex(([id]) => id === current);
  return h(
    'ol',
    { class: 'stepper', 'aria-label': 'Steps' },
    STEPS.map(([id, label], i) => {
      const state = i < at ? 'done' : i === at ? 'current' : 'next';
      const inner = [h('span', { class: 'step-n', 'aria-hidden': 'true' }, state === 'done' ? svg(ICON_CHECK) : String(i + 1)), h('span', { class: 'step-label', text: label })];
      return h(
        'li',
        { class: `step is-${state}`, 'aria-current': state === 'current' ? 'step' : null },
        state === 'done' && go?.[id] ? h('button', { type: 'button', class: 'step-btn', onclick: go[id], 'aria-label': `${label} (done): change` }, inner) : inner,
      );
    }),
  );
}

// How the Route step groups platforms, and the short line each tile shows (the full text is in the summary).
const GROUPS = [
  ['Marketplaces', ['sketchfab', 'thingiverse', 'myminifactory', 'cgtrader', 'fab']],
  ['3D platforms', ['lepoly', 'unity', 'cesium', 'aps', 'echo3d', 'scenario', 'polycam']],
  ['Storage', ['local', 's3', 'gdrive', 'dropbox', 'huggingface']],
  ['AI generators', ['meshy', 'tripo', 'rodin']],
];
const SHORT = {
  sketchfab: 'Your models, drafts and private ones',
  thingiverse: 'Your things, unpublished ones too',
  myminifactory: 'Objects you designed',
  cgtrader: 'New drafts on your account',
  fab: 'Your Epic Games Launcher exports',
  lepoly: 'The libraries of a space',
  unity: 'A Unity Cloud project',
  cesium: 'Assets on your ion account',
  aps: 'A bucket your APS app owns',
  echo3d: 'An echo3D collection',
  scenario: 'The 3D assets of a project',
  polycam: 'Captures of a workspace',
  local: 'A folder or .zip on this computer',
  s3: 'AWS S3, R2, B2 or MinIO',
  gdrive: 'A folder in My Drive',
  dropbox: 'A folder in your Dropbox',
  huggingface: 'A dataset or model repo',
  meshy: 'Models you generated',
  tripo: 'Tasks your API key ran',
  rodin: 'Recent Rodin generations',
};
// One click fills both sides.
const POPULAR = [
  ['sketchfab', 'lepoly'],
  ['thingiverse', 'local'],
  ['meshy', 'lepoly'],
  ['dropbox', 's3'],
  ['sketchfab', 'gdrive'],
];
const MONO = { sketchfab: 'SF', thingiverse: 'TV', myminifactory: 'MM', cgtrader: 'CG', fab: 'FB', lepoly: 'LP', unity: 'UN', cesium: 'CI', aps: 'AD', echo3d: 'E3', scenario: 'SC', polycam: 'PC', local: 'LF', s3: 'S3', gdrive: 'GD', dropbox: 'DB', huggingface: 'HF', meshy: 'ME', tripo: 'TR', rodin: 'HR' };
// Platforms with a logo file in web/logos/ (see its README for sources); the rest show initials.
const LOGOS = new Set(['aps', 'cesium', 'dropbox', 'fab', 'gdrive', 'huggingface', 'lepoly', 'meshy', 'myminifactory', 'polycam', 'rodin', 'scenario', 'sketchfab', 'thingiverse', 'tripo', 'unity']);
const mark = (p) =>
  LOGOS.has(p.id)
    ? h('span', { class: 'route-mono has-logo', 'aria-hidden': 'true' }, h('img', { src: `/logos/${p.id}.svg`, alt: '', width: 20, height: 20, loading: 'lazy', decoding: 'async' }))
    : h('span', { class: 'route-mono', 'aria-hidden': 'true', text: initials(p) });
const initials = (p) => MONO[p.id] ?? p.name.slice(0, 2).toUpperCase();

let catalog = null; // { providers, pairs }
async function providers() {
  catalog ??= await api('/api/providers');
  return catalog;
}

/**
 * Runs the onboarding in `root`.
 *   session   the server's session (which sides are connected, what is saved)
 *   start     'from' · 'to' · 'source' · 'destination' · 'check'
 *   onDone    called with the session once the check is passed
 *   onSession called whenever the session changes (to redraw the header)
 */
export async function startOnboarding(root, { session, start = 'from', onDone, onSession }) {
  const { providers: list } = await providers();
  const byId = Object.fromEntries(list.map((p) => [p.id, p]));
  const flow = {
    session,
    from: session.source?.provider ?? null,
    to: session.destination?.provider ?? null,
  };

  const setSession = (next) => {
    flow.session = next;
    onSession?.(next);
  };
  const go = {
    route: () => show('route'),
    connect: () => show(nextConnect() === 'check' ? 'destination' : nextConnect()),
  };

  function frame(stepId, ...content) {
    root.replaceChildren(h('div', { class: 'onboard' }, stepper(stepId, go), ...content));
    root.querySelector('h1')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }

  /** The next side to connect (the one not connected, or connected to another platform), else the check. */
  // Changing a side from the header asks for it again even when it's the same platform (another folder).
  const redo = new Set(start === 'from' ? ['source'] : start === 'to' ? ['destination'] : []);
  function nextConnect() {
    if (redo.has('source') || flow.session.source?.provider !== flow.from) return 'source';
    if (redo.has('destination') || flow.session.destination?.provider !== flow.to) return 'destination';
    return 'check';
  }

  function show(step) {
    if (step === 'route' || step === 'from' || step === 'to') return pickRoute(step === 'to' ? 'to' : 'from');
    if (step === 'source') return connect('source');
    if (step === 'destination') return connect('destination');
    return check();
  }

  // ---- 1: the route (where from, where to) ----

  /** Whether `id` can receive models from the chosen source (Sketchfab into itself would only duplicate an account). */
  const canReceive = (id, from) => byId[id]?.capabilities.destination && !(id === 'sketchfab' && from === 'sketchfab');
  const isReady = (id) => Boolean(flow.session.saved?.includes(id));

  function pickRoute(focusSide) {
    const query = { from: '', to: '' };
    const cols = {};
    const counts = {};
    const lists = {};
    const summary = h('section', { class: 'route-summary', 'aria-live': 'polite' });

    const tile = (p, side) => {
      const chosen = flow[side] === p.id;
      return h(
        'button',
        {
          type: 'button',
          class: `route-tile${chosen ? ' is-chosen' : ''}`,
          'aria-pressed': String(chosen),
          'data-id': p.id,
          onclick: () => {
            flow[side] = p.id;
            if (side === 'from' && flow.to && !canReceive(flow.to, p.id)) flow.to = null;
            draw();
            if (side === 'from' && !flow.to) {
              // On a phone the To list is below all the sources: bring it into view.
              if (matchMedia('(max-width: 820px)').matches) cols.to.scrollIntoView({ behavior: 'smooth', block: 'start' });
              cols.to.querySelector('input')?.focus({ preventScroll: true });
            } else {
              // The redraw replaced the tile that had focus: give it to the new one.
              lists[side].querySelector(`[data-id="${CSS.escape(p.id)}"]`)?.focus({ preventScroll: true });
            }
          },
        },
        mark(p),
        h(
          'span',
          { class: 'route-tile-text' },
          h('span', { class: 'route-tile-name' }, h('b', { text: p.name }), isReady(p.id) ? h('em', { class: 'badge badge-ready', text: 'Ready', title: 'Its key is already set' }) : null),
          h('span', { class: 'route-tile-line', text: SHORT[p.id] ?? p.summary }),
        ),
      );
    };

    const column = (side) => {
      const search = h('input', {
        type: 'search',
        class: 'route-search',
        placeholder: 'Search platforms',
        'aria-label': side === 'from' ? 'Search where models come from' : 'Search where they go',
        oninput: (e) => {
          query[side] = e.target.value.trim().toLowerCase();
          drawList(side);
        },
      });
      counts[side] = h('span', { class: 'route-count' });
      lists[side] = h('div', { class: 'route-groups' });
      cols[side] = h('section', { class: 'route-col', 'aria-label': side === 'from' ? 'From' : 'To' }, h('h2', {}, side === 'from' ? 'From' : 'To', counts[side]), search, lists[side]);
      return cols[side];
    };

    function drawList(side) {
      const eligible = list.filter((p) => (side === 'from' ? p.capabilities.source : canReceive(p.id, flow.from)));
      const q = query[side];
      const match = (p) => !q || `${p.name} ${SHORT[p.id] ?? ''} ${p.summary}`.toLowerCase().includes(q);
      const known = new Set(GROUPS.flatMap(([, ids]) => ids));
      const groups = [...GROUPS, ['Other', list.filter((p) => !known.has(p.id)).map((p) => p.id)]]
        .map(([title, ids]) => [title, ids.map((id) => eligible.find((p) => p.id === id)).filter((p) => p && match(p))])
        .filter(([, ps]) => ps.length)
        .map(([title, ps]) => h('div', { class: 'route-group' }, h('h3', { text: title }), h('div', { class: 'route-tiles' }, ps.map((p) => tile(p, side)))));
      const left = list.filter((p) => !eligible.includes(p)).map((p) => p.name);
      counts[side].textContent = plural(eligible.length, 'platform');
      lists[side].replaceChildren(
        ...(groups.length ? groups : [h('p', { class: 'route-empty', text: `No platform matches “${q}”.` })]),
        left.length ? h('p', { class: 'hint route-left', text: `${side === 'from' ? 'Not a source' : 'Can’t receive these models'}: ${left.join(', ')}.` }) : null,
      );
    }

    function drawSummary() {
      const f = byId[flow.from];
      const t = flow.to && canReceive(flow.to, flow.from) ? byId[flow.to] : null;
      const next = h('button', { type: 'button', class: 'btn btn-primary', text: 'Continue', disabled: !(f && t), onclick: () => show(nextConnect()) });
      if (!(f && t)) {
        summary.replaceChildren(h('p', { class: 'route-summary-wait' }, f ? ['Copy from ', h('b', { text: f.name }), ' to… pick where the copies go.'] : 'Pick where your models are and where the copies go, or one of the popular routes.'), next);
        return;
      }
      const toPaste = [f, t].filter((p) => p.credentials?.some((c) => c.secret) && !isReady(p.id)).map((p) => p.name);
      summary.replaceChildren(
        h('div', { class: 'route-summary-pair' }, h('b', { text: `${f.name} → ${t.name}` }), h('span', { class: 'hint', text: toPaste.length ? `You’ll add the ${toPaste.join(' and ')} key${toPaste.length > 1 ? 's' : ''} next.` : 'Keys are set for both: nothing to paste.' })),
        h('div', {}, h('span', { class: 'route-k', text: 'What’s copied' }), h('span', { text: f.asSource })),
        h('div', {}, h('span', { class: 'route-k', text: 'What arrives' }), h('span', { text: t.asDestination })),
        next,
      );
    }

    function draw() {
      for (const side of ['from', 'to']) drawList(side);
      drawSummary();
    }

    const popular = POPULAR.filter(([a, b]) => byId[a]?.capabilities.source && canReceive(b, a)).map(([a, b]) =>
      h(
        'button',
        {
          type: 'button',
          class: 'chip route-chip',
          onclick: () => {
            Object.assign(flow, { from: a, to: b });
            draw();
          },
        },
        isReady(a) && isReady(b) ? h('span', { class: 'dot-ready', title: 'Both keys are set' }) : null,
        `${byId[a].name} → ${byId[b].name}`,
      ),
    );

    frame(
      'route',
      h('div', { class: 'onboard-head' }, h('h1', { tabindex: '-1', text: 'Where are your models going?' }), h('p', { class: 'lede', text: 'Pick where they are now and where the copies go. Nothing on the source is deleted or changed: this app copies, it never moves anything away.' })),
      h('div', { class: 'route-popular' }, h('span', { class: 'route-k', text: 'Popular' }), popular),
      h('div', { class: 'route-cols' }, column('from'), h('span', { class: 'route-arrow', 'aria-hidden': 'true', text: '→' }), column('to')),
      summary,
      h('p', { class: 'hint' }, 'Not sure what travels? ', helpLink('what-moves', 'See what moves between each pair'), '. New here? ', helpLink('getting-started', 'How it works, in five steps'), '.'),
    );
    draw();
    if (focusSide === 'to' && flow.from) cols.to.querySelector('input')?.focus({ preventScroll: true });
  }

  // ---- 3: connect a side ----

  function connect(side) {
    const id = side === 'source' ? flow.from : flow.to;
    const p = byId[id];
    if (!p) return show(side === 'source' ? 'from' : 'to');
    const saved = flow.session.saved?.includes(id);
    const fields = {};
    const errors = {};
    const general = h('p', { class: 'error-text', role: 'alert' });
    const generalHelp = h('p', { class: 'hint', hidden: true }, 'Not sure what’s wrong? ', helpLink(p.guide.help, `Connecting ${p.name}`, 'if-it-doesnt-connect'));

    let variant = null;
    const variantNote = h('p', { class: 'hint' });
    let variantPicker = null;
    if (p.variants) {
      const pickVariant = (vid) => {
        variant = p.variants.find((v) => v.id === vid);
        fields.endpoint.placeholder = variant.endpoint || 'Empty for AWS';
        fields.region.placeholder = variant.region || 'us-east-1';
        if (variant.id === 'r2' && !fields.region.value) fields.region.value = 'auto';
        if (variant.id === 'aws' && fields.endpoint.value.includes('r2.cloudflarestorage')) fields.endpoint.value = '';
        variantNote.replaceChildren(...[variant.note, ' ', variant.link ? h('a', { href: variant.link.href, target: '_blank', rel: 'noreferrer', text: variant.link.label }) : null].filter(Boolean));
      };
      variantPicker = h(
        'div',
        { class: 'field' },
        h('span', { class: 'field-label', id: 'variant-label', text: 'Storage service' }),
        dropdown({ label: 'Storage service', value: 'aws', options: p.variants.map((v) => ({ value: v.id, label: v.label })), onChange: pickVariant }),
        variantNote,
      );
      queueMicrotask(() => pickVariant('aws'));
    }

    const fieldEls = p.credentials.map((c) => {
      const inputId = `cred-${c.name}`;
      const savedHere = saved && c.secret;
      const input = h('input', {
        class: 'input',
        id: inputId,
        name: c.name,
        type: c.secret ? 'password' : 'text',
        autocomplete: 'off',
        spellcheck: 'false',
        autocapitalize: 'off',
        placeholder: savedHere ? 'Saved: leave empty to use it' : c.placeholder ?? '',
        'aria-describedby': `${inputId}-error`,
        onblur: () => validate(c, false),
        oninput: () => {
          if (input.getAttribute('aria-invalid')) validate(c, false);
        },
      });
      fields[c.name] = input;
      errors[c.name] = h('p', { class: 'error-text', id: `${inputId}-error`, role: 'alert' });
      return h(
        'div',
        { class: 'field' },
        h('span', { class: 'field-top' }, h('label', { for: inputId, text: c.label }), c.help ? helpButton(c.help, c.label) : null),
        input,
        errors[c.name],
      );
    });

    const optionEls = [];
    if (id === 'sketchfab' && side === 'destination') {
      for (const o of p.options) {
        const box = h('input', { type: 'checkbox', name: o.name });
        fields[`option:${o.name}`] = box;
        optionEls.push(h('label', { class: 'option' }, box, h('span', { class: 't', text: o.label }), h('span', { class: 'd', text: o.name === 'publish' ? 'Off: models arrive as drafts, for you to publish.' : 'Needs a Sketchfab Pro plan or higher.' })));
      }
    }

    function validate(c, required) {
      const value = fields[c.name].value.trim();
      let problem = '';
      if (!value && c.required && required && !(saved && c.secret)) problem = `Fill in the ${c.label.toLowerCase().replace(/ \(.*\)$/, '')}.`;
      else if (value && c.pattern && !new RegExp(c.pattern).test(value)) problem = c.problem ?? 'This doesn’t look right.';
      errors[c.name].textContent = problem;
      if (problem) fields[c.name].setAttribute('aria-invalid', 'true');
      else fields[c.name].removeAttribute('aria-invalid');
      return !problem;
    }

    const submit = h('button', { class: 'btn btn-primary btn-wide', type: 'submit', text: `Connect ${p.name}` });
    const form = h(
      'form',
      {
        class: 'connect-form',
        novalidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          general.textContent = '';
          generalHelp.hidden = true;
          const ok = p.credentials.map((c) => validate(c, true)).every(Boolean);
          if (!ok) return p.credentials.map((c) => fields[c.name]).find((input) => input.getAttribute('aria-invalid'))?.focus();
          const credentials = {};
          for (const c of p.credentials) if (fields[c.name].value.trim()) credentials[c.name] = fields[c.name].value.trim();
          const options = {};
          for (const o of p.options ?? []) if (fields[`option:${o.name}`]) options[o.name] = fields[`option:${o.name}`].checked;
          try {
            const result = await withPending(submit, 'Checking…', () => api('/api/connections', { side, provider: id, credentials, options }));
            if (!result.ok) {
              let first = null;
              for (const [name, text] of Object.entries(result.errors ?? {})) {
                if (errors[name]) {
                  errors[name].textContent = text;
                  fields[name].setAttribute('aria-invalid', 'true');
                  first ??= fields[name];
                } else general.textContent = text;
              }
              generalHelp.hidden = false;
              (first ?? submit).focus();
              return;
            }
            // Secrets don't stay in the page once the program holds them.
            for (const c of p.credentials) if (c.secret) fields[c.name].value = '';
            setSession(result.session);
            redo.delete(side);
            show(flow.to ? nextConnect() : 'to');
          } catch (error) {
            general.textContent = error.message;
            generalHelp.hidden = false;
          }
        },
      },
      variantPicker,
      fieldEls,
      optionEls.length ? h('div', { class: 'options' }, optionEls) : null,
      general,
      generalHelp,
      submit,
      h('p', { class: 'privacy', text: p.credentials.some((c) => c.secret) ? 'Checked with the service, then held in the program’s memory on this computer only. Never written to disk, never sent back to this page, forgotten when you stop the program.' : 'Nothing to sign in to: the app reads and writes only inside this folder.' }),
    );

    const steps = h(
      'ol',
      { class: 'guide' },
      p.guide.steps.map((s) => h('li', {}, s.text, s.link ? [' ', h('a', { href: s.link.href, target: '_blank', rel: 'noreferrer', text: s.link.label })] : null)),
    );
    const sideWord = side === 'source' ? 'where models come from' : 'where they go';
    frame(
      'connect',
      h(
        'div',
        { class: 'connect' },
        h(
          'div',
          {},
          h('p', { class: 'label-caps', text: side === 'source' ? `Step 2 of ${STEPS.length} · the source` : `Step 2 of ${STEPS.length} · the destination` }),
          h('h1', { tabindex: '-1', text: `Connect ${p.name}` }),
          h('p', { class: 'lede', text: `${p.name} is ${sideWord}. ${side === 'source' ? p.asSource : p.asDestination}.` }),
          steps,
          h('p', { class: 'scope' }, h('b', { text: 'What it needs. ' }), p.guide.scope),
          h('p', { class: 'hint' }, helpLink(p.guide.help, `More about connecting ${p.name}`), ' · ', h('button', { class: 'btn btn-text', type: 'button', text: side === 'source' ? 'Pick another source' : 'Pick another destination', onclick: () => show(side === 'source' ? 'from' : 'to') })),
        ),
        form,
      ),
    );
    (variantPicker ? form.querySelector('.dd') : fields[p.credentials[0].name])?.focus({ preventScroll: true });
  }

  // ---- 4: check ----

  async function check() {
    const s = flow.session;
    if (!s.source) return show(flow.from ? 'source' : 'from');
    if (!s.destination) return show(flow.to ? 'destination' : 'to');
    const from = byId[s.source.provider];
    const to = byId[s.destination.provider];
    const body = h('div', { class: 'check-body' }, h('p', { class: 'hint', text: `Reading what’s on ${from.name} and checking the limits on both sides…` }));
    const next = h('button', { class: 'btn btn-primary btn-wide', type: 'button', text: 'Choose models', onclick: () => onDone(flow.session) });
    const practice = h('button', { class: 'btn', type: 'button', text: 'Try a practice run' });
    const practiceOut = h('div', { class: 'practice', 'aria-live': 'polite' });
    frame(
      'check',
      h(
        'div',
        { class: 'onboard-head' },
        h('h1', { tabindex: '-1', text: 'Before anything moves' }),
        h('p', { class: 'lede' }, `${from.name} → ${to.name}. A copy, not a move: nothing on ${from.name} is deleted, changed or unpublished. `, helpLink('limits-and-plans', 'About limits')),
      ),
      h('div', { class: 'check' }, body, h('aside', { class: 'check-side' }, practice, h('p', { class: 'hint', text: 'Lists what would be copied, skipped or refused, for every model. Nothing is downloaded or uploaded.' }), next)),
      practiceOut,
    );

    let report;
    try {
      report = await api('/api/transfer/dry-run', {});
    } catch (error) {
      body.replaceChildren(h('p', { class: 'error-text', text: `Couldn’t read ${from.name}: ${error.message}` }), h('p', { class: 'hint' }, helpLink('troubleshooting', 'Troubleshooting')));
      return;
    }
    body.replaceChildren(...checkReport(report, from, to).filter(Boolean));
    practice.onclick = async () => {
      try {
        const fresh = await withPending(practice, 'Running…', () => api('/api/transfer/dry-run', {}));
        practiceOut.replaceChildren(...practiceRun(fresh, from, to).filter(Boolean));
        practiceOut.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      } catch (error) {
        practiceOut.replaceChildren(h('p', { class: 'error-text', text: error.message }));
      }
    };
  }

  function checkReport(report, from, to) {
    const t = report.totals;
    const limits = report.limits ?? {};
    const out = [];
    out.push(
      h(
        'div',
        { class: 'tally-row' },
        stat(t.models, 'found', `on ${from.name}`),
        stat(t.transfer, 'to copy', t.bytes > 0 ? bytes(t.bytes) : t.transfer ? 'size known once read' : 'nothing'),
        stat(t.skip, 'already there', `in ${to.name}`),
        stat(t.fail, 'can’t go', t.fail ? 'see the practice run' : 'none'),
      ),
    );
    const dest = limits.destination;
    const plan = dest?.plan;
    const planBits = plan
      ? [plan.storageBytes && `${bytes(plan.storageBytes)} storage`, plan.maxUploadBytes && `${bytes(plan.maxUploadBytes)} per file`, plan.modelsPerDay && `${plan.modelsPerDay} models a day`].filter(Boolean)
      : [];
    const limitRows = [
      [from.name, limits.source?.planName ? `${limits.source.planName} plan` : 'Reading only', 'Nothing is changed there.'],
      [
        to.name,
        plan?.name ? `${plan.name} plan` : dest?.maxFileBytes ? `Up to ${bytes(dest.maxFileBytes)} per file` : 'No plan limits',
        planBits.length ? planBits.join(' · ') : to.id === 's3' ? 'Objects up to 5 TiB.' : to.id === 'local' ? 'Only the disk’s free space.' : dest?.maxFileBytes ? `Files over ${bytes(dest.maxFileBytes)} are left out.` : 'The plan is checked as models go up.',
      ],
    ];
    out.push(
      h('section', {}, h('h2', { text: 'Limits' }), h('div', { class: 'md-table' }, h('table', {}, h('tbody', {}, limitRows.map(([who, what, more]) => h('tr', {}, h('th', { scope: 'row', text: who }), h('td', { text: what }), h('td', { text: more })))))),
        plan?.overPlan ? h('p', { class: 'error-text', text: `This ${to.name} space is over its plan and takes no new models until it has room.` }) : null),
    );
    const fields = Object.entries(report.fields ?? {});
    const HOW = { kept: 'kept', changed: 'adjusted', moved: 'moved', sidecar: 'in model.json', dropped: 'stays behind' };
    out.push(
      h(
        'section',
        {},
        h('h2', { text: 'What moves' }),
        h(
          'div',
          { class: 'md-table' },
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, h('th', { text: 'Field' }), h('th', { text: `Becomes, on ${to.name}` }), h('th', { text: 'How' }))),
            h(
              'tbody',
              {},
              fields.map(([field, f]) => {
                const how = Object.keys(HOW).filter((k) => f[k] > 0).map((k) => HOW[k]);
                return h('tr', {}, h('td', { text: field }), h('td', { text: f.to.join(', ') || '—' }), h('td', { text: how.join(', ') || 'none of these models has one' }));
              }),
            ),
          ),
        ),
        report.dropped?.length ? h('p', { class: 'hint', text: `Stays on ${from.name}: ${report.dropped.join(', ')}. ${to.name} has no place for ${report.dropped.length === 1 ? 'it' : 'them'}.` }) : null,
        h('p', { class: 'hint' }, helpLink('what-moves', `Everything about ${from.name} → ${to.name}`, pairAnchor(from.id, to.id))),
      ),
    );
    return out;
  }

  function stat(n, label, detail) {
    return h('div', { class: 'stat' }, h('b', { class: 'num', text: n.toLocaleString() }), h('span', { text: label }), h('small', { text: detail }));
  }

  function practiceRun(report, from, to) {
    const WORD = { transfer: 'Would copy', skip: 'Already there', fail: 'Can’t go' };
    const rows = [...report.models].sort((a, b) => ['fail', 'transfer', 'skip'].indexOf(a.action) - ['fail', 'transfer', 'skip'].indexOf(b.action));
    return [
      h('h2', { text: 'Practice run' }),
      h('p', { class: 'hint', text: `${plural(report.totals.transfer, 'model')} would be copied to ${to.name}, ${report.totals.skip} skipped, ${report.totals.fail} refused. Nothing was downloaded or uploaded.` }),
      h(
        'div',
        { class: 'md-table' },
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', { text: 'Model' }), h('th', { text: 'Size' }), h('th', { text: 'Result' }), h('th', { text: 'Why' }))),
          h(
            'tbody',
            {},
            rows.slice(0, 500).map((r) =>
              h(
                'tr',
                { class: `is-${r.action}` },
                h('td', { text: r.name }),
                h('td', { class: 'num', text: r.sizeBytes ? bytes(r.sizeBytes) : '—' }),
                h('td', { text: WORD[r.action] }),
                h('td', { text: [r.reason, ...(r.warnings ?? []).map((w) => w.text)].filter(Boolean).join(' ') || '' }),
              ),
            ),
          ),
        ),
      ),
      rows.length > 500 ? h('p', { class: 'hint', text: `And ${rows.length - 500} more.` }) : null,
    ];
  }

  show(start);
}
