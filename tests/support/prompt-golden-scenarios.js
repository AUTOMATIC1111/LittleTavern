import {
  GROUP_CHARACTERS_BLOCK_ID,
  GROUP_SPEAKER_BLOCK_ID,
  INLINE_DEFINITIONS_FIELD_ID,
  MACRO_BLOCK_ID,
  normalizeContextDocument
} from '../../public/context.js';
import { buildPromptWithSegments as buildPromptWithSegmentsCore } from '../../public/prompt.js';
import { speakerChain as speakerChainCore } from '../../public/group-chat.js';
import {
  canonicalMessages,
  imageFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment,
  textMessageFixture,
  toolFixture
} from './message-fixtures.js';

function buildPromptWithSegments(character, userName, messages, persona, options) {
  return buildPromptWithSegmentsCore(character, userName, canonicalMessages(messages), persona, options);
}

function speakerChain(messages, options) {
  return speakerChainCore(canonicalMessages(messages), options);
}
import { normalizeInstructTemplate, renderInstructPromptSections } from '../../public/instruct-template.js';

const KEEP_MERGE = { adjacent: 'keep' };

function entry(overrides = {}) {
  return {
    id: 1,
    name: 'Entry',
    comment: '',
    keys: [],
    secondaryKeys: [],
    content: 'Content.',
    enabled: true,
    constant: false,
    position: 'before_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: null,
    insertionOrder: 0,
    ...overrides
  };
}

function book(entries, overrides = {}) {
  return {
    name: 'Tome',
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: false,
    enabled: true,
    entries,
    ...overrides
  };
}

function layoutSnapshot(built) {
  return {
    messages: built.messages,
    segments: built.segments
  };
}

function lorebookSnapshot(built) {
  return {
    messages: built.messages,
    segments: built.segments,
    lorebook: built.lorebook
  };
}

function layoutScenario() {
  const layout = normalizeContextDocument({
    systemMessage: { before: '<System>', after: '</System>' },
    blocks: [
      { id: 'rules', kind: 'text', enabled: true, role: 'system', text: 'Rules for {{char}} and {{user}}.' },
      { id: 'card-system', kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt', before: '<sysprompt>', after: '</sysprompt>' },
      { id: 'description', kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { id: 'comment', kind: 'comment', enabled: true, role: 'system', text: 'Section break.' },
      { id: 'disabled', kind: 'text', enabled: false, role: 'system', text: 'Disabled rules.' },
      { id: 'personality', kind: 'field', enabled: true, role: 'user', field: 'character.personality' },
      { id: 'persona', kind: 'field', enabled: true, role: 'user', field: 'persona', before: '<persona>', after: '</persona>' },
      { id: 'examples', kind: 'field', enabled: true, role: 'user', field: 'character.mes_example', before: '<examples>', after: '</examples>' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'scenario', kind: 'field', enabled: true, role: 'system', field: 'character.scenario' },
      { id: 'post-history', kind: 'field', enabled: true, role: 'system', field: 'character.post_history_instructions', before: '<post>', after: '</post>' },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const character = {
    name: 'Iris',
    system_prompt: 'Follow {{char}} core.',
    description: 'A radio operator.',
    personality: 'Dry.',
    scenario: 'A tower at night.',
    mes_example: '<START>\n{{user}}: Hello\n{{char}}: Static.',
    post_history_instructions: 'Stay as {{char}}.'
  };
  const persona = {
    name: 'Mara',
    description: 'A cartographer.',
    personality: 'Careful.',
    personaFields: ['description', 'personality']
  };
  const imageUrls = new Map([['img-visible', 'data:image/png;base64,VEVTVA==']]);
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('The radio is warm.', {
      reasoning: 'Check the dial.',
      images: [imageFixture({ id: 'img-visible', modelVisible: true, path: '/images/img-visible.png' })]
    }),
    textMessageFixture('Anything on the wire?', { role: 'user' }),
    textMessageFixture('Only static for now.', {})
  ], persona, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: 2,
    imageUrls
  });
  return layoutSnapshot(built);
}

function lorebookPlacementScenario() {
  const character = {
    name: 'Iris',
    description: 'A radio operator.',
    personality: 'Dry.',
    scenario: 'A tower.',
    mes_example: 'Iris: Hello.',
    post_history_instructions: 'Stay in character.',
    lorebook: book([
      entry({ id: 1, name: 'Before one', content: 'Before first.', position: 'before_char', constant: true, insertionOrder: 0 }),
      entry({ id: 2, name: 'Before two', content: 'Before second.', position: 'before_char', constant: true, insertionOrder: 10 }),
      entry({ id: 3, name: 'After', content: 'After char.', position: 'after_char', constant: true, insertionOrder: 20 }),
      entry({ id: 4, name: 'Note two', content: 'Before note.', position: '2', constant: true, insertionOrder: 30 }),
      entry({ id: 5, name: 'Note three', content: 'After note.', position: '3', constant: true, insertionOrder: 40 }),
      entry({ id: 6, name: 'Before examples', content: 'Before example.', position: '5', constant: true, insertionOrder: 50 }),
      entry({ id: 7, name: 'After examples', content: 'After example.', position: '6', constant: true, insertionOrder: 60 }),
      entry({ id: 8, name: 'Outlet', content: 'Outlet text.', position: '7', constant: true, insertionOrder: 70 }),
      entry({ id: 9, name: 'Depth', content: 'Depth lore.', position: 'depth:assistant', depth: 1, constant: true, insertionOrder: 80 })
    ])
  };
  const layout = normalizeContextDocument({
    lorebookMessage: { before: '<LB>', after: '</LB>', role: 'system' },
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', text: 'You are {{char}}. Stay in character.' },
      { id: 'description', kind: 'field', enabled: true, role: 'user', field: 'character.description' },
      { id: 'personality', kind: 'field', enabled: true, role: 'user', field: 'character.personality', before: 'Personality: ' },
      { id: 'scenario', kind: 'field', enabled: true, role: 'user', field: 'character.scenario', before: 'Scenario: ' },
      { id: 'examples', kind: 'field', enabled: true, role: 'user', field: 'character.mes_example' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'post-history', kind: 'field', enabled: true, role: 'system', field: 'character.post_history_instructions' },
      { id: 'input', kind: 'input', enabled: true }
    ]
  });
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });
  return lorebookSnapshot(built);
}

