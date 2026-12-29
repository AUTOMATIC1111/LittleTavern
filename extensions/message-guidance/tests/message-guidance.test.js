import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from 'vue';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons, anchorItems, contextBlocks, contextPrompts, flushHandlers, promptTransforms, settingsPanels } from '../../../public/extension-core/registry.js';
import { createDefaultContext } from '../../../public/context.js';
import { messageExtensionValue } from '../../../public/message-view.js';
import { messageFixture, textSegment, userMessageFixture } from '../../../tests/support/message-fixtures.js';
import {
  DEFAULT_AFTER,
  DEFAULT_BEFORE,
  GUIDANCE_BLOCK_ID,
  VISIBILITY_SETTING,
  guidanceTargetIndex,
  lastConversationIndex,
  normalizeGuidance,
  storedGuidance,
  wrapGuidance
} from '../client.js';

function assistant(guidance = '', sendDate = 's1') {
  return messageFixture({
    createdAt: sendDate,
    swipes: [{ speaker: { name: 'Iris' }, createdAt: sendDate, rounds: [{ segments: [textSegment('Hello.')] }] }],
    ...(guidance ? { extensions: { 'message-guidance': { guidance } } } : {})
  });
}

function user(mes = 'Hi.', sendDate = 's2') {
  return userMessageFixture(mes, { name: 'Reader', createdAt: sendDate });
}

function systemMessage(text = 'A note.', sendDate = 's3') {
  return messageFixture({
    role: 'system',
    createdAt: sendDate,
    swipes: [{ createdAt: sendDate, rounds: [{ segments: [textSegment(text)] }] }]
  });
}

function fieldItem() {
  return anchorItems.find(item => item.id === 'message-guidance.field');
}

function inlineFieldItem() {
  return anchorItems.find(item => item.id === 'message-guidance.field.inline');
}

function toggleItem() {
  return actionButtons.find(item => item.id === 'message-guidance.toggle');
}

function sendEvent(api, app, messages) {
  api.events.emit('messagesChanged', {
    source: 'test',
    messages,
    chat: app.chatInfo()
  });
}

test('normalizes guidance helpers', () => {
  assert.equal(normalizeGuidance('  be bolder  '), 'be bolder');
  assert.equal(normalizeGuidance(null), '');
  assert.equal(storedGuidance(assistant('  go  ')), 'go');
  assert.equal(wrapGuidance('[OOC: ', ']', ' go '), '[OOC: go]');
  assert.equal(wrapGuidance('[', ']', '   '), '');
  assert.equal(lastConversationIndex([user('a'), assistant(), systemMessage(), systemMessage()]), 1);
  assert.equal(lastConversationIndex([]), -1);
});

test('finds the assistant message that receives guidance', () => {
  assert.equal(guidanceTargetIndex([assistant(), user()]), 0);
  assert.equal(guidanceTargetIndex([user(), assistant()]), 1);
  assert.equal(guidanceTargetIndex([assistant(), systemMessage(), user()]), 0);
  assert.equal(guidanceTargetIndex([assistant(), user(), user()]), -1);
  assert.equal(guidanceTargetIndex([user()]), -1);
  assert.equal(guidanceTargetIndex([]), -1);
});

