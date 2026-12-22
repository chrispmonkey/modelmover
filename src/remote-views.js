// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// What the phone remote (./remote.js) sends of the app's answers: each one rebuilt field by field, so
// nothing the app adds later (a folder, an account's key fields, an environment variable's name)
// reaches a phone unless it is named here. The schemas are in ./remote-schema.js.

import { PROVIDERS } from './providers/index.js';
import { noSwitchText, OPTION_TITLE, OPTION_BADGE, OPTION_HEADING, optionDetail, confirmTitle, confirmAction, CONFIRM_BODY, CONFIRM_NOTE, DISCLOSURE_SUMMARY } from '../web/window-note.js';

const text = (s, max) => String(s ?? '').slice(0, max);
const textOrNull = (s, max) => (s === null || s === undefined || s === '' ? null : text(s, max));
const int = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : 0);
const intOrNull = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
const https = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) && u.length <= 2048 ? u : null);
const time = (t) => (typeof t === 'string' ? text(t, 40) : null);
const platform = (p) => (p?.provider ? { provider: text(p.provider, 32), name: text(p.name, 64) } : null);

/** Platforms whose "account" is a folder on this computer: never added or changed from a phone. */
export const FOLDER_PROVIDERS = new Set(['local', 'fab']);

// ---- the run's controls ---------------------------------------------------------------------------

/** A practice run (the app's dry run): what each model would do, never its field mapping. */
export function projectDryRun(r) {
  const totals = r?.totals ?? {};
  const side = (l) => (l ? { provider: text(l.provider, 32), name: text(l.name, 64), maxFileBytes: intOrNull(l.maxFileBytes), planName: textOrNull(l.planName, 64), plan: planOf(l.plan) } : null);
  return {
    kind: r?.kind === 'migrator' ? 'migrator' : 'transfer',
    totals: { models: int(totals.models), transfer: int(totals.transfer), skip: int(totals.skip), fail: int(totals.fail), bytes: int(totals.bytes), temporary: intOrNull(totals.temporary) },
    models: (r?.models ?? []).slice(0, 5000).map((m) => ({
      id: text(m.sourceId, 256),
      name: text(m.name, 300),
      sizeBytes: intOrNull(m.sizeBytes),
      action: ['transfer', 'skip', 'fail'].includes(m.action) ? m.action : 'fail',
      reason: textOrNull(m.reason, 500),
      temporary: Boolean(m.temporary),
      copied: m.copied ? { how: text(m.copied.how, 32), destName: textOrNull(m.copied.destName, 300), url: https(m.copied.destUrl) } : null,
      warnings: (m.warnings ?? []).slice(0, 20).map((w) => text(w?.text ?? w, 300)),
    })),
    dropped: (r?.dropped ?? []).slice(0, 50).map((f) => text(f, 64)),
    limits: { source: side(r?.limits?.source), destination: side(r?.limits?.destination) },
  };
}

const projectMatch = (id, m) => ({
  id: text(id, 256),
  kind: m?.kind === 'exact' ? 'exact' : 'probable',
  strength: m?.strength === 'strong' || m?.strength === 'weak' ? m.strength : null,
  destId: text(m?.destId, 256),
  destName: textOrNull(m?.destName, 300),
  url: https(m?.destUrl),
  reason: textOrNull(m?.reason, 500),
});

/** "Checking what's already there": its state and what it found. */
export function projectCheck(c) {
  return {
    status: /^[a-z-]{1,32}$/.test(c?.status ?? '') ? c.status : 'idle',
    destination: platform(c?.destination),
    libraryId: textOrNull(c?.libraryId, 128),
    text: textOrNull(c?.text, 300),
    looked: int(c?.looked),
    capped: Boolean(c?.capped),
    at: time(c?.at),
    error: textOrNull(c?.error?.message ?? c?.error, 500),
    counts: { exact: int(c?.counts?.exact), probable: int(c?.counts?.probable) },
    matches: Object.entries(c?.matches ?? {}).slice(0, 5000).map(([id, m]) => projectMatch(id, m)),
  };
}

