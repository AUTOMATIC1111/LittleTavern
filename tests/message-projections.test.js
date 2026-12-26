import { test } from 'node:test';
import assert from 'node:assert/strict';
import { messageInvariantErrors, segmentTokenRerollable } from '../public/message-schema.js';
import {
  projectMessageEditorBlocks,
  projectRoundDisplay,
  projectSwipeDisplay
} from '../public/message-projections.js';
import { applyMessageBlockEdit } from '../public/message-edit.js';
import { registerExtensionState } from '../public/message-state-keys.js';
import {
  imageFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment,
  tokensFor,
  toolFixture
} from './support/message-fixtures.js';

function crossReasoningRound() {
  const segA = 'She held it.\n<artifact>Body ';
  const segB = 'more</artifact> after';
  const round = roundFixture({
    segments: [
      textSegment(segA, { id: 'seg_a', tokens: tokensFor(segA) }),
      reasoningSegment('Think.', { id: 'seg_r' }),
      textSegment(segB, { id: 'seg_b', tokens: tokensFor(segB) })
    ],
    inlineExecutions: [{
      id: 'ie_art',
      name: 'artifact',
      arguments: { content: 'Body more' },
      anchor: {
        start: { segmentId: 'seg_a', offset: segA.indexOf('<artifact>') },
        end: { segmentId: 'seg_b', offset: segB.indexOf(' after') }
      },
      stripFromDisplay: true,
      stripFromHistory: false,
      status: 'ok',
      display: 'A card',
      imageIds: ['img_art']
    }]
  });
  return { round, segA, segB };
}

test('projects display text across reasoning segments and renders a completed widget once at its start anchor', () => {
  const { round } = crossReasoningRound();
  const display = projectRoundDisplay(round);
  assert.equal(display.text, 'She held it.\n after');
  assert.deepEqual(display.segments.map(segment => segment.id), ['seg_a', 'seg_b']);
  assert.equal(display.placements.length, 1);
  const placement = display.placements[0];
  assert.equal(placement.executionId, 'ie_art');
  assert.equal(placement.display, 'A card');
  assert.deepEqual(placement.imageIds, ['img_art']);
  assert.deepEqual(placement.position, { segmentId: 'seg_a', offset: 13 });
  assert.equal(round.segments[2].raw, 'more</artifact> after');
});

test('display projection strips superseded spans from restart policies', () => {
  const raw = 'Lead <artifact>old draft <artifact>new</artifact> tail';
  const firstOpen = raw.indexOf('<artifact>');
  const finalOpen = raw.lastIndexOf('<artifact>');
  const closeEnd = raw.indexOf('</artifact>') + '</artifact>'.length;
  const round = roundFixture({
    segments: [textSegment(raw, { id: 'seg_t' })],
    inlineExecutions: [{
      id: 'ie_restart',
      name: 'artifact',
      arguments: { content: 'new' },
      anchor: { start: { segmentId: 'seg_t', offset: finalOpen }, end: { segmentId: 'seg_t', offset: closeEnd } },
      supersededSpan: { start: { segmentId: 'seg_t', offset: firstOpen }, end: { segmentId: 'seg_t', offset: finalOpen } },
      stripFromDisplay: true,
      stripFromHistory: true
    }]
  });
  const display = projectRoundDisplay(round);
  assert.equal(display.text, 'Lead  tail');
  assert.equal(display.placements.length, 1);
});

test('always strips superseded spans regardless of stored strip flags', () => {
  const raw = 'Lead <artifact>old <artifact>new</artifact> tail';
  const firstOpen = raw.indexOf('<artifact>');
  const secondOpen = raw.indexOf('<artifact>', firstOpen + 1);
  const closeEnd = raw.indexOf('</artifact>', secondOpen) + '</artifact>'.length;
  const round = roundFixture({
    segments: [textSegment(raw, { id: 'seg_t' })],
    inlineExecutions: [{
      id: 'ie_restart',
      name: 'artifact',
      arguments: { content: 'new' },
      anchor: { start: { segmentId: 'seg_t', offset: secondOpen }, end: { segmentId: 'seg_t', offset: closeEnd } },
      supersededSpan: { start: { segmentId: 'seg_t', offset: firstOpen }, end: { segmentId: 'seg_t', offset: secondOpen } },
      stripFromDisplay: false,
      stripFromHistory: false
    }]
  });
  assert.equal(projectRoundDisplay(round).text, 'Lead <artifact>new</artifact> tail');
  assert.equal(projectRoundDisplay(round).placements.length, 1);
  const blocks = projectMessageEditorBlocks(messageFixture({ swipes: [{ rounds: [round] }] }));
  assert.equal(blocks[0].text, 'Lead <artifact>new</artifact> tail');
});

