import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  materializeContinuationSwipe,
  materializeTokenRerollSwipe
} from '../public/message-operations.js';
import { createCanonicalGeneration } from '../public/canonical-generation.js';
import { projectMessageEditorBlocks, projectSwipeDisplay } from '../public/message-projections.js';
import { messageDisplayText } from '../public/message-view.js';
import { applyMessageBlockEdit } from '../public/message-edit.js';
import { parseRoundInline } from '../public/round-inline.js';
import { messageInvariantErrors } from '../public/message-schema.js';
import { decodeChatText, encodeChatV2 } from '../public/chat-codec.js';
import { messageSpeakerSegments, speakerChain } from '../public/group-chat.js';
import { registerExtensionState } from '../public/message-state-keys.js';
import {
  imageFixture,
  inlineExecutionFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  swipeFixture,
  textSegment,
  tokenFixture,
  toolFixture
} from './support/message-fixtures.js';

registerExtensionState('emotions', { dropOnTruncate: true, executionNames: ['emotion'] });

const artifactTool = {
  name: 'artifact',
  inline: true,
  parameters: {
    type: 'object',
    properties: { content: { type: 'string' } }
  }
};

const artifactStripPolicies = {
  artifact: { stripFromDisplay: true, stripFromHistory: false }
};

function resultMessage(swipe) {
  return messageFixture({
    id: 'msg_result',
    activeSwipeId: swipe.id,
    swipes: [swipe]
  });
}

test('editing a joined continuation block preserves reasoning and inline anchors', () => {
  const raw = 'Start <artifact>Body</artifact> middle end.';
  const tokens = [
    tokenFixture('Start', -0.1),
    tokenFixture(' <artifact>', -0.2),
    tokenFixture('Body', -0.3),
    tokenFixture('</artifact>', -0.4),
    tokenFixture(' middle', -0.5),
    tokenFixture(' end.', -0.6)
  ];
  const parsed = parseRoundInline(roundFixture({
    segments: [textSegment(raw, { id: 'seg_text', tokens })]
  }), [artifactTool], {
    idFactory: () => 'ie_source',
    stripPolicies: artifactStripPolicies
  });
  const source = swipeFixture({
    id: 'sw_source',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [
        reasoningSegment('Plan.', { id: 'seg_plan' }),
        textSegment(raw, { id: 'seg_text', tokens })
      ],
      inlineExecutions: parsed.executions
    })]
  });
  const materialized = materializeContinuationSwipe(source, { round: 0, segment: 2 }, {
    swipeId: 'sw_continuation',
    createdAt: '2026-01-01T00:01:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Continue thought.');
  generation.appendText(' More.');
  const child = generation.finalize({
    swipeId: 'sw_continuation',
    tools: [artifactTool],
    stripPolicies: artifactStripPolicies
  });
  const message = resultMessage(child);
  const blocks = projectMessageEditorBlocks(message);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].text, 'Start  middle end. More.');

  const edited = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Start  middle end. More. edited'
  });
  const editedSwipe = edited.message.swipes[0];
  assert.equal(messageDisplayText(edited.message), 'Start  middle end. More. edited');
  assert.deepEqual(
    editedSwipe.rounds[0].segments
      .filter(segment => segment.type === 'reasoning')
      .map(segment => segment.raw),
    ['Plan.', 'Continue thought.']
  );
  assert.equal(editedSwipe.rounds[0].inlineExecutions.length, 1);
  const artifact = editedSwipe.rounds[0].inlineExecutions[0];
  assert.deepEqual(artifact.arguments, { content: 'Body' });
  assert.equal(artifact.anchor.start.segmentId, artifact.anchor.end.segmentId);
  assert.equal(artifact.anchor.start.offset, 6);
  assert.equal(artifact.anchor.end.offset, 31);
  assert.deepEqual(messageInvariantErrors(edited.message), []);
});

