// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// lepoly's plans, and plain-language explanations of every limit the API can refuse with.
//
// The API has no route that reports a plan, so the numbers below are the ones published on
// lepoly.com/pricing (December 2026). They are only used to warn before a move starts: lepoly's own
// refusal is always the final word, and when one arrives its error.details win over this table.

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

export const PRICING_URL = 'https://lepoly.com/pricing';

export const PLANS = {
  free: { name: 'Free', storageBytes: 500 * MiB, maxUploadBytes: 100 * MiB, modelsPerDay: 10, perSeat: false },
  starter: { name: 'Starter', storageBytes: 10 * GiB, maxUploadBytes: 200 * MiB, modelsPerDay: 50, perSeat: false },
  pro: { name: 'Pro', storageBytes: 50 * GiB, maxUploadBytes: 500 * MiB, modelsPerDay: 100, perSeat: false },
  team: { name: 'Team', storageBytes: 100 * GiB, maxUploadBytes: 1 * GiB, modelsPerDay: 300, perSeat: true },
  enterprise: { name: 'Enterprise', storageBytes: null, maxUploadBytes: 2 * GiB, modelsPerDay: null, perSeat: false },
};

export const planName = (tier) => PLANS[tier]?.name ?? (tier ? tier[0].toUpperCase() + tier.slice(1) : 'your');

/** The plan a space is on, read from the details lepoly attaches to a plan refusal. */
export function planFromDetails(details = {}) {
  const tier = details.tier ?? null;
  const base = PLANS[tier] ?? {};
  const plan = {
    tier,
    name: planName(tier),
    storageBytes: base.storageBytes ?? null,
    maxUploadBytes: base.maxUploadBytes ?? null,
    modelsPerDay: base.modelsPerDay ?? null,
    seats: details.storage?.seats ?? null,
    upgradeTo: details.upgradeTo ?? null,
    overPlan: details.code === 'PLAN_SPACE_OVER_PLAN',
    overPlanReasons: details.overPlanReasons ?? [],
    raw: details,
  };
  // lepoly's own numbers beat the published table.
  if (details.storage?.quotaBytes) plan.storageBytes = details.storage.quotaBytes;
  const limit = details.limit;
  if (limit?.name && Number.isFinite(limit.value)) {
    if (/storage/i.test(limit.name) && !details.storage?.quotaBytes) plan.storageBytes = limit.value * (base.perSeat && plan.seats ? plan.seats : 1);
    if (/upload.*(bytes|size)|maxUpload|fileSize/i.test(limit.name)) plan.maxUploadBytes = limit.value;
    if (/(model|upload).*(day|daily)|daily/i.test(limit.name)) plan.modelsPerDay = limit.value;
  }
  if (base.perSeat && plan.seats && plan.modelsPerDay) plan.modelsPerDay *= plan.seats;
  return plan;
}

const REASONS = {
  STORAGE_EXCEEDED: (plan) => `holds more than its ${plan.storageBytes ? fmt(plan.storageBytes) + ' of ' : ''}storage`,
  SEATS_EXCEEDED: () => 'has more members than its seats',
};

const fmt = (n) => {
  if (n == null) return 'its limit';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
};

/**
 * What a refusal means for the person moving their models, and what they can do about it.
 * Returns { title, detail, action, upgrade, waits } or null when the code is not a limit.
 *   upgrade: { tier, name, url } when a bigger plan would lift it
 *   waits:   true when the limit lifts on its own (the move resumes by itself)
 */
