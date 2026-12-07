import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons } from '../../../public/extension-core/registry.js';
import { registerTool } from '../../../public/extension-core/tools.js';
import { setup as setupEndChat } from '../../tool-endchat/client.js';

test('disables continue while a chat blocker is active', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const button = actionButtons.find(item => item.id === 'message-continue.button').component;
    assert.equal(button.computed.disabled.call({}), false);

    const removeBlocker = handle.api.chat.registerBlocker({
      id: 'test.continue-blocker',
      when: () => true
    });
    assert.equal(button.computed.disabled.call({}), true);
    button.methods.run.call({});
    await handle.api.continuation.run();
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
    removeBlocker();
    assert.equal(button.computed.disabled.call({}), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps tools unavailable when continuing a user message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Continue.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { lookup: true };
  app.messages = [{ name: 'Master', is_user: true, is_system: false, send_date: 's0', mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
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
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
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

test('runs tools and stores their parts when continuing a character message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-lookup', path: '/images/img-lookup', mime: 'image/png', width: 4, height: 5 }
  }));
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_lookup', name: 'lookup', argumentsDelta: '{"topic":"tavern"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: ' Continued.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { lookup: true };
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, send_date: 's0', mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const executions = [];
  const unregister = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look up a record.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute(args, context) {
      executions.push({ args, context });
      return {
        content: 'found',
        images: [{ base64: 'AAECAw==', mime: 'image/png', width: 4, height: 5 }]
      };
    }
  });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].json.tools.map(tool => tool.function.name), ['lookup']);
    assert.equal(requests[0].json.tool_choice, 'auto');
    assert.match(requests[0].json.messages.at(-1).content, /use tools in the continuation/);
    const toolMessage = requests[1].json.messages.find(message => message.role === 'tool');
    assert.equal(toolMessage.content, 'found');
    assert.deepEqual(executions[0].args, { topic: 'tavern' });
    assert.equal(executions[0].context.callId, 'call_lookup');

    const message = app.messages[0];
    assert.equal(message.mes, 'Hello. Continued.');
    const toolPart = message.extra.parts.find(part => part.type === 'tool');
    assert.equal(toolPart.callId, 'call_lookup');
    assert.equal(toolPart.result, 'found');
    assert.equal(message.extra.parts[0].text, 'Hello.');
    assert.equal(message.extra.parts.at(-1).text, ' Continued.');
    assert.deepEqual(message.extra.promptContext.tools.map(tool => tool.function.name), ['lookup']);
    assert.equal(message.extra.images[0].id, 'img-lookup');
    assert.equal(message.extra.images[0].callId, 'call_lookup');
  } finally {
    await handle.close();
    unregister();
    await harness.dispose();
  }
});

test('does not hint at tools when only unadvertised inline tools exist', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' Continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = {};
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, send_date: 's0', mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const unregister = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute() {
      return '';
    }
  });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();

    const request = harness.requests('POST', '/api/generate')[0];
    assert.equal(request.json.tools, undefined);
    assert.doesNotMatch(request.json.messages.at(-1).content, /use tools in the continuation/);
    assert.equal(app.messages[0].mes, 'Hello. Continued.');
  } finally {
    unregister();
    await handle.close();
    await harness.dispose();
  }
});

test('lets a character continuation call end_chat', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' Bye. <end_chat>{"reason":"Done."}</end_chat>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { endchat: true };
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, send_date: 's0', mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const disposeEndChat = await setupEndChat(handle.api, { id: 'tool-endchat', name: 'End Chat' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();

    const message = app.messages[0];
    assert.ok(message.mes.endsWith('<end_chat>{"reason":"Done."}</end_chat>'));
    const toolPart = message.extra.parts.find(part => part.type === 'tool');
    assert.equal(toolPart.inline, true);
    assert.equal(toolPart.name, 'end_chat');
    assert.equal(toolPart.result, 'Chat ended: Done.');
    assert.equal(handle.api.chat.blocker().id, 'tool-endchat.blocker');
  } finally {
    await disposeEndChat();
    await handle.close();
    await harness.dispose();
  }
});

