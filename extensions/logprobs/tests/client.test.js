import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { declareExtensionShortcuts, sidebarTabs } from '../../../public/extension-core/registry.js';

test('shows a placeholder token without alternatives as non-clickable', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const tokens = [
    { token: 'Hello', logprob: null, probability: null, alternatives: [] },
    { token: '!', logprob: -0.1, probability: 0.9, alternatives: [{ token: '!', logprob: -0.1, probability: 0.9 }] }
  ];
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: 'Hello!',
    extra: { logprobs: tokens },
    swipes: ['Hello!'],
    swipe_id: 0,
    swipe_info: [{ extra: { logprobs: tokens } }]
  }];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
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
      }
    };
    panel.methods.select.call(view, 0);
    assert.equal(view.selectedToken.token, 'Hello');
    assert.equal(view.canApply, false);
    const cells = panel.computed.cells.call(view);
    assert.equal(cells.length, 1);
    assert.equal(cells[0].token, 'Hello');
    assert.equal(cells[0].chosen, true);
    assert.equal(cells[0].label, 'Hello');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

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

test('redoes a continuation whose prefix is not a stored swipe', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' retry.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const tokens = [
    { token: 'The', prefix: true },
    { token: ' continued.', logprob: -0.01, probability: 0.99, alternatives: [{ token: ' continued.', logprob: -0.01, probability: 0.99 }] }
  ];
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: 'The continued.',
    extra: {
      logprobs: tokens,
      continueBase: 'The',
      rawResponse: ' continued.',
      reasoning: 'Old reasoning.',
      parts: [
        { type: 'text', text: 'The' },
        { type: 'reasoning', text: 'Old reasoning.' },
        { type: 'text', text: ' continued.' }
      ]
    },
    swipes: ['Ephemeral.', 'The continued.'],
    swipe_id: 1,
    swipe_info: [
      { extra: { logprobs: [{ token: 'Ephemeral.', logprob: -1, probability: 1 }] } },
      { extra: { logprobs: tokens } }
    ]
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
      get hasPrefix() {
        return panel.computed.hasPrefix.call(this);
      },
      get canRedo() {
        return panel.computed.canRedo.call(this);
      },
      redo: panel.methods.redo
    };

    assert.equal(view.canRedo, true);
    await view.redo();
    await harness.settle();

    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.ok(request.json.messages.some(message => message.role === 'assistant' && message.content === 'The'));
    assert.equal(request.json.messages.some(message => message.content === 'The continued.'), false);
    assert.deepEqual(JSON.parse(JSON.stringify(app.messages[0].swipes)), ['Ephemeral.', 'The continued.', 'The retry.']);
    assert.equal(app.messages[0].swipe_id, 2);
    assert.equal(app.messages[0].mes, 'The retry.');
    assert.equal(app.messages[0].extra.parts, undefined);
    assert.equal(app.messages[0].extra.reasoning, undefined);
  } finally {
    await disposeContinue?.();
    await logprobs.close();
    await harness.dispose();
  }
});

function toolCallMessageFixture() {
  const before = 'Sure — greetings! Rolling now:';
  const after = 'And... a 15. What next?';
  const tokens = [
    {
      token: 'Sure',
      logprob: -0.1,
      probability: 0.9,
      alternatives: [
        { token: 'Sure', logprob: -0.1, probability: 0.9 },
        { token: 'Okay', logprob: -1.1, probability: 0.1 }
      ]
    },
    { token: ' — greetings! Rolling now:', logprob: -0.2, probability: 0.8 },
    {
      token: 'And...',
      logprob: -0.2,
      probability: 0.8,
      alternatives: [
        { token: 'And...', logprob: -0.2, probability: 0.8 },
        { token: 'Well...', logprob: -1.4, probability: 0.2 }
      ]
    },
    { token: ' a 15.', logprob: -0.3, probability: 0.7 },
    { token: ' What next?', logprob: -0.2, probability: 0.8 }
  ];
  const raw = `${before}${after}`;
  const parts = [
    { type: 'reasoning', text: 'Old reasoning.' },
    { type: 'text', text: before },
    {
      type: 'tool',
      callId: 'call_1',
      name: 'roll',
      arguments: '{"roll":"1d20"}',
      result: '15',
      display: 'Rolled 15',
      error: ''
    },
    { type: 'reasoning', text: 'More reasoning.' },
    { type: 'text', text: after }
  ];
  return {
    before,
    after,
    tokens,
    message: {
      name: 'Iris',
      is_user: false,
      is_system: false,
      send_date: 's0',
      mes: raw,
      extra: { logprobs: tokens, reasoning: 'Old reasoning.', parts },
      swipes: [raw],
      swipe_id: 0,
      swipe_info: [{ extra: { logprobs: tokens, parts } }]
    }
  };
}

async function setupToolLogprobsHarness(harness, env) {
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' then.' },
    { type: 'done', finishReason: 'stop' }
  ]));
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
  return { logprobs, disposeContinue };
}

