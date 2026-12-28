import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { findSettingField } from '../public/setting-fields.js';
import { isFieldDisabled } from '../public/field-descriptors.js';
import { stripMessageLogprobTokens, projectLogprobStorage, trimLogprobMemory, currentLogprobStoragePolicy } from '../public/logprob-storage.js';
import { messageFixture, swipeFixture, textSegment, tokenFixture } from './support/message-fixtures.js';

function tokenMessage(id, text) {
  return messageFixture({
    id,
    swipes: [swipeFixture({
      speaker: { name: 'Iris' },
      rounds: [{
        segments: [textSegment(text, {
          tokens: [tokenFixture(text, -0.1, [{ token: text, logprob: -0.1 }])]
        })]
      }]
    })]
  });
}

function segmentTokens(message) {
  return message.swipes[0].rounds[0].segments[0].tokens;
}

function storedChat(messages) {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: JSON.parse(JSON.stringify(messages)),
    warnings: []
  }));
  chatRoutes(env, { messages: JSON.parse(JSON.stringify(messages)) });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  return { env, harness, app };
}

test('logprobs settings expose storage defaults and disable the recent count for all in chat', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });
  try {
    const storage = findSettingField('logprobs', 'storage');
    const recent = findSettingField('logprobs', 'recentMessages');
    assert.equal(storage.field.label, 'Storing logprobs');
    assert.deepEqual(storage.field.options.map(option => option.label), [
      'Only recent, in memory',
      'Only recent, on disk',
      'All, in chat'
    ]);
    assert.equal(storage.settings.applied.storage, 'memory');
    assert.equal(recent.field.label, 'Messages to keep logprobs for');
    assert.equal(recent.settings.applied.recentMessages, 20);
    assert.equal(isFieldDisabled(recent.field, recent.settings.draft), false);
    assert.deepEqual(currentLogprobStoragePolicy(), { mode: 'memory', recentMessages: 20 });

    recent.settings.setValue('storage', 'all');
    assert.equal(isFieldDisabled(recent.field, recent.settings.draft), true);
    await recent.settings.commitPath('storage');
    assert.deepEqual(currentLogprobStoragePolicy(), { mode: 'all', recentMessages: 20 });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('logprob storage projections strip only the requested token history', () => {
  const messages = ['one', 'two', 'three'].map((text, index) => tokenMessage(`m${index}`, text));

  const memory = projectLogprobStorage(messages, { mode: 'memory', recentMessages: 2 });
  assert.equal(memory.every(message => segmentTokens(message) === undefined), true);
  assert.equal(memory[2].swipes[0].rounds[0].segments[0].raw, 'three');

  const disk = projectLogprobStorage(messages, { mode: 'disk', recentMessages: 2 });
  assert.equal(segmentTokens(disk[0]), undefined);
  assert.deepEqual(segmentTokens(disk[1]).map(token => token.token), ['two']);
  assert.deepEqual(segmentTokens(disk[2]).map(token => token.token), ['three']);

  const trimmedMemory = trimLogprobMemory(messages, { mode: 'disk', recentMessages: 1 });
  assert.equal(segmentTokens(trimmedMemory[0]), undefined);
  assert.equal(segmentTokens(trimmedMemory[1]), undefined);
  assert.ok(Array.isArray(segmentTokens(trimmedMemory[2])));

  const all = projectLogprobStorage(messages, { mode: 'all', recentMessages: 1 });
  assert.equal(all, messages);
  assert.ok(Array.isArray(segmentTokens(all[0])));

  const stripped = stripMessageLogprobTokens(messages[1]);
  assert.equal(segmentTokens(stripped), undefined);
  assert.ok(Array.isArray(segmentTokens(messages[1])));
});

test('memory mode keeps recent logprobs in memory and writes none to the chat', async () => {
  const initial = [tokenMessage('m1', 'First.'), tokenMessage('m2', 'Second.')];
  const { harness, app } = storedChat(initial);
  const handle = await setupExtension(harness, 'logprobs', {
    name: 'Logprobs',
    storage: { storage: 'memory', recentMessages: 2 }
  });
  try {
    await app.openChat({ name: 'tavern' });
    assert.ok(Array.isArray(segmentTokens(app.messages[0])));
    assert.ok(Array.isArray(segmentTokens(app.messages[1])));
    assert.equal(projectLogprobStorage(app.messages, currentLogprobStoragePolicy())
      .every(message => segmentTokens(message) === undefined), true);

    await app.persistChat();
    const saved = harness.request('PUT', '/api/characters/iris/chats/tavern').json.messages;
    assert.equal(saved.some(message => segmentTokens(message) !== undefined), false);
    assert.ok(Array.isArray(segmentTokens(app.messages[1])));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('memory mode restores recent logprobs when returning to a chat in the same page session', async () => {
  const env = createBrowserEnvironment();
  let tavernMessages = [tokenMessage('m1', 'First.')];
  const otherMessages = [messageFixture({
    id: 'm2',
    swipes: [{ rounds: [{ segments: [textSegment('Other.')] }] }]
  })];
  let tavernRevision = 'r1';
  const respond = messages => () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: JSON.parse(JSON.stringify(messages)),
    warnings: []
  });
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    ...respond(tavernMessages)(),
    revision: tavernRevision
  }));
  env.route('GET', '/api/characters/iris/chats/other', respond(otherMessages));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'logprobs', {
    name: 'Logprobs',
    storage: { storage: 'memory', recentMessages: 2 }
  });
  try {
    await app.openChat({ name: 'tavern' });
    assert.deepEqual(segmentTokens(app.messages[0]).map(token => token.token), ['First.']);

    await app.openChat({ name: 'other' });
    assert.equal(segmentTokens(app.messages[0]), undefined);

    await app.openChat({ name: 'tavern' });
    assert.deepEqual(segmentTokens(app.messages[0]).map(token => token.token), ['First.']);
    assert.deepEqual(segmentTokens(app.messages[0])[0].alternatives, [{ token: 'First.', logprob: -0.1 }]);

    await app.openChat({ name: 'other' });
    tavernMessages = projectLogprobStorage(tavernMessages, { mode: 'memory' });
    tavernRevision = 'r2';
    await app.openChat({ name: 'tavern' });
    assert.equal(segmentTokens(app.messages[0]), undefined);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('disk mode keeps recent logprobs on disk and drops older ones', async () => {
  const initial = ['one', 'two', 'three'].map((text, index) => tokenMessage(`m${index}`, text));
  const { harness, app } = storedChat(initial);
  const handle = await setupExtension(harness, 'logprobs', {
    name: 'Logprobs',
    storage: { storage: 'disk', recentMessages: 2 }
  });
  try {
    await app.openChat({ name: 'tavern' });
    assert.equal(segmentTokens(app.messages[0]), undefined);
    assert.ok(Array.isArray(segmentTokens(app.messages[1])));
    assert.ok(Array.isArray(segmentTokens(app.messages[2])));

    await app.persistChat();
    const saved = harness.request('PUT', '/api/characters/iris/chats/tavern').json.messages;
    assert.equal(segmentTokens(saved[0]), undefined);
    assert.ok(Array.isArray(segmentTokens(saved[1])));
    assert.ok(Array.isArray(segmentTokens(saved[2])));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('all in chat mode keeps every stored token', async () => {
  const initial = ['one', 'two', 'three'].map((text, index) => tokenMessage(`m${index}`, text));
  const { harness, app } = storedChat(initial);
  const handle = await setupExtension(harness, 'logprobs', {
    name: 'Logprobs',
    storage: { storage: 'all', recentMessages: 1 }
  });
  try {
    await app.openChat({ name: 'tavern' });
    await app.persistChat();
    assert.equal(app.messages.every(message => Array.isArray(segmentTokens(message))), true);
    const saved = harness.request('PUT', '/api/characters/iris/chats/tavern').json.messages;
    assert.equal(saved.every(message => Array.isArray(segmentTokens(message))), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
