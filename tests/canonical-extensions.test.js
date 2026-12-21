import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { actionButtons, messageBodyRenderers, reasoningBodyRenderers, toolBodyRenderers } from '../public/extension-core/registry.js';
import { registerTool } from '../public/extension-core/tools.js';
import { createCanonicalUserMessage } from '../public/chat-messages.js';
import { messageDisplayText, messageReasoningText, projectMessageEditorBlocks, swipeExtensionValue } from '../public/message-view.js';
import { messageFixture, reasoningSegment, roundFixture, textSegment, toolFixture } from './support/message-fixtures.js';

const CATALOG = {
  objects: [
    { id: 'receipt', family: 'Print & paper ephemera', desc: '', aliases: ['thermal receipt'] },
    { id: 'note', family: 'Print & paper ephemera', desc: '', aliases: [], fallback: true }
  ],
  skins: [
    { className: 'receipt-thermal', type: 'receipt', tags: ['thermal', 'white'], css: '.artifact.receipt-thermal {}' },
    { className: 'receipt-burnt', type: 'receipt', tags: ['burnt', 'thermal'], css: '.artifact.receipt-burnt {}' }
  ]
};

test('canonical message editing saves text blocks, reasoning, tools, and emotion', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const raw = 'Hello <emotion>joy</emotion> world';
  app.messages = [messageFixture({
    id: 'm1',
    swipes: [{
      id: 's1',
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({
        segments: [
          textSegment(raw, { id: 'seg1' }),
          reasoningSegment('Think.', { id: 'segr' })
        ],
        inlineExecutions: [{
          id: 'ie1',
          name: 'emotion',
          arguments: { emotion: 'joy' },
          anchor: { start: { segmentId: 'seg1', offset: 6 }, end: { segmentId: 'seg1', offset: 28 } },
          stripFromDisplay: true,
          stripFromHistory: true
        }],
        tools: [toolFixture({ callId: 'call1', name: 'lookup', arguments: '{"q":"x"}', result: 'ok' })]
      })],
      extensions: {
        emotions: [{ id: 'iris', name: 'Iris', label: 'joy', source: 'generated' }],
        autosuggest: ['first', 'second']
      }
    }]
  })];
  const handle = await setupExtension(harness, 'message-editing', {
    name: 'Message Editing',
    storage: { toolEditing: true }
  });
  const unregister = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Lookup',
    parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    execute() {
      return 'ok';
    }
  });
  try {
    assert.deepEqual(projectMessageEditorBlocks(app.messages[0]).map(block => block.text), ['Hello  world']);
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    await edit.methods.edit.call({ index: 0 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    body.methods.onBlockInput.call({}, { key: '0' }, { target: { value: 'Hi world' } });
    body.methods.onEmotionChange.call({}, { target: { value: 'sad' } });
    const reasoning = reasoningBodyRenderers.find(item => item.id === 'message-editing.reasoning').component;
    reasoning.methods.onInput.call({}, { target: { value: 'New think.' } });
    const tool = toolBodyRenderers.find(item => item.id === 'message-editing.tool').component;
    const toolPart = app.messageParts(app.messages[0]).find(item => item.type === 'tool' && item.name === 'lookup');
    const part = toolPart;
    assert.ok(part);
    tool.methods.setResult.call({ part, partIndex: 0, ...tool.methods }, { target: { value: 'changed' } });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();

    const message = app.messages[0];
    const swipe = message.swipes[0];
    assert.equal(messageDisplayText(message), 'Hi world');
    assert.equal(messageReasoningText(message), 'New think.');
    assert.deepEqual(swipeExtensionValue(message, 'emotions'), [{ id: 'iris', name: 'Iris', label: 'sad', source: 'user' }]);
    assert.deepEqual(swipeExtensionValue(message, 'autosuggest'), ['first', 'second']);
    assert.equal(swipe.rounds[0].tools[0].result, 'changed');
    assert.equal(swipe.rounds[0].tools[0].display, 'changed');
    const text = swipe.rounds[0].segments.find(segment => segment.type === 'text');
    const editedReasoning = swipe.rounds[0].segments.find(segment => segment.type === 'reasoning');
    assert.equal(text.edited, true);
    assert.equal(text.tokens, undefined);
    assert.match(text.raw, /<emotion>joy<\/emotion>/);
    assert.equal(editedReasoning.raw, 'New think.');
    assert.equal(editedReasoning.edited, true);
    assert.equal(editedReasoning.signature, undefined);
    assert.equal(editedReasoning.tokens, undefined);
    assert.equal(projectMessageEditorBlocks(message).some(block => block.text.includes('suggestions')), false);
  } finally {
    unregister();
    await handle.close();
    await harness.dispose();
  }
});

