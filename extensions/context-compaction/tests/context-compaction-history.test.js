import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { promptTransforms } from '../../../public/extension-core/registry.js';
import { messageFixture, userMessageFixture } from '../../../tests/support/message-fixtures.js';
import { messageDisplayText } from '../../../public/message-view.js';
import { registeredTools } from '../../../public/extension-core/tools.js';
import {
  createHistoryIndex,
  formatMessageView,
  formatSearchResults,
  searchHistory,
  tokenize
} from '../history.js';

test('normalizes queries and ranks exact compacted phrases first', () => {
  assert.deepEqual(tokenize("Ｍｉｒａ's silver key"), ['mira', 's', 'silver', 'key']);

  const index = createHistoryIndex([
    { number: 1, name: 'Mira', text: 'The silver key was gone from the drawer.' },
    { number: 2, name: 'Mira', text: 'The silver coin lay beside the iron key on the long dusty table where the merchant had left it before the storm.' },
    { number: 3, name: 'Master', text: 'I hid the key under the floorboard.' }
  ]);
  const result = searchHistory(index, 'silver key');

  assert.equal(result.total, 3);
  assert.equal(result.results[0].number, 1);
  assert.match(result.results[0].snippet, /silver key/);
  assert.equal(formatSearchResults(result).split('\n')[0], 'Matches 1..3 of 3:');
});

test('paginates matches and reports empty pages', () => {
  const index = createHistoryIndex([
    { number: 1, name: 'A', text: 'key' },
    { number: 2, name: 'B', text: 'key' },
    { number: 3, name: 'C', text: 'key' }
  ]);

  const page = searchHistory(index, 'key', { limit: 1, offset: 1 });
  assert.equal(page.total, 3);
  assert.equal(formatSearchResults(page), 'Matches 2..2 of 3:\n#2 B: key');
  assert.equal(formatSearchResults(searchHistory(index, 'silver')), 'No matches.');
  assert.equal(formatSearchResults(searchHistory(index, 'key', { offset: 5 })), 'No matches at offset 5.');
});

test('windows long snippets around the first match', () => {
  const text = `${'word '.repeat(100)}the silver key is here ${'word '.repeat(100)}`;
  const result = searchHistory(createHistoryIndex([{ number: 7, name: 'Mira', text }]), 'silver key');

  assert.equal(result.results[0].number, 7);
  assert.match(result.results[0].snippet, /silver key/);
  assert.match(result.results[0].snippet, /^\.\.\./);
  assert.match(result.results[0].snippet, /\.\.\.$/);
  assert.ok(result.results[0].snippet.length < 260);
});

test('formats a compact message view', () => {
  assert.equal(formatMessageView({ number: 12, name: 'Mira', text: ' She tucked the key away. ' }), '#12 Mira:\nShe tucked the key away.');
});

test('searches and views only the messages dropped by compaction', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: false, triggerMode: 'tokens', tokenThreshold: 1000 }
  });

  try {
    const tools = registeredTools.filter(tool => tool.group?.id === 'history');
    assert.deepEqual(tools.map(tool => tool.name), ['search_history', 'view_history']);
    assert.equal(tools.every(tool => tool.hidden), true);
    assert.equal(promptTransforms[0].id, 'context-compaction.prompt');

    const older = userMessageFixture('I hid the silver key under the floorboard.', { name: 'Master', createdAt: 's1' });
    const summary = messageFixture({
      role: 'system',
      name: 'Context Summary',
      createdAt: 's2',
      swipes: [{ createdAt: 's2', rounds: [{ segments: [{ id: 'seg_summary', type: 'text', raw: 'Earlier events.' }] }] }],
      extensions: { 'context-compaction': { summary: true, id: 'summary-1' } }
    });
    const recent = messageFixture({
      createdAt: 's3',
      swipes: [{ speaker: { name: 'Iris' }, createdAt: 's3', rounds: [{ segments: [{ id: 'seg_recent', type: 'text', raw: 'The silver key was gone.' }] }] }]
    });
    const messages = [older, summary, recent];
    const chat = { name: 'tavern', characterId: 'iris', characterName: 'Iris', revision: 'r1', draft: false };
    promptTransforms[0].apply(messages, { allMessages: messages, mode: 'generation', chat });

    const search = tools.find(tool => tool.name === 'search_history');
    const view = tools.find(tool => tool.name === 'view_history');
    const context = { chat, callId: 'call_1', name: 'search_history' };

    assert.equal(
      search.execute({ query: 'silver key' }, context).content,
      'Matches 1..1 of 1:\n#1 Master: I hid the silver key under the floorboard.'
    );
    assert.equal(search.execute({ query: 'gone' }, context).content, 'No matches.');
    assert.equal(
      view.execute({ number: 1 }, context).content,
      '#1 Master:\nI hid the silver key under the floorboard.'
    );
    assert.equal(view.execute({ number: 3 }, context).content, 'No compacted message with number 3.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('records compacted history during continuations', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: false, triggerMode: 'tokens', tokenThreshold: 1000 }
  });

  try {
    const older = userMessageFixture('I hid the silver key under the floorboard.', { name: 'Master', createdAt: 's1' });
    const summary = messageFixture({
      role: 'system',
      name: 'Context Summary',
      createdAt: 's2',
      swipes: [{ createdAt: 's2', rounds: [{ segments: [{ id: 'seg_summary', type: 'text', raw: 'Earlier events.' }] }] }],
      extensions: { 'context-compaction': { summary: true, id: 'summary-1' } }
    });
    const target = messageFixture({
      createdAt: 's3',
      swipes: [{ speaker: { name: 'Iris' }, createdAt: 's3', rounds: [{ segments: [{ id: 'seg_target', type: 'text', raw: 'The silver key was gone.' }] }] }]
    });
    const messages = [older, summary, target];
    const chat = { name: 'tavern', characterId: 'iris', characterName: 'Iris', revision: 'r1', draft: false };
    const generationExtra = {};
    const transformed = promptTransforms[0].apply(messages, {
      allMessages: messages,
      mode: 'continue',
      targetIndex: 2,
      targetMessage: target,
      chat,
      generationExtra
    });

    assert.equal(transformed[0].name, 'Context Summary');
    assert.match(messageDisplayText(transformed[0]), /Earlier events\./);
    assert.deepEqual(generationExtra['context-compaction'], { summaryIds: ['summary-1'] });

    const tools = registeredTools.filter(tool => tool.group?.id === 'history');
    const search = tools.find(tool => tool.name === 'search_history');
    const view = tools.find(tool => tool.name === 'view_history');
    const context = { chat, callId: 'call_continue', name: 'search_history' };

    assert.equal(
      search.execute({ query: 'silver key' }, context).content,
      'Matches 1..1 of 1:\n#1 Master: I hid the silver key under the floorboard.'
    );
    assert.equal(
      view.execute({ number: 1 }, context).content,
      '#1 Master:\nI hid the silver key under the floorboard.'
    );
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