test('chained tool rounds keep text joined within rounds and redo only drops new tools', () => {
  const source = swipeFixture({
    id: 'sw_tools',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [
      roundFixture({
        segments: [
          reasoningSegment('One plan.', { id: 'seg_plan_1' }),
          textSegment('First.', { id: 'seg_text_1' })
        ],
        tools: [toolFixture({ callId: 'call_a', name: 'roll', arguments: '{}', result: '1', display: '1' })]
      }),
      roundFixture({
        segments: [
          reasoningSegment('Two plan.', { id: 'seg_plan_2' }),
          textSegment('Second.', { id: 'seg_text_2' })
        ],
        tools: [toolFixture({ callId: 'call_b', name: 'roll', arguments: '{}', result: '2', display: '2' })]
      }),
      roundFixture({
        segments: [
          reasoningSegment('Three plan.', { id: 'seg_plan_3' }),
          textSegment('Third.', { id: 'seg_text_3' })
        ]
      })
    ]
  });
  const materialized = materializeContinuationSwipe(source, { round: 2, segment: 2 }, {
    swipeId: 'sw_tools_continuation',
    createdAt: '2026-01-01T00:01:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Continue third.');
  generation.appendText(' More.');
  generation.addTool({
    callId: 'call_c',
    name: 'roll',
    arguments: '{}',
    result: '3',
    display: '3'
  });
  generation.nextRound();
  generation.appendReasoning('After third.');
  generation.appendText(' After.');
  const child = generation.finalize({ swipeId: 'sw_tools_continuation' });
  const message = resultMessage(child);

  assert.equal(projectSwipeDisplay(child).text, 'First.Second.Third. More. After.');
  assert.deepEqual(
    projectMessageEditorBlocks(message).map(block => block.text),
    ['First.', 'Second.', 'Third. More.', ' After.']
  );

  const redone = materializeContinuationSwipe(child, child.continueFrom, {
    swipeId: 'sw_tools_redo',
    createdAt: '2026-01-01T00:02:00.000Z',
    dropCutTools: true
  }).swipe;
  assert.deepEqual(
    redone.rounds.map(round => (round.tools || []).map(tool => tool.callId)),
    [['call_a'], ['call_b'], []]
  );
  assert.deepEqual(
    redone.rounds[2].segments.map(segment => segment.raw),
    ['Three plan.', 'Third.']
  );
  assert.deepEqual(redone.continueFrom, { round: 2, segment: 2 });
});

test('multiple inline macros survive cuts before, between, inside, and after them', () => {
  const raw = 'Alpha <artifact>One</artifact> beta <artifact>Two</artifact> omega';
  const tokens = [
    tokenFixture('Alpha'),
    tokenFixture(' <artifact>'),
    tokenFixture('One'),
    tokenFixture('</artifact>'),
    tokenFixture(' beta'),
    tokenFixture(' <artifact>'),
    tokenFixture('Two'),
    tokenFixture('</artifact>'),
    tokenFixture(' omega')
  ];
  function sourceSwipe() {
    const round = roundFixture({
      segments: [
        reasoningSegment('Plan.', { id: 'seg_plan' }),
        textSegment(raw, { id: 'seg_text', tokens })
      ]
    });
    const parsed = parseRoundInline(round, [artifactTool], {
      idFactory: (kind, call) => `ie_src_${call.start}`,
      stripPolicies: artifactStripPolicies
    });
    round.inlineExecutions = parsed.executions;
    return swipeFixture({
      id: 'sw_macros',
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [round]
    });
  }
  function continueMacros(entry) {
    const materialized = materializeContinuationSwipe(sourceSwipe(), {
      round: 0,
      segment: 1,
      tokenIndex: entry.tokenIndex
    }, {
      swipeId: 'sw_macros_continuation',
      createdAt: '2026-01-01T00:01:00.000Z',
      replacementToken: entry.replacementToken
    }).swipe;
    const generation = createCanonicalGeneration({ baseSwipe: materialized });
    generation.appendReasoning('Continue macros.');
    generation.appendText(entry.generatedText);
    const child = generation.finalize({
      swipeId: 'sw_macros_continuation',
      tools: [artifactTool],
      stripPolicies: artifactStripPolicies,
      inlineResults: entry.inlineResults || []
    });
    return { child, message: resultMessage(child) };
  }
  const entries = [
    {
      name: 'before first macro',
      tokenIndex: 1,
      replacementToken: ' ',
      generatedText: ' New only.'
    },
    {
      name: 'between macros',
      tokenIndex: 5,
      replacementToken: ' ',
      generatedText: ' gamma <artifact>Three</artifact>.',
      inlineResults: [{ name: 'artifact', arguments: { content: 'Three' }, status: 'ok', display: 'A card' }]
    },
    {
      name: 'inside second macro',
      tokenIndex: 6,
      replacementToken: 'Tw',
      generatedText: 'o</artifact> omega.'
    },
    {
      name: 'after both macros',
      tokenIndex: 8,
      replacementToken: ' ',
      generatedText: ' tail <artifact>Three</artifact>.',
      inlineResults: [{ name: 'artifact', arguments: { content: 'Three' }, status: 'ok', display: 'A card' }]
    }
  ];
  const expected = [
    {
      executions: [],
      display: 'Alpha  New only.',
      editorBlocks: ['Alpha  New only.']
    },
    {
      executions: [
        { id: 'ie_src_6', content: 'One' },
        { id: 'ie_gen_1', content: 'Three' }
      ],
      display: 'Alpha  beta  gamma .',
      editorBlocks: ['Alpha  beta  gamma .']
    },
    {
      executions: [
        { id: 'ie_src_6', content: 'One' },
        { id: 'ie_gen_1', content: 'Two' }
      ],
      display: 'Alpha  beta  omega.',
      editorBlocks: ['Alpha  beta  omega.']
    },
    {
      executions: [
        { id: 'ie_src_6', content: 'One' },
        { id: 'ie_src_36', content: 'Two' },
        { id: 'ie_gen_1', content: 'Three' }
      ],
      display: 'Alpha  beta   tail .',
      editorBlocks: ['Alpha  beta   tail .']
    }
  ];
  const actual = entries.map(entry => {
    const { child, message } = continueMacros(entry);
    return {
      executions: child.rounds.flatMap(round => (round.inlineExecutions || []).map(execution => ({
        id: execution.id,
        content: execution.arguments?.content
      }))),
      display: messageDisplayText(message),
      editorBlocks: projectMessageEditorBlocks(message).map(block => block.text)
    };
  });
  assert.deepEqual(actual.map(item => item.executions), expected.map(item => item.executions));
  assert.deepEqual(actual.map(item => item.display), expected.map(item => item.display));
  assert.deepEqual(actual.map(item => item.editorBlocks), expected.map(item => item.editorBlocks));
});

test('continuation handles restarted and unclosed inline macros', () => {
  const restartSource = swipeFixture({
    id: 'sw_restart',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [textSegment('Lead <artifact>old draft', {
        id: 'seg_restart',
        tokens: [
          tokenFixture('Lead'),
          tokenFixture(' <artifact>'),
          tokenFixture('old draft')
        ]
      })]
    })]
  });
  const restartMaterialized = materializeContinuationSwipe(restartSource, {
    round: 0,
    segment: 0,
    tokenIndex: 2
  }, {
    swipeId: 'sw_restart_continuation',
    createdAt: '2026-01-01T00:01:00.000Z',
    replacementToken: 'old draft'
  }).swipe;
  const restartGeneration = createCanonicalGeneration({ baseSwipe: restartMaterialized });
  restartGeneration.appendReasoning('Restart the draft.');
  restartGeneration.appendText('<artifact>new final</artifact> tail');
  const restarted = restartGeneration.finalize({
    swipeId: 'sw_restart_continuation',
    tools: [{ ...artifactTool, duplicateOpenPolicy: 'restart' }],
    stripPolicies: artifactStripPolicies
  });
  const restartMessage = resultMessage(restarted);
  const restartExecution = restarted.rounds[0].inlineExecutions[0];
  assert.deepEqual(restartExecution.arguments, { content: 'new final' });
  assert.ok(restartExecution.supersededSpan);
  assert.equal(messageDisplayText(restartMessage), 'Lead  tail');
  assert.deepEqual(
    projectMessageEditorBlocks(restartMessage).map(block => block.text),
    ['Lead  tail']
  );

  const unclosedSource = swipeFixture({
    id: 'sw_unclosed',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [textSegment('Before x', {
        id: 'seg_unclosed',
        tokens: [tokenFixture('Before'), tokenFixture(' x')]
      })]
    })]
  });
  const unclosedMaterialized = materializeContinuationSwipe(unclosedSource, {
    round: 0,
    segment: 0,
    tokenIndex: 1
  }, {
    swipeId: 'sw_unclosed_continuation',
    createdAt: '2026-01-01T00:01:00.000Z',
    replacementToken: ' '
  }).swipe;
  const unclosedGeneration = createCanonicalGeneration({ baseSwipe: unclosedMaterialized });
  unclosedGeneration.appendReasoning('Open a tag.');
  unclosedGeneration.appendText('<artifact>still open');
  const unclosed = unclosedGeneration.finalize({
    swipeId: 'sw_unclosed_continuation',
    tools: [artifactTool],
    stripPolicies: artifactStripPolicies
  });
  const unclosedMessage = resultMessage(unclosed);
  assert.equal(unclosed.rounds[0].inlineExecutions, undefined);
  assert.equal(messageDisplayText(unclosedMessage), 'Before <artifact>still open');
  assert.deepEqual(
    projectMessageEditorBlocks(unclosedMessage).map(block => block.text),
    ['Before <artifact>still open']
  );
});

