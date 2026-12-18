import assert from 'node:assert/strict';
import { TOOLS } from '../src/mcp.js';

// A small JSON Schema checker for the subset the MCP server's outputSchemas use: type (one or a list,
// "integer" and "null" included), properties, required, additionalProperties (false or a schema),
// items, enum and anyOf. Returns the problems found, as "path: what"; none when the value matches.
export function schemaProblems(schema, value, path = '$') {
  if (!schema || typeof schema !== 'object') return [];
  const problems = [];
  if (schema.anyOf) {
    const each = schema.anyOf.map((s) => schemaProblems(s, value, path));
    if (!each.some((p) => p.length === 0)) problems.push(`${path}: matches none of anyOf (${each.map((p) => p[0]).join(' | ')})`);
  }
  if (schema.type !== undefined) {
    const types = [].concat(schema.type);
    const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
    const ok = types.some((t) => (t === 'integer' ? Number.isInteger(value) : t === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeOf(value) === t));
    if (!ok) return [...problems, `${path}: is ${typeOf(value)}, not ${types.join(' or ')}`];
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) problems.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const name of schema.required ?? []) if (!(name in value)) problems.push(`${path}.${name}: missing`);
    for (const [name, v] of Object.entries(value)) {
      if (schema.properties?.[name]) problems.push(...schemaProblems(schema.properties[name], v, `${path}.${name}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${name}: not allowed`);
      else if (typeof schema.additionalProperties === 'object') problems.push(...schemaProblems(schema.additionalProperties, v, `${path}.${name}`));
    }
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => problems.push(...schemaProblems(schema.items, v, `${path}[${i}]`)));
  return problems;
}

/**
 * A tool result, checked as a client would: a success's structuredContent matches the tool's
 * outputSchema, and its text block holds the same JSON; a failure (isError) is text only. `data` is
 * the JSON either way.
 */
export function checked(name, result) {
  const text = result.content?.find((c) => c.type === 'text')?.text;
  assert.ok(text, `${name}: a text block for older clients`);
  if (result.isError) {
    assert.equal(result.structuredContent, undefined, `${name}: a failure carries no structuredContent`);
    return { ...result, data: JSON.parse(text) };
  }
  const problems = schemaProblems(TOOLS.find((t) => t.name === name).outputSchema, result.structuredContent);
  assert.deepEqual(problems, [], `${name}: structuredContent matches outputSchema`);
  assert.deepEqual(JSON.parse(text), result.structuredContent);
  return { ...result, data: result.structuredContent };
}
