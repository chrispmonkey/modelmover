// The setup's navigation (web/setup-steps.js): which screen a step opens, which steps of the step bar
// lead somewhere, where Back goes, and what the page says when a connected side's key changes or fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCREENS, screenFor, screenFromHash, sideReady, reachableSteps, backOf, connectedAs, changeNote, keptNote, placeholderFor } from '../web/setup-steps.js';

const sf = { provider: 'sketchfab', scope: null, account: { id: 'me1', username: 'ann', name: 'Ann' } };
const lp = { provider: 'lepoly', scope: 'space', account: { name: 'Space' } };
const local = { provider: 'local', scope: '/Users/me/3D', account: null };

test('step names and hashes map onto the four screens', () => {
  assert.deepEqual(SCREENS, ['route', 'source', 'destination', 'check']);
  assert.equal(screenFor('from'), 'route');
  assert.equal(screenFor('to'), 'route');
  assert.equal(screenFor('destination'), 'destination');
  assert.equal(screenFor('connect'), null);
  assert.equal(screenFromHash('#source'), 'source');
  assert.equal(screenFromHash('check'), 'check');
  assert.equal(screenFromHash('#token=abc'), null);
  assert.equal(screenFromHash(''), null);
  assert.equal(screenFromHash(undefined), null);
});

test('a side is ready only when connected to the platform the route picked, and not being redone', () => {
  const session = { source: sf, destination: null };
  assert.equal(sideReady(session, 'source', 'sketchfab'), true);
  assert.equal(sideReady(session, 'source', 'thingiverse'), false, 'the route changed the source');
  assert.equal(sideReady(session, 'source', 'sketchfab', new Set(['source'])), false);
  assert.equal(sideReady(session, 'destination', 'lepoly'), false);
  assert.equal(sideReady(session, 'source', null), false);
});

test('the step bar: done steps lead back, Connect once both are picked, Check once both are connected', () => {
  const none = { source: null, destination: null };
  assert.deepEqual([...reachableSteps({ at: 'route', from: null, to: null, session: none })], []);
  assert.deepEqual([...reachableSteps({ at: 'route', from: 'sketchfab', to: 'lepoly', session: none })], ['connect']);
  // On the Lepoly screen with Sketchfab connected: back to the route, nothing ahead yet.
  assert.deepEqual([...reachableSteps({ at: 'connect', from: 'sketchfab', to: 'lepoly', session: { source: sf, destination: null } })], ['route']);
  // Both connected, back on a connect screen: Check is ahead and reachable, later progress kept.
  const both = { source: sf, destination: lp };
  assert.deepEqual([...reachableSteps({ at: 'connect', from: 'sketchfab', to: 'lepoly', session: both })], ['route', 'check']);
  assert.deepEqual([...reachableSteps({ at: 'route', from: 'sketchfab', to: 'lepoly', session: both })], ['connect', 'check']);
  // The route now picks another source: Check isn't reachable until it's connected.
  assert.deepEqual([...reachableSteps({ at: 'route', from: 'thingiverse', to: 'lepoly', session: both })], ['connect']);
  assert.deepEqual([...reachableSteps({ at: 'check', from: 'sketchfab', to: 'lepoly', session: both })], ['route', 'connect']);
  assert.deepEqual([...reachableSteps({ at: 'connect', from: 'sketchfab', to: 'lepoly', session: both, redo: new Set(['destination']) })], ['route']);
});

test('Back leads one screen back, named after the platform there', () => {
  assert.equal(backOf('route'), null);
  assert.deepEqual(backOf('source', { from: 'Sketchfab', to: 'Lepoly' }), { screen: 'route', label: 'Back to the route' });
  assert.deepEqual(backOf('destination', { from: 'Sketchfab', to: 'Lepoly' }), { screen: 'source', label: 'Back to Sketchfab' });
  assert.deepEqual(backOf('check', { from: 'Local folder', to: 'S3-compatible storage' }), { screen: 'destination', label: 'Back to S3-compatible storage' });
  assert.deepEqual(backOf('destination'), { screen: 'source', label: 'Back' });
});

test('who a side is connected as: user name, else account name, else the folder', () => {
  assert.equal(connectedAs(sf), 'ann');
  assert.equal(connectedAs(lp), 'Space');
  assert.equal(connectedAs(local), '/Users/me/3D');
  assert.equal(connectedAs(null), null);
});

test('a changed key: the same account says so; another account says what it clears', () => {
  assert.equal(changeNote({ name: 'Sketchfab', side: 'source', before: sf, after: { ...sf } }), 'Sketchfab reconnected as ann. The new key works.');
  const bob = { ...sf, account: { id: 'me2', username: 'bob' } };
  assert.match(changeNote({ name: 'Sketchfab', side: 'source', before: sf, after: bob }), /^Now connected to Sketchfab as bob instead of ann\. .*picked from the other one is cleared/);
  assert.equal(changeNote({ name: 'Lepoly', side: 'destination', before: lp, after: { ...lp, scope: 'studio', account: { name: 'Studio' } } }), 'Now connected to Lepoly as Studio instead of Space. Copies go to this account now.');
  assert.match(changeNote({ name: 'Local folder', side: 'source', before: local, after: { ...local, scope: '/tmp/other' } }), /as \/tmp\/other instead of \/Users\/me\/3D/);
});

test('a refused new key says the old connection still works', () => {
  assert.equal(keptNote('Sketchfab', sf), 'Nothing changed: Sketchfab is still connected as ann with the key it had.');
  assert.equal(keptNote('Local folder', local, { folder: true }), 'Nothing changed: Local folder is still connected as /Users/me/3D, to the same folder.');
  assert.equal(keptNote('Lepoly', null), 'Nothing changed: Lepoly is still connected with the key it had.');
});

test('a value the program holds is never asked for again', () => {
  assert.equal(placeholderFor({ secret: true, placeholder: 'lp_…' }, true), '•••••••• Leave empty to keep it');
  assert.equal(placeholderFor({ secret: false, placeholder: 'my-bucket' }, true), 'Leave empty to keep it');
  assert.equal(placeholderFor({ secret: true, placeholder: 'lp_…' }, false), 'lp_…');
  assert.equal(placeholderFor({ secret: false }, false), '');
});