test('rerolling inside an inline tag can be completed by continuation', () => {
  const raw = 'A <artifact>Body</artifact> z.';
  const tokens = [
    tokenFixture('A'),
    tokenFixture(' <art'),
    tokenFixture('ifact>'),
    tokenFixture('Body'),
    tokenFixture('</artifact>'),
    tokenFixture(' z.')
  ];
  const source = swipeFixture({
    id: 'sw_tag',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [textSegment(raw, { id: 'seg_tag', tokens })]
    })]
  });
  const materialized = materializeContinuationSwipe(source, {
    round: 0,
    segment: 0,
    tokenIndex: 1
  }, {
    swipeId: 'sw_tag_continuation',
    createdAt: '2026-01-01T00:01:00.000Z',
    replacementToken: ' <art'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Finish the tag.');
  generation.appendText('ifact>Body</artifact> z.');
  const child = generation.finalize({
    swipeId: 'sw_tag_continuation',
    tools: [artifactTool],
    stripPolicies: artifactStripPolicies
  });
  const message = resultMessage(child);
  const execution = child.rounds[0].inlineExecutions[0];
  assert.deepEqual(execution.arguments, { content: 'Body' });
  assert.equal(execution.anchor.start.segmentId, 'seg_tag');
  assert.equal(execution.anchor.start.offset, 2);
  assert.equal(messageDisplayText(message), 'A  z.');
  assert.deepEqual(
    projectMessageEditorBlocks(message).map(block => block.text),
    ['A  z.']
  );
});

