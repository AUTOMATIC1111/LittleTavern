import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { messageDisplayText } from '../public/message-view.js';
import { messageFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';

function assistantText(text) {
  return messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [{ segments: [textSegment(text)] }]
    }]
  });
}

function withText(message, text) {
  const clone = JSON.parse(JSON.stringify(message));
  clone.swipes[0].rounds[0].segments[0].raw = text;
  return clone;
}

function chatMessages() {
  return Array.from({ length: 5 }, (_, index) => (
    index % 2 === 0 ? assistantText(`Message ${index}`) : userMessageFixture(`Message ${index}`, { name: 'Master' })
  ));
}

test('sends index operations for middle edits instead of the whole chat', async () => {
  const env = createBrowserEnvironment();
  const messages = chatMessages();
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: JSON.parse(JSON.stringify(messages)),
    warnings: []
  }));
  chatRoutes(env, { messages: JSON.parse(JSON.stringify(messages)) });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.user = { id: 'u1', name: 'Master' };
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'tavern' };
    app.characterCard = { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] };

    await app.openChat({ name: 'tavern' });
    assert.equal(app.savedMessages.length, 5);

    app.messages = app.messages.map((message, index) => (index === 2 ? withText(message, 'Changed.') : message));
    await app.persistChat();

    const first = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0];
    const firstBody = JSON.parse(first.body);
    assert.equal('messages' in firstBody, false);
    assert.equal(first.json.baseCount, 5);
    assert.deepEqual(first.json.ops.map(op => op.index), [2]);
    assert.equal(first.json.ops[0].delete, 1);
    assert.equal(messageDisplayText(first.json.ops[0].insert[0]), 'Changed.');
    assert.equal(messageDisplayText(app.savedMessages[2]), 'Changed.');

    app.messages = app.messages.filter((_, index) => index !== 1);
    await app.persistChat();

    const second = harness.requests('PUT', '/api/characters/iris/chats/tavern')[1];
    assert.equal(second.json.baseCount, 5);
    assert.deepEqual(second.json.ops, [{ index: 1, delete: 1, insert: [] }]);
  } finally {
    await harness.dispose();
  }
});

test('keeps the saved baseline from before the request settles', async () => {
  const env = createBrowserEnvironment();
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  let calls = 0;
  env.route('PUT', '/api/characters/iris/chats/tavern', async () => {
    calls += 1;
    if (calls === 1) await gate;
    return { revision: `r${calls + 1}` };
  });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [assistantText('Original.')];
    app.savedMessages = app.messages.slice();
    app.chatRevision = 'r1';

    const pending = app.persistChat();
    app.messages = [withText(app.messages[0], 'Mutated in flight.'), assistantText('Added in flight.')];
    release();
    await pending;

    assert.equal(app.savedMessages.length, 1);
    assert.equal(messageDisplayText(app.savedMessages[0]), 'Original.');

    await app.persistChat();

    const second = harness.requests('PUT', '/api/characters/iris/chats/tavern')[1];
    assert.equal(second.json.baseCount, 1);
    assert.equal(second.json.ops.length, 1);
    assert.equal(second.json.ops[0].index, 0);
    assert.equal(second.json.ops[0].delete, 1);
    assert.deepEqual(
      second.json.ops[0].insert.map(messageDisplayText),
      ['Mutated in flight.', 'Added in flight.']
    );
    assert.equal(app.savedMessages.length, 2);
  } finally {
    release();
    await harness.dispose();
  }
});

test('keeps the draft snapshot from before the create settles', async () => {
  const env = createBrowserEnvironment();
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  env.route('GET', '/api/characters/iris/chats', () => ({ chats: [] }));
  env.route('POST', '/api/characters/iris/chats', async () => {
    await gate;
    return { chat: { name: 'tavern', revision: 'r2', header: { name: 'Iris' }, warnings: [] } };
  });
  env.route('PUT', '/api/characters/iris/chats/tavern', () => ({ revision: 'r3' }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedChat = { ...app.selectedChat, draft: true };
    app.chatRevision = null;
    app.messages = [assistantText('Original.')];

    const pending = app.persistChat();
    app.messages = [withText(app.messages[0], 'Mutated in flight.'), assistantText('Added in flight.')];
    release();
    await pending;

    assert.equal(app.savedMessages.length, 1);
    assert.equal(messageDisplayText(app.savedMessages[0]), 'Original.');
    assert.equal(app.selectedChat.draft, false);

    await app.persistChat();
    const saved = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0];
    assert.equal(saved.json.baseCount, 1);
    assert.deepEqual(
      saved.json.ops[0].insert.map(messageDisplayText),
      ['Mutated in flight.', 'Added in flight.']
    );
  } finally {
    release();
    await harness.dispose();
  }
});

test('sends the full chat when there is no saved baseline or the save is forced', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [assistantText('One.')];

    await app.persistChat();
    const first = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0];
    assert.equal(first.json.messages.length, 1);
    assert.equal('ops' in first.json, false);

    app.messages = [withText(app.messages[0], 'Changed.')];
    await app.persistChat(app.messages, { force: true });
    const second = harness.requests('PUT', '/api/characters/iris/chats/tavern')[1];
    assert.equal(messageDisplayText(second.json.messages[0]), 'Changed.');
    assert.equal(second.json.force, true);
    assert.equal('ops' in second.json, false);
  } finally {
    await harness.dispose();
  }
});
