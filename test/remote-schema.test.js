// The phone remote's schemas (src/remote-schema.js) hold together, and the spec
// (docs/remote-protocol.md) names everything they define: endpoints, error codes, events, schemas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { bundle, ENDPOINTS, ERRORS, PROTOCOL, SCHEMAS } from '../src/remote-schema.js';
import { schemaProblems } from '../src/json-schema.js';

const SPEC = await readFile(new URL('../docs/remote-protocol.md', import.meta.url), 'utf8');

function refs(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => refs(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) k === '$ref' ? out.push(v) : refs(v, out);
  return out;
}

test('every schema stands alone: each $ref resolves in its own $defs, ids are unique', () => {
  const ids = new Set();
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema', name);
    assert.ok(!ids.has(schema.$id), name);
    ids.add(schema.$id);
    for (const ref of refs(schema)) {
      const def = /^#\/\$defs\/(.+)$/.exec(ref)?.[1];
      assert.ok(def && schema.$defs[def], `${name}: ${ref}`);
    }
  }
});

test('the endpoints name schemas that exist; requests are strict', () => {
  for (const e of ENDPOINTS) {
    for (const name of [e.request, e.response, ...Object.values(e.events ?? {})].filter(Boolean)) assert.ok(SCHEMAS[name], `${e.method} ${e.path}: ${name}`);
    assert.match(e.path, /^\/v1\/[a-z/]+$/);
    if (e.request) assert.equal(SCHEMAS[e.request].additionalProperties, false, `${e.request} is strict`);
  }
  assert.deepEqual(ENDPOINTS.filter((e) => !e.auth).map((e) => e.path), ['/v1/hello', '/v1/pair'], 'only hello and pair go without a token');
});

test('the checker accepts good messages and names what is wrong in bad ones', () => {
  const pair = { protocol: PROTOCOL, offer: 'o'.repeat(22), code: 'c'.repeat(43), device: { name: 'Phone', platform: 'ios' }, publicKey: 'k'.repeat(43) };
  assert.deepEqual(schemaProblems(SCHEMAS.pairRequest, pair), []);
  assert.match(schemaProblems(SCHEMAS.pairRequest, { ...pair, code: 'short' }).join(), /code/);
  assert.match(schemaProblems(SCHEMAS.pairRequest, { ...pair, device: { name: '', platform: 'ios' } }).join(), /shorter than 1/);
  assert.match(schemaProblems(SCHEMAS.pairRequest, { ...pair, device: { name: 'x', platform: 'windows-phone' } }).join(), /not one of/);
  assert.match(schemaProblems(SCHEMAS.pairRequest, { ...pair, keys: 'please' }).join(), /not allowed/);
  assert.match(schemaProblems(SCHEMAS.copyStartRequest, { ids: [] }).join(), /fewer than 1/);
  assert.match(schemaProblems(SCHEMAS.copyStartRequest, { ids: ['a'], options: { makeDownloadable: true } }).join(), /not allowed/);
  assert.deepEqual(schemaProblems(SCHEMAS.copyStartRequest, { ids: ['a'], options: { temporarilyDownloadable: true } }), [], 'the Beta option, as the page sends it');
  assert.match(schemaProblems(SCHEMAS.errorResponse, { error: { code: 'x', message: 'y' } }).join(), /match/);
  assert.deepEqual(schemaProblems(SCHEMAS.errorResponse, { error: { code: 'RATE_LIMITED', message: 'Wait.', retryAfter: 30 } }), []);
});

test('the spec names every endpoint, error code, event and message schema', () => {
  for (const e of ENDPOINTS) assert.ok(SPEC.includes(`${e.method} ${e.path}`), `${e.method} ${e.path}`);
  for (const code of Object.keys(ERRORS)) assert.ok(SPEC.includes(code), code);
  for (const name of Object.keys(SCHEMAS)) assert.ok(SPEC.includes(`\`${name}\``) || SPEC.includes(name), name);
  for (const event of ['hello', 'run', 'items', 'revoked']) assert.ok(SPEC.includes(`| \`${event}\``), event);
  assert.ok(SPEC.includes(PROTOCOL));
});

test('`node src/remote-schema.js` prints them all as one JSON document', () => {
  const printed = JSON.parse(execFileSync(process.execPath, [new URL('../src/remote-schema.js', import.meta.url).pathname], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }));
  assert.deepEqual(printed, JSON.parse(JSON.stringify(bundle())));
  assert.equal(printed.protocol, PROTOCOL);
  assert.equal(printed.errors.RATE_LIMITED.status, 429);
});