test('continuing with no text before a tool call keeps clean joined blocks', () => {
  const source = swipeFixture({
    id: 'sw_tool_first',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [textSegment('Before roll.', { id: 'seg_before' })]
    })]
  });
  const materialized = materializeContinuationSwipe(source, { round: 0, segment: 1 }, {
    swipeId: 'sw_tool_first_continuation',
    createdAt: '2026-01-01T00:01:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Call the tool first.');
  generation.addTool({
    callId: 'call_first',
    name: 'roll',
    arguments: '{}',
    result: '5',
    display: '5'
  });
  generation.nextRound();
  generation.appendReasoning('Continue after the tool.');
  generation.appendText(' After.');
  const child = generation.finalize({ swipeId: 'sw_tool_first_continuation' });
  const message = resultMessage(child);
  assert.deepEqual(child.continueFrom, { round: 0, segment: 1 });
  assert.deepEqual(
    child.rounds[0].tools.map(tool => tool.callId),
    ['call_first']
  );
  assert.equal(messageDisplayText(message), 'Before roll. After.');
  assert.deepEqual(
    projectMessageEditorBlocks(message).map(block => block.text),
    ['Before roll.', ' After.']
  );
});

test('speaker tags remain parsed across continuation reasoning and tool rounds', () => {
  const participants = [
    { id: 'alice', name: 'Alice' },
    { id: 'bob', name: 'Bob' }
  ];
  function continueSpeaker(rawTokens, cutIndex, replacementToken, writeResult) {
    const raw = rawTokens.map(token => token.token).join('');
    const source = swipeFixture({
      id: 'sw_speaker',
      speaker: { id: 'alice', name: 'Alice' },
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [roundFixture({
        segments: [
          reasoningSegment('Plan.', { id: 'seg_speaker_plan' }),
          textSegment(raw, { id: 'seg_speaker_text', tokens: rawTokens })
        ]
      })]
    });
    const materialized = materializeContinuationSwipe(source, {
      round: 0,
      segment: 1,
      tokenIndex: cutIndex
    }, {
      swipeId: 'sw_speaker_continuation',
      createdAt: '2026-01-01T00:01:00.000Z',
      replacementToken
    }).swipe;
    const generation = createCanonicalGeneration({ baseSwipe: materialized });
    writeResult(generation);
    const child = generation.finalize({ swipeId: 'sw_speaker_continuation' });
    const message = resultMessage(child);
    const segments = messageSpeakerSegments(message, {
      participants,
      initialSpeaker: participants[0],
      characterSpeaker: participants[0]
    });
    const chain = speakerChain([message], {
      participants,
      initialSpeaker: participants[0]
    });
    return {
      segments: segments.map(segment => ({
        speaker: segment.speaker?.name,
        text: segment.parts
          .filter(part => part.type === 'text')
          .map(part => part.text)
          .join('')
      })),
      chainEnd: chain[0]?.end?.name,
      display: messageDisplayText(message),
      editorBlocks: projectMessageEditorBlocks(message).map(block => block.text)
    };
  }

  const inside = continueSpeaker([
    tokenFixture('<speaker>Al'),
    tokenFixture('ice</speaker>'),
    tokenFixture(' Hello'),
    tokenFixture(' there.')
  ], 1, 'i', generation => {
    generation.appendReasoning('Finish speaker tag.');
    generation.appendText('ce</speaker> Hello there.');
  });
  assert.deepEqual(inside.segments, [{ speaker: 'Alice', text: 'Hello there.' }]);
  assert.equal(inside.chainEnd, 'Alice');
  assert.deepEqual(inside.editorBlocks, ['<speaker>Alice</speaker> Hello there.']);

  const before = continueSpeaker([
    tokenFixture('Intro.'),
    tokenFixture(' <speaker>'),
    tokenFixture('Bob</speaker>'),
    tokenFixture(' Second.')
  ], 1, ' ', generation => {
    generation.appendReasoning('Switch speaker.');
    generation.appendText('<speaker>Bob</speaker> Second.');
    generation.addTool({
      callId: 'call_speaker',
      name: 'roll',
      arguments: '{}',
      result: '5',
      display: '5'
    });
    generation.nextRound();
    generation.appendReasoning('After tool.');
    generation.appendText(' After tool.');
  });
  assert.deepEqual(before.segments, [
    { speaker: 'Alice', text: 'Intro.' },
    { speaker: 'Bob', text: 'Second. After tool.' }
  ]);
  assert.equal(before.chainEnd, 'Bob');
  assert.deepEqual(before.editorBlocks, [
    'Intro. <speaker>Bob</speaker> Second.',
    ' After tool.'
  ]);

  const after = continueSpeaker([
    tokenFixture('Hello.'),
    tokenFixture(' <speaker>Bob</speaker>'),
    tokenFixture(' Next.')
  ], 2, ' ', generation => {
    generation.appendReasoning('Continue after tag.');
    generation.appendText('End.');
  });
  assert.deepEqual(after.segments, [
    { speaker: 'Alice', text: 'Hello.' },
    { speaker: 'Bob', text: 'End.' }
  ]);
  assert.equal(after.chainEnd, 'Bob');
  assert.deepEqual(after.editorBlocks, ['Hello. <speaker>Bob</speaker> End.']);
});

