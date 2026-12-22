import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSwipeToMessage,
  applyContinuationToolSeed,
  continuationToolFallbackEligible,
  materializeContinuationSwipe,
  materializeTokenRerollSwipe,
  setActiveSwipe
} from '../public/message-operations.js';
import { registerExtensionState } from '../public/message-state-keys.js';
import {
  imageFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment,
  tokenFixture,
  tokensFor,
  toolFixture,
  userMessageFixture
} from './support/message-fixtures.js';

registerExtensionState('emotions', { dropOnTruncate: true, executionNames: ['emotion'] });
registerExtensionState('autosuggest', { dropOnTruncate: true, resetOnContinue: true, executionNames: ['suggestions'] });
registerExtensionState('stats', { dropOnTruncate: true });

function continuationSource() {
  const round0 = roundFixture({
    segments: [
      reasoningSegment('Think.', { id: 'seg_r0' }),
      textSegment('Hello <emotion>joy</emotion> there', { id: 'seg_t0' })
    ],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      arguments: { emotion: 'joy' },
      anchor: { start: { segmentId: 'seg_t0', offset: 6 }, end: { segmentId: 'seg_t0', offset: 28 } },
      stripFromDisplay: true,
      stripFromHistory: true,
      imageIds: ['img_prefix']
    }],
    tools: [toolFixture({ callId: 'call_1', name: 'lookup', arguments: '{}', result: 'ok', imageIds: ['img_tool'] })]
  });
  const round1 = roundFixture({
    segments: [textSegment('Final ', { id: 'seg_t1' })]
  });
  return swipeFixture({
    id: 'sw_parent',
    speaker: { id: 'mira', name: 'Mira' },
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [round0, round1],
    images: [
      imageFixture({ id: 'img_prefix' }),
      imageFixture({ id: 'img_tool' }),
      imageFixture({ id: 'img_manual' })
    ],
    extensions: {
      emotions: [{ id: 'mira', label: 'joy' }],
      autosuggest: ['Ask a question'],
      stats: [{ name: 'hp', value: 10 }],
      notes: { custom: true }
    },
    generation: { model: 'parent-model', finishReason: 'stop' }
  });
}

test('materializes a continuation swipe from the end with independent rounds and provenance', () => {
  const parent = continuationSource();
  const result = materializeContinuationSwipe(parent, { round: 1, segment: 1 }, {
    swipeId: 'sw_child',
    createdAt: '2026-01-01T00:01:00.000Z'
  });
  const child = result.swipe;
  assert.equal(child.id, 'sw_child');
  assert.equal(child.createdAt, '2026-01-01T00:01:00.000Z');
  assert.deepEqual(child.speaker, parent.speaker);
  assert.deepEqual(child.continueFrom, { round: 1, segment: 1 });
  assert.deepEqual(child.parent, {
    swipeId: 'sw_parent',
    cut: { round: 1, segment: 1 }
  });
  assert.equal(child.generation, undefined);
  assert.equal(child.rounds.length, 2);
  assert.equal(child.rounds[0].segments[1].raw, 'Hello <emotion>joy</emotion> there');
  assert.equal(child.rounds[0].tools[0].result, 'ok');
  assert.equal(child.rounds[0].inlineExecutions[0].id, 'ie_em');
  assert.notEqual(child.rounds[0], parent.rounds[0]);
  assert.notEqual(child.rounds[0].segments[1], parent.rounds[0].segments[1]);
  assert.equal(child.rounds[1].segments[0].raw, 'Final ');
  assert.deepEqual(child.extensions.emotions, [{ id: 'mira', label: 'joy' }]);
  assert.equal(child.extensions.autosuggest, undefined);
  assert.deepEqual(child.extensions.stats, [{ name: 'hp', value: 10 }]);
  assert.deepEqual(child.images.map(image => image.id), ['img_prefix', 'img_tool', 'img_manual']);
  assert.deepEqual(result.droppedExecutionIds, []);
  assert.deepEqual(result.removedImageIds, []);
  assert.equal(parent.generation.model, 'parent-model');
});

