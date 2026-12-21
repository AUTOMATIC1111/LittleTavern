import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt as buildPromptCore, buildPromptWithSegments as buildPromptWithSegmentsCore } from '../public/prompt.js';
import {
  canonicalMessages,
  imageFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  textSegment,
  textMessageFixture,
  toolFixture,
  userMessageFixture
} from './support/message-fixtures.js';

function buildPrompt(character, userName, messages, persona, options) {
  return buildPromptCore(character, userName, canonicalMessages(messages), persona, options);
}

function buildPromptWithSegments(character, userName, messages, persona, options) {
  return buildPromptWithSegmentsCore(character, userName, canonicalMessages(messages), persona, options);
}
import { GROUP_CHARACTERS_BLOCK_ID, INLINE_DEFINITIONS_FIELD_ID, createDefaultContext, normalizeContextDocument } from '../public/context.js';

const KEEP_MERGE = { adjacent: 'keep' };
const TOP_MERGE = { adjacent: 'merge', system: 'top' };
const DEFAULT_LAYOUT = createDefaultContext();

test('builds the default context prompt with role history', () => {
  const prompt = buildPrompt({
    name: 'Iris',
    description: 'A radio operator.',
    personality: 'Dry.',
    scenario: 'A tower.',
    system_prompt: '',
    post_history_instructions: ''
  }, 'Master', [
    textMessageFixture('The radio is warm.', {}),
    textMessageFixture('Anything on the wire?', { role: 'user' })
  ], null, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'A radio operator.\n\nPersonality: Dry.\n\nScenario: A tower.' },
    { role: 'assistant', content: 'The radio is warm.' },
    { role: 'user', content: 'Anything on the wire?' }
  ]);
});

test('places the card system prompt in its layout block', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });
  const prompt = buildPrompt({
    name: 'Iris',
    system_prompt: 'System card.'
  }, 'Master', [
    textMessageFixture('The radio is warm.', {}),
    textMessageFixture('Anything on the wire?', { role: 'user' })
  ], null, { layout, merge: KEEP_MERGE, inputIndex: 1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'System card.' },
    { role: 'assistant', content: 'The radio is warm.' },
    { role: 'user', content: 'Anything on the wire?' }
  ]);
});

test('substitutes character and user macros', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt' },
      { kind: 'field', enabled: true, role: 'user', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });
  const prompt = buildPrompt({
    name: 'Iris',
    description: '{{char}} watches {{user}}.',
    personality: '',
    scenario: '',
    system_prompt: 'You are {{char}}. The user is {{user}}.',
    post_history_instructions: ''
  }, 'Master', [
    textMessageFixture('{{char}} looks up.', {}),
    textMessageFixture('{{user}} waits.', { role: 'user' })
  ], null, { layout, merge: KEEP_MERGE, inputIndex: 1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. The user is Master.' },
    { role: 'user', content: 'Iris watches Master.' },
    { role: 'assistant', content: 'Iris looks up.' },
    { role: 'user', content: 'Master waits.' }
  ]);
});

test('skips system messages and empty history', () => {
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('hidden', { role: 'system' }),
    textMessageFixture('Hello.', { role: 'user' })
  ], null, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'Hello.' }
  ]);
});

test('includes prior assistant reasoning as reasoning_content', () => {
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('Visible.', { reasoning: 'Hidden {{char}} thought.' }),
    textMessageFixture('Next.', { role: 'user' })
  ], null, { layout: DEFAULT_LAYOUT });

  assert.equal(prompt[1].role, 'assistant');
  assert.equal(prompt[1].content, 'Visible.');
  assert.equal(prompt[1].reasoning_content, 'Hidden Iris thought.');
  assert.equal(prompt[2].reasoning_content, undefined);
});