export function explainLimit(error) {
  if (!error?.code) return null;
  const details = error.details ?? {};
  const plan = planFromDetails(details);
  const upgrade = details.upgradeTo ? { tier: details.upgradeTo, name: planName(details.upgradeTo), url: PRICING_URL } : null;
  const on = plan.tier ? `the ${plan.name} plan` : 'your plan';
  switch (error.code) {
    case 'PLAN_SPACE_OVER_PLAN': {
      const why = plan.overPlanReasons.map((reason) => REASONS[reason]?.(plan)).filter(Boolean).join(' and ') || 'has outgrown it';
      return {
        title: 'Your lepoly space is read-only',
        detail: `Your space is on ${on} and ${why}, so lepoly accepts no new models until that changes.`,
        action: upgrade
          ? `Upgrade to ${upgrade.name}, or remove models from lepoly to make room, then check again.`
          : 'Remove models from lepoly to make room, or change plan, then check again.',
        upgrade,
        waits: false,
      };
    }
    case 'PLAN_STORAGE_QUOTA_EXCEEDED':
      return {
        title: 'lepoly storage is full',
        detail: `This file would take the space past the ${fmt(plan.storageBytes)} that ${on} holds.`,
        action: upgrade ? `Upgrade to ${upgrade.name}, send optimized files, or remove models you no longer need.` : 'Send optimized files, or remove models you no longer need.',
        upgrade,
        waits: false,
      };
    case 'PLAN_UPLOAD_TOO_LARGE':
      return {
        title: 'File too large for your plan',
        detail: `${on[0].toUpperCase()}${on.slice(1)} takes files up to ${fmt(plan.maxUploadBytes)}.`,
        action: upgrade ? `Send it optimized, or upgrade to ${upgrade.name}.` : 'Send it optimized, or pick a smaller format.',
        upgrade,
        waits: false,
      };
    case 'PLAN_DAILY_MODEL_UPLOADS_REACHED':
      return {
        title: 'Today’s models are used up',
        detail: `${on[0].toUpperCase()}${on.slice(1)} takes ${plan.modelsPerDay ?? 'a set number of'} models a day, and today’s are in.`,
        action: 'The move carries on by itself when lepoly accepts models again, as long as this program keeps running. You can also close it and resume later: nothing is lost.',
        upgrade,
        waits: true,
      };
    case 'API_QUOTA_EXCEEDED':
      return {
        title: 'Today’s API requests are used up',
        detail: 'lepoly’s daily API budget for this key is spent; it resets at 00:00 UTC.',
        action: 'The move carries on by itself after the reset while this program keeps running.',
        upgrade,
        waits: true,
      };
    case 'PENDING_UPLOADS_LIMIT':
      return {
        title: 'Too many unfinished uploads',
        detail: 'This key holds 20 uploads that never became models.',
        action: 'Let the models in flight finish, then resume. If it stays stuck, create a new key in lepoly: unfinished uploads belong to the key that started them.',
        upgrade: null,
        waits: false,
      };
    case 'UNAUTHORIZED':
      return {
        title: 'lepoly no longer accepts this key',
        detail: 'It may have expired or been revoked.',
        action: 'Create a new key in lepoly, disconnect, and connect again.',
        upgrade: null,
        waits: false,
      };
    case 'FORBIDDEN':
      return { title: 'This key may not do that', detail: error.message, action: 'Use a key with the manage preset for full control.', upgrade: null, waits: false };
    default:
      return null;
  }
}

/**
 * Warnings for a move before it starts, from the plan and the selection.
 * files: [{ sizeBytes }]; returns [{ level: 'stop' | 'warn' | 'info', code, text }]
 */
export function preflight(plan, files) {
  if (!plan) return [];
  const notes = [];
  const total = files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
  if (plan.overPlan) {
    const explained = explainLimit({ code: 'PLAN_SPACE_OVER_PLAN', details: { ...plan.raw } });
    notes.push({ level: 'stop', code: 'PLAN_SPACE_OVER_PLAN', text: `${explained.detail} ${explained.action}` });
  }
  if (plan.maxUploadBytes) {
    const tooLarge = files.filter((file) => (file.sizeBytes ?? 0) > plan.maxUploadBytes).length;
    if (tooLarge) {
      notes.push({
        level: 'warn',
        code: 'PLAN_UPLOAD_TOO_LARGE',
        text: `${tooLarge === 1 ? '1 file is' : `${tooLarge} files are`} over the ${plan.name} plan’s ${fmt(plan.maxUploadBytes)} per file. Optimizing may bring ${tooLarge === 1 ? 'it' : 'them'} under; otherwise lepoly refuses ${tooLarge === 1 ? 'it' : 'them'}.`,
      });
    }
  }
  if (plan.storageBytes && total > plan.storageBytes) {
    notes.push({
      level: 'warn',
      code: 'PLAN_STORAGE_QUOTA_EXCEEDED',
      text: `This selection is ${fmt(total)}; the ${plan.name} plan holds ${fmt(plan.storageBytes)} in all, models already there included. Optimize, move fewer models, or upgrade.`,
    });
  }
  if (plan.modelsPerDay && files.length > plan.modelsPerDay) {
    const days = Math.ceil(files.length / plan.modelsPerDay);
    notes.push({
      level: 'info',
      code: 'PLAN_DAILY_MODEL_UPLOADS_REACHED',
      text: `The ${plan.name} plan takes ${plan.modelsPerDay} models a day, so ${files.length} models take about ${days} days. The move waits at each day’s limit and carries on by itself while this program runs.`,
    });
  }
  return notes;
}
