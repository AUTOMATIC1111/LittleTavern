import { textMessageFixture } from './support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { messageDisplayText } from '../public/message-view.js';

function prepareOpenChat(app) {
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'tavern' };
  app.chatHeader = { name: 'Iris' };
  app.characterCard = { id: 'iris', name: 'Iris', first_mes: 'Hello.' };
  app.activeTab = 'chat';
  app.messages = [textMessageFixture('Old message.', { speaker: { name: 'Iris' } })];
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error('condition was not met');
}

test('switching to a character without chats keeps the open chat until the draft is ready', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({ chats: [] }));
  let releaseCard = null;
  env.route('GET', '/api/characters/bob', () => new Promise(resolve => {
    releaseCard = () => resolve({ character: { id: 'bob', name: 'Bob', first_mes: 'Hi there.' } });
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareOpenChat(app);

    const switching = app.selectCharacter({ id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }, true);
    await waitFor(() => releaseCard !== null);

    assert.equal(app.selectedChat.name, 'tavern');
    assert.equal(app.selectedChat.characterId, 'iris');
    assert.equal(app.chatLoading, true);

    releaseCard();
    await switching;

    assert.equal(app.selectedChat.characterId, 'bob');
    assert.equal(app.selectedChat.draft, true);
    assert.equal(app.messages.length, 1);
    assert.equal(messageDisplayText(app.messages[0]), 'Hi there.');
    assert.equal(app.chatLoading, false);
  } finally {
    await harness.dispose();
  }
});

test('a failed new chat setup clears the previous character chat', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({ chats: [] }));
  env.route('GET', '/api/characters/bob', () => new Response(JSON.stringify({ error: 'Card unavailable' }), {
    status: 500,
    headers: { 'content-type': 'application/json' }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareOpenChat(app);

    await app.selectCharacter({ id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }, true);

    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.selectedChat, null);
    assert.equal(app.chatLoading, false);
  } finally {
    await harness.dispose();
  }
});