test('replays signed reasoning parts as reasoning blocks with original text', () => {
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [
          roundFixture({
            segments: [
              reasoningSegment('Hidden thought {{user}}.', { signature: 'sig-a' }),
              reasoningSegment('', { signature: 'sig-empty' }),
              textSegment('Visible.')
            ]
          })
        ]
      }]
    }),
    textMessageFixture('Next.', { role: 'user' })
  ], null, { layout: DEFAULT_LAYOUT });

  const assistant = prompt.find(message => message.role === 'assistant');
  assert.equal(assistant.content, 'Visible.');
  assert.equal(assistant.reasoning_content, 'Hidden thought Master.');
  assert.deepEqual(assistant.reasoning_blocks, [
    { text: 'Hidden thought {{user}}.', signature: 'sig-a' },
    { text: '', signature: 'sig-empty' }
  ]);
});

test('expands tool call parts into assistant and tool messages', () => {
  const messages = [
    messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [
          roundFixture({
            segments: [
              reasoningSegment('First thought.'),
              textSegment('I check the lock.')
            ],
            tools: [toolFixture({
              callId: 'call_1',
              name: 'roll',
              arguments: '{"roll":"2d6+2","reason":"picking the lock"}',
              result: 'picking the lock: 2d6+2 = 9',
              display: '9'
            })]
          }),
          roundFixture({
            segments: [
              reasoningSegment('Second thought.'),
              textSegment('The lock gives way.')
            ]
          })
        ]
      }]
    })
  ];

  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', messages, null, { layout: DEFAULT_LAYOUT });
  const prompt = built.messages;

  assert.deepEqual(prompt.slice(1), [
    {
      role: 'assistant',
      content: 'I check the lock.',
      reasoning_content: 'First thought.',
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'roll', arguments: '{"roll":"2d6+2","reason":"picking the lock"}' }
      }]
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'picking the lock: 2d6+2 = 9' },
    { role: 'assistant', content: 'The lock gives way.', reasoning_content: 'Second thought.' }
  ]);

  const toolCallSegment = built.segments.find(segment => segment.category === 'tool-call');
  const toolResultSegment = built.segments.find(segment => segment.category === 'tool');
  assert.equal(toolCallSegment.text, 'roll({"roll":"2d6+2","reason":"picking the lock"})');
  assert.equal(toolResultSegment.text, 'picking the lock: 2d6+2 = 9');
});

test('builds a persona section from selected fields', () => {
  const prompt = buildPrompt({ name: 'Iris' }, 'Mara', [
    textMessageFixture('{{user}} waits.', { role: 'user' })
  ], {
    name: 'Mara',
    description: 'A cartographer.',
    personality: 'Careful.',
    personaFields: ['description', 'personality']
  }, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'A cartographer.\n\nPersonality: Careful.\n\nMara waits.' }
  ]);
});

test('places post-history instructions in the default layout', () => {
  const built = buildPromptWithSegments({
    name: 'Iris',
    system_prompt: 'System card.',
    post_history_instructions: 'Stay as {{char}}.'
  }, 'Master', [
    textMessageFixture('The radio is warm.', {}),
    textMessageFixture('Anything on the wire?', { role: 'user' })
  ], {
    name: 'Mara',
    post_history_instructions: 'Speak as {{user}}.',
    personaFields: ['post_history_instructions']
  }, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(built.messages, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'Speak as Master.' },
    { role: 'assistant', content: 'The radio is warm.' },
    { role: 'user', content: 'Anything on the wire?\n\nStay as Iris.' }
  ]);
  assert.deepEqual(built.segments.slice(-1), [
    { category: 'card', text: 'Stay as Iris.' }
  ]);
});

test('strips the original macro from character prompt overrides', () => {
  const character = {
    name: 'Iris',
    system_prompt: 'System {{original}}prompt.',
    post_history_instructions: '{{original}}Stay as {{char}}.'
  };
  const messages = [textMessageFixture('The radio is warm.', {})];
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt' },
      { kind: 'chat' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.post_history_instructions' }
    ]
  });

  const built = buildPromptWithSegments(character, 'Master', messages, null, {
    layout,
    merge: { adjacent: 'keep', system: 'keep' }
  });
  assert.equal(built.messages[0].content, 'System prompt.');
  assert.deepEqual(built.messages[built.messages.length - 1], { role: 'system', content: 'Stay as Iris.' });
});

