// Why some Sketchfab models with downloads off can't be made downloadable for a moment (the Beta
// option), in words for the settings panel. Pure, so the tests can run it in Node.

const REASONS = [
  ['private', (n) => `${n} private`],
  ['draft', (n) => `${n} ${n === 1 ? 'draft' : 'drafts'}`],
  ['forSale', (n) => `${n} for sale in the Store`],
];

/** The models the option can't switch: downloads off, not copied yet, and a reason (noSwitch). */
export const unswitchable = (models) => (models ?? []).filter((m) => !m.available && !m.switchable && m.noSwitch && !m.migrated);

/** How many of each reason, in a fixed order: [['private', 9], ['draft', 2]]. */
export function reasonCounts(models) {
  const counts = new Map();
  for (const m of unswitchable(models)) counts.set(m.noSwitch, (counts.get(m.noSwitch) ?? 0) + 1);
  return REASONS.filter(([key]) => counts.has(key)).map(([key]) => [key, counts.get(key)]);
}

/**
 * The explanation, or null when there's nothing to explain. `others` is true when the option is
 * shown too, for models it can switch.
 */
export function noSwitchText(models, { others = false } = {}) {
  const counts = reasonCounts(models);
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  if (!total) return null;
  const parts = counts.map(([key, n]) => REASONS.find(([k]) => k === key)[1](n));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  const head = `${others ? `${total === 1 ? 'Another model has' : `${total} more models have`}` : `${total === 1 ? '1 model has' : `${total} models have`}`} downloads turned off and can’t be switched: ${list}.`;
  const why = 'The app never changes a model’s visibility and never touches Store models, so these are left out.';
  const store = counts.some(([key]) => key === 'forSale');
  const fix = store && counts.length === 1
    ? 'Store models can’t be copied.'
    : store
    ? 'To copy the others, turn on Download for each on Sketchfab (Edit Properties → Download), or make it public, then re-check. Store models can’t be copied.'
    : 'To copy them, turn on Download for each on Sketchfab (Edit Properties → Download), or make it public, then re-check.';
  return `${head} ${why} ${fix}`;
}
