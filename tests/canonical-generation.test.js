import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanonicalGeneration } from '../public/canonical-generation.js';
import { materializeContinuationSwipe } from '../public/message-operations.js';
import { messageInvariantErrors, tokenProbability } from '../public/message-schema.js';
import {
  messageFixture,
  roundFixture,
  swipeFixture,
  textSegment
} from './support/message-fixtures.js';

function artifactTool() {
  return {
    name: 'artifact',
    inline: true,
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } }
    }
  };
}

function emotionTool() {
  return {
    name: 'emotion',
    inline: true,
    parameters: {
      type: 'object',
      properties: { emotion: { type: 'string' } }
    }
  };
}

test('accumulates reasoning, text, tokens, signatures, and generation metrics into a canonical swipe', () => {
  const generation = createCanonicalGeneration();
  generation.appendReasoning('Think ');
  generation.appendReasoning('it.');
  generation.appendReasoningSignature('sig-1');
  generation.appendText('Hello ');
  generation.appendText('world');
  generation.addLogprobTokens([
    { token: 'Think', logprob: -0.1, reasoning: true },
    { token: ' ', logprob: -0.2, reasoning: true },
    { token: 'it.', reasoning: true },
    { token: 'Hello', logprob: -0.1, reasoning: false },
    { token: ' ', logprob: -0.2, reasoning: false },
    { token: 'world', logprob: -0.3, reasoning: false }
  ]);
  generation.setGeneration({
    model: 'example-model',
    finishReason: 'stop',
    usage: { prompt_tokens: 10, completion_tokens: 4 },
    timings: { predicted_ms: 25 },
    promptContext: { messages: [] }
  });
  const swipe = generation.finalize({
    swipeId: 'sw_gen',
    speaker: { id: 'mira', name: 'Mira' },
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z'
  });
  assert.equal(swipe.id, 'sw_gen');
  assert.equal(swipe.speaker.name, 'Mira');
  assert.equal(swipe.rounds.length, 1);
  const [reasoning, text] = swipe.rounds[0].segments;
  assert.equal(reasoning.type, 'reasoning');
  assert.equal(reasoning.raw, 'Think it.');
  assert.equal(reasoning.signature, 'sig-1');
  assert.equal(reasoning.tokens.map(entry => entry.token).join(''), reasoning.raw);
  assert.equal(reasoning.tokens[2].token, 'it.');
  assert.equal(reasoning.tokens[2].logprob, undefined);
  assert.equal(tokenProbability(reasoning.tokens[2]), null);
  assert.equal(text.type, 'text');
  assert.equal(text.raw, 'Hello world');
  assert.equal(text.tokens.map(entry => entry.token).join(''), text.raw);
  assert.deepEqual(swipe.generation, {
    model: 'example-model',
    finishReason: 'stop',
    usage: { prompt_tokens: 10, completion_tokens: 4 },
    timings: { predicted_ms: 25 }
  });
  const message = messageFixture({ swipes: [swipe] });
  assert.deepEqual(messageInvariantErrors(message), []);
});

test('aligns logprobs across segments while skipping extra tool-call tokens', () => {
  const generation = createCanonicalGeneration();
  generation.appendReasoning('Think.');
  generation.appendText('Hello ');
  generation.addTool({ callId: 'call_1', name: 'roll', arguments: '{}', result: '4' });
  generation.nextRound();
  generation.appendText('World.');
  generation.addLogprobTokens([
    { token: 'Think.', logprob: -0.1, reasoning: true },
    { token: 'Hello', logprob: -0.2, reasoning: false },
    { token: ' ', logprob: -0.3, reasoning: false },
    { token: '{"name":"roll"}', logprob: -0.4, reasoning: false },
    { token: 'World', logprob: -0.5, reasoning: false },
    { token: '.', logprob: -0.6, reasoning: false },
    { token: ' trailing', logprob: -0.7, reasoning: false }
  ]);
  const swipe = generation.finalize({ swipeId: 'sw_tool_tokens' });
  const [reasoning, text] = swipe.rounds[0].segments;
  assert.deepEqual(reasoning.tokens.map(entry => entry.token), ['Think.']);
  assert.deepEqual(text.tokens.map(entry => entry.token), ['Hello', ' ']);
  assert.deepEqual(swipe.rounds[1].segments[0].tokens.map(entry => entry.token), ['World', '.']);
  const message = messageFixture({ swipes: [swipe] });
  assert.deepEqual(messageInvariantErrors(message), []);
});

