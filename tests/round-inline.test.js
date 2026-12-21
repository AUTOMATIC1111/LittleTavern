import { test } from 'node:test';
import assert from 'node:assert/strict';
import { messageInvariantErrors } from '../public/message-schema.js';
import {
  parseRoundInline,
  seedRoundInline
} from '../public/round-inline.js';
import { roundStreamOffset } from '../public/round-text.js';
import {
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment
} from './support/message-fixtures.js';

function roundErrors(round) {
  return messageInvariantErrors(messageFixture({ swipes: [swipeFixture({ rounds: [round] })] }));
}

function emotionTool(extra = {}) {
  return {
    name: 'emotion',
    inline: true,
    parameters: {
      type: 'object',
      properties: {
        emotion: { type: 'string' }
      }
    },
    ...extra
  };
}

function artifactTool(extra = {}) {
  return {
    name: 'artifact',
    inline: true,
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string' }
      }
    },
    ...extra
  };
}

test('parses inline macros across text segments while skipping reasoning segments', () => {
  const round = roundFixture({
    segments: [
      textSegment('She handed him the paper.\n<artifact>Herald body', { id: 'seg_a' }),
      reasoningSegment('Finish the article.', { id: 'seg_r' }),
      textSegment('The mayor vanished.</artifact>\nHe folded it.', { id: 'seg_b' })
    ]
  });
  const tools = new Map([['artifact', artifactTool({ stripFromDisplay: true, stripFromHistory: false })]]);
  let count = 0;
  const parsed = parseRoundInline(round, tools, { idFactory: () => `ie_${++count}` });
  assert.equal(parsed.executions.length, 1);
  const execution = parsed.executions[0];
  assert.equal(execution.id, 'ie_1');
  assert.equal(execution.name, 'artifact');
  assert.deepEqual(execution.arguments, { content: 'Herald bodyThe mayor vanished.' });
  assert.deepEqual(execution.anchor, {
    start: { segmentId: 'seg_a', offset: 26 },
    end: { segmentId: 'seg_b', offset: 30 }
  });
  assert.equal(execution.stripFromDisplay, true);
  assert.equal(execution.stripFromHistory, false);
  assert.deepEqual(roundErrors({ ...round, inlineExecutions: parsed.executions }), []);
});

test('normalizes an anchor ending at a text segment boundary to the previous segment', () => {
  const round = roundFixture({
    segments: [
      textSegment('Before <artifact>x</artifact>', { id: 'seg_a' }),
      reasoningSegment('Think.', { id: 'seg_r' }),
      textSegment('After.', { id: 'seg_b' })
    ]
  });
  const parsed = parseRoundInline(round, [artifactTool()]);
  assert.equal(parsed.executions.length, 1);
  assert.deepEqual(parsed.executions[0].anchor, {
    start: { segmentId: 'seg_a', offset: 7 },
    end: { segmentId: 'seg_a', offset: 29 }
  });
  assert.ok(parsed.executions[0].anchor.end.offset > 0);
  assert.deepEqual(roundErrors({ ...round, inlineExecutions: parsed.executions }), []);
});

test('keeps duplicate opening tags literal by default', () => {
  const raw = '<artifact>First <artifact>Second</artifact> tail';
  const round = roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] });
  const parsed = parseRoundInline(round, [artifactTool()]);
  assert.equal(parsed.executions.length, 1);
  assert.equal(parsed.executions[0].anchor.start.offset, 0);
  assert.equal(parsed.executions[0].anchor.end.offset, raw.indexOf('</artifact>') + '</artifact>'.length);
  assert.equal(parsed.executions[0].supersededSpan, undefined);
});

