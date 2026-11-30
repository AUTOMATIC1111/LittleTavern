import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import {
  actionButtons,
  anchorItems,
  chatBlockers,
  messageBodyRenderers,
  promptTransforms,
  reasoningBodyRenderers,
  settingsPanels,
  sidebarTabs,
  swipeExtraKeys,
  toolBodyRenderers
} from '../public/extension-core/registry.js';
import { registerTool, registeredTools } from '../public/extension-core/tools.js';
import { createDefaultContext } from '../public/context.js';
import { setup as setupEndChat } from '../extensions/tool-endchat/client.js';
import { deriveStats } from '../extensions/stats/history.js';

test('sets up and tears down message editing registrations', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-editing', {
    name: 'Message Editing',
    storage: { toolEditing: true }
  });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['message-editing.edit', 'message-editing.delete']);
    assert.deepEqual(messageBodyRenderers.map(item => item.id), ['message-editing.body']);
    assert.deepEqual(toolBodyRenderers.map(item => item.id), ['message-editing.tool']);
    assert.deepEqual(reasoningBodyRenderers.map(item => item.id), ['message-editing.reasoning']);
    assert.equal(settingsPanels.length, 1);
    assert.equal(settingsPanels[0].id, 'extension:message-editing');
    assert.equal(settingsPanels[0].label, 'Message Editing');
    assert.equal(settingsPanels[0].category, 'chat');
    assert.equal(messageBodyRenderers[0].when(null, 0), false);
    assert.equal(toolBodyRenderers[0].when(null, 0, { type: 'tool' }), false);
    assert.ok(harness.request('GET', '/api/extensions/message-editing/data'));
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(toolBodyRenderers.length, 0);
  assert.equal(reasoningBodyRenderers.length, 0);
  assert.equal(settingsPanels.length, 0);
  await harness.dispose();
});

test('sets up context compaction and rewrites prompt summaries', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: false, triggerMode: 'tokens', tokenThreshold: 1000 }
  });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['context-compaction.compact']);
    assert.deepEqual(messageBodyRenderers.map(item => item.id), ['context-compaction.body']);
    assert.deepEqual(anchorItems.map(item => item.id), ['context-compaction.stream']);
    assert.equal(anchorItems[0].anchor, 'chat.messages.after');
    assert.equal(settingsPanels[0].id, 'extension:context-compaction');
    assert.deepEqual(promptTransforms.map(item => item.id), ['context-compaction.prompt']);
    assert.equal(swipeExtraKeys.has('contextCompaction'), true);
    assert.ok(harness.request('GET', '/api/extensions/context-compaction/data'));

    const transform = promptTransforms[0];
    const summary = {
      mes: 'Earlier events.',
      send_date: 's0',
      extra: { contextCompaction: { summary: true, id: 'summary-1' } }
    };
    const messages = [summary, { is_user: true, mes: 'Next.', send_date: 's1', extra: {} }];

    const inspected = transform.apply(messages, { allMessages: messages, mode: 'inspect' });
    assert.deepEqual(inspected.map(message => message.mes), ['Next.']);

    const generationExtra = {};
    const generated = transform.apply(messages, {
      allMessages: messages,
      mode: 'generation',
      generationExtra
    });
    assert.equal(generated.length, 2);
    assert.equal(generated[0].name, 'Context Summary');
    assert.match(generated[0].mes, /Earlier events\./);
    assert.match(generated[0].mes, /condensed into the summary/);
    assert.equal(generated[0].extra.contextCompaction.summary, true);
    assert.equal(generated[1].mes, 'Next.');
    assert.deepEqual(generationExtra.contextCompaction, { summaryIds: ['summary-1'] });
  } finally {
    await handle.close();
  }

  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(anchorItems.length, 0);
  assert.equal(settingsPanels.length, 0);
  assert.equal(promptTransforms.length, 0);
  assert.equal(actionButtons.length, 0);
  assert.equal(swipeExtraKeys.has('contextCompaction'), false);
  await harness.dispose();
});

