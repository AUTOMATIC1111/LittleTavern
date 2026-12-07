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

test('uses text completion continuation for impersonation', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [{
      id: 'raw',
      name: 'Raw',
      builtin: false,
      template: {
        name: 'Raw',
        input_sequence: 'U<',
        input_suffix: '>U',
        output_sequence: 'A<',
        output_suffix: '>A',
        wrap: false,
        macro: false
      }
    }],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' Hello.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.backends = [{ id: 'openai-text', kind: 'text' }];
  app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'txt';
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });

  try {
    const button = actionButtons.find(item => item.id === 'message-impersonate.button').component;
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && !harness.request('POST', '/api/generate'); attempt += 1) {
      await harness.settle();
    }
    const generation = harness.request('POST', '/api/generate');
    assert.ok(generation);
    assert.equal(generation.json.textContinuation, true);
    assert.equal(generation.json.messages.at(-1).role, 'user');
    assert.equal(generation.json.messages.at(-1).content, '');

    app.draftMessage = 'And then';
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && harness.requests('POST', '/api/generate').length < 2; attempt += 1) {
      await harness.settle();
    }
    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].json.textContinuation, true);
    assert.equal(requests[1].json.messages.at(-1).content, 'And then');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('opens a user turn directly after the previous message in text mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [{
      id: 'raw',
      name: 'Raw',
      builtin: false,
      template: {
        name: 'Raw',
        input_sequence: 'U<',
        input_suffix: '>U',
        output_sequence: 'A<',
        output_suffix: '>A',
        wrap: false,
        macro: false
      }
    }],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([{ type: 'done', finishReason: 'stop' }]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.backends = [{ id: 'openai-text', kind: 'text' }];
  app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'txt';
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });
  let promptText = '';
  handle.api.events.on('impersonateContext', payload => {
    if (payload.context?.promptText) promptText = payload.context.promptText;
  });

  try {
    const button = actionButtons.find(item => item.id === 'message-impersonate.button').component;
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && !promptText; attempt += 1) await harness.settle();
    assert.equal(promptText.includes('Write the next message as the user.'), false);
    assert.match(promptText, /A<Hello\.>AU<$/);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('does not duplicate an unsent draft in text mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [{
      id: 'raw',
      name: 'Raw',
      builtin: false,
      template: {
        name: 'Raw',
        input_sequence: 'U<',
        input_suffix: '>U',
        output_sequence: 'A<',
        output_suffix: '>A',
        wrap: false,
        macro: false
      }
    }],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([{ type: 'done', finishReason: 'stop' }]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.backends = [{ id: 'openai-text', kind: 'text' }];
  app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'txt';
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  app.draftMessage = 'And then';
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });
  let promptText = '';
  handle.api.events.on('impersonateContext', payload => {
    if (payload.context?.promptText) promptText = payload.context.promptText;
  });

  try {
    const button = actionButtons.find(item => item.id === 'message-impersonate.button').component;
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && !promptText; attempt += 1) await harness.settle();
    assert.equal(promptText.match(/And then/g)?.length, 1);
    assert.ok(promptText.endsWith('U<And then'));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps an unsent draft in impersonate instructions for chat completions', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([{ type: 'done', finishReason: 'stop' }]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.backends = [{ id: 'openai', kind: 'chat' }];
  app.providers = [{ id: 'chat', type: 'openai' }];
  app.activeProviderId = 'chat';
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  app.draftMessage = 'And then';
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });

  try {
    const button = actionButtons.find(item => item.id === 'message-impersonate.button').component;
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && !harness.request('POST', '/api/generate'); attempt += 1) await harness.settle();
    const generation = harness.request('POST', '/api/generate');
    assert.ok(generation);
    const instruction = generation.json.messages.find(message => message.content?.includes('Draft:\nAnd then'));
    assert.ok(instruction);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses assistant generation when user continuation is unsupported in text mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const rawTemplate = {
    name: 'Raw',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    wrap: false,
    macro: false,
    user_continuation_unsupported: true
  };
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [{ id: 'raw', name: 'Raw', builtin: false, template: rawTemplate }],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([{ type: 'done', finishReason: 'stop' }]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.backends = [{ id: 'openai-text', kind: 'text' }];
  app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'txt';
  app.instructTemplates = [{ id: 'raw', name: 'Raw', builtin: false, template: rawTemplate }];
  app.instructTemplateActiveId = 'raw';
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-impersonate', { name: 'Message Impersonate' });
  let promptText = '';
  handle.api.events.on('impersonateContext', payload => {
    if (payload.context?.promptText) promptText = payload.context.promptText;
  });

  try {
    const button = actionButtons.find(item => item.id === 'message-impersonate.button').component;
    button.methods.run.call({});
    for (let attempt = 0; attempt < 20 && !promptText; attempt += 1) await harness.settle();
    assert.match(promptText, /A<Hello\.>A/);
    assert.match(promptText, /U<Write the next message as the user\./);
    assert.match(promptText, />UA<$/);
    assert.equal(promptText.includes('>UU<'), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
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