test('continued swipes pass invariants and v2 serialization round trips', () => {
  const source = swipeFixture({
    id: 'sw_roundtrip',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [textSegment('Hello ', { id: 'seg_roundtrip' })]
    })]
  });
  const materialized = materializeContinuationSwipe(source, { round: 0, segment: 1 }, {
    swipeId: 'sw_roundtrip_continuation',
    createdAt: '2026-01-01T00:01:00.000Z'
  }).swipe;
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Plan both outputs.');
  generation.appendText('A <artifact>Card</artifact> appears.');
  generation.addTool({
    callId: 'call_roundtrip',
    name: 'roll',
    arguments: '{"sides":6}',
    result: '5',
    display: '5'
  });
  generation.nextRound();
  generation.appendReasoning('After tool.');
  generation.appendText(' Done.');
  const child = generation.finalize({
    swipeId: 'sw_roundtrip_continuation',
    tools: [artifactTool],
    stripPolicies: artifactStripPolicies,
    inlineResults: [{
      name: 'artifact',
      arguments: { content: 'Card' },
      status: 'ok',
      display: 'A card'
    }]
  });
  const message = resultMessage(child);
  assert.deepEqual(messageInvariantErrors(message), []);
  const encoded = encodeChatV2({
    header: { chat_metadata: {} },
    messages: [message]
  });
  const decoded = decodeChatText(encoded.text);
  assert.equal(decoded.format, 'v2');
  assert.deepEqual(decoded.warnings, []);
  const reloaded = decoded.messages[0];
  assert.deepEqual(messageInvariantErrors(reloaded), []);
  assert.equal(reloaded.activeSwipeId, 'sw_roundtrip_continuation');
  assert.deepEqual(reloaded.swipes[0].continueFrom, { round: 0, segment: 1 });
  assert.deepEqual(reloaded.swipes[0].parent, {
    swipeId: 'sw_roundtrip',
    cut: { round: 0, segment: 1 }
  });
  const originalAnchor = child.rounds[0].inlineExecutions[0].anchor;
  assert.equal(messageDisplayText(reloaded), messageDisplayText(message));
  assert.deepEqual(
    reloaded.swipes[0].rounds[0].inlineExecutions[0].anchor,
    originalAnchor
  );
  assert.equal(reloaded.swipes[0].rounds[0].inlineExecutions[0].anchor.start.segmentId, 'seg_gen_2');
  assert.equal(reloaded.swipes[0].rounds[0].tools[0].callId, 'call_roundtrip');
});

