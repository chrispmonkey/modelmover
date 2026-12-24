// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A small JSON Schema checker for the subset Model Mover's schemas use (the MCP server's output
// schemas, and the phone remote's messages in ./remote-schema.js):
//   type (one or a list; "integer" and "null" included), properties, required,
//   additionalProperties (false or a schema), items, minItems, maxItems, enum, const, anyOf,
//   minLength, maxLength, pattern, minimum, maximum, $ref to "#/$defs/<name>" (against `root`).
// Returns the problems found, as "path: what"; none when the value matches. Lengths count UTF-16 code
// units, as JavaScript strings do; the remote's limits leave room for that.

export function schemaProblems(schema, value, path = '$', root = schema) {
  if (!schema || typeof schema !== 'object') return [];
  if (schema.$ref) {
    const name = /^#\/\$defs\/(.+)$/.exec(schema.$ref)?.[1];
    const target = name ? root?.$defs?.[name] : null;
    if (!target) return [`${path}: unknown $ref ${schema.$ref}`];
    return schemaProblems(target, value, path, root);
  }
  const problems = [];
  if (schema.anyOf) {
    const each = schema.anyOf.map((s) => schemaProblems(s, value, path, root));
    if (!each.some((p) => p.length === 0)) problems.push(`${path}: matches none of anyOf (${each.map((p) => p[0]).join(' | ')})`);
  }
  if (schema.type !== undefined) {
    const types = [].concat(schema.type);
    const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
    const ok = types.some((t) => (t === 'integer' ? Number.isInteger(value) : t === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeOf(value) === t));
    if (!ok) return [...problems, `${path}: is ${typeOf(value)}, not ${types.join(' or ')}`];
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) problems.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  if ('const' in schema && schema.const !== value) problems.push(`${path}: is not ${JSON.stringify(schema.const)}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) problems.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) problems.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) problems.push(`${path}: doesn't match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${path}: above ${schema.maximum}`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const name of schema.required ?? []) if (!(name in value)) problems.push(`${path}.${name}: missing`);
    for (const [name, v] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, name)) problems.push(...schemaProblems(schema.properties[name], v, `${path}.${name}`, root));
      else if (schema.additionalProperties === false) problems.push(`${path}.${name}: not allowed`);
      else if (typeof schema.additionalProperties === 'object') problems.push(...schemaProblems(schema.additionalProperties, v, `${path}.${name}`, root));
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) problems.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) problems.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => problems.push(...schemaProblems(schema.items, v, `${path}[${i}]`, root)));
  }
  return problems;
}
