import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';

function chatMessages() {
  return Array.from({ length: 5 }, (_, index) => ({
    name: index % 2 === 0 ? 'Iris' : 'Master',
    is_user: index % 2 === 1,
    is_system: false,
    mes: `Message ${index}`,
    send_date: `s${index}`,
    extra: {}
  }));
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

    app.messages[2].mes = 'Changed.';
    await app.persistChat();

    const first = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0];
    const firstBody = JSON.parse(first.body);
    assert.equal('messages' in firstBody, false);
    assert.equal(first.json.baseCount, 5);
    assert.deepEqual(first.json.ops.map(op => op.index), [2]);
    assert.equal(first.json.ops[0].delete, 1);
    assert.equal(first.json.ops[0].insert[0].mes, 'Changed.');
    assert.equal(app.savedMessages[2].mes, 'Changed.');

    app.messages.splice(1, 1);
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
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Original.', extra: {} }];
    app.savedMessages = JSON.parse(JSON.stringify(app.messages));
    app.chatRevision = 'r1';

    const pending = app.persistChat();
    app.messages[0].mes = 'Mutated in flight.';
    app.messages.push({ name: 'Iris', is_user: false, is_system: false, mes: 'Added in flight.', extra: {} });
    release();
    await pending;

    assert.equal(app.savedMessages.length, 1);
    assert.equal(app.savedMessages[0].mes, 'Original.');

    await app.persistChat();

    const second = harness.requests('PUT', '/api/characters/iris/chats/tavern')[1];
    assert.equal(second.json.baseCount, 1);
    assert.equal(second.json.ops.length, 1);
    assert.equal(second.json.ops[0].index, 0);
    assert.equal(second.json.ops[0].delete, 1);
    assert.deepEqual(
      second.json.ops[0].insert.map(message => message.mes),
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
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Original.', extra: {} }];

    const pending = app.persistChat();
    app.messages[0].mes = 'Mutated in flight.';
    app.messages.push({ name: 'Iris', is_user: false, is_system: false, mes: 'Added in flight.', extra: {} });
    release();
    await pending;

    assert.equal(app.savedMessages.length, 1);
    assert.equal(app.savedMessages[0].mes, 'Original.');
    assert.equal(app.selectedChat.draft, false);

    await app.persistChat();
    const saved = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0];
    assert.equal(saved.json.baseCount, 1);
    assert.deepEqual(
      saved.json.ops[0].insert.map(message => message.mes),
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
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'One.', extra: {} }];

    await app.persistChat();
    const first = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0];
    assert.equal(first.json.messages.length, 1);
    assert.equal('ops' in first.json, false);

    app.messages[0].mes = 'Changed.';
    await app.persistChat(app.messages, { force: true });
    const second = harness.requests('PUT', '/api/characters/iris/chats/tavern')[1];
    assert.equal(second.json.messages[0].mes, 'Changed.');
    assert.equal(second.json.force, true);
    assert.equal('ops' in second.json, false);
  } finally {
    await harness.dispose();
  }
});
