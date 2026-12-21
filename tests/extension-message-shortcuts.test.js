import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { extensionShortcuts, messageBodyRenderers, shortcutHandlers } from '../public/extension-core/registry.js';
import { messageExtensionValue } from '../public/message-view.js';
import { messageFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';

const SHORTCUTS = [
  ['message-continue', 'message-continue.continue-last', 'mod+alt+shift+enter'],
  ['message-copy', 'message-copy.copy-last', 'mod+alt+shift+c'],
  ['message-editing', 'message-editing.edit-last', 'mod+alt+shift+e'],
  ['message-impersonate', 'message-impersonate.impersonate', 'mod+alt+shift+i'],
  ['message-branch', 'message-branch.branch-last', 'mod+alt+shift+b'],
  ['message-ghost', 'message-ghost.ghost-last', 'mod+alt+shift+g'],
  ['message-context', 'message-context.context-last', 'mod+alt+shift+k'],
  ['phonon-voice', 'phonon-voice.read-last', 'mod+alt+shift+s']
];

test('message extensions declare and register default shortcuts', async () => {
  for (const [id, command, binding] of SHORTCUTS) {
    const harness = createAppHarness({ mount: false, environment: createBrowserEnvironment() });
    const handle = await setupExtension(harness, id, { name: id });
    try {
      const declared = extensionShortcuts.find(item => item.id === command);
      assert.ok(declared, `${id} did not declare ${command}`);
      assert.equal(declared.defaultBinding, binding);
      assert.equal(declared.category, 'Chat');
      assert.equal(declared.enabled, true);
      const handler = shortcutHandlers.get(command);
      assert.equal(typeof handler?.run, 'function', `${id} did not register ${command}`);
      assert.equal(typeof handler.when, 'function', `${id} did not gate ${command}`);
    } finally {
      await handle.close();
      await harness.dispose();
    }
  }
});

test('ghost shortcut toggles the newest message whatever its role', async () => {
  const harness = createAppHarness({ mount: false, environment: createBrowserEnvironment() });
  const app = prepareChat(harness);
  app.messages = [
    messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('One.')] }] }] }),
    userMessageFixture('Two.', { name: 'You' })
  ];
  chatRoutes(harness.env, { messages: app.messages });
  const handle = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    const handler = shortcutHandlers.get('message-ghost.ghost-last');
    assert.equal(handler.when(), true);
    await handler.run();
    assert.equal(messageExtensionValue(app.messages[0], 'message-ghost'), undefined);
    assert.equal(messageExtensionValue(app.messages[1], 'message-ghost')?.ghosted, true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('edit shortcut opens the newest message whatever its role', async () => {
  const harness = createAppHarness({ mount: false, environment: createBrowserEnvironment() });
  const app = prepareChat(harness);
  app.messages = [
    messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('One.')] }] }] }),
    userMessageFixture('Two.', { name: 'You' })
  ];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  try {
    const renderer = messageBodyRenderers.find(item => item.id === 'message-editing.body');
    assert.equal(renderer.when(null, 1), false);
    await shortcutHandlers.get('message-editing.edit-last').run();
    assert.equal(renderer.when(null, 0), false);
    assert.equal(renderer.when(null, 1), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
