import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';

function sessionEnvironment() {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/me', () => ({ user: { id: 'u1', name: 'Master' } }));
  env.route('GET', '/api/users', () => ({ users: [{ id: 'u1', name: 'Master' }] }));
  env.route('GET', '/api/ui-settings', () => ({
    settings: { autoLoadLastChat: false, characterPageSize: 20 },
    stored: true
  }));
  env.route('GET', '/api/context', () => ({ contexts: [{ name: 'default', context: null }], active: 'default' }));
  env.route('GET', '/api/tools', () => ({ tools: {} }));
  env.route('GET', '/api/characters', () => ({
    characters: [],
    personas: [],
    total: 0,
    allTotal: 0,
    page: 1,
    pageCount: 1
  }));
  return env;
}

test('loads a full session without a browser', async () => {
  const env = sessionEnvironment();
  const harness = createAppHarness({ environment: env });
  await harness.ready;
  await harness.settle();

  assert.equal(harness.app.user.id, 'u1');
  assert.equal(harness.app.loading, false);
  assert.equal(harness.app.error, '');
  assert.equal(harness.app.uiSettings.autoLoadLastChat, false);
  assert.ok(harness.request('GET', '/api/me'));
  assert.ok(harness.request('GET', '/api/tools'));
  assert.ok(harness.request('GET', '/api/characters'));
  assert.ok(env.requests.some(request => request.path === '/api/generate') === false);

  await harness.dispose();
});

test('sends a message and stores a streamed reply', async () => {
  const env = createBrowserEnvironment();
  let revision = 1;
  env.route('GET', '/api/tools', () => ({ tools: {} }));
  env.route('PUT', '/api/characters/iris/chats/tavern', () => ({ revision: `r${++revision}` }));
  env.route('GET', '/api/characters/iris/chats', () => ({ chats: [] }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'start', model: 'test-model' },
    { type: 'reasoning', text: 'She considers the radio.' },
    { type: 'delta', text: 'Hello ' },
    { type: 'delta', text: 'there.' },
    { type: 'done', finishReason: 'stop', usage: { prompt_tokens: 12, completion_tokens: 4 } }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'tavern' };
  app.chatRevision = 'r1';
  app.chatHeader = { name: 'Iris' };
  app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.' };
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Static hisses.', extra: {} }];
  app.draftMessage = 'Hello there';

  await app.sendMessage();
  await harness.settle();

  assert.equal(app.error, '');
  assert.equal(app.isGenerating, false);
  assert.deepEqual(app.messages.map(message => [message.is_user, message.mes]), [
    [false, 'Static hisses.'],
    [true, 'Hello there'],
    [false, 'Hello there.']
  ]);

  const reply = app.messages[2];
  assert.equal(app.openReasoning[2], undefined);
  assert.equal(app.isReasoningOpen(2), false);
  assert.equal(reply.extra.reasoning, 'She considers the radio.');
  assert.equal(reply.extra.model, 'test-model');
  assert.equal(reply.extra.finish_reason, 'stop');
  assert.deepEqual(reply.extra.usage, { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 });

  const saves = harness.requests('PUT', '/api/characters/iris/chats/tavern');
  assert.equal(saves.length, 2);
  assert.equal(saves[0].json.messages.length, 2);
  assert.equal(saves[1].json.messages.length, 3);

  const generation = harness.request('POST', '/api/generate');
  assert.ok(generation);
  assert.equal(generation.json.messages.at(-1).content, 'Hello there');

  await harness.dispose();
});
