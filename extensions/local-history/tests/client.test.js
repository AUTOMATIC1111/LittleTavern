import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { anchorItems } from '../../../public/extension-core/registry.js';

test('undoes and redoes chat snapshots', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const initial = [{ name: 'Iris', is_user: false, is_system: false, mes: 'One.', extra: {} }];
  app.messages = initial;
  const handle = await setupExtension(harness, 'local-history', { name: 'Local History' });
  const actions = anchorItems.find(item => item.id === 'local-history.actions').component;

  try {
    handle.api.events.emit('chatOpened', { messages: initial, chat: app.chatInfo() });
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: initial, chat: app.chatInfo() });
    assert.equal(actions.computed.undoEnabled.call({}), false);

    const updated = [...initial, { name: 'Reader', is_user: true, is_system: false, mes: 'Two.', extra: {} }];
    app.messages = updated;
    handle.api.events.emit('messagesChanged', { source: 'extension', messages: updated, chat: app.chatInfo() });
    assert.equal(actions.computed.undoEnabled.call({}), true);

    actions.methods.undo.call({});
    await harness.settle();
    assert.deepEqual(app.messages.map(message => message.mes), ['One.']);
    assert.equal(actions.computed.redoEnabled.call({}), true);

    actions.methods.redo.call({});
    await harness.settle();
    assert.deepEqual(app.messages.map(message => message.mes), ['One.', 'Two.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