test('materializes continuation over a tool round without dropping its tools', () => {
  const parent = swipeFixture({
    id: 'sw_tools',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [textSegment('Answer.', { id: 'seg_answer' })],
      tools: [toolFixture({ callId: 'call_keep', name: 'lookup', arguments: '{}', result: 'Found.' })]
    })]
  });
  const result = materializeContinuationSwipe(parent, { round: 0, segment: 1 }, {
    swipeId: 'sw_tools_child',
    createdAt: '2026-01-01T00:01:00.000Z'
  });
  const child = result.swipe;
  assert.equal(child.rounds.length, 2);
  assert.equal(child.rounds[0].tools[0].callId, 'call_keep');
  assert.deepEqual(child.rounds[1], { segments: [] });
  assert.deepEqual(child.continueFrom, { round: 1, segment: 0 });
  assert.deepEqual(child.parent, { swipeId: 'sw_tools', cut: { round: 0, segment: 1 } });
  const redone = materializeContinuationSwipe(child, child.continueFrom, {
    swipeId: 'sw_tools_redo',
    createdAt: '2026-01-01T00:02:00.000Z',
    dropCutTools: true
  }).swipe;
  assert.equal(redone.rounds[0].tools[0].callId, 'call_keep');
  assert.equal(redone.rounds.length, 2);
});

test('materializes continuation for user messages through the same leaf shape', () => {
  const user = userMessageFixture('Half a sentence', { id: 'msg_u' });
  const result = materializeContinuationSwipe(user.swipes[0], { round: 0, segment: 1 }, {
    swipeId: 'sw_user_child',
    createdAt: '2026-01-01T00:02:00.000Z'
  });
  const next = appendSwipeToMessage(user, result.swipe);
  assert.equal(next.role, 'user');
  assert.equal(next.activeSwipeId, 'sw_user_child');
  assert.equal(next.swipes.length, 2);
  assert.deepEqual(next.swipes[1].continueFrom, { round: 0, segment: 1 });
});

test('token reroll slices the prefix segment, keeps alternatives, drops cut tools and executions, and clears derived state', () => {
  const raw = 'Final answer.';
  const round = roundFixture({
    segments: [
      {
        id: 'seg_t',
        type: 'text',
        raw,
        tokens: [
          tokenFixture('Final', -0.1),
          tokenFixture(' answer', -0.2, [
            { token: ' answer', logprob: -0.2 },
            { token: ' verdict', logprob: -0.4 }
          ]),
          tokenFixture('.', -0.3)
        ]
      },
      textSegment('Later text', { id: 'seg_later' })
    ],
    inlineExecutions: [
      {
        id: 'ie_before',
        name: 'emotion',
        anchor: { start: { segmentId: 'seg_t', offset: 0 }, end: { segmentId: 'seg_t', offset: 5 } },
        stripFromDisplay: true,
        stripFromHistory: true,
        imageIds: ['img_before']
      },
      {
        id: 'ie_after',
        name: 'emotion',
        anchor: { start: { segmentId: 'seg_t', offset: 5 }, end: { segmentId: 'seg_t', offset: 13 } },
        stripFromDisplay: true,
        stripFromHistory: true,
        imageIds: ['img_after']
      }
    ],
    tools: [toolFixture({ callId: 'call_cut', name: 'lookup', arguments: '{}', result: 'ok', imageIds: ['img_tool'] })]
  });
  const swipe = swipeFixture({
    id: 'sw_parent',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [round],
    images: [
      imageFixture({ id: 'img_before' }),
      imageFixture({ id: 'img_after' }),
      imageFixture({ id: 'img_tool' })
    ],
    extensions: {
      emotions: [{ label: 'joy' }],
      stats: [{ name: 'hp', value: 1 }],
      notes: { custom: true }
    }
  });
  const result = materializeTokenRerollSwipe(swipe, {
    roundIndex: 0,
    segmentIndex: 0,
    tokenIndex: 1,
    replacementToken: { token: ' verdict', logprob: -0.4 },
    swipeId: 'sw_reroll',
    createdAt: '2026-01-01T00:03:00.000Z'
  });
  const child = result.swipe;
  assert.equal(child.id, 'sw_reroll');
  assert.deepEqual(child.continueFrom, { round: 0, segment: 1 });
  assert.deepEqual(child.parent, {
    swipeId: 'sw_parent',
    cut: {
      round: 0,
      segment: 0,
      charOffset: 5,
      tokenIndex: 1,
      replacementToken: ' verdict'
    }
  });
  const segment = child.rounds[0].segments[0];
  assert.equal(segment.id, 'seg_t');
  assert.equal(segment.raw, 'Final verdict');
  assert.equal(segment.tokens.map(entry => entry.token).join(''), segment.raw);
  assert.deepEqual(segment.tokens.map(entry => entry.token), ['Final', ' verdict']);
  assert.deepEqual(segment.tokens[1].alternatives, [
    { token: ' answer', logprob: -0.2 },
    { token: ' verdict', logprob: -0.4 }
  ]);
  assert.equal(child.rounds[0].segments.length, 1);
  assert.equal(child.rounds[0].tools, undefined);
  assert.deepEqual(child.rounds[0].inlineExecutions.map(execution => execution.id), ['ie_before']);
  assert.deepEqual(result.droppedExecutionIds, ['ie_after']);
  assert.deepEqual(result.removedImageIds.sort(), ['img_after', 'img_tool']);
  assert.deepEqual(child.images.map(image => image.id), ['img_before']);
  assert.equal(child.extensions.emotions, undefined);
  assert.equal(child.extensions.stats, undefined);
  assert.deepEqual(child.extensions.notes, { custom: true });
  assert.equal(swipe.rounds[0].segments[0].raw, raw);
});