test('builds ordered prompt segments with categories', () => {
  const character = {
    name: 'Iris',
    system_prompt: 'System card.',
    description: 'Description card.'
  };
  const messages = [
    textMessageFixture('Assistant line.', { reasoning: 'Reasoning line.' }),
    textMessageFixture('User line.', { role: 'user' })
  ];
  const persona = {
    name: 'Mara',
    description: 'A cartographer.',
    personaFields: ['description']
  };

  const built = buildPromptWithSegments(character, 'Master', messages, persona, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(built.segments.map(segment => segment.category), [
    'system',
    'card',
    'persona',
    'reasoning',
    'character',
    'user'
  ]);
  assert.equal(built.messages[0].role, 'system');
  assert.deepEqual(built.messages[1], { role: 'user', content: 'Description card.\n\nA cartographer.' });
  assert.deepEqual(buildPrompt(character, 'Master', messages, persona, { layout: DEFAULT_LAYOUT }), built.messages);
});

test('renders layout fields with before and after text', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.description', before: '<description>', after: '</description>' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.scenario', before: '<scenario>', after: '</scenario>' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const prompt = buildPrompt({
    name: 'Iris',
    description: 'A radio operator.',
    scenario: ''
  }, 'Master', [
    textMessageFixture('The radio is warm.', {}),
    textMessageFixture('Anything on the wire?', { role: 'user' })
  ], null, { layout, merge: KEEP_MERGE, inputIndex: 1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: '<description>A radio operator.</description>' },
    { role: 'assistant', content: 'The radio is warm.' },
    { role: 'user', content: 'Anything on the wire?' }
  ]);
});

test('inserts at-depth blocks at their depth in chat history', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'text', role: 'system', text: 'Depth one.', depthEnabled: true, depth: 1 },
      { kind: 'text', role: 'system', text: 'Depth two.', depthEnabled: true, depth: 2 },
      { kind: 'text', role: 'system', text: 'Depth zero.', depthEnabled: true, depth: 0 },
      { kind: 'text', role: 'system', text: 'Depth nine.', depthEnabled: true, depth: 9 },
      { kind: 'input', enabled: true, role: 'user' },
      { kind: 'text', role: 'user', text: 'Tail.' }
    ]
  });
  const messages = [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', { role: 'user' })
  ];

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', messages, null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: 2
  });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'Depth nine.' },
    { role: 'assistant', content: 'One.' },
    { role: 'system', content: 'Depth two.' },
    { role: 'user', content: 'Two.' },
    { role: 'system', content: 'Depth one.' },
    { role: 'user', content: 'Three.' },
    { role: 'system', content: 'Depth zero.' },
    { role: 'user', content: 'Tail.' }
  ]);
});

test('treats chain-hidden at-depth blocks as disabled', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'text', role: 'system', text: 'Not at depth.' },
      { kind: 'text', role: 'system', text: 'Hidden depth.', depthEnabled: true, depth: 1 },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' })
  ], null, {
    layout,
    merge: { adjacent: 'keep', system: 'keep' },
    inputIndex: 1
  });

  assert.deepEqual(prompt, [
    { role: 'assistant', content: 'One.' },
    { role: 'system', content: 'Not at depth.' },
    { role: 'system', content: 'Hidden depth.' },
    { role: 'user', content: 'Two.' }
  ]);
});

test('keeps at-depth system blocks in place when other system blocks hoist', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'text', role: 'system', text: 'At depth.', depthEnabled: true, depth: 1 },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', { role: 'user' })
  ], null, {
    layout,
    merge: TOP_MERGE,
    inputIndex: 2
  });

  assert.deepEqual(prompt, [
    { role: 'assistant', content: 'One.' },
    { role: 'user', content: 'Two.' },
    { role: 'system', content: 'At depth.' },
    { role: 'user', content: 'Three.' }
  ]);
});

