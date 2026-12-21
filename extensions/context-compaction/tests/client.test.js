import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons, anchorItems, messageBodyRenderers, promptTransforms, settingsPanels } from '../../../public/extension-core/registry.js';
import { registerTool } from '../../../public/extension-core/tools.js';
import { createDefaultContext } from '../../../public/context.js';
import { messageDisplayText, messageExtensionValue, messageIsSystem } from '../../../public/message-view.js';
import { messageFixture, textSegment, userMessageFixture } from '../../../tests/support/message-fixtures.js';

function summaryMessage(text, createdAt = 's0', id = '') {
  return messageFixture({
    role: 'system',
    name: 'Context Summary',
    createdAt,
    swipes: [{ createdAt, rounds: [{ segments: [textSegment(text)] }] }],
    extensions: {
      'context-compaction': {
        summary: true,
        ...(id ? { id } : {})
      }
    }
  });
}

function readerMessage(text, createdAt) {
  return userMessageFixture(text, { name: 'Reader', createdAt });
}

function irisMessage(text, createdAt, options = {}) {
  return messageFixture({
    createdAt,
    swipes: [{
      speaker: { id: 'iris', name: 'Iris' },
      createdAt,
      rounds: [{ segments: [textSegment(text)] }],
      ...(options.generation ? { generation: options.generation } : {}),
      ...(options.extensions ? { extensions: options.extensions } : {})
    }]
  });
}

function hasSummary(message) {
  return messageExtensionValue(message, 'context-compaction')?.summary === true;
}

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
    assert.ok(harness.request('GET', '/api/extensions/context-compaction/data'));

    const transform = promptTransforms[0];
    const summary = summaryMessage('Earlier events.', 's0', 'summary-1');
    const next = readerMessage('Next.', 's1');
    const messages = [summary, next];

    const inspected = transform.apply(messages, { allMessages: messages, mode: 'inspect' });
    assert.deepEqual(inspected.map(messageDisplayText), ['Next.']);

    const generationExtra = {};
    const generated = transform.apply(messages, {
      allMessages: messages,
      mode: 'generation',
      generationExtra
    });
    assert.equal(generated.length, 2);
    assert.equal(generated[0].name, 'Context Summary');
    assert.match(messageDisplayText(generated[0]), /Earlier events\./);
    assert.match(messageDisplayText(generated[0]), /condensed into the summary/);
    assert.equal(hasSummary(generated[0]), true);
    assert.equal(messageDisplayText(generated[1]), 'Next.');
    assert.deepEqual(generationExtra['context-compaction'], { summaryIds: ['summary-1'] });
  } finally {
    await handle.close();
  }

  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(anchorItems.length, 0);
  assert.equal(settingsPanels.length, 0);
  assert.equal(promptTransforms.length, 0);
  assert.equal(actionButtons.length, 0);
  await harness.dispose();
});