test('token reroll rejects unaligned swipes and invalid token targets', () => {
  const unaligned = swipeFixture({
    rounds: [{ segments: [textSegment('Hello', { id: 'seg_t', tokens: tokensFor('Hello') })] }],
    unaligned: true
  });
  assert.throws(() => materializeTokenRerollSwipe(unaligned, {
    roundIndex: 0,
    segmentIndex: 0,
    tokenIndex: 0,
    replacementToken: 'Hi'
  }), /not aligned/);
  const aligned = swipeFixture({
    rounds: [{ segments: [textSegment('Hello world', { id: 'seg_t', tokens: tokensFor('Hello world') })] }]
  });
  assert.throws(() => materializeTokenRerollSwipe(aligned, {
    roundIndex: 0,
    segmentIndex: 0,
    tokenIndex: 99,
    replacementToken: 'Hi'
  }), /out of range/);
  assert.throws(() => materializeTokenRerollSwipe(aligned, {
    roundIndex: 0,
    segmentIndex: 0,
    tokenIndex: 0
  }), /Replacement token is required/);
  const reasoning = swipeFixture({
    rounds: [{ segments: [reasoningSegment('Think.', { id: 'seg_r', tokens: tokensFor('Think.') })] }]
  });
  assert.throws(() => materializeTokenRerollSwipe(reasoning, {
    roundIndex: 0,
    segmentIndex: 0,
    tokenIndex: 0,
    replacementToken: 'Plan.'
  }), /must be text/);
});

test('materializing from an existing continueFrom boundary drops continuation state', () => {
  const round = roundFixture({
    segments: [
      textSegment('Prefix <emotion>joy</emotion>', { id: 'seg_a' }),
      reasoningSegment('Think.', { id: 'seg_r' }),
      textSegment('Continuation', { id: 'seg_b' })
    ],
    inlineExecutions: [
      {
        id: 'ie_prefix',
        name: 'emotion',
        anchor: { start: { segmentId: 'seg_a', offset: 7 }, end: { segmentId: 'seg_a', offset: 31 } },
        stripFromDisplay: true,
        stripFromHistory: true,
        imageIds: ['img_prefix']
      },
      {
        id: 'ie_cont',
        name: 'artifact',
        anchor: { start: { segmentId: 'seg_b', offset: 0 }, end: { segmentId: 'seg_b', offset: 12 } },
        stripFromDisplay: true,
        stripFromHistory: true,
        imageIds: ['img_cont']
      }
    ]
  });
  const child = swipeFixture({
    id: 'sw_child',
    continueFrom: { round: 0, segment: 2 },
    parent: { swipeId: 'sw_parent', cut: { round: 0, segment: 2 } },
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [round],
    images: [imageFixture({ id: 'img_prefix' }), imageFixture({ id: 'img_cont' })],
    extensions: {
      emotions: [{ label: 'joy' }],
      stats: [{ name: 'hp', value: 1 }],
      notes: { custom: true }
    },
    generation: { model: 'child-model', finishReason: 'stop' }
  });
  const result = materializeContinuationSwipe(child, child.continueFrom, {
    swipeId: 'sw_redo',
    createdAt: '2026-01-01T00:04:00.000Z',
    dropCutTools: true
  });
  const redone = result.swipe;
  assert.equal(redone.id, 'sw_redo');
  assert.deepEqual(redone.continueFrom, { round: 0, segment: 2 });
  assert.deepEqual(redone.parent, {
    swipeId: 'sw_child',
    cut: { round: 0, segment: 2 }
  });
  assert.deepEqual(redone.rounds[0].segments.map(segment => segment.id), ['seg_a', 'seg_r']);
  assert.deepEqual(redone.rounds[0].inlineExecutions.map(execution => execution.id), ['ie_prefix']);
  assert.deepEqual(result.droppedExecutionIds, ['ie_cont']);
  assert.deepEqual(result.removedImageIds, ['img_cont']);
  assert.deepEqual(redone.images.map(image => image.id), ['img_prefix']);
  assert.equal(redone.extensions.emotions, undefined);
  assert.equal(redone.extensions.stats, undefined);
  assert.deepEqual(redone.extensions.notes, { custom: true });
  assert.equal(redone.generation, undefined);
});

