import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContextMap } from '../extensions/message-context/client.js';

const tool = {
  type: 'function',
  function: {
    name: 'roll',
    description: 'Roll dice.',
    parameters: { type: 'object', properties: { roll: { type: 'string' } } }
  }
};

function makeContext(overrides = {}) {
  return {
    segments: [
      { category: 'card', text: 'Character description with several words.' },
      { category: 'persona', text: 'Auto is a male.' },
      { category: 'user', text: 'Tell me a random word.' },
      { category: 'character', text: 'Hi.' }
    ],
    tools: [tool],
    extra: { usage: { prompt_tokens: 900 } },
    ...overrides
  };
}

function legendValue(map, category) {
  return map.legend.find(item => item.category === category);
}

test('includes tool definitions in the context map total', () => {
  const withoutTools = buildContextMap(makeContext({ tools: [] }));
  const withTools = buildContextMap(makeContext());

  assert.equal(legendValue(withoutTools, 'tools'), undefined);
  assert.ok(legendValue(withoutTools, 'persona').count > 150);

  assert.ok(legendValue(withTools, 'tools'));
  assert.ok(legendValue(withTools, 'persona').count < legendValue(withoutTools, 'persona').count / 1.5);
  assert.equal(withTools.total, 900);
});

test('uses exact counts for tools, static fields, and messages', () => {
  const map = buildContextMap(makeContext(), { 0: 700, 1: 50, 2: 10, 3: 5, 4: 2 });

  assert.equal(legendValue(map, 'tools').count, 700);
  assert.equal(legendValue(map, 'card').count, 50);
  assert.equal(legendValue(map, 'persona').count, 10);
  assert.equal(legendValue(map, 'user').count, 5);
  assert.equal(legendValue(map, 'character').count, 2);
  assert.equal(legendValue(map, 'persona').value, '10 tok');
  assert.equal(legendValue(map, 'overhead').count, 133);
  assert.equal(map.total, 900);
  assert.equal(map.matrix[0].parts[0].category, 'overhead');
  const firstVisible = map.matrix.flatMap(cell => cell.parts).find(part => part.category !== 'overhead');
  assert.equal(firstVisible.category, 'tools');
});

test('keeps exact count indexes aligned when reasoning is filtered out', () => {
  const map = buildContextMap({
    segments: [
      { category: 'reasoning', text: 'A long private thought.' },
      { category: 'card', text: 'Character description.' },
      { category: 'user', text: 'Hello.' }
    ],
    extra: { usage: { prompt_tokens: 100 } }
  }, { 1: 40 });

  assert.equal(legendValue(map, 'reasoning'), undefined);
  assert.equal(legendValue(map, 'card').count, 40);
  assert.equal(legendValue(map, 'card').value, '40 tok');
});