test('swipe regeneration uses the current summary chain', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    { name: 'Reader', is_user: true, is_system: false, send_date: 's1', mes: 'Old question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's2', mes: 'Old answer.', extra: {} }
  ];
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: false, triggerMode: 'tokens', tokenThreshold: 1000 }
  });

  try {
    const transform = promptTransforms[0];
    const firstSummary = {
      mes: 'Early events.',
      send_date: 's0',
      extra: { contextCompaction: { summary: true, id: 'summary-1' } }
    };
    const fifth = { name: 'Iris', is_user: false, send_date: 's3', mes: 'Fifth.', extra: {} };
    const sixth = { name: 'Reader', is_user: true, send_date: 's4', mes: 'Sixth.', extra: {} };
    const secondSummary = {
      mes: 'Later events.',
      send_date: 's5',
      extra: { contextCompaction: { summary: true, id: 'summary-2' } }
    };
    const seventh = { name: 'Reader', is_user: true, send_date: 's6', mes: 'Seventh.', extra: {} };
    const target = {
      name: 'Iris',
      is_user: false,
      send_date: 's7',
      mes: 'Target.',
      extra: {},
      swipe_id: 0,
      swipe_info: [{ extra: { contextCompaction: { summaryIds: ['summary-1'] } } }]
    };
    const messages = [firstSummary, fifth, sixth, secondSummary, seventh, target];
    const history = messages.slice(0, 5);
    const generationExtra = {};

    const result = transform.apply(history, {
      allMessages: messages,
      mode: 'generation',
      targetIndex: 5,
      targetMessage: target,
      generationExtra
    });

    assert.equal(result.length, 2);
    assert.match(result[0].mes, /Early events\./);
    assert.match(result[0].mes, /Later events\./);
    assert.equal(result[1], seventh);
    assert.equal(result.some(message => message === fifth || message === sixth), false);
    assert.deepEqual(generationExtra.contextCompaction, { summaryIds: ['summary-1', 'summary-2'] });

    for (const mode of ['continue', 'autosuggest', 'impersonate', 'summary']) {
      const other = transform.apply(history, {
        allMessages: messages,
        mode,
        targetIndex: 5,
        targetMessage: target
      });
      assert.equal(other.length, 2);
      assert.match(other[0].mes, /Later events\./);
      assert.equal(other[1], seventh);
    }

    const inspected = transform.apply(history, {
      allMessages: messages,
      mode: 'inspect',
      targetIndex: 5,
      targetMessage: target
    });
    assert.equal(inspected.length, 4);
    assert.match(inspected[0].mes, /Early events\./);
    assert.doesNotMatch(inspected[0].mes, /Later events\./);
    assert.equal(inspected.includes(fifth), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('manually compacts context from the chatbox action', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Manual summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    { name: 'Reader', is_user: true, is_system: false, send_date: 's1', mes: 'Old question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's2', mes: 'Old answer.', extra: {} },
    { name: 'Reader', is_user: true, is_system: false, send_date: 's3', mes: 'Recent question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's4', mes: 'Recent answer.', extra: {} }
  ];
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: {
      automatic: false,
      triggerMode: 'words',
      wordThreshold: 100000,
      keepMessages: 1,
      minCharacterResponses: 5
    }
  });

  try {
    const button = actionButtons.find(item => item.id === 'context-compaction.compact');
    assert.equal(button.scope, 'last');
    assert.equal(button.menu, true);
    assert.equal(button.defaultPlacement, 'chatboxMenu');
    assert.equal(button.icon, 'icon-compaction');
    assert.equal(button.when({}), true);

    await button.component.methods.run.call({});
    await harness.settle();

    assert.deepEqual(app.messages.map(message => message.mes), [
      'Old question.',
      'Old answer.',
      'Manual summary text.',
      'Recent question.',
      'Recent answer.'
    ]);
    const summary = app.messages[2];
    assert.equal(summary.extra.contextCompaction.summary, true);
    assert.equal(summary.is_system, true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('sets up stats tools and executes them against an active generation', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [];
  const handle = await setupExtension(harness, 'stats', { name: 'Stats' });

  try {
    assert.deepEqual(
      registeredTools.map(tool => tool.name).sort(),
      ['get_stats', 'register_stat', 'set_stat', 'unregister_stat']
    );
    assert.equal(registeredTools.every(tool => tool.group?.id === 'stats'), true);
    assert.equal(registeredTools.find(item => item.name === 'get_stats').inline, false);
    assert.equal(registeredTools.find(item => item.name === 'register_stat').inline, true);
    assert.equal(registeredTools.find(item => item.name === 'set_stat').inline, true);
    assert.equal(registeredTools.find(item => item.name === 'unregister_stat').inline, true);
    assert.deepEqual(promptTransforms.map(item => item.id), ['stats.snapshot']);
    assert.deepEqual(anchorItems.map(item => item.id), ['stats.row']);
    assert.equal(anchorItems[0].anchor, 'message.body.after');

    const chat = app.chatInfo();
    const generationExtra = {};
    promptTransforms[0].apply([], { chat, generationExtra });
    assert.deepEqual(generationExtra, {});

    const tool = name => registeredTools.find(item => item.name === name);
    const context = { chat, callId: 'call_1', name: 'register_stat' };

    assert.equal(
      tool('register_stat').execute({ emoji: '❤️', value: '5/5', description: 'HP' }, context).content,
      '❤️ 5/5 registered'
    );
    assert.equal(
      tool('register_stat').execute({ emoji: '⭐', value: '2', description: 'Level' }, context).content,
      '⭐ 2 registered'
    );
    assert.equal(
      tool('set_stat').execute({ emoji: '❤️', value: '4/5' }, { ...context, callId: 'call_2' }).content,
      '❤️ 4/5'
    );
    assert.doesNotThrow(() => tool('set_stat').validateResult('❤️ 4/5', { emoji: '❤️', value: '4/5' }));
    assert.throws(() => tool('set_stat').validateResult('⭐⭐⭐', { emoji: '❤️', value: '4/5' }), /emoji/);
    assert.equal(
      tool('get_stats').execute({ stats: ['❤️', '⭐', '💀'] }, context).content,
      '❤️ 4/5\n⭐ 2\n💀 missing'
    );
    assert.equal(
      tool('unregister_stat').execute({ emoji: '⭐' }, context).content,
      '⭐ unregistered'
    );
    assert.equal(tool('get_stats').execute({}, context).content, '❤️ 4/5');
  } finally {
    await handle.close();
  }

  assert.equal(registeredTools.length, 0);
  assert.equal(promptTransforms.length, 0);
  assert.equal(anchorItems.length, 0);
  await harness.dispose();
});

test('runs stats macros inline and keeps them in message parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: '<register_stat>{"emoji":"❤️","value":"5/5","description":"HP"}</register_stat> The fight begins. <set_stat>{"emoji":"❤️","value":"4/5"}</set_stat>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { 'register-stat': true, 'set-stat': true, 'get-stats': true, 'unregister-stat': true };
  app.messages = [{ name: 'Master', is_user: true, is_system: false, mes: 'Start.', extra: {} }];
  const handle = await setupExtension(harness, 'stats', { name: 'Stats' });

  try {
    await app.generateReply();
    await harness.settle();

    const message = app.messages[1];
    const register = message.extra.parts.find(part => part.type === 'tool' && part.name === 'register_stat');
    const set = message.extra.parts.find(part => part.type === 'tool' && part.name === 'set_stat');
    assert.equal(register.inline, true);
    assert.equal(register.result, '❤️ 5/5 registered');
    assert.equal(set.inline, true);
    assert.equal(set.result, '❤️ 4/5');
    assert.deepEqual(deriveStats(app.messages).snapshot, [{
      emoji: '❤️',
      value: '4/5',
      description: 'HP',
      svg: '',
      order: 0
    }]);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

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

test('sets up message context impersonation action and opens it on request', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-context', { name: 'Message Context' });

  try {
    assert.deepEqual(anchorItems.map(item => item.id), ['message-context.impersonation']);
    assert.equal(anchorItems[0].anchor, 'chat.composer.reasoning.actions');
    assert.equal(settingsPanels[0].category, 'context');
    assert.equal(anchorItems[0].when(), false);

    handle.api.events.emit('impersonateContext', { context: { messages: [] } });
    assert.equal(anchorItems[0].when(), true);

    handle.api.events.emit('impersonateContext', { context: null });
    assert.equal(anchorItems[0].when(), false);
  } finally {
    await handle.close();
  }

  assert.equal(anchorItems.length, 0);
  await harness.dispose();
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

test('ends the chat and blocks sending and new swipes', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const handle = await setupExtension(harness, 'tool-endchat', { name: 'End Chat' });

  try {
    const tool = registeredTools.find(item => item.name === 'end_chat');
    assert.ok(tool);
    assert.equal(tool.parameters.required, undefined);
    const result = tool.execute({ reason: 'The story is over.' }, {
      chat: app.chatInfo(),
      callId: 'call_end',
      name: 'end_chat'
    });
    assert.equal(result.content, 'Chat ended: The story is over.');
    assert.equal(result.display, 'The story is over.');
    assert.deepEqual(result.data, { reason: 'The story is over.' });
    assert.deepEqual(chatBlockers.map(item => item.id), ['tool-endchat.blocker']);

    app.messages = [
      { name: 'Master', is_user: true, is_system: false, mes: 'Goodbye.', extra: {} },
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: '',
        extra: {
          parts: [{
            type: 'tool',
            callId: 'call_end',
            name: 'end_chat',
            arguments: '{"reason":"The story is over."}',
            result: 'Chat ended: The story is over.',
            display: 'The story is over.',
            error: ''
          }]
        }
      }
    ];
    await harness.settle();
    assert.equal(app.chatBlocked, true);
    assert.equal(app.chatBlocker.id, 'tool-endchat.blocker');
    assert.match(app.chatBlocker.message, /The story is over\./);
    assert.equal(handle.api.chat.blocker().id, 'tool-endchat.blocker');

    app.draftMessage = 'One more thing.';
    await app.sendMessage();
    assert.equal(app.messages.length, 2);
    assert.equal(app.draftMessage, 'One more thing.');
    assert.ok(app.activeToasts.length > 0);

    app.generateSwipe(0);
    assert.equal(app.isGenerating, false);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);

    app.messages[1].extra.parts = [];
    await harness.settle();
    assert.equal(app.chatBlocked, false);
    assert.equal(app.chatBlocker, null);
    assert.equal(handle.api.chat.blocker(), null);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps stats active during continuations', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_set', name: 'set_stat', argumentsDelta: '{"emoji":"❤️","value":"4/5"}' },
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
  app.toolsDraft = { register_stat: true, set_stat: true, get_stats: true, unregister_stat: true };
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's0',
    mes: 'Hello.',
    extra: {
      parts: [{
        type: 'tool',
        callId: 'call_reg',
        name: 'register_stat',
        arguments: '{"emoji":"❤️","value":"5/5","description":"HP"}',
        result: '❤️ 5/5 registered',
        display: '',
        error: ''
      }]
    }
  }];
  const stats = await setupExtension(harness, 'stats', { name: 'Stats' });
  const continueModule = await import('../extensions/message-continue/client.js');
  const disposeContinue = await continueModule.setup(stats.api, {
    id: 'message-continue',
    name: 'Message Continue',
    description: '',
    version: '1.0.0'
  });

  try {
    stats.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await stats.api.continuation.run();

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    const toolMessage = requests[1].json.messages.find(message => message.role === 'tool' && message.tool_call_id === 'call_set');
    assert.equal(toolMessage.content, '❤️ 4/5');
    const toolPart = app.messages[0].extra.parts.find(part => part.type === 'tool' && part.callId === 'call_set');
    assert.equal(toolPart.error, '');
    assert.equal(toolPart.result, '❤️ 4/5');
  } finally {
    await disposeContinue?.();
    await stats.close();
    await harness.dispose();
  }
});

test('editing reasoning updates the reasoning parts used by prompts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's1',
    mes: 'Done.',
    extra: {
      reasoning: 'Old thought.',
      parts: [
        { type: 'reasoning', text: 'Old thought.' },
        { type: 'text', text: 'Done.' },
        { type: 'tool', callId: 'call_1', name: 'lookup', arguments: '{"query":"x"}', result: 'ok', display: '', error: '' }
      ]
    }
  }];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });

  try {
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 0 });
    const reasoning = reasoningBodyRenderers.find(item => item.id === 'message-editing.reasoning').component;
    reasoning.methods.onInput.call({}, { target: { value: 'Edited thought.' } });
    edit.methods.save.call({ index: 0 });
    await harness.settle();
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.extra.reasoning, 'Edited thought.');
    assert.deepEqual(
      message.extra.parts.filter(part => part.type === 'reasoning').map(part => part.text),
      ['Edited thought.']
    );

    const built = await app.assemblePrompt({ mode: 'inspect' });
    const reasoningContent = built.messages
      .map(item => item.reasoning_content)
      .filter(value => typeof value === 'string');
    assert.deepEqual(reasoningContent, ['Edited thought.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('stores tool definitions in compaction summary prompt context', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    { name: 'Reader', is_user: true, is_system: false, send_date: 's1', mes: 'Old question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's2', mes: 'Old answer.', extra: {} },
    { name: 'Reader', is_user: true, is_system: false, send_date: 's3', mes: 'Recent question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's4', mes: 'Recent answer.', extra: {} }
  ];
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: true, triggerMode: 'words', wordThreshold: 1, keepMessages: 1, minCharacterResponses: 0 }
  });
  const unregister = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look up a record.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute() {
      return { content: 'ok' };
    }
  });
  app.toolsDraft = { lookup: true };

  try {
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (app.messages.some(message => message.extra?.contextCompaction?.summary)) break;
      await harness.settle();
    }

    const summary = app.messages.find(message => message.extra?.contextCompaction?.summary);
    assert.ok(summary);
    assert.deepEqual(summary.extra.promptContext.tools.map(tool => tool.function.name), ['lookup']);
  } finally {
    unregister();
    await handle.close();
    await harness.dispose();
  }
});