test('unclosed inline tags stay verbatim in display projection', () => {
  const raw = 'Before <artifact>still open';
  const round = roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] });
  assert.equal(projectRoundDisplay(round).text, raw);
  assert.deepEqual(projectRoundDisplay(round).placements, []);
});

test('combines swipe rounds for display projection while keeping placements ordered by round', () => {
  const first = roundFixture({
    segments: [textSegment('A <emotion>joy</emotion>', { id: 'seg_a' })],
    inlineExecutions: [{
      id: 'ie_e',
      name: 'emotion',
      anchor: { start: { segmentId: 'seg_a', offset: 2 }, end: { segmentId: 'seg_a', offset: 24 } },
      stripFromDisplay: true
    }]
  });
  const second = roundFixture({ segments: [textSegment(' B', { id: 'seg_b' })] });
  const message = messageFixture({ swipes: [{ rounds: [first, second] }] });
  const display = projectSwipeDisplay(message.swipes[0]);
  assert.equal(display.text, 'A  B');
  assert.equal(display.placements.length, 1);
  assert.equal(display.placements[0].roundIndex, 0);
  assert.equal(projectSwipeDisplay(message.swipes[0]).text, 'A  B');
});

test('editor blocks merge text across reasoning segments and hide purged tags', () => {
  const round = roundFixture({
    segments: [
      textSegment('One <emotion>joy</emotion>', { id: 'seg_a', tokens: tokensFor('One <emotion>joy</emotion>') }),
      reasoningSegment('Think.', { id: 'seg_r' }),
      textSegment('Two', { id: 'seg_b' }),
      textSegment('Three', { id: 'seg_c' })
    ],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      anchor: { start: { segmentId: 'seg_a', offset: 4 }, end: { segmentId: 'seg_a', offset: 26 } },
      stripFromDisplay: true
    }]
  });
  const message = messageFixture({ swipes: [{ rounds: [round, roundFixture({ segments: [textSegment('Next round', { id: 'seg_d' })] })] }] });
  const blocks = projectMessageEditorBlocks(message);
  assert.deepEqual(blocks.map(block => ({ round: block.roundIndex, text: block.text })), [
    { round: 0, text: 'One TwoThree' },
    { round: 1, text: 'Next round' }
  ]);
  assert.equal(blocks[0].segmentIds.length, 3);
  assert.equal(blocks[1].segmentIds.length, 1);
});

function editFixture() {
  const raw = 'Hello <emotion>joy</emotion>world';
  const round = roundFixture({
    segments: [
      textSegment(raw, { id: 'seg_t', tokens: tokensFor(raw) }),
      reasoningSegment('Think.', { id: 'seg_r', tokens: tokensFor('Think.') })
    ],
    tools: [toolFixture({ callId: 'call_1', name: 'lookup', arguments: '{}', result: 'ok', imageIds: ['img_tool'] })],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      arguments: { emotion: 'joy' },
      anchor: { start: { segmentId: 'seg_t', offset: 6 }, end: { segmentId: 'seg_t', offset: 28 } },
      stripFromDisplay: true,
      stripFromHistory: true,
      imageIds: ['img_emotion']
    }]
  });
  return messageFixture({
    swipes: [{
      rounds: [round, roundFixture({ segments: [textSegment('Second', { id: 'seg_second' })] })],
      images: [
        imageFixture({ id: 'img_emotion' }),
        imageFixture({ id: 'img_tool' }),
        imageFixture({ id: 'img_other' })
      ]
    }]
  });
}

