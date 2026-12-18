import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateToolPart } from '../tool-validation.js';
import { withReasoningParts } from '../client.js';

const tool = {
  name: 'lookup',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1 },
      tags: { type: 'array', items: { type: 'string' } }
    },
    required: ['query'],
    additionalProperties: false
  },
  validateResult(result) {
    if (!result.startsWith('ok:')) throw new Error('Result must start with ok:');
  }
};

test('accepts valid tool requests and results', () => {
  const validation = validateToolPart(tool, '{"query":"ivy","limit":2,"tags":["fae"]}', 'ok: two entries');
  assert.deepEqual(validation, { argumentsError: '', resultError: '' });
});

test('rejects malformed and non-conforming tool requests', () => {
  assert.match(validateToolPart(tool, '{"query":', 'ok:').argumentsError, /Invalid JSON/);
  assert.equal(validateToolPart(tool, '[]', 'ok:').argumentsError, 'Arguments must be an object, not array');
  assert.equal(validateToolPart(tool, '{"limit":2}', 'ok:').argumentsError, 'Missing required field: query');
  assert.equal(validateToolPart(tool, '{"query":""}', 'ok:').argumentsError, 'query is too short');
  assert.equal(validateToolPart(tool, '{"query":"ivy","limit":0}', 'ok:').argumentsError, 'limit is too small');
  assert.equal(validateToolPart(tool, '{"query":"ivy","extra":true}', 'ok:').argumentsError, 'Unexpected field: extra');
  assert.equal(validateToolPart(tool, '{"query":"ivy","tags":[2]}', 'ok:').argumentsError, 'tags[0] must be a string');
});

test('rejects results through the tool validator', () => {
  const validation = validateToolPart(tool, '{"query":"ivy"}', 'bad');
  assert.equal(validation.argumentsError, '');
  assert.equal(validation.resultError, 'Result must start with ok:');
});

test('rejects unknown tools', () => {
  assert.equal(validateToolPart(null, '{}', '').argumentsError, 'Unknown tool');
});

test('only checks fields that changed', () => {
  assert.deepEqual(
    validateToolPart(tool, '{"limit":0}', 'ok: x', { checkArguments: false, checkResult: true }),
    { argumentsError: '', resultError: '' }
  );
  assert.deepEqual(
    validateToolPart(tool, '{"query":"ivy"}', 'bad', { checkArguments: false, checkResult: true }),
    { argumentsError: '', resultError: 'Result must start with ok:' }
  );
  assert.deepEqual(
    validateToolPart(tool, '{"query":"ivy"}', 'bad', { checkArguments: true, checkResult: false }),
    { argumentsError: '', resultError: '' }
  );
  assert.deepEqual(
    validateToolPart(tool, '{"query":', 'bad', { checkArguments: false, checkResult: true }),
    { argumentsError: '', resultError: '' }
  );
});

test('replaces reasoning parts with the edited reasoning block and clears signatures', () => {
  const parts = [
    { type: 'reasoning', text: 'Old first thought.', signature: 'sig-1' },
    { type: 'text', text: 'Visible.' },
    { type: 'reasoning', text: 'Old second thought.', signature: 'sig-2' },
    { type: 'tool', callId: 'call_1', name: 'lookup' }
  ];

  assert.deepEqual(withReasoningParts(parts, 'Edited thought.'), [
    { type: 'reasoning', text: 'Edited thought.' },
    { type: 'text', text: 'Visible.' },
    { type: 'tool', callId: 'call_1', name: 'lookup' }
  ]);
  assert.deepEqual(withReasoningParts(parts, ''), [
    { type: 'text', text: 'Visible.' },
    { type: 'tool', callId: 'call_1', name: 'lookup' }
  ]);
  assert.deepEqual(withReasoningParts([{ type: 'text', text: 'Visible.' }], 'New thought.'), [
    { type: 'reasoning', text: 'New thought.' },
    { type: 'text', text: 'Visible.' }
  ]);
});
