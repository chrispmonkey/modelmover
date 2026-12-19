// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// "Already in" and "Probably in": what the destination already holds, for the catalog. The server
// lists the destination once and matches it against the source (src/detect.js); this keeps the
// result, says how the check is going, and sends what the user says about a match.
//
//   exact     the copy there names this model as where it came from
//   probable  same name (and size, where both sides know it), no origin: a guess, shown as one

import { h, api } from '/ui.js';

export const found = { status: 'idle', text: null, matches: {}, counts: { exact: 0, probable: 0 }, error: null, libraryId: null, looked: 0, capped: false };
let listener = () => {};

/** Called with 'progress', 'done', 'failed', 'cancelled', 'unavailable' or 'verdict' as things change. */
export const watchFound = (fn) => (listener = fn);

/** The copy found for a model, unless a record already says where it is. */
export const matchOf = (model) => (model && !model.migrated ? found.matches[model.uid] ?? null : null);

function recount() {
  found.counts = { exact: 0, probable: 0 };
  for (const match of Object.values(found.matches)) found.counts[match.kind]++;
}

function apply(next, full) {
  Object.assign(found, { status: next.status, text: next.text ?? null, error: next.error ?? null, libraryId: next.libraryId ?? null, looked: next.looked ?? 0, capped: Boolean(next.capped) });
  if (full) found.matches = next.matches ?? {};
  else if (next.status === 'checking') found.matches = {};
  recount();
}

async function loadFull() {
  const full = await api('/api/destination/check');
  apply(full, true);
  listener(full.status);
}

/** Starts a check (the server keeps a fresh one for ten minutes; refresh looks again). */
export async function checkDestination({ libraryId = null, refresh = false } = {}) {
  try {
    const now = await api('/api/destination/check', { libraryId, refresh });
    if (now.status === 'checking') {
      apply(now, false);
      listener('progress');
    } else await loadFull();
  } catch (error) {
    Object.assign(found, { status: 'failed', error: error.message, matches: {} });
    recount();
    listener('failed');
  }
}

export const stopCheck = () => api('/api/destination/check/cancel', {}).catch(() => null);

/** An SSE 'destination-check' event: progress as it comes, the matches once it is over. */
export function onCheckEvent(data) {
  if (data.status === 'checking') {
    apply(data, false);
    return listener('progress');
  }
  loadFull().catch(() => {});
}

/**
 * What the user says about a match: 'copied' (record it as that copy), 'not-same' (it is another
 * model: never offer it again) or 'undo'. Resolves with { match, migrated } from the server.
 */
export async function setVerdict(model, verdict, match, libraryId = found.libraryId) {
  const result = await api('/api/destination/match', { id: model.uid, verdict, destId: match?.destId, destName: match?.destName, destUrl: match?.destUrl, libraryId });
  if (result.match) found.matches[model.uid] = result.match;
  else delete found.matches[model.uid];
  recount();
  listener('verdict');
  return result;
}

const stop = (event) => {
  event.preventDefault();
  event.stopPropagation();
};

/**
 * The line under the catalog's title: the check under way, what it found, or why it couldn't look,
 * with Re-check (or Stop while it runs).
 */
export function foundLine(dst, { onRecheck, counts = found.counts }) {
  const where = dst;
  const recheck = (label) => h('button', { class: 'btn btn-text', type: 'button', text: label, onclick: () => onRecheck() });
  const { exact, probable } = counts; // the app's own count leaves out what its records already know
  switch (found.status) {
    case 'checking':
      return [h('span', { class: 'found-spin', 'aria-hidden': 'true' }), h('span', { text: found.text ?? `Checking what’s already in ${where}…` }), ' ', h('button', { class: 'btn btn-text', type: 'button', text: 'Stop', onclick: () => stopCheck() })];
    case 'done': {
      const parts = [];
      if (exact) parts.push(`${exact.toLocaleString()} already there`);
      if (probable) parts.push(`${probable.toLocaleString()} probably there (same name)`);
      const text = parts.length
        ? `Looked in ${where}: ${parts.join(' and ')}, so ${exact + probable === 1 ? 'it starts' : 'they start'} unchecked. Check one to copy it again.`
        : `Looked in ${where} (${found.looked.toLocaleString()} ${found.looked === 1 ? 'model' : 'models'}): nothing else here is there yet.`;
      return [h('span', { text: found.capped ? `${text} Only the first ${found.looked.toLocaleString()} there were looked at.` : text }), ' ', recheck(`Re-check ${where}`)];
    }
    case 'failed':
      return [h('span', { text: `Couldn’t look in ${where}: ${found.error ?? 'no answer'}. Only this computer’s records say what is already there.` }), ' ', recheck('Try again')];
    case 'cancelled':
      return [h('span', { text: `The check of ${where} was stopped.` }), ' ', recheck('Check again')];
    case 'unavailable':
      return [h('span', { text: `${where} can’t be listed, so only this computer’s records say what is already there.` })];
    default:
      return null;
  }
}

/**
 * A card's badge for a match: "Already in" / "Probably in", the copy there (a link when it has an
 * address), and what the user can say about it.
 */
export function matchBadge(model, match, { dst, onVerdict, row = false }) {
  const exact = match.kind === 'exact';
  const tag = h('span', { class: `tag ${exact ? 'tag-found' : 'tag-probable'}`, title: match.reason ?? '', text: exact ? `Already in ${dst}` : `Probably in ${dst}` });
  const name = match.destName || match.destId;
  const link = match.destUrl ? h('a', { class: 'found-link', href: match.destUrl, target: '_blank', rel: 'noreferrer', title: `Open “${name}” in ${dst}`, text: `as “${name}”`, onclick: (event) => event.stopPropagation() }) : h('span', { class: 'found-link', title: match.reason ?? '', text: `as “${name}”` });
  const act = (label, verdict, aria) =>
    h('button', {
      class: 'btn btn-text found-act',
      type: 'button',
      text: label,
      'aria-label': `${aria} ${model.name}`,
      onclick: (event) => {
        stop(event);
        onVerdict(model, verdict, match, event.currentTarget);
      },
    });
  const actions = exact ? [act('Not the same', 'not-same', 'Not the same model:')] : [act('Same model', 'copied', 'Mark as copied:'), act('Not the same', 'not-same', 'Not the same model:')];
  return h('span', { class: `found${row ? ' found-row' : ''}` }, tag, ' ', link, h('span', { class: 'found-acts' }, ...actions));
}