test('editing a block preserves hidden tags and moves them with surrounding visible edits', () => {
  const message = editFixture();
  const original = structuredClone(message);
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Hello big world',
    newSegmentId: 'seg_edit'
  });
  const round = result.message.swipes[0].rounds[0];
  assert.equal(round.segments[0].id, 'seg_edit');
  assert.equal(round.segments[0].raw, 'Hello <emotion>joy</emotion>big world');
  assert.equal(round.segments[0].edited, true);
  assert.equal(round.segments[0].tokens, undefined);
  assert.deepEqual(round.inlineExecutions[0].anchor, {
    start: { segmentId: 'seg_edit', offset: 6 },
    end: { segmentId: 'seg_edit', offset: 28 }
  });
  assert.equal(round.inlineExecutions[0].arguments.emotion, 'joy');
  assert.equal(round.segments[1].id, 'seg_r');
  assert.deepEqual(round.segments[1].tokens, original.swipes[0].rounds[0].segments[1].tokens);
  assert.equal(round.tools[0].result, 'ok');
  assert.equal(result.message.swipes[0].rounds[1].segments[0].raw, 'Second');
  assert.deepEqual(message, original);

  const prepend = applyMessageBlockEdit(message, { roundIndex: 0, text: 'Say: Hello world', newSegmentId: 'seg_p' });
  const prependRound = prepend.message.swipes[0].rounds[0];
  assert.equal(prependRound.segments[0].raw, 'Say: Hello <emotion>joy</emotion>world');
  assert.equal(prepend.droppedExecutionIds.length, 0);
  assert.equal(segmentTokenRerollable(prependRound.segments[0]), false);
});

test('deleting text before a hidden tag moves the tag to the start', () => {
  const message = editFixture();
  const result = applyMessageBlockEdit(message, { roundIndex: 0, text: 'world', newSegmentId: 'seg_d' });
  const round = result.message.swipes[0].rounds[0];
  assert.equal(round.segments[0].raw, '<emotion>joy</emotion>world');
  assert.deepEqual(round.inlineExecutions[0].anchor, {
    start: { segmentId: 'seg_d', offset: 0 },
    end: { segmentId: 'seg_d', offset: 22 }
  });
});

registerExtensionState('emotions', { dropOnTruncate: true, executionNames: ['emotion'] });
registerExtensionState('autosuggest', { dropOnTruncate: true, resetOnContinue: true, executionNames: ['suggestions'] });
registerExtensionState('stats', { dropOnTruncate: true });

test('replacing a block removes ambiguous tags, orphaned executions, and their exclusive images', () => {
  const message = editFixture();
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Completely different',
    newSegmentId: 'seg_new'
  });
  const swipe = result.message.swipes[0];
  const round = swipe.rounds[0];
  assert.equal(round.segments[0].raw, 'Completely different');
  assert.equal(round.inlineExecutions, undefined);
  assert.deepEqual(result.droppedExecutionIds, ['ie_em']);
  assert.deepEqual(result.removedImageIds, ['img_emotion']);
  assert.deepEqual(swipe.images.map(image => image.id), ['img_tool', 'img_other']);
  assert.equal(round.segments[1].raw, 'Think.');
  assert.equal(round.tools[0].imageIds[0], 'img_tool');
});

test('replacing a block clears derived extension state for dropped executions', () => {
  const message = editFixture();
  message.swipes[0].extensions = {
    emotions: [{ id: 'iris', label: 'joy' }],
    autosuggest: ['Ask'],
    notes: { custom: true }
  };
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Completely different',
    newSegmentId: 'seg_new'
  });
  assert.deepEqual(result.droppedExecutionIds, ['ie_em']);
  assert.equal(result.message.swipes[0].extensions.emotions, undefined);
  assert.deepEqual(result.message.swipes[0].extensions.autosuggest, ['Ask']);
  assert.deepEqual(result.message.swipes[0].extensions.notes, { custom: true });
});

test('keeps an image when another tool or execution still references it after the edit', () => {
  const message = editFixture();
  message.swipes[0].rounds[0].tools[0].imageIds.push('img_emotion');
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Changed entirely',
    newSegmentId: 'seg_new'
  });
  assert.deepEqual(result.removedImageIds, []);
  assert.ok(result.message.swipes[0].images.some(image => image.id === 'img_emotion'));
});

test('editing a cross-reasoning execution block remaps its anchor and preserves reasoning', () => {
  const { round } = crossReasoningRound();
  const swipe = swipeFixture({
    rounds: [round],
    images: [imageFixture({ id: 'img_art' })]
  });
  const blocks = projectMessageEditorBlocks(messageFixture({ swipes: [swipe] }));
  assert.deepEqual(blocks.map(block => block.text), ['She held it.\n after']);
  const result = applyMessageBlockEdit(messageFixture({ swipes: [swipe] }), {
    roundIndex: 0,
    text: 'She held it.\n after edited',
    newSegmentId: 'seg_edit'
  });
  const edited = result.message.swipes[0].rounds[0];
  assert.equal(edited.segments[0].id, 'seg_a');
  assert.equal(edited.segments[1].id, 'seg_r');
  assert.equal(edited.segments[1].raw, 'Think.');
  assert.equal(edited.segments[2].id, 'seg_edit');
  assert.equal(edited.segments[2].raw, 'more</artifact> after edited');
  assert.equal(edited.segments[2].edited, true);
  assert.equal(edited.segments[2].tokens, undefined);
  assert.equal(edited.inlineExecutions.length, 1);
  assert.deepEqual(edited.inlineExecutions[0].anchor, {
    start: { segmentId: 'seg_a', offset: 13 },
    end: { segmentId: 'seg_edit', offset: 15 }
  });
  assert.equal(result.removedImageIds.length, 0);
});

