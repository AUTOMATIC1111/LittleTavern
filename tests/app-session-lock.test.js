import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { begin as beginActivity, end as endActivity } from '../public/extension-core/activity.js';
import { messageDisplayText } from '../public/message-view.js';
import { messageFixture, swipeFixture, textSegment } from './support/message-fixtures.js';

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error('condition was not met');
}

test('rejects a chat switch while another open chat action holds the session', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris/chats', () => ({ chats: [], archivedCount: 0 }));
  env.route('GET', '/api/characters/iris', () => ({
    character: { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] }
  }));
  let releaseFirst;
  env.route('GET', '/api/characters/iris/chats/tavern', () => new Promise(resolve => {
    releaseFirst = () => resolve({
      header: { chat_metadata: {} },
      revision: 'r1',
      messages: [],
      warnings: []
    });
  }));
  env.route('GET', '/api/characters/iris/chats/attic', () => ({
    header: { chat_metadata: {} },
    revision: 'r2',
    messages: [],
    warnings: []
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.user = { id: 'u1', name: 'Master' };
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  try {
    const first = app.openChat({ name: 'tavern' });
    await waitFor(() => typeof releaseFirst === 'function');
    const second = await app.openChat({ name: 'attic' });
    assert.equal(second, false);
    assert.equal(harness.requests('GET', '/api/characters/iris/chats/attic').length, 0);
    releaseFirst();
    assert.equal(await first, true);
    assert.equal(app.selectedChat.name, 'tavern');
  } finally {
    await harness.dispose();
  }
});

test('rejects extension message mutations during generation with the writable guard message', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.selectedCharacter = { id: 'iris', name: 'Iris' };
  app.selectedChat = { characterId: 'iris', name: 'tavern' };
  app.messages = [messageFixture({
    swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello.')] }] }]
  })];
  try {
    app.isGenerating = true;
    await assert.rejects(
      app.extensionReplaceMessages([]),
      /Cannot change messages while generating/
    );
    const changed = JSON.parse(JSON.stringify(app.messages[0]));
    changed.swipes[0].rounds[0].segments[0].raw = 'Changed.';
    await assert.rejects(
      app.extensionUpdateMessage(0, changed),
      /Cannot change messages while generating/
    );
    assert.equal(messageDisplayText(app.messages[0]), 'Hello.');
  } finally {
    await harness.dispose();
  }
});

test('rejects a stale swipe switch while an extension activity owns the chat', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.selectedCharacter = { id: 'iris', name: 'Iris' };
  app.selectedChat = { characterId: 'iris', name: 'tavern' };
  app.chatRevision = 'r1';
  app.chatHeader = { chat_metadata: {} };
  const original = messageFixture({
    swipes: [
      swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('First.')] }]
      }),
      swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('Second.')] }]
      })
    ]
  });
  app.messages = [original];
  try {
    beginActivity('test');
    try {
      await app.switchSwipe(0, 1);
      assert.equal(app.messages[0].activeSwipeId, original.activeSwipeId);
      assert.equal(messageDisplayText(app.messages[0]), 'First.');
    } finally {
      endActivity('test');
    }
  } finally {
    await harness.dispose();
  }
});