test('registers the field, context block, flush, and settings', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    assert.deepEqual(anchorItems.map(item => item.id), ['message-guidance.field', 'message-guidance.field.inline']);
    assert.equal(anchorItems[0].anchor, 'chat.messages.after');
    assert.equal(anchorItems[1].anchor, 'message.body.after');
    assert.doesNotThrow(() => compile(anchorItems[0].component.template));
    assert.match(anchorItems[0].component.template, /v-if="expanded"/);
    assert.doesNotMatch(anchorItems[0].component.template, /is-hidden/);
    assert.deepEqual(actionButtons.map(item => item.id), ['message-guidance.toggle']);
    assert.equal(actionButtons[0].scope, 'last');
    assert.equal(actionButtons[0].defaultPlacement, 'message');
    assert.equal(actionButtons[0].label, 'OOC guidance');
    assert.deepEqual(contextBlocks.map(item => item.id), [GUIDANCE_BLOCK_ID]);
    const block = contextBlocks[0];
    assert.equal(block.removable, false);
    assert.equal(block.wrapper, true);
    assert.equal(block.mergeText, true);
    assert.equal(block.role, 'user');
    assert.equal(block.before, DEFAULT_BEFORE);
    assert.equal(block.after, DEFAULT_AFTER);
    assert.equal(block.place, 'afterKind');
    assert.equal(block.afterKind, 'input');
    assert.equal(block.renderNote, 'Rendered from the OOC guidance stored on the nearest character message.');
    assert.equal(block.inactive({ chat: app.chatInfo(), mode: 'generation' }), 'No guidance for the next reply');
    assert.deepEqual(contextPrompts.map(item => item.id), []);
    assert.deepEqual(promptTransforms.map(item => item.id), []);
    assert.deepEqual(flushHandlers.map(item => item.id), ['message-guidance.flush']);
    assert.equal(settingsPanels.length, 1);
    assert.equal(settingsPanels[0].id, 'extension:message-guidance');
    assert.equal(settingsPanels[0].category, 'chat');
    assert.equal(settingsPanels[0].fields.length, 1);
    assert.equal(settingsPanels[0].fields[0].type, 'enum');
    assert.equal(settingsPanels[0].fields[0].control, 'segmented');
    assert.deepEqual(settingsPanels[0].fields[0].options.map(option => option.label), ['Shown', 'Hidden']);
  } finally {
    await handle.close();
    await harness.dispose();
  }

  assert.equal(anchorItems.length, 0);
  assert.equal(actionButtons.length, 0);
  assert.equal(contextBlocks.length, 0);
  assert.equal(contextPrompts.length, 0);
  assert.equal(promptTransforms.length, 0);
  assert.equal(flushHandlers.length, 0);
});