async function chooseToolToken({ tokenIndex, replacementToken }) {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const fixture = toolCallMessageFixture();
  app.messages = [
    { name: 'Auto', is_user: true, is_system: false, send_date: 's0', mes: 'Roll please.', extra: {} },
    fixture.message
  ];
  const { logprobs, disposeContinue } = await setupToolLogprobsHarness(harness, env);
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
    panel.methods.select.call(view, tokenIndex);
    const replacement = panel.computed.cells.call(view).find(cell => cell.token === replacementToken);
    assert.ok(replacement);
    await view.choose(replacement);
    await harness.settle();
    return {
      app,
      fixture,
      request: harness.request('POST', '/api/generate')
    };
  } finally {
    await disposeContinue?.();
    await logprobs.close();
    await harness.dispose();
  }
}

test('replacing a logprobs token before a tool call drops the old tool round', async () => {
  const { app, fixture, request } = await chooseToolToken({ tokenIndex: 0, replacementToken: 'Okay' });
  assert.ok(request);
  assert.ok(request.json.messages.some(message => message.role === 'assistant' && message.content === 'Okay'));
  assert.equal(request.json.messages.some(message => message.role === 'tool'), false);
  assert.equal(request.json.messages.some(message => Array.isArray(message.tool_calls)), false);
  assert.equal(request.json.messages.some(message => typeof message.content === 'string' && message.content.includes('Rolling now')), false);
  assert.equal(app.messages[1].mes, 'Okay then.');
  assert.equal(app.messages[1].extra.parts, undefined);
  assert.equal(app.messages[1].mes.includes(fixture.after), false);
});

test('replacing a logprobs token after a tool call keeps the tool round and cuts only the trailing text', async () => {
  const { app, fixture, request } = await chooseToolToken({ tokenIndex: 2, replacementToken: 'Well...' });
  assert.ok(request);
  const messages = request.json.messages;
  const assistantTool = messages.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
  assert.ok(assistantTool);
  assert.equal(assistantTool.content, fixture.before);
  assert.equal(assistantTool.tool_calls[0].function.name, 'roll');
  assert.ok(messages.some(message => message.role === 'tool' && message.content === '15'));
  assert.ok(messages.some(message => message.role === 'assistant' && message.content === 'Well...'));
  assert.equal(messages.some(message => typeof message.content === 'string' && (
    message.content.includes('And...') || message.content.includes('What next?')
  )), false);
  const message = app.messages[1];
  assert.equal(message.mes, `${fixture.before}Well... then.`);
  const textParts = (message.extra.parts || []).filter(part => part.type === 'text').map(part => part.text).join('');
  assert.equal(textParts, message.mes);
  assert.ok((message.extra.parts || []).some(part => part.type === 'tool' && part.name === 'roll'));
  assert.equal(message.mes.includes(fixture.after), false);
});

test('cuts stored inline speaker parts and keeps speaker tags when continuing a group message', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  env.route('PUT', '/api/characters/alice/chats/tavern', () => ({ revision: 'r2' }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' answers.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const prefix = '<speaker>Lislei</speaker>\n"Lislei Vaelen."\n\n<speaker>Seraphina</speaker>\n"';
  const raw = `${prefix}Shadowfangs."`;
  const tokens = [
    { token: prefix, logprob: -0.1, probability: 0.9, alternatives: [{ token: prefix, logprob: -0.1, probability: 0.9 }] },
    {
      token: 'Shadowfangs."',
      logprob: -0.1,
      probability: 0.5,
      alternatives: [
        { token: 'Shadowfangs."', logprob: -0.1, probability: 0.5 },
        { token: 'Auto', logprob: -1.5, probability: 0.3 }
      ]
    }
  ];
  app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
  app.characterCard = { id: 'alice', name: 'Alice', description: 'The host.' };
  app.chatHeader = {
    chat_metadata: {
      group: {
        characters: [
          { id: 'seraphina', name: 'Seraphina' },
          { id: 'lislei', name: 'Lislei' }
        ]
      }
    }
  };
  app.groupCards = {
    seraphina: { id: 'seraphina', name: 'Seraphina', description: 'Guardian.', hasAvatar: false, avatarUrl: null },
    lislei: { id: 'lislei', name: 'Lislei', description: 'Apprentice.', hasAvatar: false, avatarUrl: null }
  };
  app.messages = [{
    name: 'Lislei',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: raw,
    extra: {
      logprobs: tokens,
      parts: [
        { type: 'text', text: raw },
        { type: 'tool', inline: true, hidden: true, name: 'speaker', arguments: '{"name":"Lislei"}' },
        { type: 'tool', inline: true, hidden: true, name: 'speaker', arguments: '{"name":"Seraphina"}' }
      ]
    },
    swipes: [raw],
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

    panel.methods.select.call(view, 1);
    const replacement = panel.computed.cells.call(view).find(cell => cell.token === 'Auto');
    await view.choose(replacement);
    await harness.settle();

    const request = harness.request('POST', '/api/generate');
    const expected = `${prefix}Auto`;
    const assistant = request.json.messages.find(message => (
      message.role === 'assistant' && typeof message.content === 'string' && message.content.includes('<speaker>Seraphina</speaker>')
    ));
    assert.ok(assistant);
    assert.equal(assistant.content, expected);
    assert.equal(JSON.stringify(request.json.messages).includes('Shadowfangs'), false);
    assert.ok(request.json.messages.some(message => (
      typeof message.content === 'string' && message.content.includes('Current speaker: Seraphina')
    )));
    assert.equal(app.messages[0].mes, `${expected} answers.`);
    assert.equal(app.messages[0].extra.parts, undefined);
  } finally {
    await disposeContinue?.();
    await logprobs.close();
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
