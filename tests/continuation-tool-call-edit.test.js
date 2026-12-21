import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materializeContinuationSwipe } from '../public/message-operations.js';
import { createCanonicalGeneration } from '../public/canonical-generation.js';
import { projectMessageEditorBlocks, projectSwipeDisplay } from '../public/message-projections.js';
import { messageDisplayText } from '../public/message-view.js';
import {
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment,
  tokenFixture,
  toolFixture
} from './support/message-fixtures.js';

function sourceSwipe() {
  return swipeFixture({
    id: 'sw_source',
    speaker: { id: 'assistant', name: 'Assistant' },
    createdAt: '2026-12-21T18:29:49.815Z',
    rounds: [
      roundFixture({
        segments: [
          reasoningSegment('Plan roll.', { id: 'seg_plan_1' }),
          textSegment('Before rolling.', {
            id: 'seg_text_1',
            tokens: [
              tokenFixture('Before', -0.1),
              tokenFixture(' roll', -0.2),
              tokenFixture('ing.', -0.3)
            ]
          })
        ],
        tools: [toolFixture({
          callId: 'call_source',
          name: 'roll',
          arguments: '{"roll":"1d6"}',
          result: '5',
          display: '5'
        })]
      }),
      roundFixture({
        segments: [
          reasoningSegment('After first roll.', { id: 'seg_plan_2' }),
          textSegment('After landing.', {
            id: 'seg_text_2',
            tokens: [
              tokenFixture('After', -0.1),
              tokenFixture(' land', -0.2),
              tokenFixture('ing.', -0.3)
            ]
          })
        ]
      })
    ]
  });
}