test('keeps inline macro definitions in compaction summary prompts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.contextDoc = createDefaultContext();
  app.messages = [
    { name: 'Reader', is_user: true, is_system: false, send_date: 's1', mes: 'Old question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's2', mes: 'Old answer.', extra: {} },
    { name: 'Reader', is_user: true, is_system: false, send_date: 's3', mes: 'Recent question.', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, send_date: 's4', mes: 'Recent answer.', extra: {} }
  ];
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: true, triggerMode: 'words', wordThreshold: 1, keepMessages: 1, minCharacterResponses: 0 }
  });
  const unregister = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false
    },
    execute() {
      return { content: 'ok' };
    }
  });
  app.toolsDraft = { inline_note: true };

  try {
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (app.messages.some(message => message.extra?.contextCompaction?.summary)) break;
      await harness.settle();
    }

    const summary = app.messages.find(message => message.extra?.contextCompaction?.summary);
    assert.ok(summary);
    const prompt = summary.extra.promptContext.messages;
    const promptText = prompt.map(message => String(message.content ?? '')).join('\n');
    assert.ok(promptText.includes('inline_note: Take an inline note.'), promptText.slice(0, 3000));
  } finally {
    unregister();
    await handle.close();
    await harness.dispose();
  }
});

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
  const continueModule = await import('../extensions/message-continue/client.js');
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