test('continuing a user message from inside a word keeps the result joined and editable', () => {
  const raw = 'Please check the old door.';
  const tokens = [
    tokenFixture('Please'),
    tokenFixture(' check'),
    tokenFixture(' the'),
    tokenFixture(' old'),
    tokenFixture(' do'),
    tokenFixture('or.')
  ];
  const source = messageFixture({
    id: 'msg_user_continue',
    role: 'user',
    name: 'Master',
    swipes: [swipeFixture({
      id: 'sw_user_continue',
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [roundFixture({
        segments: [textSegment(raw, { id: 'seg_user_continue', tokens })]
      })]
    })]
  });
  const materialized = materializeContinuationSwipe(source.swipes[0], {
    round: 0,
    segment: 0,
    tokenIndex: 5
  }, {
    swipeId: 'sw_user_continue_child',
    createdAt: '2026-01-01T00:01:00.000Z',
    replacementToken: 'o'
  }).swipe;
  assert.deepEqual(materialized.continueFrom, { round: 0, segment: 1 });
  const generation = createCanonicalGeneration({ baseSwipe: materialized });
  generation.appendReasoning('Continue the user text.');
  generation.appendText('r now.');
  const child = generation.finalize({ swipeId: 'sw_user_continue_child' });
  const message = messageFixture({
    id: 'msg_user_continue',
    role: 'user',
    name: 'Master',
    activeSwipeId: 'sw_user_continue_child',
    swipes: [child]
  });
  assert.equal(message.role, 'user');
  assert.equal(message.name, 'Master');
  assert.equal(messageDisplayText(message), 'Please check the old door now.');
  assert.deepEqual(
    projectMessageEditorBlocks(message).map(block => block.text),
    ['Please check the old door now.']
  );

  const edited = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Please check the old door now. edited'
  });
  assert.equal(edited.message.role, 'user');
  assert.equal(edited.message.name, 'Master');
  assert.equal(messageDisplayText(edited.message), 'Please check the old door now. edited');
  assert.deepEqual(
    edited.message.swipes[0].rounds[0].segments
      .filter(segment => segment.type === 'reasoning')
      .map(segment => segment.raw),
    ['Continue the user text.']
  );
  assert.deepEqual(messageInvariantErrors(edited.message), []);
});