/** After "Same model" / "Not the same" / undo: the model's match now, and whether it counts as copied. */
export const projectVerdict = (v) => ({ id: text(v?.id, 256), match: v?.match ? projectMatch(v.id, v.match) : null, copied: Boolean(v?.migrated) });

const planOf = (p) =>
  p
    ? {
        name: textOrNull(p.name, 64),
        tier: textOrNull(p.tier, 32),
        storageBytes: intOrNull(p.storageBytes),
        maxUploadBytes: intOrNull(p.maxUploadBytes),
        modelsPerDay: intOrNull(p.modelsPerDay),
        overPlan: Boolean(p.overPlan),
        unlimited: Boolean(p.unlimited),
      }
    : null;

/** The limits the page shows: each side's file size limit and plan, and lepoly's plan. No upgrade action. */
export function projectPlan({ limits, plan }) {
  const side = (l) => (l ? { provider: text(l.provider, 32), name: text(l.name, 64), maxFileBytes: intOrNull(l.maxFileBytes), planName: textOrNull(l.planName, 64), plan: planOf(l.plan) } : null);
  return { source: side(limits?.source), destination: side(limits?.destination), lepoly: planOf(plan) };
}

export const projectHelpIndex = (list) => ({ articles: (list ?? []).slice(0, 200).map((a) => ({ slug: text(a.slug, 64), title: text(a.title, 200), group: textOrNull(a.group, 64), summary: textOrNull(a.summary, 500) })) });
export const projectHelpArticle = (a) => ({ slug: text(a.slug, 64), title: text(a.title, 200), group: textOrNull(a.group, 64), markdown: text(a.markdown, 200_000) });

// ---- the Beta option ----------------------------------------------------------------------------

/** The option's words, as the app's page shows them (web/window-note.js), for `switchable` models. */
export function windowTexts(models) {
  const list = models ?? [];
  const switchable = list.filter((m) => !m.available && m.switchable && !m.migrated).length;
  return {
    heading: OPTION_HEADING,
    title: OPTION_TITLE,
    badge: OPTION_BADGE,
    detail: optionDetail(switchable),
    switchable,
    noSwitch: noSwitchText(list, { others: switchable > 0 }),
    disclosureSummary: DISCLOSURE_SUMMARY,
    confirm: { body: CONFIRM_BODY, note: CONFIRM_NOTE },
  };
}

const pendingOne = (e) => ({ id: text(e.uid, 64), name: text(e.name, 300), editUrl: https(e.editUrl) });

export function projectWindow({ state, models }) {
  const last = state?.lastRecovery;
  return {
    pending: (state?.pending ?? []).slice(0, 500).map(pendingOne),
    restoring: Boolean(state?.restoring),
    lastRecovery: last ? { at: time(last.at), auto: Boolean(last.auto), restored: (last.restored ?? []).slice(0, 500).map(pendingOne), failed: (last.failed ?? []).slice(0, 500).map((f) => ({ ...pendingOne(f), error: textOrNull(f.error, 500) })) } : null,
    disclosure: (state?.disclosure ?? []).slice(0, 20).map((l) => text(l, 600)),
    texts: windowTexts(models),
  };
}

export const projectRestore = (r) => ({
  restored: (r?.restored ?? []).slice(0, 500).map(pendingOne),
  failed: (r?.failed ?? []).slice(0, 500).map((f) => ({ ...pendingOne(f), error: textOrNull(f.error, 500) })),
  needsSketchfab: Boolean(r?.needsSketchfab),
  wrongAccount: Boolean(r?.wrongAccount),
  state: projectWindow({ state: r?.state, models: [] }),
});