test('renders reasoning from assistant text blocks', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', role: 'assistant', text: 'Visible line.', reasoning: 'Hidden plan.' },
      { kind: 'text', role: 'assistant', text: '', reasoning: 'Only a thought.' },
      { kind: 'text', role: 'user', text: 'User line.', reasoning: 'Not sent.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [], null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: -1
  });

  assert.deepEqual(built.messages, [
    { role: 'assistant', content: 'Visible line.', reasoning_content: 'Hidden plan.' },
    { role: 'assistant', content: '', reasoning_content: 'Only a thought.' },
    { role: 'user', content: 'User line.' }
  ]);
  assert.deepEqual(
    built.segments.filter(segment => segment.category === 'reasoning').map(segment => segment.text),
    ['Hidden plan.', 'Only a thought.']
  );
});

test('renders inline function calling definitions at their field', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Identity.' },
      { kind: 'field', enabled: true, role: 'user', field: INLINE_DEFINITIONS_FIELD_ID },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [], null, {
    layout,
    merge: KEEP_MERGE,
    inlineDefinitions: [
      { role: 'system', text: 'Definition one.' },
      { role: 'assistant', text: 'Definition two.' }
    ]
  });

  assert.deepEqual(built.messages, [
    { role: 'system', content: 'Identity.' },
    { role: 'system', content: 'Definition one.' },
    { role: 'assistant', content: 'Definition two.' }
  ]);
  assert.deepEqual(built.segments.map(segment => segment.text), ['Identity.', 'Definition one.', 'Definition two.']);
});

test('prepends inline definitions when the field is missing', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Identity.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [], null, {
    layout,
    merge: KEEP_MERGE,
    inlineDefinitions: [{ role: 'system', text: 'Definition one.' }]
  });

  assert.deepEqual(built.messages, [
    { role: 'system', content: 'Definition one.' },
    { role: 'system', content: 'Identity.' }
  ]);
});

test('omits inline definitions when the field is disabled', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Identity.' },
      { kind: 'field', enabled: false, role: 'system', field: INLINE_DEFINITIONS_FIELD_ID },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [], null, {
    layout,
    merge: KEEP_MERGE,
    inlineDefinitions: [{ role: 'system', text: 'Definition one.' }]
  });

  assert.deepEqual(built.messages, [{ role: 'system', content: 'Identity.' }]);
});

test('omits group inline definitions when their field is disabled', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Identity.' },
      { kind: 'field', enabled: false, role: 'system', field: INLINE_DEFINITIONS_FIELD_ID },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const group = {
    participants: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }],
    primaryId: 'alice',
    cards: {},
    chain: []
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', [
    textMessageFixture('Hello.', { speaker: { name: 'Alice' } }),
    textMessageFixture('Hi.', { name: 'Master', role: 'user' })
  ], null, {
    layout,
    merge: KEEP_MERGE,
    inlineDefinitions: [{ role: 'system', text: 'Definition one.' }],
    group
  });

  assert.ok(!built.messages.some(message => message.content === 'Definition one.'));
  assert.equal(built.messages[built.messages.length - 1].content, 'Hi.');
});

test('omits group characters when their block is disabled', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Identity.' },
      { kind: GROUP_CHARACTERS_BLOCK_ID, enabled: false, role: 'system' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const group = {
    participants: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }],
    primaryId: 'alice',
    cards: {},
    chain: []
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', [
    textMessageFixture('Hello.', { speaker: { name: 'Alice' } }),
    textMessageFixture('Hi.', { name: 'Master', role: 'user' })
  ], null, { layout, merge: KEEP_MERGE, group });

  const text = built.messages.map(message => message.content).join('\n');
  assert.ok(!text.includes('This is a group chat'));
  assert.ok(!text.includes('Character name="Bob"'));
  assert.equal(built.messages[built.messages.length - 1].content, 'Hi.');
});

test('removes the current input from chat history', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'system', before: 'Input: ', after: ' end' }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('The radio is warm.', {}),
    textMessageFixture('Anything on the wire?', { role: 'user' })
  ], null, { layout, inputIndex: 1 });

  assert.deepEqual(prompt, [
    { role: 'assistant', content: 'The radio is warm.' },
    { role: 'user', content: 'Anything on the wire?' }
  ]);
});

test('skips disabled blocks, comments, and empty fields', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: false, role: 'system', text: 'Hidden.' },
      { kind: 'comment', enabled: true, text: 'Section header' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.description', before: '<description>', after: '</description>' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris', description: '' }, 'Master', [
    textMessageFixture('The radio is warm.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });

  assert.deepEqual(prompt, [{ role: 'assistant', content: 'The radio is warm.' }]);
});

