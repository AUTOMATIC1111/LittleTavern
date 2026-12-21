import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from 'vue';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons } from '../../../public/extension-core/registry.js';
import { messageFixture, reasoningSegment, textSegment } from '../../../tests/support/message-fixtures.js';
import {
  currentSwipeIndex,
  swipeCounterIndex,
  swipeEntryBlocks,
  swipeEntrySpeakerParts,
  swipeEntrySpeakerSegments,
  swipeOverviewEntries,
  swipeOverviewTemplate
} from '../client.js';

test('builds swipe entries with speaker, time, and model metadata', () => {
  const message = messageFixture({
    createdAt: 'fallback date',
    activeSwipeId: 'sw_2',
    swipes: [
      {
        id: 'sw_1',
        speaker: { id: 'iris', name: 'Ada' },
        createdAt: '2026-01-01T10:00:00.000Z',
        finishedAt: '2026-01-01T10:00:00.000Z',
        rounds: [{
          segments: [reasoningSegment('quiet thought'), textSegment('Hello there, traveler')]
        }],
        generation: { model: 'test-model' }
      },
      {
        id: 'sw_2',
        rounds: [{ segments: [reasoningSegment('second thought'), textSegment('')] }]
      }
    ]
  });

  const entries = swipeOverviewEntries(message);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].index, 0);
  assert.equal(entries[0].text, 'Hello there, traveler');
  assert.equal(entries[0].words, 3);
  assert.equal(entries[0].date, '2026-01-01T10:00:00.000Z');
  assert.equal(entries[0].speaker, 'Ada');
  assert.equal(entries[0].speakerId, 'iris');
  assert.equal(entries[0].model, 'test-model');
  assert.equal(entries[0].reasoning, 'quiet thought');
  assert.ok(Array.isArray(entries[0].parts));
  assert.equal(entries[1].words, 0);
  assert.equal(entries[1].speaker, '');
  assert.equal(entries[1].speakerId, '');
  assert.equal(entries[1].date, 'fallback date');
  assert.equal(entries[1].reasoning, 'second thought');
  assert.equal(currentSwipeIndex(message), 1);
  assert.equal(currentSwipeIndex({ swipes: [] }), 0);
  assert.equal(currentSwipeIndex({}), 0);
});

test('merges hidden macro whitespace and keeps visible tool parts', () => {
  const entry = {
    text: 'fallback',
    parts: [
      { type: 'tool', inline: true, hidden: true, name: 'emotion', arguments: '{}' },
      { type: 'text', text: '\n\nHello.' },
      { type: 'tool', inline: true, name: 'artifact', arguments: '{}' },
      { type: 'text', text: '\n\nAfter.' }
    ]
  };

  const blocks = swipeEntryBlocks(entry);
  assert.deepEqual(blocks.map(block => block.type), ['text', 'tool', 'text']);
  assert.equal(blocks[0].text, 'Hello.');
  assert.equal(blocks[1].part.name, 'artifact');
  assert.equal(blocks[2].text, 'After.');

  const plain = swipeEntryBlocks({ text: '\n\nPlain.' });
  assert.deepEqual(plain, [{ type: 'text', text: 'Plain.' }]);
});

test('splits a swipe into speaker segments using text tags and stored speaker parts', () => {
  const participants = [
    { id: 'sophie', name: 'Sophie' },
    { id: 'nina', name: 'Nina' }
  ];
  const entry = {
    parts: [
      { type: 'text', text: '<speaker>Sophie</speaker> One.' },
      { type: 'tool', inline: true, hidden: true, name: 'speaker', arguments: '{"name":"Sophie"}' },
      { type: 'text', text: ' Two. <speaker>Nina</speaker> Three.' },
      { type: 'tool', inline: true, hidden: true, name: 'speaker', arguments: '{"name":"Nina"}' },
      { type: 'text', text: ' Four.' }
    ]
  };

  const parts = swipeEntrySpeakerParts(entry);
  assert.equal(parts.filter(part => part.type === 'tool' && part.name === 'speaker').length, 2);

  const segments = swipeEntrySpeakerSegments(entry, participants, { id: 'sophie', name: 'Sophie' });
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Sophie', 'Nina']);
  assert.deepEqual(
    segments.map(segment => segment.parts.filter(part => part.type === 'text').map(part => part.text).join('').trim()),
    ['One. Two.', 'Three. Four.']
  );

  const plain = swipeEntrySpeakerSegments({ text: '<speaker>Nina</speaker> Hello.' }, participants);
  assert.equal(plain[0].speaker.name, 'Nina');
});

test('names macro user segments in swipe transcripts', () => {
  const character = { id: 'iris', name: 'Iris' };
  const segments = swipeEntrySpeakerSegments(
    { text: '<speaker>{{user}}</speaker> Hello. <speaker>{{char}}</speaker> Back.' },
    [],
    character,
    { userName: 'Master', userSpeaker: { name: 'Master', user: true }, characterSpeaker: character }
  );
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Master', 'Iris']);
  assert.equal(segments[0].speaker.user, true);
});

test('resolves the message index from a swipe counter click', () => {  const article = { getAttribute: name => (name === 'data-message-index' ? '7' : null) };
  const counter = { closest: selector => (selector === '[data-message-index]' ? article : null) };
  const target = { closest: selector => (selector === '.swipes' ? counter : null) };
  assert.equal(swipeCounterIndex(target), 7);
  assert.equal(swipeCounterIndex(null), null);
  assert.equal(swipeCounterIndex({ closest: () => null }), null);
});

test('registers no message action and exposes a chat-like tab template', async () => {
  const harness = createAppHarness({ mount: false });
  const handle = await setupExtension(harness, 'swipe-overview', { name: 'Swipe overview' });

  try {
    assert.equal(actionButtons.length, 0);
    assert.doesNotThrow(() => compile(swipeOverviewTemplate));
  } finally {
    await handle.close();
  }

  await harness.dispose();
});
