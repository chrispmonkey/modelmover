import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explainLimit, planFromDetails, preflight } from '../src/plans.js';

// The refusal Lepoly sent for a Free space that ran out of storage (December 2026).
const OVER_PLAN = {
  code: 'PLAN_SPACE_OVER_PLAN',
  tier: 'free',
  limit: { name: 'storageBytesPerSeat', value: 524288000 },
  upgradeTo: 'starter',
  overPlanReasons: ['STORAGE_EXCEEDED'],
  storage: { quotaBytes: 524288000, seats: 1 },
};
const MB = 1024 ** 2;

test('planFromDetails reads the plan from a refusal, preferring Lepoly’s numbers', () => {
  const plan = planFromDetails(OVER_PLAN);
  assert.equal(plan.name, 'Free');
  assert.equal(plan.storageBytes, 500 * MB);
  assert.equal(plan.maxUploadBytes, 100 * MB);
  assert.equal(plan.modelsPerDay, 10);
  assert.equal(plan.overPlan, true);
  assert.equal(planFromDetails({ tier: 'team', storage: { quotaBytes: 1, seats: 3 } }).modelsPerDay, 900, 'Team counts models per seat');
});

test('every plan refusal gets a title, a reason and something to do', () => {
  for (const code of ['PLAN_SPACE_OVER_PLAN', 'PLAN_STORAGE_QUOTA_EXCEEDED', 'PLAN_UPLOAD_TOO_LARGE', 'PLAN_DAILY_MODEL_UPLOADS_REACHED', 'API_QUOTA_EXCEEDED', 'PENDING_UPLOADS_LIMIT', 'UNAUTHORIZED']) {
    const explained = explainLimit({ code, details: { tier: 'free', upgradeTo: 'starter' } });
    assert.ok(explained.title && explained.detail && explained.action, code);
  }
  const overPlan = explainLimit({ code: 'PLAN_SPACE_OVER_PLAN', details: OVER_PLAN });
  assert.equal(overPlan.detail, 'Your space is on the Free plan and holds more than its 500 MB of storage, so Lepoly accepts no new models until that changes.');
  assert.deepEqual(overPlan.upgrade, { tier: 'starter', name: 'Starter', url: 'https://lepoly.com/pricing' });
  assert.equal(explainLimit({ code: 'PLAN_DAILY_MODEL_UPLOADS_REACHED', details: { tier: 'free' } }).waits, true);
  assert.equal(explainLimit({ code: 'NOT_A_LIMIT' }), null);
});

test('preflight warns about what will not fit before anything moves', () => {
  const plan = planFromDetails({ ...OVER_PLAN, code: undefined });
  const files = [...Array(12)].map((_, i) => ({ sizeBytes: i === 0 ? 120 * MB : 40 * MB }));
  const codes = preflight(plan, files).map((note) => note.code);
  assert.deepEqual(codes, ['PLAN_UPLOAD_TOO_LARGE', 'PLAN_STORAGE_QUOTA_EXCEEDED', 'PLAN_DAILY_MODEL_UPLOADS_REACHED']);
  assert.equal(preflight(planFromDetails(OVER_PLAN), [])[0].level, 'stop');
  assert.deepEqual(preflight(null, files), []);
});