test('inserts the undeletable guidance block after the input', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.contextDoc = createDefaultContext();
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    app.ensureContextBlocks(app.contextDoc);
    const kinds = app.contextDoc.blocks.map(block => block.kind);
    const inputIndex = kinds.indexOf('input');
    const blockIndex = kinds.indexOf(GUIDANCE_BLOCK_ID);
    assert.ok(inputIndex >= 0);
    assert.equal(blockIndex, inputIndex + 1);
    const block = app.contextDoc.blocks[blockIndex];
    assert.equal(app.contextBlockRemovable(block), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('saves the field into the assistant message before sending', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [assistant()];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    sendEvent(handle.api, app, app.messages);
    const field = fieldItem();
    const toggle = toggleItem();
    assert.equal(toggle.when({ index: 0 }), true);
    assert.equal(field.when(), true);
    assert.equal(field.component.computed.expanded.call({}), false);

    toggle.component.methods.toggle();
    assert.equal(field.component.computed.expanded.call({}), true);
    assert.equal(field.component.computed.text.call({}), '');

    field.component.methods.onInput({ target: { value: '  be bolder  ' } });
    await app.runExtensionFlushes();
    await harness.settle();

    assert.equal(messageExtensionValue(app.messages[0], 'message-guidance')?.guidance, 'be bolder');
    const saves = env.requests.filter(request => (
      request.method === 'PUT' && request.path === '/api/characters/iris/chats/tavern'
    ));
    assert.equal(saves.length, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('renders stored guidance as a context block', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.providers = [{ id: 'test', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'test';
  app.contextDoc = createDefaultContext();
  app.messages = [assistant('be bolder'), user('Hi there.')];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    app.ensureContextBlocks(app.contextDoc);
    const block = app.contextDoc.blocks.find(item => item.kind === GUIDANCE_BLOCK_ID);
    assert.ok(block);
    block.before = '<guide> ';
    block.after = ' </guide>';

    const generation = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(generation.messages.at(-1).role, 'user');
    assert.equal(generation.messages.at(-1).content, '<guide> be bolder </guide>');
    assert.ok(generation.messages.some(message => message.content === 'Hi there.'));

    const inspect = await app.assemblePrompt({ mode: 'inspect' });
    assert.equal(inspect.messages.at(-1).content, '<guide> be bolder </guide>');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses the nearest assistant message and ignores consecutive user messages', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.providers = [{ id: 'test', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'test';
  app.messages = [assistant('be bolder'), systemMessage(), user('Hi there.')];
  app.contextDoc = createDefaultContext();
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    app.ensureContextBlocks(app.contextDoc);
    const withNote = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(withNote.messages.at(-1).content, '[OOC: be bolder]');

    app.messages = [assistant('be bolder'), user('First.'), user('Second.')];
    const consecutive = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(consecutive.messages.at(-1).content, 'Second.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('shows the field by default when the setting is Shown', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [assistant()];
  const handle = await setupExtension(harness, 'message-guidance', {
    name: 'Message guidance',
    storage: { [VISIBILITY_SETTING]: 'shown' }
  });

  try {
    sendEvent(handle.api, app, app.messages);
    assert.equal(fieldItem().when(), true);
    assert.equal(fieldItem().component.computed.expanded.call({}), true);
    assert.equal(toggleItem().component.computed.expanded.call({}), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('toggles visibility per message, not across messages or chats', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const first = assistant('', 's1');
  app.messages = [first];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    sendEvent(handle.api, app, app.messages);
    const field = fieldItem();
    const toggle = toggleItem();
    assert.equal(field.component.computed.expanded.call({}), false);

    toggle.component.methods.toggle();
    assert.equal(field.component.computed.expanded.call({}), true);

    app.messages = [first, user('Hi there.'), assistant('', 's2')];
    sendEvent(handle.api, app, app.messages);
    assert.equal(field.component.computed.expanded.call({}), false);

    toggle.component.methods.toggle();
    assert.equal(field.component.computed.expanded.call({}), true);

    app.messages = [first];
    sendEvent(handle.api, app, app.messages);
    assert.equal(field.component.computed.expanded.call({}), true);

    app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'other chat' };
    sendEvent(handle.api, app, [first]);
    assert.equal(field.component.computed.expanded.call({}), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('does not repeat stored guidance in later requests', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.contextDoc = createDefaultContext();
  app.messages = [
    assistant('be bolder', 's1'),
    user('Hi there.'),
    assistant('', 's3'),
    user('Next.', 's4')
  ];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    app.ensureContextBlocks(app.contextDoc);
    const built = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(built.messages.at(-1).content, 'Next.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('moves the field before the last user message and toggles it from there', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [assistant('', 's1'), user('Hi there.')];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    sendEvent(handle.api, app, app.messages);
    const field = fieldItem();
    const inline = inlineFieldItem();
    const toggle = toggleItem();

    assert.equal(field.when(), false);
    assert.equal(inline.when({ index: 0 }), true);
    assert.equal(inline.when({ index: 1 }), false);
    assert.equal(toggle.when({ index: 1 }), true);
    assert.equal(toggle.when({ index: 0 }), false);
    assert.equal(inline.component.computed.inline.call({}), true);
    assert.equal(inline.component.computed.active.call({}), true);
    assert.equal(inline.component.computed.expanded.call({}), false);

    toggle.component.methods.toggle();
    assert.equal(inline.component.computed.expanded.call({}), true);

    app.messages = [assistant('', 's1'), systemMessage(), user('Hi there.')];
    sendEvent(handle.api, app, app.messages);
    assert.equal(inline.when({ index: 0 }), true);
    assert.equal(toggle.when({ index: 2 }), true);

    app.messages = [assistant('', 's1'), user('First.'), user('Second.')];
    sendEvent(handle.api, app, app.messages);
    assert.equal(inline.when({ index: 0 }), false);
    assert.equal(toggle.when({ index: 2 }), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps the field and its text when a user message follows the target', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [assistant('be bolder')];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });

  try {
    sendEvent(handle.api, app, app.messages);
    const field = fieldItem();
    assert.equal(field.when(), true);
    assert.equal(field.component.computed.expanded.call({}), true);
    assert.equal(field.component.computed.text.call({}), 'be bolder');

    app.messages = [assistant('be bolder'), user('Hi there.')];
    sendEvent(handle.api, app, app.messages);
    assert.equal(field.when(), false);
    assert.equal(inlineFieldItem().when({ index: 0 }), true);
    assert.equal(field.component.computed.expanded.call({}), true);
    assert.equal(field.component.computed.active.call({}), true);
    assert.equal(field.component.computed.text.call({}), 'be bolder');

    app.messages = [assistant('be bolder')];
    sendEvent(handle.api, app, app.messages);
    assert.equal(field.when(), true);
    assert.equal(field.component.computed.expanded.call({}), true);
    assert.equal(field.component.computed.active.call({}), true);
    assert.equal(field.component.computed.text.call({}), 'be bolder');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