test('merges adjacent sections with the same role', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'First.' },
      { kind: 'text', enabled: true, role: 'system', text: 'Second.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hello.', { role: 'user' })
  ], null, { layout, inputIndex: 0 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'First.\n\nSecond.' },
    { role: 'user', content: 'Hello.' }
  ]);
});

test('strict merge hoists system sections into one leading message', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'field', enabled: true, role: 'system', field: 'character.post_history_instructions' },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const prompt = buildPrompt({
    name: 'Iris',
    description: 'Desc.',
    post_history_instructions: 'Post.'
  }, 'Master', [
    textMessageFixture('Hi.', {}),
    textMessageFixture('Yo.', { role: 'user' })
  ], null, { layout, merge: TOP_MERGE, inputIndex: 1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'Desc.\n\nPost.' },
    { role: 'assistant', content: 'Hi.' },
    { role: 'user', content: 'Yo.' }
  ]);
});

test('appends lifecycle messages through the layout merge', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hi.', {})
  ], null, {
    layout,
    inputIndex: -1,
    append: [{ role: 'user', text: 'Continue.', category: 'continuation' }]
  });

  assert.deepEqual(built.messages, [
    { role: 'system', content: 'Rules.' },
    { role: 'assistant', content: 'Hi.' },
    { role: 'user', content: 'Continue.' }
  ]);
  assert.deepEqual(built.segments.slice(-1), [{ category: 'continuation', text: 'Continue.' }]);
});

test('merges a wrapped trailing system section into the preceding user message', () => {
  const layout = normalizeContextDocument({
    systemMessage: { before: '<System>', after: '</System>' },
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });

  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hi.', { role: 'user' })
  ], null, {
    layout,
    inputIndex: 0,
    append: [{ role: 'system', text: 'Late rules.', category: 'extension' }]
  });

  assert.deepEqual(built.messages, [
    { role: 'system', content: 'Rules.' },
    { role: 'user', content: 'Hi.\n\n<System>Late rules.</System>' }
  ]);
  assert.deepEqual(built.segments.slice(-1), [{ category: 'extension', text: 'Late rules.' }]);
});

test('wraps system sections that appear after the start of the context', () => {
  const layout = normalizeContextDocument({
    systemMessage: { before: '<System>', after: '</System>' },
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { kind: 'chat', enabled: true },
      { kind: 'text', enabled: true, role: 'system', text: 'Late rules.' },
      { kind: 'input', enabled: true }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hi.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'Rules.' },
    { role: 'assistant', content: 'Hi.' },
    { role: 'user', content: '<System>Late rules.</System>' }
  ]);
});

test('keeps system sections in the middle when their position is keep', () => {
  const layout = normalizeContextDocument({
    systemMessage: { before: '<System>', after: '</System>' },
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { kind: 'chat', enabled: true },
      { kind: 'text', enabled: true, role: 'system', text: 'Late rules.' },
      { kind: 'input', enabled: true }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hi.', {})
  ], null, { layout, merge: { adjacent: 'keep', system: 'keep' }, inputIndex: -1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'Rules.' },
    { role: 'assistant', content: 'Hi.' },
    { role: 'system', content: 'Late rules.' }
  ]);
});

test('puts middle system sections at the top without merging when adjacent is keep', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { kind: 'chat', enabled: true },
      { kind: 'text', enabled: true, role: 'system', text: 'Late rules.' },
      { kind: 'input', enabled: true }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hi.', {})
  ], null, { layout, merge: { adjacent: 'keep', system: 'top' }, inputIndex: -1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'Rules.' },
    { role: 'system', content: 'Late rules.' },
    { role: 'assistant', content: 'Hi.' }
  ]);
});

test('keeps leading system sections as system when nothing comes before them', () => {
  const layout = normalizeContextDocument({
    systemMessage: { before: '<System>', after: '</System>' },
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'First.' },
      { kind: 'text', enabled: true, role: 'system', text: 'Second.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hi.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'First.' },
    { role: 'system', content: 'Second.' },
    { role: 'assistant', content: 'Hi.' }
  ]);
});

