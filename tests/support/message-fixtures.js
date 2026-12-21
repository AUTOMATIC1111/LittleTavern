import {
  createImageRecord,
  createInlineExecution,
  createMessage,
  createReasoningSegment,
  createRound,
  createSwipe,
  createTextSegment,
  createTokenEntry,
  createToolEntry
} from '../../public/message-schema.js';
import { projectSwipeDisplay, resolveSwipe } from '../../public/message-projections.js';

export function canonicalMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (const message of list) {
    if (!message || typeof message !== 'object' || typeof message.role !== 'string'
      || !Array.isArray(message.swipes) || typeof message.activeSwipeId !== 'string') {
      throw new Error('Test fixture messages must use the canonical v2 format');
    }
  }
  return list;
}

export const FIXTURE_TIMESTAMP = '2026-01-01T00:00:00.000Z';

let fixtureSequence = 0;

export function fixtureId(kind = 'id') {
  fixtureSequence += 1;
  return `${kind}_${fixtureSequence}`;
}

export function swipeText(message, swipeOrIndex) {
  const swipe = resolveSwipe(message, swipeOrIndex);
  return swipe ? projectSwipeDisplay(swipe).text : '';
}

export function tokensFor(raw, options = {}) {
  const source = String(raw ?? '');
  if (!source) return [];
  const pieces = source.match(/\s+|[^\s]+/g) ?? [source];
  const base = Number.isFinite(options.logprob) ? options.logprob : -0.1;
  const step = Number.isFinite(options.step) ? options.step : 0.01;
  return pieces.map((token, index) => createTokenEntry({
    token,
    logprob: options.omitLogprob ? null : base - index * step
  }));
}

export function tokenFixture(token, logprob = -0.1, alternatives) {
  return createTokenEntry({ token, logprob, alternatives });
}

function segmentTokens(raw, options) {
  if (options.tokens !== undefined) return options.tokens;
  if (options.tokenize === true) return tokensFor(raw, options);
  return undefined;
}

export function textSegment(raw, options = {}) {
  const tokens = segmentTokens(raw, options);
  return createTextSegment(raw, {
    id: options.id ?? fixtureId('seg'),
    ...(tokens !== undefined ? { tokens } : {})
  });
}

export function reasoningSegment(raw, options = {}) {
  const tokens = segmentTokens(raw, options);
  return createReasoningSegment(raw, {
    id: options.id ?? fixtureId('seg'),
    ...(options.signature !== undefined ? { signature: options.signature } : {}),
    ...(tokens !== undefined ? { tokens } : {})
  });
}

export function inlineExecutionFixture(options = {}) {
  return createInlineExecution({
    ...options,
    id: options.id ?? fixtureId('ie')
  });
}

export function toolFixture(options = {}) {
  return createToolEntry({
    name: 'lookup',
    ...options,
    callId: options.callId ?? fixtureId('call')
  });
}

export function roundFixture(options = {}) {
  const segments = (options.segments ?? []).map(segment => (
    segment.id ? segment : { ...segment, id: fixtureId('seg') }
  ));
  const input = { segments };
  if (options.inlineExecutions !== undefined) {
    input.inlineExecutions = options.inlineExecutions.map(execution => (
      execution.id ? execution : { ...execution, id: fixtureId('ie') }
    ));
  }
  if (options.tools !== undefined) {
    input.tools = options.tools.map(tool => (
      tool.callId ? tool : { ...tool, callId: fixtureId('call') }
    ));
  }
  return createRound(input);
}

export function imageFixture(options = {}) {
  const id = options.id ?? fixtureId('img');
  return createImageRecord({
    mime: 'image/png',
    width: 1024,
    height: 1024,
    ...options,
    id,
    path: options.path ?? `/images/${id}`
  });
}

export function swipeFixture(options = {}) {
  const input = {
    ...options,
    id: options.id ?? fixtureId('sw')
  };
  if (options.rounds !== undefined) input.rounds = options.rounds.map(round => roundFixture(round));
  if (options.images !== undefined) input.images = options.images.map(image => imageFixture(image));
  return createSwipe(input);
}

export function messageFixture(options = {}) {
  const input = {
    ...options,
    id: options.id ?? fixtureId('msg'),
    role: options.role ?? 'assistant',
    createdAt: options.createdAt ?? FIXTURE_TIMESTAMP
  };
  input.swipes = options.swipes !== undefined
    ? options.swipes.map(swipe => swipeFixture(swipe))
    : [swipeFixture({ rounds: [{ segments: [textSegment('Hello.')] }] })];
  input.activeSwipeId = options.activeSwipeId ?? input.swipes[0].id;
  return createMessage(input);
}