test('keeps a plain continuation in the same text block', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' ended.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, send_date: 's0', mes: "Chat's", extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const message = app.messages[0];
    assert.equal(message.mes, "Chat's ended.");
    assert.equal(message.extra.parts, undefined);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('flattens split text parts when continuing a plain message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' Again.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: "Chat'sended.",
    extra: {
      reasoning: 'Continue the sentence.',
      parts: [
        { type: 'text', text: "Chat's" },
        { type: 'reasoning', text: 'Continue the sentence.' },
        { type: 'text', text: 'ended.' }
      ]
    }
  }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const message = app.messages[0];
    assert.equal(message.mes, "Chat'sended. Again.");
    assert.equal(message.extra.parts, undefined);
    assert.equal(message.extra.reasoning, 'Continue the sentence.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('registers and runs a continuation handler through the extension API', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    const received = [];
    const remove = handle.api.continuation.register(options => {
      received.push(options);
    });
    assert.equal(handle.api.continuation.available(), true);
    await handle.api.continuation.run({ source: 'test' });
    assert.deepEqual(received, [{ source: 'test' }]);

    remove();
    assert.equal(handle.api.continuation.available(), false);
    await assert.rejects(() => handle.api.continuation.run(), /No continuation handler is available/);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('redoes a continuation from its base when generating a swipe', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    return streamResponse([
      { type: 'delta', text: round === 1 ? ' more.' : ' again.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Iris', is_user: false, is_system: false, send_date: 's0', mes: 'Hello.', extra: {} }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    assert.equal(app.messages[0].mes, 'Hello. more.');
    assert.equal(app.messages[0].extra.continueBase, 'Hello.');

    await app.generateSwipe(0);

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    assert.ok(requests[1].json.messages.some(message => message.content === 'Hello.'));
    assert.equal(requests[1].json.messages.some(message => message.content === 'Hello. more.'), false);
    const message = app.messages[0];
    assert.deepEqual(message.swipes, ['Hello.', 'Hello. again.', 'Hello. more.']);
    assert.equal(message.swipe_id, 1);
    assert.equal(message.mes, 'Hello. again.');
    assert.equal(message.extra.continueBase, 'Hello.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('redoes a logprobs alternative continuation from its prefix', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' better.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: 'The continued.',
    extra: {
      rawResponse: ' continued.',
      logprobs: [
        { token: 'The', prefix: true },
        { token: ' continued.', logprob: -0.1, probability: 0.9 }
      ]
    },
    swipes: ['Ephemeral.', 'The continued.'],
    swipe_id: 1,
    swipe_info: [{ extra: {} }, { extra: {} }]
  }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await app.generateSwipe(0);

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 1);
    assert.ok(requests[0].json.messages.some(message => message.content === 'The'));
    assert.equal(requests[0].json.messages.some(message => message.content === 'The continued.'), false);
    const message = app.messages[0];
    assert.deepEqual(message.swipes, ['Ephemeral.', 'The continued.', 'The better.']);
    assert.equal(message.swipe_id, 2);
    assert.equal(message.mes, 'The better.');
    assert.equal(message.extra.continueBase, 'The');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('preserves prior swipe metadata when continuing imported chats', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' Continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const reasoning = 'Original reasoning.';
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    gen_started: 'g0',
    gen_finished: 'f0',
    mes: 'Second.',
    extra: {
      reasoning,
      model: 'old-model',
      parts: [
        { type: 'reasoning', text: reasoning },
        { type: 'text', text: 'Second.' }
      ]
    },
    swipes: ['First.', 'Second.'],
    swipe_id: 1,
    swipe_info: []
  }];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();

    const message = app.messages[0];
    assert.equal(message.swipes.length, 3);
    assert.equal(message.swipe_info.length, 3);
    assert.equal(message.swipe_info[1].send_date, 's0');
    assert.equal(message.swipe_info[1].gen_started, 'g0');
    assert.equal(message.swipe_info[1].extra.reasoning, reasoning);
    assert.equal(message.swipe_info[1].extra.model, 'old-model');
    assert.deepEqual(message.swipe_info[1].extra.parts.map(part => part.type), ['reasoning', 'text']);
    assert.equal(message.extra.reasoning, reasoning);
    assert.equal(message.swipe_info[2].extra.reasoning, reasoning);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
