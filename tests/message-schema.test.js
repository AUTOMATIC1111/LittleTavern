import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_FORMAT,
  CHAT_FORMAT_VERSION,
  chatInvariantErrors,
  createImageRecord,
  createMessage,
  createRound,
  createSwipe,
  createTokenEntry,
  createToolEntry,
  messageInvariantErrors,
  tokenProbability
} from '../public/message-schema.js';
import {
  continuationMessageFixture,
  extensionStateFixture,
  fixtureId,
  imageFixture,
  inlineExecutionFixture,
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

const SCHEMA_MESSAGE_TIME = '2026-01-01T00:00:00.000Z';

function messageWithRound(round) {
  return {
    id: 'msg_schema',
    role: 'assistant',
    createdAt: SCHEMA_MESSAGE_TIME,
    activeSwipeId: 'sw_schema',
    swipes: [{ id: 'sw_schema', createdAt: SCHEMA_MESSAGE_TIME, rounds: [round] }]
  };
}

function roundErrors(round) {
  return messageInvariantErrors(messageWithRound(round));
}

function swipeErrors(swipe) {
  const message = messageWithRound({ segments: [textSegment('Wrapper.', { id: 'seg_schema_wrapper' })] });
  message.swipes = [swipe];
  message.activeSwipeId = swipe?.id || 'sw_schema';
  return messageInvariantErrors(message);
}

function segmentErrors(segment) {
  return roundErrors({ segments: [segment] });
}

test('exposes the v2 chat format marker constants', () => {
  assert.equal(CHAT_FORMAT, 'littletavern-chat');
  assert.equal(CHAT_FORMAT_VERSION, 2);
});

test('normalizes token entries and derives probability from logprob', () => {
  const logprob = Math.log(0.25);
  const entry = createTokenEntry({
    token: 'Hello',
    logprob,
    probability: 0.25,
    reasoning: true,
    alternatives: [
      { token: 'Hi', logprob: Math.log(0.1), probability: 0.1, reasoning: false }
    ]
  });

  assert.deepEqual(entry, {
    token: 'Hello',
    logprob,
    alternatives: [{ token: 'Hi', logprob: Math.log(0.1) }]
  });
  assert.ok(Math.abs(tokenProbability(entry) - 0.25) < 1e-12);
  assert.equal(tokenProbability({ token: 'No logprob' }), null);
  assert.equal(tokenProbability({ token: 'Null', logprob: null }), null);
  assert.deepEqual(createTokenEntry({ token: 'raw', logprob: null, alternatives: [] }), { token: 'raw' });
});

test('builds canonical messages while omitting empty optional fields', () => {
  const message = createMessage({
    id: 'msg_1',
    role: 'user',
    name: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    extensions: {},
    attachments: { images: [] },
    activeSwipeId: 'sw_1',
    swipes: [{
      id: 'sw_1',
      speaker: {},
      rounds: [{
        segments: [{ id: 'seg_1', type: 'text', raw: 'Hi', tokens: [] }],
        inlineExecutions: [],
        tools: []
      }],
      images: [],
      generation: {},
      extensions: {}
    }]
  });

  assert.deepEqual(message, {
    id: 'msg_1',
    role: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_1',
    swipes: [{
      id: 'sw_1',
      rounds: [{ segments: [{ id: 'seg_1', type: 'text', raw: 'Hi' }] }]
    }]
  });
  assert.deepEqual(messageInvariantErrors(message), []);
  assert.throws(() => createMessage({ id: 'msg', role: 'bot', createdAt: 'now', activeSwipeId: 's', swipes: [] }), /role/);
  assert.throws(() => createSwipe({ id: 'sw' }), /rounds/);
  assert.throws(() => createSwipe({ id: 'sw', continueFrom: { round: -1, segment: 0 } }), /continueFrom\.round/);
  assert.throws(() => createImageRecord({ id: 'img', path: '', width: 0 }), /path/);
});

test('validates the canonical continuation and tool round fixture', () => {
  const message = continuationMessageFixture();
  assert.deepEqual(messageInvariantErrors(message), []);
  assert.equal(message.swipes[0].rounds[0].segments[1].tokens.map(entry => entry.token).join(''), message.swipes[0].rounds[0].segments[1].raw);
  assert.notEqual(message.swipes[0].rounds[0], message.swipes[1].rounds[0]);
  assert.deepEqual(message.swipes[0].rounds[0], message.swipes[1].rounds[0]);
});

test('requires tokens to cover the full segment raw text exactly', () => {
  const message = continuationMessageFixture();
  const segment = message.swipes[0].rounds[0].segments[1];
  segment.tokens = segment.tokens.slice(0, -1);
  const errors = messageInvariantErrors(message);
  assert.ok(errors.some(error => error.includes('tokens must join exactly to raw')));

  const emptyTokens = structuredClone(message.swipes[0].rounds[0].segments[0]);
  emptyTokens.tokens = [];
  assert.ok(segmentErrors(emptyTokens).some(error => error.includes('non-empty array')));

  const persistedProbability = structuredClone(message.swipes[0].rounds[0].segments[0]);
  persistedProbability.tokens = [{ token: 'Plan.', logprob: -0.1, probability: 0.9, reasoning: false }];
  const tokenErrors = segmentErrors(persistedProbability);
  assert.ok(tokenErrors.some(error => error.includes('probability must not be persisted')));
  assert.ok(tokenErrors.some(error => error.includes('reasoning must not be persisted')));

  const alternate = tokenFixture('Plan.', -0.1, [{ token: 'Plot.', logprob: -0.5 }]);
  assert.deepEqual(segmentErrors({ id: 'seg', type: 'text', raw: 'Plan.', tokens: [alternate] }), []);
});

test('validates inline anchors within the same round and text segments', () => {
  const segments = [
    textSegment('Hello ', { id: 'seg_a' }),
    reasoningSegment('Think.', { id: 'seg_r' }),
    textSegment('world.', { id: 'seg_b' })
  ];
  const valid = roundFixture({
    segments,
    inlineExecutions: [{
      id: 'ie_valid',
      name: 'artifact',
      anchor: {
        start: { segmentId: 'seg_a', offset: 6 },
        end: { segmentId: 'seg_b', offset: 6 }
      }
    }]
  });
  assert.deepEqual(roundErrors(valid), []);

  const cases = [
    {
      anchor: { start: { segmentId: 'seg_r', offset: 0 }, end: { segmentId: 'seg_b', offset: 1 } },
      expected: 'must reference a text segment'
    },
    {
      anchor: { start: { segmentId: 'missing', offset: 0 }, end: { segmentId: 'seg_b', offset: 1 } },
      expected: 'must reference a segment in the same round'
    },
    {
      anchor: { start: { segmentId: 'seg_b', offset: 0 }, end: { segmentId: 'seg_b', offset: 99 } },
      expected: 'offset is outside the referenced segment'
    },
    {
      anchor: { start: { segmentId: 'seg_a', offset: 0 }, end: { segmentId: 'seg_b', offset: 0 } },
      expected: 'end.offset must be greater than zero'
    },
    {
      anchor: { start: { segmentId: 'seg_b', offset: 4 }, end: { segmentId: 'seg_a', offset: 2 } },
      expected: 'start must be at or before end'
    }
  ];
  for (const item of cases) {
    const round = roundFixture({
      segments,
      inlineExecutions: [{ id: fixtureId('ie'), name: 'artifact', anchor: item.anchor }]
    });
    const errors = roundErrors(round);
    assert.ok(errors.some(error => error.includes(item.expected)), `${item.expected}: ${errors.join('; ')}`);
  }
});

test('orders inline executions by effective start and enforces non-overlap', () => {
  const segments = [textSegment('0123456789', { id: 'seg_t' })];
  const valid = roundFixture({
    segments,
    inlineExecutions: [
      {
        id: 'ie_restart',
        name: 'artifact',
        anchor: {
          start: { segmentId: 'seg_t', offset: 6 },
          end: { segmentId: 'seg_t', offset: 9 }
        },
        supersededSpan: {
          start: { segmentId: 'seg_t', offset: 1 },
          end: { segmentId: 'seg_t', offset: 6 }
        }
      },
      {
        id: 'ie_next',
        name: 'emotion',
        anchor: {
          start: { segmentId: 'seg_t', offset: 9 },
          end: { segmentId: 'seg_t', offset: 10 }
        }
      }
    ]
  });
  assert.deepEqual(roundErrors(valid), []);

  const badEnd = structuredClone(valid);
  badEnd.inlineExecutions[0].supersededSpan.end.offset = 5;
  assert.ok(roundErrors(badEnd).some(error => error.includes('supersededSpan.end must equal anchor.start')));

  const badStart = structuredClone(valid);
  badStart.inlineExecutions[0].supersededSpan.start.offset = 7;
  assert.ok(roundErrors(badStart).some(error => error.includes('supersededSpan.start must be at or before anchor.start')));

  const overlapping = structuredClone(valid);
  overlapping.inlineExecutions[1].anchor.start.offset = 8;
  overlapping.inlineExecutions[1].anchor.end.offset = 10;
  assert.ok(roundErrors(overlapping).some(error => error.includes('ordered and non-overlapping')));

  const overlappingRestart = structuredClone(valid);
  overlappingRestart.inlineExecutions.push({
    id: 'ie_third',
    name: 'artifact',
    anchor: { start: { segmentId: 'seg_t', offset: 5 }, end: { segmentId: 'seg_t', offset: 7 } },
    supersededSpan: {
      start: { segmentId: 'seg_t', offset: 8 },
      end: { segmentId: 'seg_t', offset: 5 }
    }
  });
  assert.ok(roundErrors(overlappingRestart).some(error => error.includes('start must be at or before end')));
});

test('keeps segment, inline execution, and image IDs unique per swipe', () => {
  const duplicateSegment = swipeFixture({
    rounds: [
      { segments: [textSegment('One', { id: 'shared' })] },
      { segments: [textSegment('Two', { id: 'shared' })] }
    ]
  });
  assert.ok(swipeErrors(duplicateSegment).some(error => error.includes('duplicated in the swipe')));

  const duplicateExecution = swipeFixture({
    rounds: [{
      segments: [textSegment('abcdef', { id: 'seg_t' })],
      inlineExecutions: [
        { id: 'ie_same', name: 'one', anchor: { start: { segmentId: 'seg_t', offset: 0 }, end: { segmentId: 'seg_t', offset: 1 } } },
        { id: 'ie_same', name: 'two', anchor: { start: { segmentId: 'seg_t', offset: 1 }, end: { segmentId: 'seg_t', offset: 2 } } }
      ]
    }]
  });
  assert.ok(swipeErrors(duplicateExecution).some(error => error.includes('duplicated in the swipe')));

  const collidingExecution = swipeFixture({
    rounds: [{
      segments: [textSegment('abc', { id: 'same_id' })],
      inlineExecutions: [
        { id: 'same_id', name: 'one', anchor: { start: { segmentId: 'same_id', offset: 0 }, end: { segmentId: 'same_id', offset: 1 } } }
      ]
    }]
  });
  assert.ok(swipeErrors(collidingExecution).some(error => error.includes('duplicated in the swipe')));

  const duplicateImage = swipeFixture({
    rounds: [{ segments: [textSegment('Hi')] }],
    images: [imageFixture({ id: 'img_same' }), imageFixture({ id: 'img_same' })]
  });
  assert.ok(swipeErrors(duplicateImage).some(error => error.includes('duplicated in the swipe')));
});

test('accepts continueFrom boundaries including tool-first and exhausted segments', () => {
  const message = continuationMessageFixture();
  assert.deepEqual(swipeErrors(message.swipes[1]), []);

  const toolFirst = swipeFixture({
    continueFrom: { round: 0, segment: 1 },
    rounds: [{
      segments: [textSegment('Prefix.', { id: 'seg_prefix' })],
      tools: [{ name: 'lookup', arguments: '{}', result: 'ok' }]
    }]
  });
  assert.deepEqual(swipeErrors(toolFirst), []);

  const badRound = swipeFixture({
    continueFrom: { round: 2, segment: 0 },
    rounds: [{ segments: [textSegment('Only round.')] }]
  });
  assert.ok(swipeErrors(badRound).some(error => error.includes('continueFrom.round must reference a materialized round')));

  const badSegment = swipeFixture({
    continueFrom: { round: 0, segment: 2 },
    rounds: [{ segments: [textSegment('Only segment.')] }]
  });
  assert.ok(swipeErrors(badSegment).some(error => error.includes('continueFrom.segment must be at or before the segment count')));

  const missingRounds = { id: 'sw_missing', continueFrom: { round: 0, segment: 0 } };
  assert.ok(swipeErrors(missingRounds).some(error => error.includes('rounds must be a non-empty array')));
});

test('requires tool and inline image references to resolve in the swipe or message attachments', () => {
  const segment = textSegment('Image here.', { id: 'seg_t' });
  const swipe = swipeFixture({
    images: [imageFixture({ id: 'img_swipe' })],
    rounds: [{
      segments: [segment],
      inlineExecutions: [{
        id: 'ie_img',
        name: 'image',
        anchor: { start: { segmentId: 'seg_t', offset: 0 }, end: { segmentId: 'seg_t', offset: 6 } },
        imageIds: ['img_swipe', 'img_attachment']
      }],
      tools: [{
        callId: 'call_img',
        name: 'image',
        arguments: '{}',
        result: 'done',
        imageIds: ['img_swipe']
      }]
    }]
  });
  const message = messageFixture({
    attachments: { images: [imageFixture({ id: 'img_attachment' })] },
    swipes: [swipe]
  });
  assert.deepEqual(messageInvariantErrors(message), []);

  const missingToolImage = structuredClone(message);
  missingToolImage.swipes[0].rounds[0].tools[0].imageIds = ['img_missing'];
  assert.ok(messageInvariantErrors(missingToolImage).some(error => error.includes('tools[0].imageIds[0] references a missing image')));

  const missingInlineImage = structuredClone(message);
  missingInlineImage.swipes[0].rounds[0].inlineExecutions[0].imageIds = ['img_missing'];
  assert.ok(messageInvariantErrors(missingInlineImage).some(error => error.includes('inlineExecutions[0].imageIds[0] references a missing image')));

  const otherSwipeOnly = structuredClone(message);
  otherSwipeOnly.swipes = [
    structuredClone(message.swipes[0]),
    swipeFixture({ images: [imageFixture({ id: 'img_other_swipe' })], rounds: [{ segments: [textSegment('Other.')] }] })
  ];
  otherSwipeOnly.swipes[0].rounds[0].tools[0].imageIds = ['img_other_swipe'];
  assert.ok(messageInvariantErrors(otherSwipeOnly).some(error => error.includes('references a missing image')));
});

test('rejects zero-length anchors and superseded spans with zero end offsets', () => {
  const round = roundFixture({
    segments: [textSegment('abcdef', { id: 'seg_t' })],
    inlineExecutions: [{
      id: 'ie_zero',
      name: 'note',
      anchor: { start: { segmentId: 'seg_t', offset: 2 }, end: { segmentId: 'seg_t', offset: 2 } }
    }]
  });
  assert.ok(roundErrors(round).some(error => error.includes('must span at least one character')));

  const superseded = roundFixture({
    segments: [textSegment('abcdef', { id: 'seg_t2' })],
    inlineExecutions: [{
      id: 'ie_superseded_zero',
      name: 'note',
      supersededSpan: { start: { segmentId: 'seg_t2', offset: 0 }, end: { segmentId: 'seg_t2', offset: 0 } },
      anchor: { start: { segmentId: 'seg_t2', offset: 0 }, end: { segmentId: 'seg_t2', offset: 3 } }
    }]
  });
  assert.ok(roundErrors(superseded).some(error => error.includes('supersededSpan.end.offset must be greater than zero')));
});

test('rejects legacy mirrors and prompt diagnostics in swipe generation metadata', () => {
  const message = continuationMessageFixture();
  const legacy = structuredClone(message);
  legacy.mes = 'mirrored text';
  legacy.extra = { reasoning: 'old' };
  const legacyErrors = messageInvariantErrors(legacy);
  assert.ok(legacyErrors.some(error => error.includes('message.mes must not be present')));
  assert.ok(legacyErrors.some(error => error.includes('message.extra must not be present')));

  const promptContext = structuredClone(message);
  promptContext.swipes[0].generation.promptContext = { messages: [] };
  promptContext.swipes[0].generation.segments = [];
  const generationErrors = messageInvariantErrors(promptContext);
  assert.ok(generationErrors.some(error => error.includes('generation.promptContext must stay out')));
  assert.ok(generationErrors.some(error => error.includes('generation.segments must stay out')));

  const duplicateIds = chatInvariantErrors([message, structuredClone(message)]);
  assert.ok(duplicateIds.some(error => error.includes('id is duplicated in the chat')));
  assert.deepEqual(chatInvariantErrors('not an array'), ['messages must be an array']);
});

test('builds swipes with self-contained extension and attachment state', () => {
  const message = userMessageFixture('Look around.', {
    id: 'msg_u1',
    name: 'Traveler',
    extensions: extensionStateFixture('notes', { color: 'amber' }),
    attachments: { images: [imageFixture({ id: 'img_upload', width: 512, height: 768 })] }
  });
  assert.deepEqual(message.extensions, { notes: { color: 'amber' } });
  assert.equal(message.attachments.images[0].id, 'img_upload');
  assert.equal(message.attachments.images[0].width, 512);
  const swipe = message.swipes[0];
  assert.deepEqual(swipe.rounds[0].segments[0].raw, 'Look around.');
  assert.equal(swipe.extensions, undefined);
  assert.deepEqual(messageInvariantErrors(message), []);

  const round = {
    segments: [textSegment('Shared.', { id: 'seg_shared', tokens: tokensFor('Shared.') })],
    inlineExecutions: [inlineExecutionFixture({
      id: 'ie_shared',
      name: 'note',
      anchor: { start: { segmentId: 'seg_shared', offset: 0 }, end: { segmentId: 'seg_shared', offset: 6 } }
    })]
  };
  const first = createSwipe({ id: 'sw_1', rounds: [round], extensions: { custom: { value: 1 } } });
  const second = createSwipe({ id: 'sw_2', rounds: [round], extensions: { custom: { value: 2 } } });
  assert.notEqual(first.rounds[0], second.rounds[0]);
  round.segments[0].raw = 'Changed.';
  round.segments[0].tokens[0].token = 'Changed.';
  assert.equal(first.rounds[0].segments[0].raw, 'Shared.');
  assert.equal(second.rounds[0].segments[0].raw, 'Shared.');
  assert.deepEqual(first.extensions, { custom: { value: 1 } });

  const sharedMessage = messageFixture({
    swipes: [
      {
        id: 'sw_a',
        rounds: [{ segments: [textSegment('Shared.', { id: 'seg_shared_ref' })] }],
        images: [{ id: 'img_shared', path: '/images/img_shared.png' }]
      },
      {
        id: 'sw_b',
        rounds: [{ segments: [textSegment('Other.', { id: 'seg_other_ref' })] }],
        images: [{ id: 'img_other', path: '/images/img_other.png' }]
      }
    ]
  });
  sharedMessage.swipes[1].rounds[0] = sharedMessage.swipes[0].rounds[0];
  sharedMessage.swipes[1].images[0] = sharedMessage.swipes[0].images[0];
  const shareErrors = messageInvariantErrors(sharedMessage);
  assert.ok(shareErrors.some(error => error.includes('must not be shared across swipes')));
  assert.ok(shareErrors.some(error => error.includes('must not share image records across swipes')));
});

test('constructs tools and rounds with normalized optional fields', () => {
  const tool = createToolEntry({
    callId: 'call_1',
    name: 'lookup',
    arguments: '{}',
    result: 'Found.',
    display: '',
    error: '',
    data: {},
    hidden: false,
    imageIds: []
  });
  assert.deepEqual(tool, { callId: 'call_1', name: 'lookup', arguments: '{}', result: 'Found.' });
  const hidden = toolFixture({ name: 'secret', hidden: true, data: { key: 'value' }, imageIds: ['img_1'] });
  assert.equal(hidden.hidden, true);
  assert.deepEqual(hidden.data, { key: 'value' });
  assert.deepEqual(hidden.imageIds, ['img_1']);

  const round = createRound({
    segments: [{ id: 'seg_1', type: 'text', raw: 'Hi', tokens: tokensFor('Hi') }],
    inlineExecutions: [],
    tools: []
  });
  assert.deepEqual(Object.keys(round), ['segments']);
  assert.ok(Array.isArray(round.segments[0].tokens));

  const reasoning = reasoningSegment('Think.', { id: 'seg_r', signature: 'sig', tokenize: true });
  assert.equal(reasoning.type, 'reasoning');
  assert.equal(reasoning.signature, 'sig');
  assert.equal(reasoning.tokens.map(entry => entry.token).join(''), 'Think.');
  assert.deepEqual(segmentErrors(reasoning), []);

  const image = createImageRecord({
    id: 'img_extra',
    path: '/images/img_extra.png',
    modelVisible: false,
    fullsize: false,
    prompt: 'a lantern',
    profile: 'square',
    uploadSource: 'paste'
  });
  assert.equal(image.modelVisible, false);
  assert.equal(image.fullsize, false);
  assert.equal(image.uploadSource, 'paste');
});