export function textMessageFixture(text, options = {}) {
  const segments = [];
  if (options.reasoning) segments.push(reasoningSegment(options.reasoning));
  segments.push(textSegment(text, options.segment ?? {}));
  const swipe = swipeFixture({
    ...(options.swipe ?? {}),
    ...(options.speaker !== undefined ? { speaker: options.speaker } : {}),
    ...(options.createdAt !== undefined ? { createdAt: options.createdAt } : {}),
    ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
    ...(options.finishedAt !== undefined ? { finishedAt: options.finishedAt } : {}),
    ...(options.generation !== undefined ? { generation: options.generation } : {}),
    ...(options.swipeExtensions !== undefined ? { extensions: options.swipeExtensions } : {}),
    ...(options.images !== undefined ? { images: options.images } : {}),
    rounds: options.rounds ?? [{ segments, ...(options.tools !== undefined ? { tools: options.tools } : {}) }]
  });
  return messageFixture({
    ...(options.id !== undefined ? { id: options.id } : {}),
    role: options.role ?? 'assistant',
    ...(options.createdAt !== undefined ? { createdAt: options.createdAt } : {}),
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.extensions !== undefined ? { extensions: options.extensions } : {}),
    ...(options.attachments !== undefined ? { attachments: options.attachments } : {}),
    ...(options.swipes !== undefined ? { swipes: options.swipes } : { swipes: [swipe] })
  });
}

export function userMessageFixture(raw = 'Look around.', options = {}) {
  return messageFixture({
    ...options,
    role: 'user',
    ...(options.name !== undefined ? { name: options.name } : {}),
    swipes: [{
      ...(options.swipe ?? {}),
      rounds: [{ segments: [textSegment(raw, options.segment ?? {})] }]
    }]
  });
}

export function extensionStateFixture(extensionId, value) {
  return { [extensionId]: value };
}

export function continuationMessageFixture() {
  const image = imageFixture({
    id: 'img_1',
    mime: 'image/png',
    width: 1024,
    height: 1024,
    modelVisible: false,
    fullsize: false
  });
  const dialogue = 'Hi <emotion>curious</emotion> there.';
  const sharedRound = roundFixture({
    segments: [
      reasoningSegment('Plan.', { tokens: tokensFor('Plan.') }),
      textSegment(dialogue, { tokens: tokensFor(dialogue) })
    ],
    inlineExecutions: [{
      id: 'ie_emotion_1',
      name: 'emotion',
      arguments: { emotion: 'curious' },
      anchor: {
        start: { segmentId: 'seg_emotion_source', offset: 3 },
        end: { segmentId: 'seg_emotion_source', offset: 29 }
      },
      stripFromDisplay: true,
      stripFromHistory: true
    }],
    tools: [{
      callId: 'call_1',
      name: 'lookup',
      arguments: '{}',
      result: 'Found the key.',
      display: 'Found the key.'
    }]
  });
  const textSegmentId = sharedRound.segments[1].id;
  sharedRound.inlineExecutions[0].anchor.start.segmentId = textSegmentId;
  sharedRound.inlineExecutions[0].anchor.end.segmentId = textSegmentId;
  const first = swipeFixture({
    id: 'sw_1',
    speaker: { id: 'seraphina-id', name: 'Seraphina' },
    createdAt: FIXTURE_TIMESTAMP,
    startedAt: FIXTURE_TIMESTAMP,
    finishedAt: FIXTURE_TIMESTAMP,
    rounds: [sharedRound],
    images: [image],
    generation: {
      model: 'example-model',
      finishReason: 'stop',
      usage: { prompt_tokens: 1000, completion_tokens: 80 }
    },
    extensions: {
      emotions: [{ id: 'seraphina-id', name: 'Seraphina', label: 'curious', source: 'generated' }]
    }
  });
  const second = swipeFixture({
    id: 'sw_2',
    speaker: { id: 'seraphina-id', name: 'Seraphina' },
    createdAt: FIXTURE_TIMESTAMP,
    continueFrom: { round: 1, segment: 1 },
    parent: {
      swipeId: 'sw_1',
      cut: {
        round: 1,
        segment: 0,
        charOffset: 5,
        tokenIndex: 1,
        replacementToken: ' verdict'
      }
    },
    rounds: [
      sharedRound,
      {
        segments: [
          textSegment('Final verdict', { tokens: tokensFor('Final verdict') }),
          textSegment(' is clear.', { tokens: tokensFor(' is clear.') })
        ]
      }
    ],
    images: [image],
    generation: {
      model: 'example-model',
      finishReason: 'stop',
      usage: { prompt_tokens: 1200, completion_tokens: 12 }
    }
  });
  return messageFixture({
    id: 'msg_a1',
    role: 'assistant',
    activeSwipeId: 'sw_2',
    swipes: [first, second]
  });
}