test('swipe regeneration uses the current summary chain', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    readerMessage('Old question.', 's1'),
    irisMessage('Old answer.', 's2')
  ];
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: { automatic: false, triggerMode: 'tokens', tokenThreshold: 1000 }
  });

  try {
    const transform = promptTransforms[0];
    const firstSummary = summaryMessage('Early events.', 's0', 'summary-1');
    const fifth = irisMessage('Fifth.', 's3');
    const sixth = readerMessage('Sixth.', 's4');
    const secondSummary = summaryMessage('Later events.', 's5', 'summary-2');
    const seventh = readerMessage('Seventh.', 's6');
    const target = irisMessage('Target.', 's7', {
      extensions: {
        'context-compaction': { summaryIds: ['summary-1'] }
      }
    });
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
    assert.match(messageDisplayText(result[0]), /Early events\./);
    assert.match(messageDisplayText(result[0]), /Later events\./);
    assert.equal(hasSummary(result[0]), true);
    assert.equal(result[1], seventh);
    assert.equal(result.some(message => message === fifth || message === sixth), false);
    assert.deepEqual(generationExtra['context-compaction'], { summaryIds: ['summary-1', 'summary-2'] });

    for (const mode of ['continue', 'autosuggest', 'impersonate', 'summary']) {
      const other = transform.apply(history, {
        allMessages: messages,
        mode,
        targetIndex: 5,
        targetMessage: target
      });
      assert.equal(other.length, 2);
      assert.match(messageDisplayText(other[0]), /Later events\./);
      assert.equal(other[1], seventh);
    }

    const inspected = transform.apply(history, {
      allMessages: messages,
      mode: 'inspect',
      targetIndex: 5,
      targetMessage: target
    });
    assert.equal(inspected.length, 4);
    assert.match(messageDisplayText(inspected[0]), /Early events\./);
    assert.doesNotMatch(messageDisplayText(inspected[0]), /Later events\./);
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
    readerMessage('Old question.', 's1'),
    irisMessage('Old answer.', 's2'),
    readerMessage('Recent question.', 's3'),
    irisMessage('Recent answer.', 's4')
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

    assert.deepEqual(app.messages.map(message => messageDisplayText(message)), [
      'Old question.',
      'Old answer.',
      'Manual summary text.',
      'Recent question.',
      'Recent answer.'
    ]);
    const summary = app.messages[2];
    assert.equal(hasSummary(summary), true);
    assert.equal(messageIsSystem(summary), true);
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
    readerMessage('Old question.', 's1'),
    irisMessage('Old answer.', 's2'),
    readerMessage('Recent question.', 's3'),
    irisMessage('Recent answer.', 's4')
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
      if (app.messages.some(hasSummary)) break;
      await harness.settle();
    }

    const summary = app.messages.find(hasSummary);
    assert.ok(summary);
    const request = harness.requests('POST', '/api/generate')[0];
    assert.ok(request);
    assert.deepEqual(request.json.tools.map(tool => tool.function?.name ?? tool.name), ['lookup']);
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
    readerMessage('Old question.', 's1'),
    irisMessage('Old answer.', 's2'),
    readerMessage('Recent question.', 's3'),
    irisMessage('Recent answer.', 's4')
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
      if (app.messages.some(hasSummary)) break;
      await harness.settle();
    }

    const summary = app.messages.find(hasSummary);
    assert.ok(summary);
    const request = harness.requests('POST', '/api/generate')[0];
    assert.ok(request);
    const promptText = request.json.messages
      .map(message => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')))
      .join('\n');
    assert.ok(promptText.includes('inline_note: Take an inline note.'), promptText.slice(0, 3000));
  } finally {
    unregister();
    await handle.close();
    await harness.dispose();
  }
});

function routeContextWindows(env, tag, chatWindow, compactionWindow) {
  const chatProvider = `${tag}-chat`;
  const compactionProvider = `${tag}-compaction`;
  const chatModel = `${tag}-chat-model`;
  const compactionModel = `${tag}-compaction-model`;
  env.route('GET', '/api/providers', () => ({
    providers: [
      {
        id: chatProvider,
        type: 'generic',
        baseUrl: `http://${chatProvider}.test`,
        defaultModel: chatModel,
        options: {},
        hasApiKey: true
      },
      {
        id: compactionProvider,
        type: 'generic',
        baseUrl: `http://${compactionProvider}.test`,
        defaultModel: compactionModel,
        options: {},
        hasApiKey: true
      }
    ],
    defaultProvider: chatProvider,
    routing: {
      chat: { provider: chatProvider, model: chatModel },
      compaction: { provider: compactionProvider, model: compactionModel }
    }
  }));
  env.route('POST', /\/api\/providers\/[^/]+\/models$/, request => ({
    models: [
      request.path.includes(`/${chatProvider}/`)
        ? { id: chatModel, parameters: { contextLength: chatWindow } }
        : { id: compactionModel, parameters: { contextLength: compactionWindow } }
    ]
  }));
  return { chatModel, compactionModel };
}

