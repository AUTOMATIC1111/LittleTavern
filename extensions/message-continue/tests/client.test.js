import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons } from '../../../public/extension-core/registry.js';
import { registerTool } from '../../../public/extension-core/tools.js';
import { setup as setupEndChat } from '../../tool-endchat/client.js';
import { activeSwipeOf, messageDisplayText, messageReasoningText, messageRenderParts, projectMessageEditorBlocks } from '../../../public/message-view.js';
import { messageFixture, reasoningSegment, swipeText, textSegment,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';

function textPrefillTemplate() {
  return {
    id: 'raw',
    name: 'Raw',
    builtin: false,
    template: {
      name: 'Raw',
      input_sequence: 'U<',
      input_suffix: '>U',
      output_sequence: 'A<',
      output_suffix: '>A',
      reasoning_start: '[r]',
      reasoning_end: '[/r]',
      wrap: false,
      macro: false
    }
  };
}

function configureTextPrefillProvider(app) {
  app.backends = [{
    id: 'openai-text',
    kind: 'text',
    supportsReasoningPrefill: true,
    supportsReasoningTextPrefill: true
  }];
  app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'txt';
}

test('disables continue while a chat blocker is active', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [textMessageFixture('Hello.', { speaker: { name: 'Iris' } })];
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
  app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
  app.toolsDraft = { lookup: true };
  app.messages = [textMessageFixture('Hello.', { name: 'Master', createdAt: 's0', role: 'user' })];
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
    assert.equal(generation.json.messages.at(-1).role, 'user');
    assert.match(generation.json.messages.at(-1).content, /Continue the user's last message exactly/);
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
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello.')] }] }] })];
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
    assert.equal(message.swipes.length, 2);
    assert.equal(messageDisplayText(message), 'Hello. Continued.');
    const parts = messageRenderParts(message);
    const toolPart = parts.find(part => part.type === 'tool');
    assert.equal(toolPart.callId, 'call_lookup');
    assert.equal(toolPart.result, 'found');
    assert.equal(parts.filter(part => part.type === 'tool').length, 1);
    assert.equal(parts.filter(part => part.type === 'text').map(part => part.text).join(''), 'Hello. Continued.');
    const swipe = activeSwipeOf(message);
    assert.equal(typeof swipe.diagnosticsRef, 'string');
    assert.deepEqual(
      harness.requests('PUT', '/api/characters/iris/chats/tavern')[0].json.diagnostics[0].payload.tools.map(tool => tool.function.name),
      ['lookup']
    );
    assert.equal(swipe.images[0].id, 'img-lookup');
    assert.deepEqual(toolPart.imageIds, ['img-lookup']);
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
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello.')] }] }] })];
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
    assert.equal(messageDisplayText(app.messages[0]), 'Hello. Continued.');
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
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello.')] }] }] })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const disposeEndChat = await setupEndChat(handle.api, { id: 'tool-endchat', name: 'End Chat' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();

    const message = app.messages[0];
    const toolPart = messageRenderParts(message).find(part => part.type === 'tool');
    assert.equal(toolPart.inline, true);
    assert.equal(toolPart.name, 'end_chat');
    assert.equal(toolPart.display, 'Done.');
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
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment("Chat's")] }] }] })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const message = app.messages[0];
    assert.equal(messageDisplayText(message), "Chat's ended.");
    assert.equal(projectMessageEditorBlocks(message).length, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses reasoning and text prefill for supported chat providers', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
  app.backends = [{
    id: 'tabbyapi',
    kind: 'chat',
    supportsReasoningPrefill: true,
    supportsReasoningTextPrefill: true
  }];
  app.providers = [{ id: 'tabby', type: 'tabbyapi' }];
  app.activeProviderId = 'tabby';
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [reasoningSegment('Think first.'), textSegment('Hello')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, 'reasoning_text');
    assert.equal(request.json.textContinuation, undefined);
    assert.deepEqual(request.json.messages.at(-1), {
      role: 'assistant',
      content: 'Hello',
      reasoning_content: 'Think first.'
    });
    assert.equal(request.json.messages.some(message => (
      typeof message.content === 'string' && message.content.startsWith('Continue the last message exactly')
    )), false);
    const message = app.messages[0];
    assert.equal(messageDisplayText(message), 'Hello continued.');
    assert.equal(messageReasoningText(message), 'Think first.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses reasoning-only prefill for supported chat providers', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'reasoning', text: ' More thought.' },
    { type: 'delta', text: ' Answer.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.backends = [{
    id: 'tabbyapi',
    kind: 'chat',
    supportsReasoningPrefill: true,
    supportsReasoningTextPrefill: true
  }];
  app.providers = [{ id: 'tabby', type: 'tabbyapi' }];
  app.activeProviderId = 'tabby';
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [reasoningSegment('Think first.')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, 'reasoning');
    assert.equal(request.json.messages.at(-1).role, 'assistant');
    assert.equal(request.json.messages.at(-1).content, '');
    assert.equal(request.json.messages.at(-1).reasoning_content, 'Think first.');
    assert.equal(app.messages[0].swipes.length, 2);
    assert.equal(messageReasoningText(app.messages[0]), 'Think first.\n\n More thought.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses a fake sync_output tool call when continuing without prefill', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [reasoningSegment('Think first.'), textSegment('Hello')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, undefined);
    assert.equal(request.json.tool_choice, 'auto');
    assert.deepEqual(request.json.tools.map(tool => tool.function.name), ['sync_output']);
    const seededAssistant = request.json.messages.at(-2);
    assert.equal(seededAssistant.role, 'assistant');
    assert.equal(seededAssistant.content, 'Hello');
    assert.equal(seededAssistant.reasoning_content, 'Think first.');
    assert.deepEqual(seededAssistant.tool_calls, [{
      id: 'call_sync_output',
      type: 'function',
      function: { name: 'sync_output', arguments: '{}' }
    }]);
    const toolResult = request.json.messages.at(-1);
    assert.equal(toolResult.role, 'tool');
    assert.equal(toolResult.tool_call_id, 'call_sync_output');
    const resultPayload = JSON.parse(toolResult.content);
    assert.equal(resultPayload.status, 'ok');
    assert.match(resultPayload.instruction, /^Continue the last message exactly/);
    assert.equal(request.json.messages.some(message => (
      typeof message.content === 'string' && message.content.startsWith('Continue the last message exactly')
    )), false);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello continued.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('repeats the sync_output result and runs real tools during a fake tool continuation', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_sync_again', name: 'sync_output', argumentsDelta: '{}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    if (round === 2) {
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
  app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
  app.toolsDraft = { lookup: true };
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello.')] }] }] })];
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
    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 3);
    assert.deepEqual(requests[0].json.tools.map(tool => tool.function.name).sort(), ['lookup', 'sync_output']);
    assert.equal(requests[0].json.tool_choice, 'auto');
    assert.deepEqual(requests[1].json.messages.at(-2).tool_calls.map(call => call.function.name), ['sync_output']);
    assert.equal(JSON.parse(requests[1].json.messages.at(-1).content).status, 'ok');
    assert.deepEqual(requests[2].json.messages.at(-2).tool_calls.map(call => call.function.name), ['lookup']);
    assert.equal(requests[2].json.messages.at(-1).content, 'found');
    const message = app.messages[0];
    assert.equal(messageDisplayText(message), 'Hello. Continued.');
    const parts = messageRenderParts(message);
    assert.equal(parts.some(part => part.type === 'tool' && part.name === 'sync_output'), false);
    assert.equal(parts.some(part => part.type === 'tool' && part.name === 'lookup' && part.result === 'found'), true);
  } finally {
    await handle.close();
    unregister();
    await harness.dispose();
  }
});

