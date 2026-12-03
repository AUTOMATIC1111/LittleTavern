import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from 'vue';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons } from '../../../public/extension-core/registry.js';
import { currentSwipeIndex, swipeCounterIndex, swipeEntryBlocks, swipeOverviewEntries, swipeOverviewTemplate } from '../client.js';

test('builds swipe entries with speaker, time, and model metadata', () => {
  const message = {
    swipe_id: 1,
    send_date: 'fallback date',
    swipes: ['Hello there, traveler', ''],
    swipe_info: [
      {
        send_date: '2026-01-01T10:00:00.000Z',
        extra: {
          speaker: { id: 'iris', name: 'Ada' },
          model: 'test-model',
          reasoning: 'quiet thought'
        }
      },
      { extra: { reasoning_content: 'second thought' } }
    ]
  };

  const entries = swipeOverviewEntries(message);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    index: 0,
    text: 'Hello there, traveler',
    parts: null,
    words: 3,
    date: '2026-01-01T10:00:00.000Z',
    speaker: 'Ada',
    speakerId: 'iris',
    model: 'test-model',
    reasoning: 'quiet thought'
  });
  assert.equal(entries[1].words, 0);
  assert.equal(entries[1].speaker, '');
  assert.equal(entries[1].speakerId, '');
  assert.equal(entries[1].date, 'fallback date');
  assert.equal(entries[1].reasoning, 'second thought');
  assert.equal(currentSwipeIndex(message), 1);
  assert.equal(currentSwipeIndex({ swipes: ['a'], swipe_id: 4 }), 0);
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
