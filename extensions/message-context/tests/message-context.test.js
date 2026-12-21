import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContextMap,
  buildPromptLines,
  buildResponseMap,
  cachedTokenCount,
  rememberTokenCount,
  statsFor,
  TOKEN_CACHE_LIMIT
} from '../client.js';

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
    ...(overrides.message ? {} : { message: { generation: { usage: { prompt_tokens: 900 } } } }),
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

test('shows total cached reads separately from the context cache', () => {
  const generation = {
    startUsage: {
      prompt_tokens: 9,
      completion_tokens: 5,
      total_tokens: 14,
      prompt_tokens_details: { cached_tokens: 1 }
    },
    usage: {
      prompt_tokens: 9,
      completion_tokens: 5,
      total_tokens: 14,
      prompt_tokens_details: { cached_tokens: 1 }
    },
    usageTotal: {
      prompt_tokens: 13,
      completion_tokens: 5,
      prompt_tokens_details: { cached_tokens: 5 }
    }
  };
  const context = makeContext({ message: { generation } });

  const map = buildContextMap(context);
  assert.equal(map.total, 9);
  assert.equal(map.cache.cached, 1);
  assert.equal(map.cache.uncached, 8);

  const cached = statsFor(generation).find(item => item.key === 'cached-tokens');
  assert.equal(cached.label, 'cache reads');
  assert.equal(cached.value, '5 tok');
  assert.match(cached.title, /all requests/);
});

test('uses the first request for the context map', () => {
  const context = makeContext({
    message: {
      generation: {
        startUsage: { prompt_tokens: 20, prompt_tokens_details: { cached_tokens: 5 } },
        usage: { prompt_tokens: 30, prompt_tokens_details: { cached_tokens: 10 } }
      }
    }
  });

  const map = buildContextMap(context);
  assert.equal(map.total, 20);
  assert.equal(map.cache.cached, 5);
  assert.equal(map.cache.uncached, 15);
});

test('uses current usage when start usage is unavailable', () => {
  const context = makeContext({
    message: {
      generation: {
        usage: { prompt_tokens: 30 },
        usageTotal: { prompt_tokens: 40 }
      }
    }
  });

  const map = buildContextMap(context, { 0: 2, 1: 3, 2: 1, 3: 1, 4: 2 });
  assert.equal(map.total, 30);
});

test('builds a response map from all generated parts', () => {
  const parts = [
    { type: 'reasoning', text: 'Think first.' },
    { type: 'tool', name: 'lookup', arguments: '{"q":1}', result: 'Tool result.' },
    { type: 'reasoning', text: 'Final thought.' },
    { type: 'text', text: 'Final answer.' }
  ];
  const map = buildResponseMap(parts, {
    '0:text': 2,
    '1:call': 5,
    '1:result': 3,
    '2:text': 4,
    '3:text': 1
  });

  assert.equal(map.total, 15);
  assert.deepEqual(map.legend.map(item => [item.category, item.count]), [
    ['reasoning', 6],
    ['tool-call', 5],
    ['tool', 3],
    ['response', 1]
  ]);
});

test('omits inline macro parts from the response map', () => {
  const parts = [
    { type: 'text', text: 'Before <set_stat>{"emoji":"❤️","value":"4/5"}</set_stat> after' },
    { type: 'tool', name: 'set_stat', inline: true, arguments: '{"emoji":"❤️","value":"4/5"}', result: '❤️ 4/5' },
    { type: 'text', text: ' more' }
  ];
  const map = buildResponseMap(parts, {
    '0:text': 5,
    '1:call': 99,
    '1:result': 99,
    '2:text': 2
  });

  assert.equal(map.total, 7);
  assert.deepEqual(map.legend.map(item => [item.category, item.count]), [
    ['response', 7]
  ]);
});

test('always counts reasoning sent back during tool rounds', () => {
  const map = buildContextMap({
    segments: [
      { category: 'reasoning', text: 'Sent back.', sent: true },
      { category: 'reasoning', text: 'Not sent.' },
      { category: 'user', text: 'Hello.' }
    ]
  });

  assert.equal(map.total, 5);
  assert.equal(map.unit, 'tok');
  assert.equal(legendValue(map, 'reasoning').count, 3);
  assert.equal(legendValue(map, 'reasoning').value, '~3 tok');
});

