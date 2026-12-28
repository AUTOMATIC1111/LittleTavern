import { textMessageFixture, userMessageFixture } from './support/message-fixtures.js';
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

test('keeps the open chat character avatar and crop while the next character loads', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({ chats: [] }));
  let releaseCard = null;
  env.route('GET', '/api/characters/bob', () => new Promise(resolve => {
    releaseCard = () => resolve({ character: { id: 'bob', name: 'Bob', first_mes: 'Hi there.' } });
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = {
      id: 'iris',
      name: 'Iris',
      hasAvatar: true,
      avatarUrl: '/api/characters/iris/avatar?v=1',
      avatarCrop: { zoom: 2, x: 0.25, y: 0.75 },
      personaOverride: ''
    };
    app.selectedChat = {
      characterId: 'iris',
      characterName: 'Iris',
      characterAvatarUrl: '/api/characters/iris/avatar?v=1',
      name: 'tavern'
    };
    app.chatHeader = { name: 'Iris' };
    app.characterCard = { id: 'iris', name: 'Iris', first_mes: 'Hello.' };
    app.activeTab = 'chat';
    const message = textMessageFixture('Old message.', { speaker: { name: 'Iris' } });
    app.messages = [message];

    const switching = app.selectCharacter({
      id: 'bob',
      name: 'Bob',
      hasAvatar: true,
      avatarUrl: '/api/characters/bob/avatar?v=1',
      avatarCrop: { zoom: 3, x: 0.8, y: 0.2 },
      personaOverride: ''
    }, true);
    await waitFor(() => releaseCard !== null);

    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.openChatCharacter.id, 'iris');
    assert.equal(app.openChatAvatarUrl, '/api/characters/iris/avatar?v=1');
    assert.deepEqual(app.openChatCharacter.avatarCrop, { zoom: 2, x: 0.25, y: 0.75 });
    assert.equal(app.messageAvatar(message, 0), '/api/characters/iris/avatar?v=1');
    assert.deepEqual(app.avatarImageStyle(app.openChatCharacter, app.messageAvatar(message, 0)), {
      objectPosition: '25% 75%',
      transform: 'scale(2)',
      transformOrigin: '25% 75%'
    });

    releaseCard();
    await switching;

    assert.equal(app.selectedChat.characterId, 'bob');
    assert.equal(app.openChatCharacter.id, 'bob');
    assert.equal(app.openChatAvatarUrl, '/api/characters/bob/avatar?v=1');
    assert.deepEqual(app.openChatCharacter.avatarCrop, { zoom: 3, x: 0.8, y: 0.2 });
  } finally {
    await harness.dispose();
  }
});

test('keeps the open chat persona avatar while the next character loads', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({ chats: [] }));
  let releaseCard = null;
  env.route('GET', '/api/characters/bob', () => new Promise(resolve => {
    releaseCard = () => resolve({ character: { id: 'bob', name: 'Bob', first_mes: 'Hi there.' } });
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.uiSettings.personaId = 'p1';
    app.personas = [
      { id: 'p1', name: 'Old Persona', hasAvatar: true, avatarUrl: '/p1.png', avatarCrop: { zoom: 1.5, x: 0.4, y: 0.6 } },
      { id: 'p2', name: 'New Persona', hasAvatar: true, avatarUrl: '/p2.png', avatarCrop: { zoom: 2.5, x: 0.1, y: 0.9 } }
    ];
    app.selectedCharacter = {
      id: 'iris',
      name: 'Iris',
      hasAvatar: false,
      avatarUrl: null,
      avatarCrop: null,
      personaOverride: ''
    };
    app.selectedChat = {
      characterId: 'iris',
      characterName: 'Iris',
      characterAvatarUrl: null,
      characterPersonaOverride: '',
      name: 'tavern'
    };
    app.chatHeader = { name: 'Iris' };
    app.characterCard = { id: 'iris', name: 'Iris', first_mes: 'Hello.' };
    app.activeTab = 'chat';
    const message = userMessageFixture('Hi.', { name: 'Old Persona' });
    app.messages = [message];

    const switching = app.selectCharacter({
      id: 'bob',
      name: 'Bob',
      hasAvatar: false,
      avatarUrl: null,
      avatarCrop: null,
      personaOverride: 'p2'
    }, true);
    await waitFor(() => releaseCard !== null);

    assert.equal(app.activePersona.id, 'p2');
    assert.equal(app.openChatPersona.id, 'p1');
    assert.equal(app.userMessageAvatar(message), '/p1.png');
    assert.deepEqual(app.avatarImageStyle(app.openChatPersona, app.userMessageAvatar(message)), {
      objectPosition: '40% 60%',
      transform: 'scale(1.5)',
      transformOrigin: '40% 60%'
    });

    releaseCard();
    await switching;

    assert.equal(app.selectedChat.characterId, 'bob');
    assert.equal(app.openChatPersona.id, 'p2');
    assert.equal(app.userMessageAvatar(message), '/p2.png');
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
