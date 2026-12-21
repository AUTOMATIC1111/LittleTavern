import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from '../public/prompt.js';
import { createDefaultContext, normalizeContextDocument } from '../public/context.js';
import {
  imageFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  textSegment,
  tokensFor,
  toolFixture,
  userMessageFixture
} from './support/message-fixtures.js';

const DEFAULT_LAYOUT = createDefaultContext();
const KEEP_MERGE = { adjacent: 'keep' };

function character() {
  return {
    name: 'Iris',
    description: 'A radio operator.',
    personality: 'Dry.',
    scenario: 'A tower.',
    system_prompt: '',
    post_history_instructions: ''
  };
}

test('canonical messages produce the same prompt roles and content as legacy messages', () => {
  const canonical = [
    messageFixture({
      id: 'msg_a',
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [{
          segments: [
            reasoningSegment('Think.', { id: 'seg_r', signature: 'sig' }),
            textSegment('The radio is warm.', { id: 'seg_t' })
          ]
        }]
      }]
    }),
    userMessageFixture('Anything on the wire?', { id: 'msg_u', name: 'Master' })
  ];
  const prompt = buildPrompt(character(), 'Master', canonical, null, { layout: DEFAULT_LAYOUT });
  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'A radio operator.\n\nPersonality: Dry.\n\nScenario: A tower.' },
    {
      role: 'assistant',
      content: 'The radio is warm.',
      reasoning_content: 'Think.',
      reasoning_blocks: [{ text: 'Think.', signature: 'sig' }]
    },
    { role: 'user', content: 'Anything on the wire?' }
  ]);
});

test('canonical history concatenates segments within a round without inserting separators', () => {
  const message = messageFixture({
    id: 'msg_cont',
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{
        segments: [
          textSegment('Hello', { id: 'seg_a' }),
          textSegment(' world', { id: 'seg_b' }),
          reasoningSegment('Think.', { id: 'seg_r' }),
          textSegment('!', { id: 'seg_c' })
        ]
      }]
    }]
  });
  const prompt = buildPrompt(character(), 'Master', [message], null, { layout: DEFAULT_LAYOUT });
  assert.equal(prompt[2].role, 'assistant');
  assert.equal(prompt[2].content, 'Hello world!');
  assert.equal(prompt[2].reasoning_content, 'Think.');
});

test('canonical history applies macros to text and reasoning and strips inline tags by stored history flag', () => {
  const hiddenRaw = 'Hello <emotion>joy</emotion>{{char}} sees {{user}}.';
  const visibleTagRaw = 'Before <artifact>Body</artifact> after.';
  const hiddenRound = roundFixture({
    segments: [
      textSegment(hiddenRaw, { id: 'seg_a', tokens: tokensFor(hiddenRaw) }),
      reasoningSegment('{{char}} thinks of {{user}}.', { id: 'seg_r', tokens: tokensFor('{{char}} thinks of {{user}}.') }),
      textSegment(visibleTagRaw, { id: 'seg_b' })
    ],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      anchor: { start: { segmentId: 'seg_a', offset: 6 }, end: { segmentId: 'seg_a', offset: 28 } },
      stripFromDisplay: true,
      stripFromHistory: true
    }, {
      id: 'ie_art',
      name: 'artifact',
      anchor: { start: { segmentId: 'seg_b', offset: 7 }, end: { segmentId: 'seg_b', offset: 35 } },
      stripFromDisplay: true,
      stripFromHistory: false
    }]
  });
  const messages = [
    messageFixture({
      id: 'msg_a',
      swipes: [{ speaker: { name: 'Iris' }, rounds: [hiddenRound] }]
    }),
    userMessageFixture('Next.', { id: 'msg_u', name: 'Master' })
  ];
  const prompt = buildPrompt(character(), 'Master', messages, null, { layout: DEFAULT_LAYOUT });
  assert.equal(prompt[2].role, 'assistant');
  assert.equal(prompt[2].content, 'Hello Iris sees Master.Before <artifact>Body</artifact> after.');
  assert.equal(prompt[2].reasoning_content, 'Iris thinks of Master.');
});

test('canonical native tool rounds replay assistant tool calls and tool results in order', () => {
  const first = roundFixture({
    segments: [
      reasoningSegment('Plan.', { id: 'seg_r' }),
      textSegment('Checking.', { id: 'seg_t' })
    ],
    tools: [toolFixture({ callId: 'call_1', name: 'lookup', arguments: '{"q":"key"}', result: 'Found.' })]
  });
  const second = roundFixture({ segments: [textSegment('Final answer.', { id: 'seg_t2' })] });
  const messages = [
    messageFixture({
      id: 'msg_a',
      swipes: [{ speaker: { name: 'Iris' }, rounds: [first, second] }]
    }),
    userMessageFixture('Next.', { id: 'msg_u', name: 'Master' })
  ];
  const prompt = buildPrompt(character(), 'Master', messages, null, { layout: DEFAULT_LAYOUT });
  const assistant = prompt.find(entry => entry.tool_calls);
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, 'Checking.');
  assert.deepEqual(assistant.tool_calls, [{
    id: 'call_1',
    type: 'function',
    function: { name: 'lookup', arguments: '{"q":"key"}' }
  }]);
  const toolMessage = prompt.find(entry => entry.role === 'tool');
  assert.deepEqual(toolMessage, { role: 'tool', tool_call_id: 'call_1', content: 'Found.' });
  const final = prompt[prompt.length - 2];
  assert.equal(final.role, 'assistant');
  assert.equal(final.content, 'Final answer.');
});

test('canonical user input and attachments render through the input block', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const image = imageFixture({ id: 'img_canvas1', path: '/images/img_canvas1.png', modelVisible: true });
  const input = userMessageFixture('Look at this.', {
    id: 'msg_u',
    name: 'Master',
    attachments: { images: [image] }
  });
  const imageUrls = new Map([['img_canvas1', 'data:image/png;base64,AAA']]);
  const prompt = buildPrompt(character(), 'Master', [input], null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: 0,
    imageUrls
  });
  assert.deepEqual(prompt, [{
    role: 'user',
    content: [
      { type: 'text', text: 'Look at this.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }
    ]
  }]);
});

test('canonical group messages resolve speaker tags through the shared resolver', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const round = roundFixture({
    segments: [textSegment('<speaker>Alice</speaker>Alice line.<speaker>Bob</speaker>Bob line.', { id: 'seg_g' })]
  });
  const messages = [
    messageFixture({
      id: 'msg_g',
      swipes: [{ speaker: { id: 'alice', name: 'Alice' }, rounds: [round] }]
    }),
    userMessageFixture('Next.', { id: 'msg_u', name: 'Traveler' })
  ];
  const group = {
    participants: [
      { id: 'alice', name: 'Alice' },
      { id: 'bob', name: 'Bob' }
    ],
    cards: {},
    currentSpeaker: 'Alice',
    chain: [
      { start: { id: 'alice', name: 'Alice' }, first: { id: 'alice', name: 'Alice' }, end: { id: 'bob', name: 'Bob' } },
      null
    ]
  };
  const prompt = buildPrompt({ name: 'Alice' }, 'Traveler', messages, null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: 1,
    group
  });
  const assistantEntries = prompt.filter(entry => entry.role === 'assistant');
  assert.deepEqual(assistantEntries.map(entry => entry.content), ['<speaker>Alice</speaker>\nAlice line.', '<speaker>Bob</speaker>\nBob line.']);
});
