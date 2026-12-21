import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materializeContinuationSwipe } from '../public/message-operations.js';
import { createCanonicalGeneration } from '../public/canonical-generation.js';
import { projectMessageEditorBlocks, projectSwipeDisplay } from '../public/message-projections.js';
import { messageDisplayText } from '../public/message-view.js';
import {
  inlineExecutionFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment,
  tokenFixture
} from './support/message-fixtures.js';

const artifactTool = {
  name: 'artifact',
  inline: true,
  parameters: {
    type: 'object',
    properties: { content: { type: 'string' } }
  }
};

const stripPolicies = {
  artifact: { stripFromDisplay: true, stripFromHistory: false }
};

function artifactSourceSwipe() {
  const raw = 'Before the sign. <artifact>\n# SIGN\nOld body\n</artifact> after the sign.';
  const tokens = [
    tokenFixture('Before', -0.1),
    tokenFixture(' the', -0.2),
    tokenFixture(' sign.', -0.3),
    tokenFixture(' <artifact>\n', -0.4),
    tokenFixture('# SIGN\n', -0.5),
    tokenFixture('Old', -0.6),
    tokenFixture(' body\n', -0.7),
    tokenFixture('</artifact>', -0.8),
    tokenFixture(' after', -0.9),
    tokenFixture(' the', -1.0),
    tokenFixture(' sign.', -1.1)
  ];
  const macroStart = raw.indexOf('<artifact>');
  const macroEnd = raw.indexOf('</artifact>') + '</artifact>'.length;
  return swipeFixture({
    id: 'sw_artifact_source',
    speaker: { id: 'assistant', name: 'Assistant' },
    createdAt: '2026-12-21T18:29:49.815Z',
    rounds: [
      roundFixture({
        segments: [
          reasoningSegment('Plan sign.', { id: 'seg_artifact_plan' }),
          textSegment(raw, { id: 'seg_artifact_text', tokens })
        ],
        inlineExecutions: [inlineExecutionFixture({
          id: 'ie_source_artifact',
          name: 'artifact',
          arguments: { content: '# SIGN\nOld body\n' },
          anchor: {
            start: { segmentId: 'seg_artifact_text', offset: macroStart },
            end: { segmentId: 'seg_artifact_text', offset: macroEnd }
          },
          stripFromDisplay: true,
          stripFromHistory: false,
          status: 'ok',
          display: 'A card'
        })]
      })
    ]
  });
}

function continueArtifact(cut, replacementToken, writeResult, inlineResults) {
  const materialized = materializeContinuationSwipe(artifactSourceSwipe(), cut, {
    swipeId: 'sw_artifact_continuation',
    createdAt: '2026-12-21T18:32:00.000Z',
    replacementToken
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  writeResult(generation);
  const child = generation.finalize({
    swipeId: 'sw_artifact_continuation',
    tools: [artifactTool],
    inlineResults,
    stripPolicies
  });
  const message = messageFixture({
    id: 'msg_artifact_result',
    activeSwipeId: child.id,
    swipes: [child]
  });
  return { child, message };
}

const cases = [
  {
    name: 'before the artifact macro',
    cut: { round: 0, segment: 1, tokenIndex: 3 },
    replacementToken: ' ',
    writeResult(generation) {
      generation.appendReasoning('Draw a new sign.');
      generation.appendText('A <artifact>\n# SIGN\nNew body\n</artifact> appears.');
    },
    inlineResults: [{
      name: 'artifact',
      arguments: { content: '# SIGN\nNew body' },
      status: 'ok',
      display: 'A new card'
    }],
    expected: {
      continueFrom: { round: 0, segment: 2 },
      display: 'Before the sign. A  appears.',
      editorBlocks: ['Before the sign. A  appears.'],
      executions: [{
        id: 'ie_gen_1',
        name: 'artifact',
        content: '# SIGN\nNew body',
        stripFromDisplay: true,
        stripFromHistory: false,
        display: 'A new card'
      }]
    }
  },
  {
    name: 'inside the artifact macro',
    cut: { round: 0, segment: 1, tokenIndex: 6 },
    replacementToken: ' bo',
    writeResult(generation) {
      generation.appendReasoning('Finish the sign.');
      generation.appendText('dy\n</artifact> after the sign.');
    },
    inlineResults: [{
      name: 'artifact',
      arguments: { content: '# SIGN\nOld body' },
      status: 'ok',
      display: 'A card'
    }],
    expected: {
      continueFrom: { round: 0, segment: 2 },
      display: 'Before the sign.  after the sign.',
      editorBlocks: ['Before the sign.  after the sign.'],
      executions: [{
        id: 'ie_gen_1',
        name: 'artifact',
        content: '# SIGN\nOld body',
        stripFromDisplay: true,
        stripFromHistory: false,
        display: 'A card'
      }]
    }
  },
  {
    name: 'after the artifact macro',
    cut: { round: 0, segment: 1, tokenIndex: 8 },
    replacementToken: ' ',
    writeResult(generation) {
      generation.appendReasoning('Continue after the sign.');
      generation.appendText('The end.');
    },
    inlineResults: [],
    expected: {
      continueFrom: { round: 0, segment: 2 },
      display: 'Before the sign.  The end.',
      editorBlocks: ['Before the sign.  The end.'],
      executions: [{
        id: 'ie_source_artifact',
        name: 'artifact',
        content: '# SIGN\nOld body\n',
        stripFromDisplay: true,
        stripFromHistory: false,
        display: 'A card'
      }]
    }
  }
];

test('continuing before, inside, and after an artifact macro keeps text joined', () => {
  const actual = cases.map(entry => {
    const { child, message } = continueArtifact(
      entry.cut,
      entry.replacementToken,
      entry.writeResult,
      entry.inlineResults
    );
    return {
      name: entry.name,
      continueFrom: child.continueFrom,
      display: projectSwipeDisplay(child).text,
      displayText: messageDisplayText(message),
      editorBlocks: projectMessageEditorBlocks(message).map(block => block.text),
      executions: child.rounds.flatMap(round => (round.inlineExecutions || []).map(execution => ({
        id: execution.id,
        name: execution.name,
        content: execution.arguments?.content,
        stripFromDisplay: execution.stripFromDisplay,
        stripFromHistory: execution.stripFromHistory,
        display: execution.display
      })))
    };
  });
  assert.deepEqual(actual.map(item => item.continueFrom), cases.map(item => item.expected.continueFrom));
  assert.deepEqual(actual.map(item => item.display), cases.map(item => item.expected.display));
  assert.deepEqual(actual.map(item => item.displayText), cases.map(item => item.expected.display));
  assert.deepEqual(actual.map(item => item.executions), cases.map(item => item.expected.executions));
  assert.deepEqual(actual.map(item => item.editorBlocks), cases.map(item => item.expected.editorBlocks));
});