test('uses aggregate timing tokens when usage is unavailable', () => {
  const generation = {
    timings: { prompt_n: 9, cache_n: 1, predicted_n: 5 },
    timingsTotal: { prompt_n: 13, cache_n: 5, predicted_n: 5 }
  };
  const context = makeContext({ message: { generation } });

  const map = buildContextMap(context);
  assert.equal(map.total, 9);
  assert.equal(map.cache.cached, 1);

  const cached = statsFor(generation).find(item => item.key === 'cached-tokens');
  assert.equal(cached.label, 'cache reads');
  assert.equal(cached.value, '5 tok');
});

test('keeps exact count indexes aligned when reasoning is filtered out', () => {
  const map = buildContextMap({
    segments: [
      { category: 'reasoning', text: 'A long private thought.' },
      { category: 'card', text: 'Character description.' },
      { category: 'user', text: 'Hello.' }
    ],
    message: { generation: { usage: { prompt_tokens: 100 } } }
  }, { 1: 40 });

  assert.equal(legendValue(map, 'reasoning'), undefined);
  assert.equal(legendValue(map, 'card').count, 40);
  assert.equal(legendValue(map, 'card').value, '40 tok');
});

test('keeps exact counts when the prompt total is unknown', () => {
  const map = buildContextMap({
    segments: [
      { category: 'card', text: 'Character description.' },
      { category: 'user', text: 'Hello.' }
    ]
  }, { 0: 40 });

  assert.equal(legendValue(map, 'card').count, 40);
  assert.equal(legendValue(map, 'card').value, '40 tok');
  assert.equal(legendValue(map, 'user').value, '~2 tok');
  assert.equal(map.total, 42);
  assert.equal(map.approx, true);
  assert.equal(map.known, false);
});

test('labels author note segments as their own category', () => {
  const map = buildContextMap(makeContext({
    segments: [{ category: 'author-note', text: 'Stay tense.' }],
    tools: [],
    message: { generation: {} }
  }));
  const note = legendValue(map, 'author-note');
  assert.equal(note.label, 'Author note');
  assert.equal(note.count, 3);
});

test('evicts the least recently used token count entries', () => {
  for (let index = 0; index < TOKEN_CACHE_LIMIT; index += 1) {
    rememberTokenCount(`key-${index}`, index);
  }
  assert.equal(cachedTokenCount('key-0'), 0);
  rememberTokenCount('overflow', 1);

  assert.equal(cachedTokenCount('key-0'), 0);
  assert.equal(cachedTokenCount('key-1'), undefined);
  assert.equal(cachedTokenCount('overflow'), 1);
});

test('splits raw prompt sections into full-width lines', () => {
  const lines = buildPromptLines([
    { text: 'A<', role: 'assistant', template: true },
    { text: 'Hello\nworld', role: 'assistant', template: false },
    { text: '>A\nU<', role: 'user', template: true },
    { text: 'Hi', role: 'user', template: false }
  ]);

  assert.equal(lines.length, 3);
  assert.equal(lines[0].role, 'assistant');
  assert.deepEqual(lines[0].parts.map(part => part.text), ['A<', 'Hello']);
  assert.equal(lines[1].role, 'assistant');
  assert.deepEqual(lines[1].parts.map(part => part.text), ['world', '>A']);
  assert.equal(lines[2].role, 'user');
  assert.deepEqual(lines[2].parts.map(part => part.text), ['U<', 'Hi']);
});

test('keeps blank prompt lines as empty full-width lines', () => {
  const lines = buildPromptLines([{ text: 'a\n\nb', role: 'system', template: false }]);
  assert.deepEqual(lines.map(line => line.parts.map(part => part.text)), [['a'], [], ['b']]);
  assert.equal(lines[1].role, 'system');
});

test('prefers the message role on a mixed template and message line', () => {
  const lines = buildPromptLines([
    { text: 'A<', role: 'assistant', template: true },
    { text: 'Hi', role: 'user', template: false }
  ]);
  assert.equal(lines[0].role, 'user');
  assert.deepEqual(lines[0].parts.map(part => part.role), ['assistant', 'user']);
});