function explicitLorebookScenario() {
  const character = {
    name: 'Iris',
    description: 'A radio operator.',
    lorebook: book([
      entry({ id: 1, name: 'Before', content: 'Before text.', position: 'before_char', constant: true, insertionOrder: 0 }),
      entry({ id: 2, name: 'After', content: 'After text.', position: 'after_char', constant: true, insertionOrder: 10 })
    ])
  };
  const layout = normalizeContextDocument({
    lorebookMessage: { before: '', after: '' },
    blocks: [
      { id: 'lore-before', kind: 'field', enabled: true, role: 'system', field: 'lorebook.before_char', before: '<B>', after: '</B>' },
      { id: 'description', kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'lore-after', kind: 'field', enabled: true, role: 'user', field: 'lorebook.after_char', before: '<A>', after: '</A>' },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('The radio is warm.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });
  return layoutSnapshot(built);
}

function deferredContextScenario(allowDisruptiveContext) {
  const character = {
    name: 'Iris',
    description: 'A radio operator.',
    lorebook: book([
      entry({ id: 1, name: 'Stable', content: 'Stable.', position: 'before_char', constant: true, insertionOrder: 0 }),
      entry({ id: 2, name: 'Dynamic', content: 'Dynamic.', position: 'before_char', keys: ['gate'], insertionOrder: 10 })
    ])
  };
  const layout = normalizeContextDocument({
    lorebookMessage: { before: '', after: '' },
    blocks: [
      { id: 'lore-before', kind: 'field', enabled: true, role: 'system', field: 'lorebook.before_char', before: '<B>', after: '</B>' },
      { id: 'description', kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('The gate swings open.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1, allowDisruptiveContext });
  return layoutSnapshot(built);
}

function depthScenario() {
  const character = {
    name: 'Iris',
    description: 'A radio operator.',
    lorebook: book([
      entry({ id: 1, name: 'Depth user', content: 'User lore.', position: 'depth:user', depth: 1, constant: true, insertionOrder: 0 }),
      entry({ id: 2, name: 'Depth system', content: 'System lore.', position: 'depth:system', depth: 0, constant: true, insertionOrder: 10 }),
      entry({ id: 3, name: 'Deep', content: 'Deep lore.', position: 'depth:assistant', depth: 8, constant: true, insertionOrder: 20 })
    ])
  };
  const layout = normalizeContextDocument({
    lorebookMessage: { before: '', after: '' },
    blocks: [
      { id: 'description', kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'depth-zero', kind: 'text', enabled: true, role: 'system', text: 'Depth zero.', depthEnabled: true, depth: 0 },
      { id: 'depth-two', kind: 'text', enabled: true, role: 'system', text: 'Depth two.', depthEnabled: true, depth: 2 },
      { id: 'hidden-depth', kind: 'text', enabled: true, role: 'system', text: 'Hidden depth.', depthEnabled: false, depth: 1 },
      { id: 'depth-nine', kind: 'text', enabled: true, role: 'system', text: 'Depth nine.', depthEnabled: true, depth: 9 },
      { id: 'input', kind: 'input', enabled: true, role: 'user' },
      { id: 'tail', kind: 'text', enabled: true, role: 'user', text: 'Tail block.' }
    ]
  });
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', {}),
    textMessageFixture('Four.', { role: 'user' })
  ], null, { layout, merge: KEEP_MERGE, inputIndex: 3, maxContextDepth: 2 });
  return layoutSnapshot(built);
}

function authorNoteScenario() {
  const character = {
    name: 'Iris',
    authorNote: { enabled: true, text: 'Card note for {{char}} and {{user}}.', depth: 2, role: 'system' }
  };
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', {}),
    textMessageFixture('Four.', { role: 'user' })
  ], null, {
    layout: normalizeContextDocument({}),
    merge: KEEP_MERGE,
    authorNotes: [
      { enabled: true, text: 'Extra note at zero.', depth: 0, role: 'assistant' },
      { enabled: true, text: 'Second extra at one.', depth: 1, role: 'system' },
      { enabled: false, text: 'Hidden extra.', depth: 1, role: 'system' }
    ],
    maxContextDepth: 3
  });
  return layoutSnapshot(built);
}

function groupScenario() {
  const participants = [
    { id: 'alice', name: 'Alice', aliases: ['Ali'] },
    { id: 'bob', name: 'Bob', aliases: [] },
    { id: 'cara', name: 'Cara', aliases: [] }
  ];
  const messages = [
    textMessageFixture('Alice speaks first.', { speaker: { name: 'Alice' } }),
    textMessageFixture('Master answers.', { name: 'Master', role: 'user' }),
    textMessageFixture('<speaker>Bob</speaker>\nBob takes over.', { speaker: { name: 'Bob' } }),
    textMessageFixture('Cara adds a line.', { speaker: { name: 'Cara' } })
  ];
  const chain = speakerChain(messages, {
    participants,
    initialSpeaker: participants[0],
    userSpeaker: { id: 'master', name: 'Master' }
  });
  const entries = new Map();
  messages.forEach((message, index) => entries.set(message, chain[index]));
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: {
        name: 'Alice',
        description: 'A cartographer.',
        personality: 'Bright.',
        system_prompt: 'Alice rules.',
        scenario: 'A harbor.'
      },
      bob: {
        name: 'Bob',
        system_prompt: 'Bob rules.',
        scenario: 'A market.',
        mes_example: 'Bob: Trade?'
      }
    },
    chain,
    entryFor: message => entries.get(message) || null,
    currentSpeaker: 'Cara'
  };
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', text: 'You are {{char}} in {{group}}.' },
      { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system' },
      { id: 'card-system', kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt' },
      { id: 'card-description', kind: 'field', enabled: true, role: 'user', field: 'character.description' },
      { id: 'card-personality', kind: 'field', enabled: true, role: 'user', field: 'character.personality' },
      { id: 'card-scenario', kind: 'field', enabled: true, role: 'user', field: 'character.scenario' },
      { id: 'card-examples', kind: 'field', enabled: true, role: 'user', field: 'character.mes_example' },
      { id: 'persona', kind: 'field', enabled: true, role: 'user', field: 'persona' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: GROUP_SPEAKER_BLOCK_ID, kind: GROUP_SPEAKER_BLOCK_ID, enabled: true, role: 'system', text: 'Current speaker: {{speaker}}. {{group}}.' },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const character = { name: 'Alice', description: 'A cartographer.' };
  const built = buildPromptWithSegments(character, 'Master', messages, {
    name: 'Master',
    description: 'A traveler.',
    personaFields: ['description']
  }, {
    layout,
    merge: KEEP_MERGE,
    group,
    inputIndex: -1
  });
  return layoutSnapshot(built);
}

function inlineDefinitionsScenario() {
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', text: 'Identity.' },
      { id: 'definitions', kind: 'field', enabled: true, role: 'system', field: INLINE_DEFINITIONS_FIELD_ID },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const inlineTools = [
    {
      name: 'end_chat',
      inline: true,
      description: 'End the scene.',
      parameters: { type: 'object', properties: { reason: { type: 'string' } } },
      inlineExample: '<end_chat>reason</end_chat>'
    },
    {
      name: 'rename',
      inline: true,
      description: 'Rename the speaker.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name']
      }
    }
  ];
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [
    textMessageFixture('Hello.', {})
  ], null, {
    layout,
    merge: KEEP_MERGE,
    inlineDefinitions: [
      { role: 'system', text: 'Definitions for {{char}}.' },
      { role: 'assistant', text: 'Inline definition two.' }
    ],
    inlineTools,
    functionTools: true,
    inputIndex: -1
  });
  return layoutSnapshot(built);
}

function macrosScenario() {
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', text: 'Macros for {{char}} and {{user}}.' },
      {
        id: MACRO_BLOCK_ID,
        kind: MACRO_BLOCK_ID,
        enabled: true,
        role: 'system',
        before: '<Macros for {{char}}>\n{{macro_example}}',
        after: '\n</Macros>',
        itemBefore: '<Macro name="{{char}}">\n',
        itemAfter: '\n</Macro>'
      },
      { id: 'card-system', kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt' },
      { id: 'roll', kind: 'text', enabled: true, role: 'system', text: 'Roll {{roll:1d6}} pick {{pick:red,green,blue}}.' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'post-history', kind: 'field', enabled: true, role: 'system', field: 'character.post_history_instructions' },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const character = {
    name: 'Iris',
    system_prompt: 'System {{original}}core.',
    post_history_instructions: '{{original}}Stay as {{char}} for {{user}}.'
  };
  const inlineTools = [
    {
      name: 'note',
      inline: true,
      description: 'Write a note.',
      parameters: { type: 'object', properties: { text: { type: 'string' } } }
    }
  ];
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('Message {{char}} roll {{roll:1d6}}.', {}),
    textMessageFixture('User {{pick:a,b}}.', { role: 'user' })
  ], null, {
    layout,
    merge: KEEP_MERGE,
    inlineTools,
    chatSeed: 'golden-seed',
    inputIndex: 1
  });
  return layoutSnapshot(built);
}

function reasoningScenario() {
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { id: 'preface', kind: 'text', enabled: true, role: 'assistant', text: 'Visible preface.', reasoning: 'Preface thought.' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const messages = [
    messageFixture({
      swipes: [swipeFixture({
        rounds: [roundFixture({
          segments: [
            reasoningSegment('First thought {{user}}.', { signature: 'sig-a' }),
            reasoningSegment('', { signature: 'sig-empty' }),
            textSegment('Visible one.'),
            reasoningSegment('Second thought.', { signature: 'sig-b' }),
            textSegment('Visible two.')
          ]
        })]
      })]
    }),
    textMessageFixture('Next.', { role: 'user' })
  ];
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', messages, null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: 1
  });
  return layoutSnapshot(built);
}