test('falls back to a user continuation message when fake tool calls are unavailable', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool', maxToolRounds: 0 };
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello')] }] }] })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.tools, undefined);
    assert.equal(request.json.messages.at(-1).role, 'user');
    assert.match(request.json.messages.at(-1).content, /^Continue the last message exactly/);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello continued.');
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
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [textSegment("Chat's"), reasoningSegment('Continue the sentence.'), textSegment('ended.')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const message = app.messages[0];
    assert.equal(messageDisplayText(message), "Chat'sended. Again.");
    assert.equal(messageReasoningText(message), 'Continue the sentence.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses capability-driven prefill for assistant continuation in text mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [textPrefillTemplate()],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  configureTextPrefillProvider(app);
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [textSegment('Hello')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, 'reasoning_text');
    assert.equal(request.json.textContinuation, undefined);
    assert.deepEqual(request.json.messages.at(-1), {
      role: 'assistant',
      content: 'Hello',
      name: 'Iris'
    });
    assert.equal(request.json.messages.some(message => (
      typeof message.content === 'string' && message.content.startsWith('Continue the last message exactly')
    )), false);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello continued.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('falls back to an instruction when a text backend lacks prefill capabilities', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [textPrefillTemplate()],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  configureTextPrefillProvider(app);
  app.backends = [{
    id: 'openai-text',
    kind: 'text',
    supportsReasoningPrefill: false,
    supportsReasoningTextPrefill: false
  }];
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [textSegment('Hello')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, undefined);
    assert.equal(request.json.textContinuation, undefined);
    assert.equal(request.json.messages.at(-1).role, 'user');
    assert.match(request.json.messages.at(-1).content, /^Continue the last message exactly/);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello continued.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('merges reasoning and text for text completion prefill continuations', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [textPrefillTemplate()],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' world.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  configureTextPrefillProvider(app);
  app.messages = [messageFixture({
    id: 'msg_text_prefill',
    swipes: [{
      id: 'sw_text_prefill',
      speaker: { name: 'Iris' },
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [{ segments: [reasoningSegment('Think first.'), textSegment('Hello')] }],
      generation: { model: 'old-model' }
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, 'reasoning_text');
    assert.deepEqual(request.json.messages.at(-1), {
      role: 'assistant',
      content: 'Hello',
      reasoning_content: 'Think first.',
      name: 'Iris'
    });

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    const child = message.swipes[1];
    assert.deepEqual(child.continueFrom, { round: 0, segment: 2 });
    assert.deepEqual(child.parent, { swipeId: 'sw_text_prefill', cut: { round: 0, segment: 2 } });
    assert.equal(child.generation.continuation, true);
    assert.equal(child.generation.model, undefined);
    assert.equal(messageDisplayText(message), 'Hello world.');
    assert.equal(messageReasoningText(message), 'Think first.');
    assert.equal(swipeText(message, 0), 'Hello');
    assert.deepEqual(projectMessageEditorBlocks(message).map(block => block.text), ['Hello world.']);
    const parts = messageRenderParts(message);
    assert.deepEqual(parts.map(part => part.type), ['reasoning', 'text', 'text']);
    assert.equal(parts[0].text, 'Think first.');
    assert.equal(parts.filter(part => part.type === 'text').map(part => part.text).join(''), 'Hello world.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('merges reasoning-only text completion prefill continuations into parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [textPrefillTemplate()],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'reasoning', text: ' More thought.' },
    { type: 'delta', text: ' Answer.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  configureTextPrefillProvider(app);
  app.messages = [messageFixture({
    id: 'msg_reasoning_prefill',
    swipes: [{
      id: 'sw_reasoning_prefill',
      speaker: { name: 'Iris' },
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [{ segments: [reasoningSegment('Think first.')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.equal(request.json.prefill, 'reasoning');
    assert.deepEqual(request.json.messages.at(-1), {
      role: 'assistant',
      content: '',
      reasoning_content: 'Think first.',
      name: 'Iris'
    });

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    const child = message.swipes[1];
    assert.deepEqual(child.continueFrom, { round: 0, segment: 1 });
    assert.equal(messageDisplayText(message), ' Answer.');
    assert.equal(messageReasoningText(message), 'Think first.\n\n More thought.');
    assert.equal(swipeText(message, 0), '');
    assert.deepEqual(projectMessageEditorBlocks(message).map(block => block.text), [' Answer.']);
    const parts = messageRenderParts(message);
    assert.deepEqual(parts.map(part => part.type), ['reasoning', 'reasoning', 'text']);
    assert.equal(parts[0].text, 'Think first.');
    assert.equal(parts[1].text, ' More thought.');
    assert.equal(parts[2].text, ' Answer.');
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

test('does not redo a continuation after its base swipe is deleted', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Fresh reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'msg_cont_base',
    activeSwipeId: 'sw_child',
    swipes: [
      {
        id: 'sw_base',
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('Base.')] }]
      },
      {
        id: 'sw_child',
        speaker: { name: 'Iris' },
        continueFrom: { round: 0, segment: 1 },
        parent: { swipeId: 'sw_base', cut: { round: 0, segment: 1 } },
        rounds: [{ segments: [textSegment('Base.'), textSegment(' More.')] }]
      }
    ]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    await app.deleteSwipe(0, 0);
    const remaining = app.messages[0].swipes[0];
    assert.equal('continueFrom' in remaining, false);
    assert.equal('parent' in remaining, false);

    await app.generateSwipe(0);
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    assert.equal(messageDisplayText(message), 'Fresh reply.');
    const request = harness.request('POST', '/api/generate');
    assert.equal(request.json.messages.some(item => String(item.content).includes('Base.')), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('does not redo a continuation when its recorded parent swipe is missing', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Fresh reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'msg_orphan',
    activeSwipeId: 'sw_orphan',
    swipes: [{
      id: 'sw_orphan',
      speaker: { name: 'Iris' },
      continueFrom: { round: 0, segment: 1 },
      parent: { swipeId: 'sw_missing', cut: { round: 0, segment: 1 } },
      rounds: [{ segments: [textSegment('Old text.')] }]
    }]
  })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    await app.generateSwipe(0);
    await harness.settle();

    assert.equal(messageDisplayText(app.messages[0]), 'Fresh reply.');
    const request = harness.request('POST', '/api/generate');
    assert.equal(request.json.messages.some(item => String(item.content).includes('Old text.')), false);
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
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello.')] }] }] })];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    assert.equal(messageDisplayText(app.messages[0]), 'Hello. more.');
    assert.equal(app.messages[0].swipes.length, 2);

    await app.generateSwipe(0);

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    assert.ok(requests[1].json.messages.some(message => message.content === 'Hello.'));
    assert.equal(requests[1].json.messages.some(message => message.content === 'Hello. more.'), false);
    const message = app.messages[0];
    assert.equal(message.swipes.length, 3);
    assert.deepEqual([0, 1, 2].map(index => swipeText(message, index)), ['Hello.', 'Hello. more.', 'Hello. again.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