test('editing inline macro text updates tool parts and keeps text in order', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  const statsModule = await import('../extensions/stats/client.js');
  const disposeStats = await statsModule.setup(handle.api, {
    id: 'stats',
    name: 'Stats',
    description: '',
    version: '1.0.0'
  });
  const original = 'Before <set_stat>{"emoji":"✨","value":"25/100"}</set_stat>\n\nasdasd\n\n<set_stat>{"emoji":"❤️","value":"4/5"}</set_stat> after';
  const edited = 'Before <set_stat>{"emoji":"✨","value":"27/100"}</set_stat>\n\nasdasd\n\n<set_stat>{"emoji":"❤️","value":"4/5"}</set_stat> after';

  try {
    app.messages = [
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: '',
        extra: {
          parts: [
            { type: 'tool', callId: 'reg-xp', name: 'register_stat', arguments: '{"emoji":"✨","value":"25/100","description":"XP"}', result: '✨ 25/100 registered', display: '', error: '' },
            { type: 'tool', callId: 'reg-hp', name: 'register_stat', arguments: '{"emoji":"❤️","value":"5/5","description":"HP"}', result: '❤️ 5/5 registered', display: '', error: '' }
          ]
        }
      },
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: original,
        extra: {
          parts: [
            { type: 'text', text: original },
            { type: 'tool', inline: true, callId: 'inline-7-1', name: 'set_stat', arguments: '{"emoji":"✨","value":"25/100"}', result: '✨ 25/100', display: '', error: '' },
            { type: 'tool', inline: true, callId: 'inline-60-2', name: 'set_stat', arguments: '{"emoji":"❤️","value":"4/5"}', result: '❤️ 4/5', display: '', error: '' }
          ]
        }
      }
    ];

    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 1 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    const view = { hasPart: true, partIndex: 0, message: app.messages[1] };
    view.group = body.computed.group.call(view);
    body.methods.onInput.call(view, { target: { value: edited } });
    edit.methods.save.call({ index: 1 });
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    assert.equal(message.mes, edited);
    const inline = message.extra.parts.filter(part => part.type === 'tool');
    assert.deepEqual(inline.map(part => part.callId), ['inline-7-1', 'inline-60-2']);
    assert.equal(inline[0].arguments, '{"emoji":"✨","value":"27/100"}');
    assert.equal(inline[0].result, '✨ 27/100');
    assert.equal(inline[1].arguments, '{"emoji":"❤️","value":"4/5"}');
    assert.equal(inline[1].result, '❤️ 4/5');

    const viewParts = app.messageDisplayParts(message);
    assert.deepEqual(viewParts.map(part => part.type), ['text', 'tool', 'text', 'tool', 'text']);
    assert.equal(viewParts[2].text, '\n\nasdasd\n\n');
    assert.deepEqual(deriveStats(app.messages).snapshot.map(stat => [stat.emoji, stat.value]), [
      ['✨', '27/100'],
      ['❤️', '4/5']
    ]);
  } finally {
    await disposeStats?.();
    await handle.close();
    await harness.dispose();
  }
});

