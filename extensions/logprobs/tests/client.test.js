import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { declareExtensionShortcuts, sidebarTabs } from '../../../public/extension-core/registry.js';

test('applies a logprobs alternative and continues through the API', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const alternatives = [
    { token: 'Ephemeral', logprob: -0.1, probability: 0.5 },
    { token: 'The', logprob: -1.5, probability: 0.3 }
  ];
  const tokens = [
    { token: 'Ephemeral', logprob: -0.1, probability: 0.5, alternatives },
    { token: '.', logprob: -0.01, probability: 0.99, alternatives: [{ token: '.', logprob: -0.01, probability: 0.99 }] }
  ];
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: 'Ephemeral.',
    extra: { logprobs: tokens },
    swipes: ['Ephemeral.'],
    swipe_id: 0,
    swipe_info: [{ extra: { logprobs: tokens } }]
  }];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const runs = [];
    handle.api.continuation.register(options => {
      runs.push(options);
    });

    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = {
      get tokens() {
        return panel.computed.tokens.call(this);
      },
      get selectedToken() {
        return panel.computed.selectedToken.call(this);
      },
      get canApply() {
        return panel.computed.canApply.call(this);
      },
      choose: panel.methods.choose
    };

    panel.methods.select.call(view, 0);
    const cells = panel.computed.cells.call(view);
    const replacement = cells.find(cell => !cell.chosen && !cell.others);
    assert.equal(replacement.token, 'The');
    assert.equal(view.canApply, true);

    await view.choose(replacement);
    assert.equal(app.messages.length, 1);
    assert.equal(app.messages[0].mes, 'The');
    assert.deepEqual(JSON.parse(JSON.stringify(app.messages[0].swipes)), ['Ephemeral.']);
    assert.equal(app.messages[0].swipe_id, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(app.messages[0].extra.logprobs)).map(token => token.token), ['Ephemeral', '.']);
    assert.deepEqual(runs, [{ source: 'logprobs' }]);

    const saved = harness.request('PUT', '/api/characters/iris/chats/tavern');
    assert.ok(saved);
    assert.equal(saved.json.messages[0].mes, 'The');
    assert.deepEqual(saved.json.messages[0].swipes, ['Ephemeral.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('redoes a continued logprobs message from its prefix swipe', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const tokens = [
    { token: 'Ephemeral', prefix: true },
    {
      token: '.',
      logprob: -0.01,
      probability: 0.99,
      alternatives: [{ token: '.', logprob: -0.01, probability: 0.99 }]
    }
  ];
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: 'Ephemeral.',
    extra: { logprobs: tokens },
    swipes: ['Ephemeral', 'Ephemeral.'],
    swipe_id: 1,
    swipe_info: [
      { extra: { logprobs: [{ token: 'Ephemeral', logprob: -1, probability: 1 }] } },
      { extra: { logprobs: tokens } }
    ]
  }];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const runs = [];
    handle.api.continuation.register(options => {
      runs.push(options);
    });

    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = {
      get hasPrefix() {
        return panel.computed.hasPrefix.call(this);
      },
      get canRedo() {
        return panel.computed.canRedo.call(this);
      },
      redo: panel.methods.redo
    };

    assert.equal(view.hasPrefix, true);
    assert.equal(view.canRedo, true);
    await view.redo();

    assert.equal(app.messages[0].swipe_id, 0);
    assert.equal(app.messages[0].mes, 'Ephemeral');
    assert.deepEqual(runs, [{ source: 'logprobs-redo' }]);
    assert.ok(harness.request('PUT', '/api/characters/iris/chats/tavern'));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('continues from a chosen logprob without replacing the original swipe', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const original = 'Ephemeral.';
  const alternatives = [
    { token: 'Ephemeral', logprob: -0.1, probability: 0.5 },
    { token: 'The', logprob: -1.5, probability: 0.3 }
  ];
  const tokens = [
    { token: 'Ephemeral', logprob: -0.1, probability: 0.5, alternatives },
    { token: '.', logprob: -0.01, probability: 0.99, alternatives: [{ token: '.', logprob: -0.01, probability: 0.99 }] }
  ];
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: original,
    extra: { logprobs: tokens },
    swipes: [original],
    swipe_id: 0,
    swipe_info: [{ extra: { logprobs: tokens } }]
  }];
  const logprobs = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });
  declareExtensionShortcuts([{
    id: 'message-continue',
    name: 'Message Continue',
    enabled: true,
    shortcuts: [{ id: 'continue-last', label: 'Continue last message', description: '', defaultBinding: '' }]
  }]);
  const continueModule = await import('../../message-continue/client.js');
  const disposeContinue = await continueModule.setup(logprobs.api, {
    id: 'message-continue',
    name: 'Message Continue',
    description: '',
    version: '1.0.0'
  });

  try {
    logprobs.api.events.emit('chatOpened', { messages: app.messages });
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = {
      get tokens() {
        return panel.computed.tokens.call(this);
      },
      get selectedToken() {
        return panel.computed.selectedToken.call(this);
      },
      get canApply() {
        return panel.computed.canApply.call(this);
      },
      choose: panel.methods.choose
    };

    panel.methods.select.call(view, 0);
    const replacement = panel.computed.cells.call(view).find(cell => cell.token === 'The');
    await view.choose(replacement);
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.swipes[0], original);
    assert.equal(message.swipes.length, 2);
    assert.equal(message.swipes[1], 'The continued.');
    assert.equal(message.mes, 'The continued.');
    assert.equal(message.swipe_id, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(message.swipe_info[0].extra.logprobs)).map(token => token.token), ['Ephemeral', '.']);
  } finally {
    await disposeContinue?.();
    await logprobs.close();
    await harness.dispose();
  }
});