function toolRoundsScenario() {
  const messages = [
    messageFixture({
      swipes: [swipeFixture({
        rounds: [
          roundFixture({
            segments: [
              reasoningSegment('Plan the checks.', { signature: 'sig-plan' }),
              textSegment('Checking the lock.')
            ],
            tools: [
              toolFixture({ callId: 'call_1', name: 'lookup', arguments: '{"query":"lock"}', result: 'Found the key.', display: 'Found the key.' }),
              toolFixture({ callId: 'call_2', name: 'roll', arguments: '{"roll":"1d6"}', result: '4', display: '4' })
            ]
          }),
          roundFixture({
            segments: [
              reasoningSegment('Second plan.', { signature: 'sig-second' }),
              textSegment('The lock opens.')
            ],
            tools: [
              toolFixture({ callId: 'call_3', name: 'fetch', arguments: '{}', result: 'Use {{char}} literally.', display: 'Fetched.', hidden: true })
            ]
          }),
          roundFixture({ segments: [textSegment('Done.')] })
        ]
      })]
    }),
    textMessageFixture('Thanks.', { role: 'user' })
  ];
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', messages, null, {
    layout: normalizeContextDocument({}),
    merge: KEEP_MERGE,
    inputIndex: 1
  });
  return layoutSnapshot(built);
}

