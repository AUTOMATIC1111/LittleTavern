import { textMessageFixture } from '../../../tests/support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { anchorItems } from '../../../public/extension-core/registry.js';
import { messageDisplayText } from '../../../public/message-view.js';

test('undoes and redoes chat snapshots', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const initial = [textMessageFixture('One.', { speaker: { name: 'Iris' } })];
  app.messages = initial;
  const handle = await setupExtension(harness, 'local-history', { name: 'Local History' });
  const actions = anchorItems.find(item => item.id === 'local-history.actions').component;

  try {
    handle.api.events.emit('chatOpened', { messages: initial, chat: app.chatInfo() });
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: initial, chat: app.chatInfo() });
    assert.equal(actions.computed.undoEnabled.call({}), false);

    const updated = [...initial, textMessageFixture('Two.', { name: 'Reader', role: 'user' })];
    app.messages = updated;
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: updated, chat: app.chatInfo() });
    assert.equal(actions.computed.undoEnabled.call({}), true);

    actions.methods.undo.call({});
    await harness.settle();
    assert.deepEqual(app.messages.map(message => messageDisplayText(message)), ['One.']);
    assert.equal(actions.computed.redoEnabled.call({}), true);

    actions.methods.redo.call({});
    await harness.settle();
    assert.deepEqual(app.messages.map(message => messageDisplayText(message)), ['One.', 'Two.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps undo history for chats opened in the session', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const first = [textMessageFixture('One.', { speaker: { name: 'Iris' } })];
  const updatedFirst = [...first, textMessageFixture('Two.', { name: 'Reader', role: 'user' })];
  const second = [textMessageFixture('Other.', { speaker: { name: 'Iris' } })];
  const updatedSecond = [...second, textMessageFixture('Reply.', { name: 'Reader', role: 'user' })];
  const chatA = { name: 'Chat A', characterId: 'iris' };
  const chatB = { name: 'Chat B', characterId: 'iris' };
  app.messages = first;
  const handle = await setupExtension(harness, 'local-history', { name: 'Local History' });
  const actions = anchorItems.find(item => item.id === 'local-history.actions').component;

  try {
    handle.api.events.emit('chatOpened', { messages: first, chat: chatA });
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: updatedFirst, chat: chatA });

    handle.api.events.emit('chatOpened', { messages: second, chat: chatB });
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: updatedSecond, chat: chatB });
    assert.equal(actions.computed.undoEnabled.call({}), true);

    handle.api.events.emit('chatOpened', { messages: updatedFirst, chat: chatA });
    assert.equal(actions.computed.undoEnabled.call({}), true);
    actions.methods.undo.call({});
    await harness.settle();
    assert.deepEqual(app.messages.map(message => messageDisplayText(message)), ['One.']);

    handle.api.events.emit('chatOpened', { messages: updatedSecond, chat: chatB });
    actions.methods.undo.call({});
    await harness.settle();
    assert.deepEqual(app.messages.map(message => messageDisplayText(message)), ['Other.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('reuses serialized text for unchanged messages when recording snapshots', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const chat = { name: 'Chat A', characterId: 'iris' };
  const initial = [textMessageFixture('One.', { speaker: { name: 'Iris' } }), textMessageFixture('Two.', { speaker: { name: 'Iris' } })];
  app.messages = initial;
  const handle = await setupExtension(harness, 'local-history', { name: 'Local History' });
  try {
    handle.api.events.emit('chatOpened', { messages: app.messages.slice(), chat });
    const updated = [{ ...initial[0], id: 'm_edited' }, initial[1]];
    app.messages = updated;
    const originalStringify = JSON.stringify;
    let stringified = 0;
    JSON.stringify = (...args) => {
      stringified += 1;
      return originalStringify.apply(JSON, args);
    };
    try {
      handle.api.events.emit('messagesChanged', { source: 'edit', messages: app.messages.slice(), chat });
    } finally {
      JSON.stringify = originalStringify;
    }
    assert.equal(stringified, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('resets history when the reopened chat no longer matches its saved messages', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const chat = { name: 'Chat A', characterId: 'iris' };
  const initial = [textMessageFixture('One.', { speaker: { name: 'Iris' } })];
  const updated = [...initial, textMessageFixture('Two.', { name: 'Reader', role: 'user' })];
  app.messages = initial;
  const handle = await setupExtension(harness, 'local-history', { name: 'Local History' });
  const actions = anchorItems.find(item => item.id === 'local-history.actions').component;

  try {
    handle.api.events.emit('chatOpened', { messages: initial, chat });
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: updated, chat });
    const changedOnDisk = [textMessageFixture('Changed elsewhere.', { speaker: { name: 'Iris' } })];
    handle.api.events.emit('chatOpened', { messages: changedOnDisk, chat });
    assert.equal(actions.computed.undoEnabled.call({}), false);
    assert.equal(actions.computed.redoEnabled.call({}), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