test('renders persona fields with character block order and wrappers', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.description', before: '<description>', after: '</description>' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.personality', before: 'Personality: ' },
      { kind: 'field', enabled: true, role: 'system', field: 'persona', before: '<persona>', after: '</persona>' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });

  const prompt = buildPrompt({
    name: 'Iris',
    description: 'A radio operator.'
  }, 'Mara', [
    textMessageFixture('Hi.', {})
  ], {
    name: 'Mara',
    description: 'A cartographer.',
    personality: 'Careful.',
    personaFields: ['description', 'personality']
  }, { layout, merge: KEEP_MERGE, inputIndex: -1 });

  assert.deepEqual(prompt, [
    { role: 'system', content: '<description>A radio operator.</description>' },
    { role: 'system', content: '<persona><description>A cartographer.</description>\n\nPersonality: Careful.</persona>' },
    { role: 'assistant', content: 'Hi.' }
  ]);
});

test('adds images marked visible to the model as content parts', () => {
  const imageUrls = new Map([['img-1', 'data:image/png;base64,AAE']]);
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Look.')] })],
        images: [
          imageFixture({ id: 'img-1', path: '/images/img-1.png', modelVisible: true }),
          imageFixture({ id: 'img-2', path: '/images/img-2.png' })
        ]
      }]
    }),
    userMessageFixture('Now.', {
      attachments: { images: [imageFixture({ id: 'img-1', path: '/images/img-1.png', modelVisible: true })] }
    })
  ], null, { layout: DEFAULT_LAYOUT, imageUrls });

  assert.deepEqual(prompt.slice(1), [
    { role: 'assistant', content: 'Look.' },
    {
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAE' } }]
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Now.' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAE' } }
      ]
    }
  ]);
});

test('adds an image-only input message as content parts', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const imageUrls = new Map([['img-1', 'data:image/png;base64,AAE']]);
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    userMessageFixture('', {
      attachments: { images: [imageFixture({ id: 'img-1', path: '/images/img-1.png', modelVisible: true })] }
    })
  ], null, { layout, imageUrls, inputIndex: 0 });

  assert.deepEqual(prompt, [
    {
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAE' } }]
    }
  ]);
});

test('inserts an author note at its depth', () => {
  const prompt = buildPrompt({
    name: 'Iris',
    authorNote: { enabled: true, text: '{{char}} stays tense for {{user}}.', depth: 2, role: 'system' }
  }, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', {}),
    textMessageFixture('Four.', { role: 'user' })
  ], null, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'assistant', content: 'One.' },
    { role: 'user', content: 'Two.' },
    { role: 'system', content: 'Iris stays tense for Master.' },
    { role: 'assistant', content: 'Three.' },
    { role: 'user', content: 'Four.' }
  ]);
});

test('inserts an author note around the current input in a layout', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });
  const messages = [
    textMessageFixture('Hello.', {}),
    textMessageFixture('Your turn.', { role: 'user' })
  ];

  const beforeInput = buildPrompt({
    name: 'Iris',
    authorNote: { enabled: true, text: 'Before input.', depth: 1, role: 'system' }
  }, 'Master', messages, null, {
    layout,
    inputIndex: 1
  });
  assert.deepEqual(beforeInput, [
    { role: 'system', content: 'Rules.' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'system', content: 'Before input.' },
    { role: 'user', content: 'Your turn.' }
  ]);

  const afterInput = buildPrompt({
    name: 'Iris',
    authorNote: { enabled: true, text: 'After input.', depth: 0, role: 'assistant' }
  }, 'Master', messages, null, {
    layout,
    inputIndex: 1
  });
  assert.deepEqual(afterInput, [
    { role: 'system', content: 'Rules.' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: 'Your turn.' },
    { role: 'assistant', content: 'After input.' }
  ]);
});

