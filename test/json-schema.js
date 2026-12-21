import assert from 'node:assert/strict';
import { TOOLS } from '../src/mcp.js';
import { schemaProblems } from '../src/json-schema.js';

// The checker lives in src/ now (the phone remote validates its messages with it too).
export { schemaProblems };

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