function routingMessages(model, totalTokens = 30000) {
  return [
    readerMessage('Old question.', 's1'),
    irisMessage('Old answer.', 's2'),
    readerMessage('Recent question.', 's3'),
    irisMessage('Recent answer.', 's4', {
      generation: { model, usage: { total_tokens: totalTokens } }
    })
  ];
}

test('compacts at the smaller of the chat and compaction context windows', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const route = routeContextWindows(env, 'first', 32000, 128000);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = routingMessages(route.chatModel);
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: {
      automatic: true,
      triggerMode: 'percent',
      percentThreshold: 90,
      keepMessages: 1,
      minCharacterResponses: 0
    }
  });

  try {
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (app.messages.some(hasSummary)) break;
      await harness.settle();
    }

    assert.ok(app.messages.some(hasSummary));
    assert.equal(env.requests.filter(request => request.path === '/api/token-count').length, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('recounts with the compaction tokenizer when the compaction window is smaller', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const route = routeContextWindows(env, 'second', 128000, 8000);
  const counted = [];
  env.route('POST', '/api/token-count', request => {
    counted.push(request.json);
    return { count: 7500 };
  });
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = routingMessages(route.chatModel, 5000);
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: {
      automatic: true,
      triggerMode: 'percent',
      percentThreshold: 90,
      keepMessages: 1,
      minCharacterResponses: 0
    }
  });

  try {
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (app.messages.some(hasSummary)) break;
      await harness.settle();
    }

    assert.ok(app.messages.some(hasSummary));
    assert.equal(counted.length, 1);
    assert.equal(counted[0].llmRequestType, 'compaction');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('token trigger skips context window detection', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const route = routeContextWindows(env, 'tokens', 32000, 128000);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = routingMessages(route.chatModel);
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: {
      automatic: true,
      triggerMode: 'tokens',
      tokenThreshold: 1,
      keepMessages: 1,
      minCharacterResponses: 0
    }
  });

  try {
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (app.messages.some(hasSummary)) break;
      await harness.settle();
    }

    assert.ok(app.messages.some(hasSummary));
    assert.equal(env.requests.filter(request => request.path === '/api/providers').length, 0);
    assert.equal(env.requests.filter(request => /\/models$/.test(request.path)).length, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('context window override skips context window detection', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const route = routeContextWindows(env, 'override', 32000, 128000);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Summary text.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = routingMessages(route.chatModel);
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: {
      automatic: true,
      triggerMode: 'percent',
      percentThreshold: 90,
      contextWindowOverride: 1000,
      keepMessages: 1,
      minCharacterResponses: 0
    }
  });

  try {
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (app.messages.some(hasSummary)) break;
      await harness.settle();
    }

    assert.ok(app.messages.some(hasSummary));
    assert.equal(env.requests.filter(request => request.path === '/api/providers').length, 0);
    assert.equal(env.requests.filter(request => /\/models$/.test(request.path)).length, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('previews the compaction summary request', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [];
  for (let index = 0; index < 12; index += 1) {
    app.messages.push(readerMessage(`Question ${index}.`, `u${index}`));
    app.messages.push(irisMessage(`Answer ${index}.`, `a${index}`));
  }
  const handle = await setupExtension(harness, 'context-compaction', {
    name: 'Context Compaction',
    storage: {
      automatic: false,
      triggerMode: 'words',
      wordThreshold: 100000,
      keepMessages: 6,
      minCharacterResponses: 10
    }
  });

  try {
    app.contextPreviewMode = 'context-compaction.summary';
    await app.refreshContextPreview();

    assert.ok(app.contextPreview);
    assert.equal(app.contextPreview.requestType, 'compaction');
    assert.match(app.contextPreview.messages.at(-1).content, /context compaction/);
    assert.equal(app.contextPreviewError, '');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