test('cuts around macros drop exclusive images and state while edits keep survivors', () => {
  const raw = 'Hello <emotion>joy</emotion> then <artifact>Old</artifact> end.';
  const tokens = [
    tokenFixture('Hello'),
    tokenFixture(' <emotion>'),
    tokenFixture('joy'),
    tokenFixture('</emotion>'),
    tokenFixture(' then'),
    tokenFixture(' <artifact>'),
    tokenFixture('Old'),
    tokenFixture('</artifact>'),
    tokenFixture(' end.')
  ];
  const emotionStart = raw.indexOf('<emotion>');
  const emotionEnd = raw.indexOf('</emotion>') + '</emotion>'.length;
  const artifactStart = raw.indexOf('<artifact>');
  const artifactEnd = raw.indexOf('</artifact>') + '</artifact>'.length;
  const source = swipeFixture({
    id: 'sw_ownership',
    createdAt: '2026-01-01T00:00:00.000Z',
    rounds: [roundFixture({
      segments: [
        reasoningSegment('Plan.', { id: 'seg_ownership_plan' }),
        textSegment(raw, { id: 'seg_ownership_text', tokens })
      ],
      inlineExecutions: [
        inlineExecutionFixture({
          id: 'ie_emotion',
          name: 'emotion',
          arguments: { emotion: 'joy' },
          anchor: {
            start: { segmentId: 'seg_ownership_text', offset: emotionStart },
            end: { segmentId: 'seg_ownership_text', offset: emotionEnd }
          },
          stripFromDisplay: true,
          stripFromHistory: true,
          imageIds: ['img_emotion']
        }),
        inlineExecutionFixture({
          id: 'ie_artifact',
          name: 'artifact',
          arguments: { content: 'Old' },
          anchor: {
            start: { segmentId: 'seg_ownership_text', offset: artifactStart },
            end: { segmentId: 'seg_ownership_text', offset: artifactEnd }
          },
          stripFromDisplay: true,
          stripFromHistory: false,
          imageIds: ['img_artifact']
        })
      ]
    })],
    images: [
      imageFixture({ id: 'img_emotion' }),
      imageFixture({ id: 'img_artifact' })
    ],
    extensions: {
      emotions: [{ label: 'joy' }],
      notes: { custom: true }
    }
  });
  const materialized = materializeTokenRerollSwipe(source, {
    roundIndex: 0,
    segmentIndex: 1,
    tokenIndex: 5,
    replacementToken: ' ',
    swipeId: 'sw_ownership_continuation',
    createdAt: '2026-01-01T00:01:00.000Z'
  });
  assert.deepEqual(materialized.droppedExecutionIds, ['ie_artifact']);
  assert.deepEqual(materialized.removedImageIds, ['img_artifact']);
  assert.deepEqual(materialized.swipe.images.map(image => image.id), ['img_emotion']);
  assert.equal(materialized.swipe.extensions.emotions, undefined);
  assert.deepEqual(materialized.swipe.extensions.notes, { custom: true });
  assert.deepEqual(
    materialized.swipe.rounds[0].inlineExecutions.map(execution => execution.id),
    ['ie_emotion']
  );

  const generation = createCanonicalGeneration({ baseSwipe: materialized.swipe });
  generation.appendReasoning('Continue after emotion.');
  generation.appendText(' More.');
  const child = generation.finalize({ swipeId: 'sw_ownership_continuation' });
  const message = resultMessage(child);
  assert.equal(messageDisplayText(message), 'Hello  then  More.');
  assert.deepEqual(
    projectMessageEditorBlocks(message).map(block => block.text),
    ['Hello  then  More.']
  );

  const edited = applyMessageBlockEdit(message, {
    roundIndex: 0,
    text: 'Hello  then  More. edited'
  });
  assert.equal(messageDisplayText(edited.message), 'Hello  then  More. edited');
  assert.deepEqual(edited.droppedExecutionIds, []);
  assert.deepEqual(edited.removedImageIds, []);
  assert.deepEqual(edited.message.swipes[0].images.map(image => image.id), ['img_emotion']);
  assert.equal(edited.message.swipes[0].rounds[0].inlineExecutions[0].id, 'ie_emotion');
  assert.deepEqual(edited.message.swipes[0].extensions.notes, { custom: true });
});