test('preview finalize leaves generation rounds untouched and keeps base metadata', () => {
  const parent = swipeFixture({
    id: 'sw_parent',
    createdAt: '2026-01-01T00:00:00.000Z',
    extensions: { sample: { note: 'keep' } },
    images: [{ id: 'img_parent', path: '/images/img_parent.png', mime: 'image/png' }],
    rounds: [roundFixture({
      segments: [textSegment('Prefix ', { id: 'seg_p' })],
      inlineExecutions: [{
        id: 'ie_prefix',
        name: 'artifact',
        arguments: { content: 'part' },
        anchor: { start: { segmentId: 'seg_p', offset: 0 }, end: { segmentId: 'seg_p', offset: 6 } },
        stripFromDisplay: true,
        stripFromHistory: true
      }]
    })]
  });
  const materialized = materializeContinuationSwipe(parent, { round: 0, segment: 1 }, {
    swipeId: 'sw_child',
    createdAt: '2026-01-01T00:00:01.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendText('<artifact>Body</artifact>');
  const before = generation.rounds[0].segments.map(segment => segment.raw);
  const preview = generation.finalize({
    generation: false,
    swipeId: 'sw_preview',
    tools: [artifactTool()],
    extensions: { sample: { note: 'preview' }, added: { value: 1 } }
  });
  assert.deepEqual(preview.continueFrom, { round: 0, segment: 1 });
  assert.deepEqual(preview.parent, { swipeId: 'sw_parent', cut: { round: 0, segment: 1 } });
  assert.deepEqual(preview.rounds[0].segments.map(segment => segment.raw), [...before]);
  assert.equal(preview.rounds[0].inlineExecutions.length, 2);
  assert.equal(preview.extensions.sample.note, 'preview');
  assert.deepEqual(preview.images.map(image => image.id), ['img_parent']);
  assert.deepEqual(generation.rounds[0].segments.map(segment => segment.raw), before);
  assert.equal(generation.rounds[0].inlineExecutions.length, 1);
  preview.extensions.sample.note = 'changed';
  assert.equal(parent.extensions.sample.note, 'keep');
  assert.equal(materialized.extensions.sample.note, 'keep');
  const committed = generation.finalize({
    swipeId: 'sw_preview',
    tools: [artifactTool()],
    extensions: { sample: { note: 'final' } }
  });
  assert.equal(committed.extensions.sample.note, 'final');
  assert.equal(committed.rounds[0].inlineExecutions.length, 2);
  assert.equal(committed.generation, undefined);
});

test('hasOutput ignores a materialized continuation prefix until new output arrives', () => {
  const parent = swipeFixture({
    id: 'sw_parent',
    rounds: [roundFixture({ segments: [textSegment('Prefix.', { id: 'seg_p' })] })]
  });
  const materialized = materializeContinuationSwipe(parent, { round: 0, segment: 1 }, {
    swipeId: 'sw_child',
    createdAt: '2026-01-01T00:00:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  assert.equal(generation.hasOutput(), false);
  generation.appendText(' Added.');
  assert.equal(generation.hasOutput(), true);
});

test('omits tokens when logprobs cannot be aligned to a segment raw text', () => {
  const generation = createCanonicalGeneration();
  generation.appendText('Hello');
  generation.addLogprobTokens([{ token: 'Wrong', logprob: -0.1, reasoning: false }]);
  const swipe = generation.finalize({ swipeId: 'sw_bad_tokens' });
  assert.equal(swipe.rounds[0].segments[0].raw, 'Hello');
  assert.equal(swipe.rounds[0].segments[0].tokens, undefined);
});

test('records native tool rounds and attaches inline macro results across reasoning segments', () => {
  const generation = createCanonicalGeneration();
  generation.appendText('Look <artifact>Body ');
  generation.appendReasoning('Finish the card.');
  generation.appendText('more</artifact> after');
  generation.addTool({ callId: 'call_1', name: 'lookup', arguments: '{"q":"key"}', result: 'Found.' });
  generation.nextRound();
  generation.appendText('Final.');
  generation.addImage({ id: 'img_card', path: '/images/img_card.png', mime: 'image/png' });
  const swipe = generation.finalize({
    swipeId: 'sw_inline',
    tools: [artifactTool()],
    inlineResults: [{
      name: 'artifact',
      arguments: { content: 'Body more' },
      status: 'ok',
      display: 'A card',
      data: { title: 'Herald' },
      imageIds: ['img_card']
    }],
    stripPolicies: {
      artifact: { stripFromDisplay: true, stripFromHistory: false }
    }
  });
  assert.equal(swipe.rounds.length, 2);
  const first = swipe.rounds[0];
  assert.equal(first.segments.length, 3);
  assert.equal(first.segments[0].type, 'text');
  assert.equal(first.segments[1].type, 'reasoning');
  assert.equal(first.segments[2].type, 'text');
  assert.equal(first.tools[0].callId, 'call_1');
  assert.equal(first.tools[0].result, 'Found.');
  const artifact = first.inlineExecutions[0];
  assert.equal(artifact.name, 'artifact');
  assert.equal(artifact.arguments.content, 'Body more');
  assert.deepEqual(artifact.anchor, {
    start: { segmentId: first.segments[0].id, offset: 5 },
    end: { segmentId: first.segments[2].id, offset: 15 }
  });
  assert.equal(artifact.stripFromDisplay, true);
  assert.equal(artifact.stripFromHistory, false);
  assert.equal(artifact.status, 'ok');
  assert.equal(artifact.display, 'A card');
  assert.deepEqual(artifact.data, { title: 'Herald' });
  assert.deepEqual(artifact.imageIds, ['img_card']);
  assert.equal(swipe.rounds[1].segments[0].raw, 'Final.');
  assert.equal(swipe.images[0].id, 'img_card');
});

test('continuation generation seeds the inline runner after prefix executions and keeps continueFrom and parent', () => {
  const prefixRaw = 'Hi <emotion>calm</emotion> open <artifact>Part ';
  const parentRound = roundFixture({
    segments: [textSegment(prefixRaw, { id: 'seg_prefix' })],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      arguments: { emotion: 'calm' },
      anchor: { start: { segmentId: 'seg_prefix', offset: 3 }, end: { segmentId: 'seg_prefix', offset: 26 } },
      stripFromDisplay: true,
      stripFromHistory: true
    }]
  });
  const parent = swipeFixture({
    id: 'sw_parent',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [parentRound],
    generation: { model: 'parent-model', finishReason: 'stop' }
  });
  const materialized = materializeContinuationSwipe(parent, { round: 0, segment: 1 }, {
    swipeId: 'sw_cont',
    createdAt: '2026-01-01T00:01:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Continue the card.');
  generation.appendText('More</artifact> done');
  generation.setGeneration({ model: 'continue-model', finishReason: 'stop', usage: { completion_tokens: 3 } });
  const swipe = generation.finalize({
    swipeId: 'sw_cont',
    startedAt: '2026-01-01T00:01:00.000Z',
    finishedAt: '2026-01-01T00:01:05.000Z',
    tools: [artifactTool(), emotionTool()],
    inlineResults: [{
      name: 'artifact',
      arguments: { content: 'Part More' },
      status: 'ok',
      display: 'Card'
    }]
  });
  assert.equal(swipe.id, 'sw_cont');
  assert.deepEqual(swipe.continueFrom, { round: 0, segment: 1 });
  assert.deepEqual(swipe.parent, {
    swipeId: 'sw_parent',
    cut: { round: 0, segment: 1 }
  });
  assert.equal(swipe.generation.model, 'continue-model');
  assert.equal(swipe.generation.usage.completion_tokens, 3);
  assert.equal(swipe.rounds.length, 1);
  assert.deepEqual(swipe.rounds[0].segments.map(segment => segment.type), ['text', 'reasoning', 'text']);
  assert.equal(swipe.rounds[0].inlineExecutions.length, 2);
  assert.equal(swipe.rounds[0].inlineExecutions[0].id, 'ie_em');
  const artifact = swipe.rounds[0].inlineExecutions[1];
  assert.equal(artifact.name, 'artifact');
  assert.equal(artifact.arguments.content, 'Part More');
  assert.equal(artifact.anchor.start.offset, 32);
  assert.equal(artifact.anchor.end.segmentId, swipe.rounds[0].segments[2].id);
  assert.equal(artifact.anchor.end.offset, 15);
  assert.equal(artifact.display, 'Card');
  assert.equal(artifact.status, 'ok');
});

test('tool-first continuation records tools on the current round and redo drops them', () => {
  const parent = swipeFixture({
    id: 'sw_parent',
    rounds: [roundFixture({ segments: [textSegment('Prefix.', { id: 'seg_p' })] })],
    generation: { model: 'parent' }
  });
  const materialized = materializeContinuationSwipe(parent, { round: 0, segment: 1 }, {
    swipeId: 'sw_tool',
    createdAt: '2026-01-01T00:00:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.addTool({ callId: 'call_first', name: 'lookup', arguments: '{}', result: 'Found.' });
  generation.setGeneration({ model: 'tool-model', finishReason: 'tool_calls' });
  const swipe = generation.finalize({ swipeId: 'sw_tool' });
  assert.deepEqual(swipe.continueFrom, { round: 0, segment: 1 });
  assert.equal(swipe.rounds[0].segments.length, 1);
  assert.equal(swipe.rounds[0].tools[0].callId, 'call_first');
  assert.equal(swipe.generation.model, 'tool-model');
  const redone = materializeContinuationSwipe(swipe, swipe.continueFrom, {
    swipeId: 'sw_redo',
    createdAt: '2026-01-01T00:00:02.000Z',
    dropCutTools: true
  }).swipe;
  assert.deepEqual(redone.continueFrom, { round: 0, segment: 1 });
  assert.equal(redone.rounds[0].segments.length, 1);
  assert.equal(redone.rounds[0].tools, undefined);
  assert.equal(redone.generation, undefined);
});

test('inline macro broken by a native tool round stays literal', () => {
  const generation = createCanonicalGeneration();
  generation.appendText('Broken <artifact>body');
  generation.addTool({ callId: 'call_break', name: 'lookup', arguments: '{}', result: 'ok' });
  generation.nextRound();
  generation.appendText('closes</artifact> here');
  const swipe = generation.finalize({
    swipeId: 'sw_break',
    tools: [artifactTool()]
  });
  assert.equal(swipe.rounds.length, 2);
  assert.equal(swipe.rounds[0].inlineExecutions, undefined);
  assert.equal(swipe.rounds[1].inlineExecutions, undefined);
  assert.equal(swipe.rounds[0].segments[0].raw, 'Broken <artifact>body');
  assert.equal(swipe.rounds[1].segments[0].raw, 'closes</artifact> here');
});