test('replacing a cross-reasoning execution block removes the ambiguous execution and image', () => {
  const { round } = crossReasoningRound();
  const swipe = swipeFixture({ rounds: [round], images: [imageFixture({ id: 'img_art' })] });
  const result = applyMessageBlockEdit(messageFixture({ swipes: [swipe] }), {
    roundIndex: 0,
    text: 'Changed',
    newSegmentId: 'seg_end'
  });
  const edited = result.message.swipes[0].rounds[0];
  assert.equal(edited.inlineExecutions, undefined);
  assert.deepEqual(result.droppedExecutionIds, ['ie_art']);
  assert.deepEqual(result.removedImageIds, ['img_art']);
  assert.equal(edited.segments.length, 2);
  assert.equal(edited.segments[0].id, 'seg_end');
  assert.equal(edited.segments[0].raw, 'Changed');
  assert.equal(edited.segments[0].edited, true);
  assert.equal(edited.segments[0].tokens, undefined);
  assert.equal(edited.segments[1].id, 'seg_r');
  assert.equal(edited.segments[1].raw, 'Think.');
});

test('reanchors continueFrom when an earlier text block collapses and clears it when the cut is crossed', () => {
  const message = messageFixture({
    swipes: [{
      continueFrom: { round: 0, segment: 2 },
      rounds: [
        roundFixture({
          segments: [
            textSegment('First', { id: 'seg_a' }),
            textSegment('Second', { id: 'seg_b' }),
            reasoningSegment('Think.', { id: 'seg_r' })
          ]
        }),
        roundFixture({ segments: [textSegment('Later', { id: 'seg_d' })] })
      ]
    }]
  });
  const before = applyMessageBlockEdit(message, { roundIndex: 0, text: 'First Second edited', newSegmentId: 'seg_1' });
  assert.deepEqual(before.message.swipes[0].continueFrom, { round: 0, segment: 1 });
  assert.equal(before.message.swipes[0].rounds[0].segments.length, 2);
  assert.equal(before.message.swipes[0].rounds[0].segments[0].raw, 'First Second edited');
  assert.equal(before.message.swipes[0].rounds[0].segments[1].raw, 'Think.');

  const spanning = messageFixture({
    swipes: [{
      continueFrom: { round: 0, segment: 1 },
      rounds: [roundFixture({
        segments: [
          textSegment('First', { id: 'seg_a' }),
          textSegment('Second', { id: 'seg_b' }),
          textSegment('Third', { id: 'seg_c' })
        ]
      })]
    }]
  });
  const crossed = applyMessageBlockEdit(spanning, { roundIndex: 0, text: 'First Second Third', newSegmentId: 'seg_all' });
  assert.equal(crossed.message.swipes[0].continueFrom, undefined);
});

