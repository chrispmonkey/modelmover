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

// ---- the option and its confirmation, in words: the app's page and the phone remote say the same ----
// Each text is a list of runs: { text } or { text, bold: true }.

const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

export const OPTION_TITLE = 'Make them downloadable just for this copy, then switch back';
export const OPTION_BADGE = 'Beta';
export const OPTION_HEADING = 'Models with no download';

/** Under the option: `n` models on Sketchfab have downloads off and could be switched. */
export const optionDetail = (n) => [
  { text: `${count(n, 'model')} on Sketchfab ${n === 1 ? 'has' : 'have'} downloads turned off. With this on, each one you select is made downloadable just before its own download and switched back right after, one at a time, usually for a few seconds. ` },
  { text: 'While it is switched, anyone who can see the model on Sketchfab can download it', bold: true },
  { text: ' under its license. It adds a little time per model, and on plans with view-only credits each switch back uses one. Store, private and draft models are never switched. ' },
];

/** The confirmation before a copy that switches `n` models: its title, its button, its paragraphs. */
export const confirmTitle = (n) => `Make up to ${count(n, 'model')} downloadable for a moment?`;
export const confirmAction = (n) => `Copy, switching ${n === 1 ? 'it' : 'them'} back after`;
export const CONFIRM_BODY = [
  [{ text: 'Each of these Sketchfab models is made downloadable just before its own download and switched back to not downloadable right after, whether the download works or not. Only one is downloadable at a time, usually for a few seconds.' }],
  [{ text: 'While a model is switched, anyone who can see it on Sketchfab can download it', bold: true }, { text: ', under its license. If you stop or pause, or the app closes, what is open is switched back; if Sketchfab refuses, the app says so and keeps trying.' }],
];
export const CONFIRM_NOTE = 'Beta. Every change is recorded in sketchfab-changes.csv in the export folder. ';
export const DISCLOSURE_SUMMARY = 'What this changes on your Sketchfab account';