/** The confirmation for a copy that switches models: its title, button and the credits lines. */
export function projectSwitchPlan(p) {
  const n = int(p?.models);
  return {
    count: n,
    title: confirmTitle(n),
    action: confirmAction(n),
    body: CONFIRM_BODY,
    lines: (p?.lines ?? []).slice(0, 10).map((l) => text(l, 1000)),
    switching: int(p?.switching),
    leftOut: (p?.leftOut ?? []).slice(0, 500).map((l) => text(l, 300)),
    unlicensed: (p?.unlicensed ?? []).slice(0, 500).map((l) => text(l, 300)),
    credits: p?.credits ? { remaining: int(p.credits.remaining), renewsAt: time(p.credits.renewsAt) } : null,
    disclosure: (p?.disclosure ?? []).slice(0, 20).map((l) => text(l, 600)),
    note: CONFIRM_NOTE,
  };
}

// ---- accounts ---------------------------------------------------------------------------------------

/** An account as the phone lists it: its name and who it is there, never a key, a key's field or a folder. */
export const projectAccount = (a) => ({
  id: text(a.id, 64),
  provider: text(a.provider, 32),
  name: text(a.name, 64),
  label: text(a.label, 80),
  who: FOLDER_PROVIDERS.has(a.provider) ? null : textOrNull(a.who, 200),
  status: ['ready', 'bad', 'unchecked'].includes(a.status) ? a.status : 'unchecked',
  problem: textOrNull(a.problem, 500),
  connected: (a.connected ?? []).filter((s) => s === 'source' || s === 'destination'),
  saved: Boolean(a.saved),
  fromEnvironment: a.origin === 'env',
  canSave: Boolean(a.canSave),
  canSource: Boolean(a.canSource),
  canDestination: Boolean(a.canDestination),
  models: intOrNull(a.models),
  changeable: !FOLDER_PROVIDERS.has(a.provider) && a.origin !== 'env',
});

/** Each platform with what its form asks for (field names, labels, checks): never a value. */
export function platformsList() {
  return Object.values(PROVIDERS).map((p) => ({
    provider: p.id,
    name: p.name,
    summary: textOrNull(p.summary, 300),
    canSource: Boolean(p.capabilities.source),
    canDestination: Boolean(p.capabilities.destination),
    fromPhone: !FOLDER_PROVIDERS.has(p.id),
    fields: p.credentials.map((f) => ({ name: f.name, label: text(f.label, 100), secret: Boolean(f.secret), required: Boolean(f.required), pattern: textOrNull(f.pattern, 200), problem: textOrNull(f.problem, 300), placeholder: textOrNull(f.placeholder, 100) })),
    steps: (p.guide?.steps ?? []).slice(0, 10).map((s) => ({ text: text(s.text, 500), link: s.link?.href && https(s.link.href) ? { url: s.link.href, label: text(s.link.label, 100) } : null })),
    scope: textOrNull(p.guide?.scope, 1000),
    help: textOrNull(p.guide?.help, 64),
  }));
}

export function projectAccounts(list) {
  const accounts = (list?.accounts ?? []).slice(0, 200).map(projectAccount);
  return {
    accounts,
    keychain: { available: Boolean(list?.keychain?.available) },
    sides: { source: accounts.find((a) => a.connected.includes('source'))?.id ?? null, destination: accounts.find((a) => a.connected.includes('destination'))?.id ?? null },
    platforms: platformsList(),
    // The routes used lately on this computer (account ids), newest first, other than the one in use.
    recentRoutes: (list?.recentRoutes ?? [])
      .filter((r) => accounts.some((a) => a.id === r?.source) && accounts.some((a) => a.id === r?.destination))
      .slice(0, 5)
      .map((r) => ({ source: text(r.source, 64), destination: text(r.destination, 64) })),
  };
}

/** The answer to an account action: did it work, why not (by field), and the list as it is now. */
export function projectAccountResult(r, list) {
  const errors = r?.errors && typeof r.errors === 'object' ? Object.fromEntries(Object.entries(r.errors).slice(0, 20).map(([k, v]) => [text(k, 64), text(v, 500)])) : null;
  return {
    ok: r?.ok !== false,
    account: textOrNull(r?.account, 64),
    error: textOrNull(r?.error, 500),
    errors,
    help: textOrNull(r?.help, 64),
    ...projectAccounts(list),
  };
}