test('editing blocks in multiple rounds allocates unique segment ids across the swipe', () => {
  const message = messageFixture({
    swipes: [swipeFixture({
      id: 'sw_rounds',
      rounds: [
        roundFixture({ segments: [textSegment('One.', { id: 'seg_one' })] }),
        roundFixture({ segments: [textSegment('Two.', { id: 'seg_two' })] })
      ]
    })]
  });
  const first = applyMessageBlockEdit(message, { roundIndex: 0, text: 'One edited.' });
  const second = applyMessageBlockEdit(first.message, { roundIndex: 1, text: 'Two edited.' });
  const ids = second.message.swipes[0].rounds.map(round => round.segments[0].id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(messageInvariantErrors(second.message), []);
});

test('token reroll is rejected on edited segments and partial token coverage', () => {
  const segment = textSegment('Hello world', { id: 'seg_t', tokens: tokensFor('Hello world') });
  assert.equal(segmentTokenRerollable(segment), true);
  assert.equal(segmentTokenRerollable({ ...segment, edited: true }), false);
  assert.equal(segmentTokenRerollable({ ...segment, tokens: segment.tokens.slice(0, 1) }), false);
});

test('block edits materialize new inline macros through their preview without executing', () => {
  let executed = 0;
  const previews = [];
  const tool = {
    name: 'stamp',
    inline: true,
    stripFromDisplay: true,
    parameters: {
      type: 'object',
      properties: { label: { type: 'string' } },
      required: ['label'],
      additionalProperties: false
    },
    preview(args, part) {
      previews.push({ args, callId: part.callId });
      return { display: `Shown ${args.label}`, data: { label: args.label } };
    },
    execute() {
      executed += 1;
      return '';
    }
  };
  const message = messageFixture({
    swipes: [{ rounds: [roundFixture({ segments: [textSegment('Hello world.', { id: 'seg_t' })] })] }]
  });
  const raw = 'Hello <stamp>{"label":"x"}</stamp> world.';
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: raw,
    tools: [tool]
  });
  assert.equal(executed, 0);
  const round = result.message.swipes[0].rounds[0];
  assert.equal(round.segments[0].raw, raw);
  assert.equal(round.inlineExecutions.length, 1);
  const execution = round.inlineExecutions[0];
  assert.equal(execution.name, 'stamp');
  assert.deepEqual(execution.arguments, { label: 'x' });
  assert.equal(execution.status, 'ok');
  assert.equal(execution.display, 'Shown x');
  assert.deepEqual(execution.data, { label: 'x' });
  assert.deepEqual(previews, [{ args: { label: 'x' }, callId: execution.id }]);
  assert.deepEqual(result.materializedExecutionIds, [execution.id]);
  assert.equal(round.segments[0].edited, true);
  assert.deepEqual(round.inlineExecutions[0].anchor, {
    start: { segmentId: round.segments[0].id, offset: 6 },
    end: { segmentId: round.segments[0].id, offset: raw.indexOf('</stamp>') + '</stamp>'.length }
  });
  assert.deepEqual(messageInvariantErrors(result.message), []);
});

test('block edits keep existing inline executions and add new macros in anchor order', () => {
  let previewCalls = 0;
  const tool = {
    name: 'artifact',
    inline: true,
    stripFromDisplay: true,
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview() {
      previewCalls += 1;
      return { content: '', display: '' };
    },
    execute() {
      return '';
    }
  };
  const oldRaw = '<artifact>old</artifact> tail';
  const oldEnd = oldRaw.indexOf('</artifact>') + '</artifact>'.length;
  const message = messageFixture({
    swipes: [{
      rounds: [roundFixture({
        segments: [textSegment(oldRaw, { id: 'seg_t' })],
        inlineExecutions: [{
          id: 'ie_old',
          name: 'artifact',
          arguments: { content: 'old' },
          anchor: {
            start: { segmentId: 'seg_t', offset: 0 },
            end: { segmentId: 'seg_t', offset: oldEnd }
          },
          stripFromDisplay: true,
          status: 'ok',
          data: { artifactSkin: 'note-plain' }
        }]
      })]
    }]
  });
  const editedText = '<artifact>old</artifact> tail and <artifact>new</artifact> done';
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: editedText,
    tools: [tool]
  });
  const round = result.message.swipes[0].rounds[0];
  assert.equal(previewCalls, 1);
  assert.deepEqual(round.inlineExecutions.map(execution => execution.arguments.content), ['old', 'new']);
  assert.equal(round.inlineExecutions[0].id, 'ie_old');
  assert.deepEqual(round.inlineExecutions[0].data, { artifactSkin: 'note-plain' });
  assert.equal(result.materializedExecutionIds.length, 1);
  assert.equal(round.inlineExecutions[1].id, result.materializedExecutionIds[0]);
  assert.equal(round.segments[0].raw, editedText);
  assert.deepEqual(messageInvariantErrors(result.message), []);
});

test('saving unchanged edited text materializes previously unparsed inline macros', () => {
  const previews = [];
  const tool = {
    name: 'artifact',
    inline: true,
    stripFromDisplay: true,
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview(args) {
      previews.push(args.content);
      return { content: '', display: '' };
    },
    execute() {
      return '';
    }
  };
  const raw = '<artifact>receipt: thermal\nBody</artifact>';
  const message = messageFixture({
    swipes: [{ rounds: [roundFixture({ segments: [textSegment(raw, { id: 'seg_t' })] })] }]
  });
  assert.equal(projectMessageEditorBlocks(message)[0].text, raw);
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: raw,
    tools: [tool]
  });
  const round = result.message.swipes[0].rounds[0];
  assert.equal(round.segments[0].raw, raw);
  assert.equal(round.inlineExecutions.length, 1);
  assert.equal(round.inlineExecutions[0].name, 'artifact');
  assert.deepEqual(round.inlineExecutions[0].arguments, { content: 'receipt: thermal\nBody' });
  assert.equal(result.materializedExecutionIds.length, 1);
  assert.deepEqual(previews, ['receipt: thermal\nBody']);
  assert.deepEqual(messageInvariantErrors(result.message), []);
});