test('seeds a request-only fake tool continuation and rejects name collisions', () => {
  const messages = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_sync_output', type: 'function', function: { name: 'lookup', arguments: '{}' } }]
    },
    { role: 'tool', tool_call_id: 'call_sync_output', content: 'found' },
    { role: 'assistant', content: 'Hello', reasoning_content: 'Think.' }
  ];
  const tools = [{ type: 'function', function: { name: 'lookup' } }];
  const seeded = applyContinuationToolSeed({
    messages,
    segments: [{ category: 'character', text: 'Hello' }],
    tools,
    lifecycle: { text: 'Continue exactly.' },
    reservedToolNames: ['lookup']
  });
  assert.equal(seeded.toolCallId, 'call_sync_output_2');
  assert.equal(seeded.messages.length, 4);
  assert.equal(seeded.messages[2].content, 'Hello');
  assert.equal(seeded.messages[2].reasoning_content, 'Think.');
  assert.equal(seeded.messages[2].tool_calls[0].id, 'call_sync_output_2');
  assert.equal(seeded.messages[2].tool_calls[0].function.name, 'sync_output');
  assert.equal(seeded.messages[3].role, 'tool');
  assert.equal(seeded.messages[3].tool_call_id, 'call_sync_output_2');
  const result = JSON.parse(seeded.messages[3].content);
  assert.equal(result.status, 'ok');
  assert.equal(result.instruction, 'Continue exactly. If you need to use tools in the continuation, use them.');
  assert.deepEqual(seeded.tools.map(tool => tool.function.name), ['lookup', 'sync_output']);
  assert.equal(seeded.segments.at(-2).category, 'tool-call');
  assert.equal(seeded.segments.at(-1).category, 'tool');
  assert.equal(messages.length, 3);
  assert.equal(applyContinuationToolSeed({
    messages,
    tools,
    lifecycle: { text: 'Continue exactly.' },
    reservedToolNames: ['sync_output']
  }), null);
});

test('gates fake tool continuation eligibility on tool support and settings', () => {
  const assistant = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('Hello')] }] }]
  });
  const user = userMessageFixture('Hi.');
  const uiSettings = {
    continueWithoutPrefill: 'tool',
    toolCalling: 'enabled',
    maxToolRounds: 1
  };
  assert.equal(continuationToolFallbackEligible(assistant, { uiSettings, toolsSupported: true }), true);
  assert.equal(continuationToolFallbackEligible(user, { uiSettings, toolsSupported: true }), false);
  assert.equal(continuationToolFallbackEligible(assistant, { uiSettings, toolsSupported: false }), false);
  assert.equal(continuationToolFallbackEligible(assistant, {
    uiSettings: { ...uiSettings, continueWithoutPrefill: 'message' },
    toolsSupported: true
  }), false);
  assert.equal(continuationToolFallbackEligible(assistant, {
    uiSettings: { ...uiSettings, toolCalling: 'disabled' },
    toolsSupported: true
  }), false);
  assert.equal(continuationToolFallbackEligible(assistant, {
    uiSettings: { ...uiSettings, maxToolRounds: 0 },
    toolsSupported: true
  }), false);
  const toolContinuation = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('Hello')], tools: [toolFixture({ callId: 'call_1', name: 'lookup', arguments: '{}', result: 'ok' })] }] }]
  });
  assert.equal(continuationToolFallbackEligible(toolContinuation, { uiSettings, toolsSupported: true }), false);
});

test('appendSwipeToMessage activates the new swipe immutably and rejects duplicate swipe ids', () => {
  const message = messageFixture({
    id: 'msg_1',
    swipes: [{ id: 'sw_1', rounds: [{ segments: [textSegment('First', { id: 'seg_1' })] }] }]
  });
  const added = swipeFixture({ id: 'sw_2', rounds: [{ segments: [textSegment('Next', { id: 'seg_2' })] }] });
  const next = appendSwipeToMessage(message, added);
  assert.equal(next.activeSwipeId, 'sw_2');
  assert.equal(next.swipes.length, 2);
  assert.equal(message.swipes.length, 1);
  assert.equal(next.swipes[1].rounds[0].segments[0].raw, 'Next');
  assert.equal(setActiveSwipe(next, 'sw_1').activeSwipeId, 'sw_1');
  assert.throws(() => appendSwipeToMessage(message, swipeFixture({
    id: 'sw_1',
    rounds: [{ segments: [textSegment('Duplicate', { id: 'seg_dup' })] }]
  })), /duplicated/);
  assert.throws(() => setActiveSwipe(message, 'missing'), /Swipe not found/);
});