function continuationScenario() {
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', text: 'Rules.' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'input', kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Draft start', { role: 'user' })
  ], null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: -1,
    appendBeforeContinuation: [{ role: 'user', text: 'Continue the unsent draft.', category: 'extension' }],
    append: [{ role: 'system', text: 'After draft.', category: 'continued' }]
  });
  return layoutSnapshot(built);
}

function textCompletionScenario() {
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'identity', kind: 'field', enabled: true, role: 'system', field: 'character.system_prompt' },
      { id: 'description', kind: 'field', enabled: true, role: 'user', field: 'character.description' },
      { id: 'chat', kind: 'chat', enabled: true },
      { id: 'input', kind: 'input', enabled: true }
    ]
  });
  const character = {
    name: 'Iris',
    system_prompt: 'You are Iris. Stay in character.',
    description: 'A radio operator.',
    post_history_instructions: 'Stay in character.'
  };
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('The radio is warm.', { reasoning: 'Check the dial.', speaker: { name: 'Iris' } }),
    textMessageFixture('Anything on the wire?', { name: 'Master', role: 'user' }),
    textMessageFixture('Only static.', { speaker: { name: 'Iris' } })
  ], null, {
    layout,
    merge: { adjacent: 'merge', system: 'user' },
    includeNames: true,
    inputIndex: -1
  });
  const template = normalizeInstructTemplate({
    name: 'Golden Text',
    input_sequence: '<|im_start|>user\n',
    input_suffix: '<|im_end|>\n',
    output_sequence: '<|im_start|>assistant\n',
    output_suffix: '<|im_end|>\n',
    system_sequence: '<|im_start|>system\n',
    system_suffix: '<|im_end|>\n',
    story_string_prefix: '<|im_start|>system\n',
    story_string_suffix: '<|im_end|>\n',
    stop_sequence: '<|im_end|>',
    wrap: false,
    macro: true,
    names_behavior: 'force',
    include_past_reasoning: true,
    user_continuation_unsupported: true
  });
  const names = { charName: 'Iris', userName: 'Master' };
  const completed = renderInstructPromptSections(built.messages, template, {
    ...names,
    group: false,
    continuation: false,
    mergeAdjacent: true
  });
  const continued = renderInstructPromptSections(built.messages, template, {
    ...names,
    group: false,
    continuation: true,
    mergeAdjacent: true
  });
  return {
    ...layoutSnapshot(built),
    promptText: completed.text,
    promptSections: completed.sections,
    continuationText: continued.text
  };
}

export function buildGoldenPromptSnapshots() {
  return {
    layout: layoutScenario(),
    lorebookPlacement: lorebookPlacementScenario(),
    explicitLorebook: explicitLorebookScenario(),
    deferredContextProtected: deferredContextScenario(false),
    deferredContextDisruptive: deferredContextScenario(true),
    depth: depthScenario(),
    authorNotes: authorNoteScenario(),
    groupBlocks: groupScenario(),
    inlineDefinitions: inlineDefinitionsScenario(),
    macros: macrosScenario(),
    reasoning: reasoningScenario(),
    toolRounds: toolRoundsScenario(),
    continuation: continuationScenario(),
    textCompletion: textCompletionScenario()
  };
}