test('editor projections expose visible inline macros and keep hidden tools out', () => {
  const artifactTool = {
    name: 'artifact',
    inline: true,
    parameters: { type: 'object', properties: { content: { type: 'string' } } }
  };
  const emotionTool = {
    name: 'emotion',
    inline: true,
    hidden: true,
    parameters: { type: 'object', properties: { emotion: { type: 'string' } } }
  };
  const raw = 'Before <artifact>receipt</artifact> middle <emotion>joy</emotion> after';
  const artifactStart = raw.indexOf('<artifact>');
  const artifactEnd = raw.indexOf('</artifact>') + '</artifact>'.length;
  const emotionStart = raw.indexOf('<emotion>');
  const emotionEnd = raw.indexOf('</emotion>') + '</emotion>'.length;
  const message = messageFixture({
    swipes: [{
      rounds: [roundFixture({
        segments: [textSegment(raw, { id: 'seg_t' })],
        inlineExecutions: [
          {
            id: 'ie_artifact',
            name: 'artifact',
            arguments: { content: 'receipt' },
            anchor: {
              start: { segmentId: 'seg_t', offset: artifactStart },
              end: { segmentId: 'seg_t', offset: artifactEnd }
            },
            stripFromDisplay: true
          },
          {
            id: 'ie_emotion',
            name: 'emotion',
            arguments: { emotion: 'joy' },
            anchor: {
              start: { segmentId: 'seg_t', offset: emotionStart },
              end: { segmentId: 'seg_t', offset: emotionEnd }
            },
            stripFromDisplay: true
          }
        ]
      })]
    }]
  });
  assert.equal(projectMessageEditorBlocks(message)[0].text, 'Before  middle  after');
  assert.equal(
    projectMessageEditorBlocks(message, { inlineTools: [artifactTool, emotionTool] })[0].text,
    'Before <artifact>receipt</artifact> middle  after'
  );
});

test('editing visible macro source rebuilds its execution and drops the old one', () => {
  const previews = [];
  const tool = {
    name: 'artifact',
    inline: true,
    stripFromDisplay: true,
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview(args) {
      previews.push(args.content);
      return { content: '', display: '', data: { content: args.content } };
    },
    execute() {
      return '';
    }
  };
  const raw = 'Top <artifact>old</artifact> bottom';
  const start = raw.indexOf('<artifact>');
  const end = raw.indexOf('</artifact>') + '</artifact>'.length;
  const message = messageFixture({
    swipes: [{
      rounds: [roundFixture({
        segments: [textSegment(raw, { id: 'seg_t' })],
        inlineExecutions: [{
          id: 'ie_old',
          name: 'artifact',
          arguments: { content: 'old' },
          anchor: {
            start: { segmentId: 'seg_t', offset: start },
            end: { segmentId: 'seg_t', offset: end }
          },
          stripFromDisplay: true,
          status: 'ok',
          data: { artifactSkin: 'note-plain' }
        }]
      })]
    }]
  });
  const editedText = 'Top <artifact>new</artifact> bottom';
  assert.equal(projectMessageEditorBlocks(message, { inlineTools: [tool] })[0].text, raw);
  const result = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: editedText,
    tools: [tool]
  });
  const round = result.message.swipes[0].rounds[0];
  assert.equal(round.segments[0].raw, editedText);
  assert.equal(round.inlineExecutions.length, 1);
  assert.equal(round.inlineExecutions[0].name, 'artifact');
  assert.deepEqual(round.inlineExecutions[0].arguments, { content: 'new' });
  assert.deepEqual(round.inlineExecutions[0].data, { content: 'new' });
  assert.notEqual(round.inlineExecutions[0].id, 'ie_old');
  assert.deepEqual(result.droppedExecutionIds, ['ie_old']);
  assert.deepEqual(result.materializedExecutionIds, [round.inlineExecutions[0].id]);
  assert.deepEqual(previews, ['new']);
  assert.deepEqual(messageInvariantErrors(result.message), []);
});
