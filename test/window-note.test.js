import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotSwitch } from '../src/download-window.js';
import { noSwitchText, reasonCounts, unswitchable } from '../web/window-note.js';

test('cannotSwitch: Store first, then private, then draft; null when it can be switched', () => {
  assert.equal(cannotSwitch({ forSale: true, isPrivate: true, published: false }), 'forSale');
  assert.equal(cannotSwitch({ forSale: false, isPrivate: true, published: true }), 'private');
  assert.equal(cannotSwitch({ forSale: false, isPrivate: false, published: false }), 'draft');
  assert.equal(cannotSwitch({ forSale: false, isPrivate: false, published: true }), null);
});

const m = (noSwitch, extra = {}) => ({ available: false, switchable: false, noSwitch, ...extra });

test('only models with downloads off, a reason and not yet copied count', () => {
  const models = [m('private'), m('private', { migrated: true }), m(null, { switchable: true }), { available: true }, m('draft')];
  assert.equal(unswitchable(models).length, 2);
  assert.deepEqual(reasonCounts(models), [['private', 1], ['draft', 1]]);
});

test('noSwitchText: nothing to explain gives null', () => {
  assert.equal(noSwitchText([]), null);
  assert.equal(noSwitchText([m(null, { switchable: true })]), null);
});

test('noSwitchText: counts each reason and says how to fix it', () => {
  const text = noSwitchText([...Array(9)].map(() => m('private')).concat([m('draft'), m('draft'), m('forSale')]));
  assert.match(text, /^12 models have downloads turned off and can’t be switched: 9 private, 2 drafts and 1 for sale in the Store\./);
  assert.match(text, /never changes a model’s visibility/);
  assert.match(text, /To copy the others, turn on Download/);
});

test('noSwitchText: one private model, beside switchable ones', () => {
  assert.match(noSwitchText([m('private')], { others: true }), /^Another model has downloads turned off and can’t be switched: 1 private\. .*To copy them/);
});

test('noSwitchText: only Store models', () => {
  assert.match(noSwitchText([m('forSale'), m('forSale')]), /2 models have .*2 for sale in the Store\..*Store models can’t be copied\.$/);
});