test('restarts duplicate opening tags and records supersededSpan without altering raw text', () => {
  const raw = 'Lead <artifact>old draft <artifact>new final</artifact> tail';
  const round = roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] });
  const firstOpen = raw.indexOf('<artifact');
  const finalOpen = raw.lastIndexOf('<artifact');
  const closeEnd = raw.indexOf('</artifact>') + '</artifact>'.length;
  const tool = artifactTool({ duplicateOpenPolicy: 'restart' });
  const parsed = parseRoundInline(round, [tool]);
  assert.equal(parsed.executions.length, 1);
  const execution = parsed.executions[0];
  assert.deepEqual(execution.arguments, { content: 'new final' });
  assert.deepEqual(execution.anchor, {
    start: { segmentId: 'seg_t', offset: finalOpen },
    end: { segmentId: 'seg_t', offset: closeEnd }
  });
  assert.deepEqual(execution.supersededSpan, {
    start: { segmentId: 'seg_t', offset: firstOpen },
    end: { segmentId: 'seg_t', offset: finalOpen }
  });
  assert.equal(round.segments[0].raw, raw);
  assert.deepEqual(roundErrors({ ...round, inlineExecutions: parsed.executions }), []);
});

test('restarted duplicate tags write no execution when the restarted tag never closes', () => {
  const raw = '<artifact>old <artifact>new without close';
  const round = roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] });
  const parsed = parseRoundInline(round, [artifactTool({ duplicateOpenPolicy: 'restart' })]);
  assert.deepEqual(parsed.executions, []);
  assert.equal(parsed.pendingStart, 0);
});

test('leaves unclosed tags raw and does not execute them', () => {
  const raw = 'Narrative <artifact>unfinished body';
  const round = roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] });
  const parsed = parseRoundInline(round, [artifactTool()]);
  assert.deepEqual(parsed.executions, []);
  assert.equal(parsed.pendingStart, raw.indexOf('<artifact>'));
  assert.equal(round.segments[0].raw, raw);
});

test('ignores tags inside fenced code blocks and excludes speaker syntax', () => {
  const raw = '```\n<artifact>code</artifact>\n```\n<speaker>Mira</speaker><artifact>real</artifact>';
  const round = roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] });
  const tools = [
    artifactTool(),
    { name: 'speaker', inline: true }
  ];
  const parsed = parseRoundInline(round, tools);
  assert.equal(parsed.executions.length, 1);
  assert.equal(parsed.executions[0].name, 'artifact');
  assert.equal(parsed.executions[0].anchor.start.offset, raw.lastIndexOf('<artifact>'));
});

test('seeds continuation parsing after the last surviving execution without re-executing completed macros', () => {
  const first = parseRoundInline(roundFixture({
    segments: [textSegment('Start <emotion>calm</emotion> and <artifact>partial ', { id: 'seg_a' })]
  }), [artifactTool(), emotionTool()], {
    idFactory: () => 'ie_done',
    stripPolicies: { emotion: { stripFromDisplay: true, stripFromHistory: true } }
  });
  assert.equal(first.executions.length, 1);
  const round = roundFixture({
    segments: [
      textSegment('Start <emotion>calm</emotion> and <artifact>partial ', { id: 'seg_a' }),
      reasoningSegment('Continue the artifact.', { id: 'seg_r' }),
      textSegment('body</artifact> done', { id: 'seg_b' })
    ],
    inlineExecutions: first.executions
  });
  let count = 0;
  const seeded = seedRoundInline(round, [artifactTool(), emotionTool()], {
    idFactory: () => `ie_${++count}`
  });
  assert.equal(seeded.fromOffset, roundStreamOffset(round, first.executions[0].anchor.end));
  assert.equal(seeded.added.length, 1);
  assert.equal(seeded.added[0].name, 'artifact');
  assert.deepEqual(seeded.added[0].anchor, {
    start: { segmentId: 'seg_a', offset: 34 },
    end: { segmentId: 'seg_b', offset: 15 }
  });
  assert.equal(seeded.executions.length, 2);
  assert.equal(seeded.executions[0].id, 'ie_done');
  assert.deepEqual(roundErrors({ ...round, inlineExecutions: seeded.executions }), []);
});

test('does not execute an inline macro split across a native tool boundary or round boundary', () => {
  const round = roundFixture({
    segments: [textSegment('<artifact>broken ', { id: 'seg_a' })],
    tools: [{ name: 'lookup', arguments: '{}', result: 'ok' }]
  });
  const parsed = parseRoundInline(round, [artifactTool()]);
  assert.deepEqual(parsed.executions, []);
  const next = roundFixture({ segments: [textSegment('still broken</artifact>', { id: 'seg_b' })] });
  assert.deepEqual(parseRoundInline(next, [artifactTool()]).executions, []);
});