test('keeps author notes out of strict system hoisting and skips disabled notes', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true }
    ]
  });
  const prompt = buildPrompt({
    name: 'Iris',
    description: 'Desc.',
    authorNote: { enabled: true, text: 'Late note.', depth: 0, role: 'system' }
  }, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' })
  ], null, {
    layout,
    merge: TOP_MERGE,
    inputIndex: 1
  });

  assert.deepEqual(prompt, [
    { role: 'system', content: 'Desc.' },
    { role: 'assistant', content: 'One.' },
    { role: 'user', content: 'Two.' },
    { role: 'system', content: 'Late note.' }
  ]);

  const skipped = buildPrompt({
    name: 'Iris',
    authorNote: { enabled: false, text: 'Hidden.', depth: 0, role: 'system' }
  }, 'Master', [
    textMessageFixture('Two.', { role: 'user' })
  ], null, { layout: DEFAULT_LAYOUT });
  assert.deepEqual(skipped, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'Two.' }
  ]);
});

test('groups parallel tool calls into one assistant message', () => {
  const messages = [
    messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [
          roundFixture({
            segments: [
              reasoningSegment('First thought.'),
              textSegment('I check two things.')
            ],
            tools: [
              toolFixture({ callId: 'call_1', name: 'roll', arguments: '{"roll":"1d6"}', result: '4' }),
              toolFixture({ callId: 'call_2', name: 'lookup', arguments: '{"query":"lock"}', result: 'found' })
            ]
          }),
          roundFixture({
            segments: [
              reasoningSegment('Second thought.'),
              textSegment('Both checks finish.')
            ]
          })
        ]
      }]
    })
  ];

  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', messages, null, { layout: DEFAULT_LAYOUT });

  assert.deepEqual(built.messages.slice(1), [
    {
      role: 'assistant',
      content: 'I check two things.',
      reasoning_content: 'First thought.',
      tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'roll', arguments: '{"roll":"1d6"}' } },
        { id: 'call_2', type: 'function', function: { name: 'lookup', arguments: '{"query":"lock"}' } }
      ]
    },
    { role: 'tool', tool_call_id: 'call_1', content: '4' },
    { role: 'tool', tool_call_id: 'call_2', content: 'found' },
    { role: 'assistant', content: 'Both checks finish.', reasoning_content: 'Second thought.' }
  ]);

  assert.deepEqual(
    built.segments.filter(segment => segment.category === 'tool-call').map(segment => segment.text),
    ['roll({"roll":"1d6"})', 'lookup({"query":"lock"})']
  );
  assert.deepEqual(
    built.segments.filter(segment => segment.category === 'tool').map(segment => segment.text),
    ['4', 'found']
  );
});

test('keeps consecutive tool rounds separate', () => {
  const messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [
        roundFixture({
          segments: [],
          tools: [
            toolFixture({ callId: 'call_1', name: 'one', arguments: '{}', result: 'first' }),
            toolFixture({ callId: 'call_2', name: 'two', arguments: '{}', result: 'second' })
          ]
        }),
        roundFixture({
          segments: [],
          tools: [
            toolFixture({ callId: 'call_3', name: 'three', arguments: '{}', result: 'third' })
          ]
        })
      ]
    }]
  })];

  const prompt = buildPrompt({ name: 'Iris' }, 'Master', messages, null, { layout: DEFAULT_LAYOUT }).slice(1);
  assert.deepEqual(prompt.map(message => message.role), ['assistant', 'tool', 'tool', 'assistant', 'tool']);
  assert.deepEqual(prompt[0].tool_calls.map(call => call.id), ['call_1', 'call_2']);
  assert.deepEqual(prompt[3].tool_calls.map(call => call.id), ['call_3']);
});

test('passes tool results through without macro substitution', () => {
  const result = 'Use {{char}} and {{user}} verbatim.';
  const messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [roundFixture({
        segments: [],
        tools: [toolFixture({ callId: 'call_1', name: 'fetch', arguments: '{}', result })]
      })]
    }]
  })];

  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', messages, null, { layout: DEFAULT_LAYOUT });
  assert.equal(built.messages.find(message => message.role === 'tool').content, result);
  assert.equal(built.segments.find(segment => segment.category === 'tool').text, result);
});