test('canonical inline emotion generation sets generated extension state and avatar', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const emotionUrl = '/api/extensions/emotions/image?character=iris&label=joy&v=1';
  env.route('GET', '/api/extensions/emotions/state', () => ({
    state: { base: null },
    images: [{ label: 'joy', url: emotionUrl, mime: 'image/png' }]
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: '<emotion>joy</emotion>\n\nHello.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=1' };
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [] });
    await harness.settle();
    app.messages = [createCanonicalUserMessage('Hi.', { name: 'Master' })];
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    const swipe = message.swipes[0];
    const display = app.messageDisplayParts(message);
    assert.equal(display.filter(part => part.type === 'text').map(part => part.text).join(''), 'Hello.');
    assert.equal(display.some(part => part.type === 'text' && part.text.includes('emotion')), false);
    assert.deepEqual(swipeExtensionValue(message, 'emotions'), [{ id: 'iris', name: 'Iris', label: 'joy', source: 'generated' }]);
    assert.equal(swipe.rounds[0].inlineExecutions[0].name, 'emotion');
    assert.equal(swipe.rounds[0].inlineExecutions[0].stripFromDisplay, true);
    assert.equal(swipe.rounds[0].inlineExecutions[0].stripFromHistory, true);
    assert.equal(app.messageAvatar(message), emotionUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical native emotion tool writes the same generated extension state', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const emotionUrl = '/api/extensions/emotions/image?character=iris&label=joy&v=1';
  env.route('GET', '/api/extensions/emotions/state', () => ({
    state: { base: null },
    images: [{ label: 'joy', url: emotionUrl, mime: 'image/png' }]
  }));
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_e', name: 'emotion', argumentsDelta: '{"emotion":"joy"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'Hello.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=1' };
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [] });
    await harness.settle();
    app.messages = [createCanonicalUserMessage('Hi.', { name: 'Master' })];
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    const swipe = message.swipes[0];
    assert.equal(swipe.rounds[0].tools[0].name, 'emotion');
    assert.equal(swipe.rounds[0].tools[0].data.label, 'joy');
    assert.deepEqual(swipeExtensionValue(message, 'emotions'), [{ id: 'iris', name: 'Iris', label: 'joy', source: 'generated' }]);
    assert.equal(app.messageAvatar(message), emotionUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical autosuggest records an inline strip record and keeps suggestions out of editor blocks', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Hello there.\n<suggestions>\n- run\n- hide\n</suggestions>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });
  try {
    handle.api.events.emit('chatOpened', { messages: [], chat: app.chatInfo() });
    app.messages = [createCanonicalUserMessage('Hi.', { name: 'Master' })];
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    const swipe = message.swipes[0];
    assert.equal(messageDisplayText(message).trim(), 'Hello there.');
    assert.deepEqual(swipeExtensionValue(message, 'autosuggest'), ['run', 'hide']);
    const execution = swipe.rounds[0].inlineExecutions.find(item => item.name === 'suggestions');
    assert.equal(execution.stripFromDisplay, true);
    assert.equal(execution.stripFromHistory, true);
    assert.equal(projectMessageEditorBlocks(message)[0].text.includes('suggestions'), false);
    assert.equal(projectMessageEditorBlocks(message)[0].text.includes('hide'), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical artifacts render partial tags without executing and persist chosen skins', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/extensions/artifacts/catalog', () => CATALOG);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'artifacts', { name: 'Artifacts' });
  try {
    const partialRaw = 'Before <artifact>receipt: thermal\nBody still open';
    app.messages = [messageFixture({
      id: 'm1',
      swipes: [{
        id: 's1',
        rounds: [roundFixture({ segments: [textSegment(partialRaw, { id: 'seg1' })] })]
      }]
    })];
    const partialParts = app.messageDisplayParts(app.messages[0]);
    assert.equal(partialParts[0].type, 'text');
    assert.equal(partialParts[0].text, 'Before ');
    const preview = partialParts[1];
    assert.equal(preview.type, 'tool');
    assert.equal(preview.name, 'artifact');
    assert.equal(preview.partial, true);
    assert.equal(JSON.parse(preview.arguments).content, 'receipt: thermal\nBody still open');
    assert.equal(app.messages[0].swipes[0].rounds[0].inlineExecutions, undefined);
    assert.equal(app.messages[0].swipes[0].rounds[0].segments[0].raw, partialRaw);

    const completedRaw = '<artifact>receipt: thermal\nBody</artifact>';
    app.messages = [messageFixture({
      id: 'm2',
      swipes: [{
        id: 's2',
        rounds: [roundFixture({
          segments: [textSegment(completedRaw, { id: 'seg2' })],
          inlineExecutions: [{
            id: 'ie_art',
            name: 'artifact',
            arguments: { content: 'receipt: thermal\nBody' },
            anchor: { start: { segmentId: 'seg2', offset: 0 }, end: { segmentId: 'seg2', offset: completedRaw.length } },
            stripFromDisplay: true,
            stripFromHistory: false
          }]
        })]
      }]
    })];
    const artifactPart = app.messageParts(app.messages[0]).find(part => part.type === 'tool');
    const tool = app.availableTools.find(item => item.name === 'artifact');
    const card = tool.component;
    await card.methods.chooseSkin.call({
      part: artifactPart,
      partIndex: 0,
      index: 0,
      artifact: { skin: 'receipt-thermal' },
      closePicker() {},
      ...card.methods
    }, 'receipt-burnt');
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.swipes[0].rounds[0].inlineExecutions[0].data.artifactSkin, 'receipt-burnt');
    assert.equal(message.swipes[0].rounds[0].segments[0].raw, completedRaw);
    const rendered = app.messageParts(message).find(part => part.type === 'tool');
    assert.equal(rendered.data.artifactSkin, 'receipt-burnt');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical imagegen attaches generated images and records execution image references', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/extensions/imagegen-chat/data', () => ({ data: {} }));
  env.route('GET', '/api/imagegen/connections', () => ({ connections: [] }));
  env.route('GET', '/api/imagegen/profiles', () => ({
    profiles: [{ name: 'P', available: true, params: { width: 4, height: 4 } }]
  }));
  env.route('POST', '/api/imagegen/generate', () => ({
    images: [{ base64: 'AAECAw==', mime: 'image/png', width: 4, height: 5 }]
  }));
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-gen', path: '/images/img-gen', mime: 'image/png', width: 4, height: 5 }
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Look <generate_image>a tree</generate_image> now' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'imagegen-chat', {
    name: 'ImageGen',
    storage: { profile: 'P' }
  });
  try {
    handle.api.events.emit('chatOpened', { messages: [] });
    app.messages = [createCanonicalUserMessage('Paint', { name: 'Master' })];
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    const swipe = message.swipes[0];
    assert.equal(messageDisplayText(message), 'Look  now');
    assert.deepEqual(swipe.images.map(image => image.id), ['img-gen']);
    const execution = swipe.rounds[0].inlineExecutions.find(item => item.name === 'generate_image');
    assert.deepEqual(execution.imageIds, ['img-gen']);
    const toolPart = app.messageParts(message).find(item => item.type === 'tool' && item.name === 'generate_image');
    assert.deepEqual(app.inlineImages(toolPart, message).map(image => image.id), ['img-gen']);
    assert.deepEqual(app.messageBottomImages(message), []);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical message context loads saved diagnostics without legacy promptContext', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/characters/iris/chats/tavern/diagnostics/ref1', () => ({
    snapshot: {
      payload: {
        messages: [{ role: 'user', content: 'Stored prompt' }],
        segments: [{ category: 'user', text: 'Stored prompt' }],
        tools: [],
        lorebook: null,
        lorebookKeywords: ['kw']
      }
    }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'm1',
    swipes: [{
      id: 's1',
      speaker: { name: 'Iris' },
      diagnosticsRef: 'ref1',
      rounds: [roundFixture({
        segments: [
          reasoningSegment('Think.', { id: 'seg' }),
          textSegment('Visible.', { id: 'segt' })
        ]
      })],
      generation: { model: 'm', usage: { prompt_tokens: 12 } }
    }]
  })];
  const handle = await setupExtension(harness, 'message-context', { name: 'Context' });
  try {
    const context = await app.extensionBuildMessageContext(0);
    assert.equal(context.stored, true);
    assert.equal(context.messages[0].content, 'Stored prompt');
    assert.equal(context.message.generation.model, 'm');
    assert.deepEqual(context.lorebookKeywords, ['kw']);
    assert.equal(context.message.text, 'Visible.');
    assert.equal(context.message.reasoning, 'Think.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
