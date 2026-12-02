import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons, anchorItems } from '../../../public/extension-core/registry.js';
import { registerTool } from '../../../public/extension-core/tools.js';

test('sets up message impersonate action and uses the core reasoning panel', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['message-impersonate.button']);
    assert.deepEqual(anchorItems.map(item => item.id), []);
    handle.api.events.emit('chatOpened', { messages: app.messages });

    const button = actionButtons[0].component;
    assert.equal(button.computed.disabled.call({}), false);

    const removeBlocker = handle.api.chat.registerBlocker({
      id: 'test.impersonate-blocker',
      when: () => true
    });
    assert.equal(button.computed.disabled.call({}), true);
    button.methods.run.call({});
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
    removeBlocker();
    assert.equal(button.computed.disabled.call({}), false);
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(anchorItems.length, 0);
  await harness.dispose();
});

test('sends enabled tools with tool_choice none during impersonation', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Hello.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { lookup: true };
  app.messages = [{ name: 'Master', is_user: true, is_system: false, send_date: 's0', mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });
  const unregister = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look up a record.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute() {
      return 'found';
    }
  });

  try {
    const button = actionButtons.find(item => item.id === 'message-impersonate.button').component;
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && !harness.request('POST', '/api/generate'); attempt += 1) {
      await harness.settle();
    }
    const generation = harness.request('POST', '/api/generate');
    assert.ok(generation);
    assert.deepEqual(generation.json.tools.map(tool => tool.function.name), ['lookup']);
    assert.equal(generation.json.tool_choice, 'none');
  } finally {
    await handle.close();
    unregister();
    await harness.dispose();
  }
});