test('saving an unchanged edited message repairs inline macro parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  const statsModule = await import('../extensions/stats/client.js');
  const disposeStats = await statsModule.setup(handle.api, {
    id: 'stats',
    name: 'Stats',
    description: '',
    version: '1.0.0'
  });
  const text = '<set_stat>{"emoji":"✨","value":"27/100"}</set_stat>';

  try {
    app.messages = [
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: '',
        extra: {
          parts: [
            { type: 'tool', callId: 'reg-xp', name: 'register_stat', arguments: '{"emoji":"✨","value":"25/100","description":"XP"}', result: '✨ 25/100 registered', display: '', error: '' }
          ]
        }
      },
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: text,
        extra: {
          parts: [
            { type: 'text', text },
            { type: 'tool', inline: true, callId: 'inline-7-1', name: 'set_stat', arguments: '{"emoji":"✨","value":"25/100"}', result: '✨ 25/100', display: '', error: '' }
          ]
        }
      }
    ];

    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 1 });
    edit.methods.save.call({ index: 1 });
    await harness.settle();
    await harness.settle();

    const part = app.messages[1].extra.parts.find(item => item.type === 'tool');
    assert.equal(part.arguments, '{"emoji":"✨","value":"27/100"}');
    assert.equal(part.result, '✨ 27/100');
    assert.equal(deriveStats(app.messages).snapshot[0].value, '27/100');
  } finally {
    await disposeStats?.();
    await handle.close();
    await harness.dispose();
  }
});