function continueWithResult(cut, replacementToken, writeResult) {
  const materialized = materializeContinuationSwipe(sourceSwipe(), cut, {
    swipeId: 'sw_continuation',
    createdAt: '2026-12-21T18:32:00.000Z',
    ...(replacementToken !== undefined ? { replacementToken } : {})
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  writeResult(generation);
  const child = generation.finalize({ swipeId: 'sw_continuation' });
  const message = messageFixture({
    id: 'msg_result',
    activeSwipeId: child.id,
    swipes: [child]
  });
  return { child, message };
}

const cases = [
  {
    name: 'continues inside a word before a tool call and then calls a new tool',
    cut: { round: 0, segment: 1, tokenIndex: 2 },
    replacementToken: 'i',
    writeResult(generation) {
      generation.appendReasoning('Continue before tool.');
      generation.appendText('ng on.');
      generation.addTool({
        callId: 'call_new',
        name: 'roll',
        arguments: '{}',
        result: '4',
        display: '4'
      });
      generation.nextRound();
      generation.appendReasoning('After new tool.');
      generation.appendText(' Done.');
    },
    expected: {
      continueFrom: { round: 0, segment: 2 },
      rounds: [
        {
          segments: [
            { type: 'reasoning', raw: 'Plan roll.' },
            { type: 'text', raw: 'Before rolli' },
            { type: 'reasoning', raw: 'Continue before tool.' },
            { type: 'text', raw: 'ng on.' }
          ],
          tools: ['call_new']
        },
        {
          segments: [
            { type: 'reasoning', raw: 'After new tool.' },
            { type: 'text', raw: ' Done.' }
          ],
          tools: []
        }
      ],
      display: 'Before rolling on. Done.',
      editorBlocks: ['Before rolling on.', ' Done.']
    }
  },
  {
    name: 'continues inside a word after a tool call',
    cut: { round: 1, segment: 1, tokenIndex: 2 },
    replacementToken: 'i',
    writeResult(generation) {
      generation.appendReasoning('Continue after tool.');
      generation.appendText('ng on.');
    },
    expected: {
      continueFrom: { round: 1, segment: 2 },
      rounds: [
        {
          segments: [
            { type: 'reasoning', raw: 'Plan roll.' },
            { type: 'text', raw: 'Before rolling.' }
          ],
          tools: ['call_source']
        },
        {
          segments: [
            { type: 'reasoning', raw: 'After first roll.' },
            { type: 'text', raw: 'After landi' },
            { type: 'reasoning', raw: 'Continue after tool.' },
            { type: 'text', raw: 'ng on.' }
          ],
          tools: []
        }
      ],
      display: 'Before rolling.After landing on.',
      editorBlocks: ['Before rolling.', 'After landing on.']
    }
  },
  {
    name: 'continues after a tool call at the end of the message',
    cut: { round: 1, segment: 2 },
    writeResult(generation) {
      generation.appendReasoning('Continue after tool.');
      generation.appendText(' and kept going.');
    },
    expected: {
      continueFrom: { round: 1, segment: 2 },
      rounds: [
        {
          segments: [
            { type: 'reasoning', raw: 'Plan roll.' },
            { type: 'text', raw: 'Before rolling.' }
          ],
          tools: ['call_source']
        },
        {
          segments: [
            { type: 'reasoning', raw: 'After first roll.' },
            { type: 'text', raw: 'After landing.' },
            { type: 'reasoning', raw: 'Continue after tool.' },
            { type: 'text', raw: ' and kept going.' }
          ],
          tools: []
        }
      ],
      display: 'Before rolling.After landing. and kept going.',
      editorBlocks: ['Before rolling.', 'After landing. and kept going.']
    }
  }
];

test('continuing before a tool call produces the correct result', () => {
  const source = swipeFixture({
    id: 'sw_chat_source',
    speaker: { id: 'assistant', name: 'Assistant' },
    createdAt: '2026-12-21T18:29:49.815Z',
    rounds: [
      roundFixture({
        segments: [
          reasoningSegment('Need say something, roll die, then something after. Use roll tool.', {
            id: 'seg_chat_plan_1'
          }),
          textSegment("Sure thing - let me start, then I'll roll for you.", {
            id: 'seg_chat_text_1',
            tokens: [
              tokenFixture('Sure', -0.1),
              tokenFixture(' thing', -0.2),
              tokenFixture(' -', -0.3),
              tokenFixture(' let', -0.4),
              tokenFixture(' me', -0.5),
              tokenFixture(' start', -0.6),
              tokenFixture(',', -0.7),
              tokenFixture(' then', -0.8),
              tokenFixture(" I'll", -0.9),
              tokenFixture(' roll', -1.0),
              tokenFixture(' for', -1.1),
              tokenFixture(' you.', -1.2)
            ]
          })
        ],
        tools: [toolFixture({
          callId: 'call_chat_source',
          name: 'roll',
          arguments: '{"roll":"1d6"}',
          result: '5',
          display: '5'
        })]
      }),
      roundFixture({
        segments: [
          reasoningSegment('Need say something after roll.', { id: 'seg_chat_plan_2' }),
          textSegment('And there it is - a 5.', { id: 'seg_chat_text_2' })
        ]
      })
    ]
  });
  const prefix = 'Sure thing - let me start, and';
  const materialized = materializeContinuationSwipe(source, {
    round: 0,
    segment: 1,
    tokenIndex: 7
  }, {
    swipeId: 'sw_chat_continuation',
    createdAt: '2026-12-21T18:32:00.000Z',
    replacementToken: ' and'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('We need continue exactly from point where stops.');
  generation.appendText(prefix);
  generation.appendText(' here I am rolling it:');
  generation.addTool({
    callId: 'call_chat_roll',
    name: 'roll',
    arguments: '{"roll":"1d6"}',
    result: '5',
    display: '5'
  });
  generation.nextRound();
  generation.appendReasoning('Now continue after roll.');
  generation.appendText(' that landed on 5 - nice roll!');
  const child = generation.finalize({ swipeId: 'sw_chat_continuation' });
  const message = messageFixture({
    id: 'msg_chat_result',
    activeSwipeId: child.id,
    swipes: [child]
  });
  const beforeTool = `${prefix} here I am rolling it:`;
  assert.equal(messageDisplayText(message), `${beforeTool} that landed on 5 - nice roll!`);
  assert.deepEqual(
    projectMessageEditorBlocks(message).map(block => block.text),
    [beforeTool, ' that landed on 5 - nice roll!']
  );
});

test('continuing around a tool call keeps generated text joined in display and editor blocks', () => {
  const actual = cases.map(entry => {
    const { child, message } = continueWithResult(entry.cut, entry.replacementToken, entry.writeResult);
    return {
      name: entry.name,
      continueFrom: child.continueFrom,
      rounds: child.rounds.map(round => ({
        segments: round.segments.map(segment => ({ type: segment.type, raw: segment.raw })),
        tools: (round.tools || []).map(tool => tool.callId)
      })),
      display: projectSwipeDisplay(child).text,
      displayText: messageDisplayText(message),
      editorBlocks: projectMessageEditorBlocks(message).map(block => block.text)
    };
  });
  assert.deepEqual(actual.map(item => item.display), cases.map(item => item.expected.display));
  assert.deepEqual(actual.map(item => item.displayText), cases.map(item => item.expected.display));
  assert.deepEqual(actual.map(item => item.editorBlocks), cases.map(item => item.expected.editorBlocks));
  assert.deepEqual(
    actual.map(item => ({
      name: item.name,
      continueFrom: item.continueFrom,
      rounds: item.rounds
    })),
    cases.map(item => ({
      name: item.name,
      continueFrom: item.expected.continueFrom,
      rounds: item.expected.rounds
    }))
  );
});
