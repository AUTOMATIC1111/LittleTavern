import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, jsonResponse, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { on } from '../public/extension-core/events.js';
import { registerTool } from '../public/extension-core/tools.js';
import { EMPTY_CONTINUATION_PROMPT } from '../public/prompt.js';
import {
  activeSwipeIndex,
  activeSwipeOf,
  messageDate,
  messageDisplayText,
  messageGenerationOf,
  messageReasoningText
} from '../public/message-view.js';
import { messageFixture, reasoningSegment, swipeText, textSegment, userMessageFixture } from './support/message-fixtures.js';

function assistantSwipesMessage() {
  return messageFixture({
    id: 'msg_iris',
    createdAt: 's0',
    activeSwipeId: 'sw_1',
    swipes: [
      {
        id: 'sw_1',
        speaker: { name: 'Iris' },
        createdAt: 's1',
        startedAt: 'g1',
        finishedAt: 'f1',
        rounds: [{ segments: [reasoningSegment('One.'), textSegment('First.')] }],
        generation: { model: 'model-one' }
      },
      {
        id: 'sw_2',
        speaker: { name: 'Iris' },
        createdAt: 's2',
        startedAt: 'g2',
        finishedAt: 'f2',
        rounds: [{ segments: [reasoningSegment('Two.'), textSegment('Second.')] }],
        generation: { model: 'model-two' }
      },
      {
        id: 'sw_3',
        speaker: { name: 'Iris' },
        createdAt: 's3',
        rounds: [{ segments: [textSegment('Third.')] }]
      }
    ]
  });
}

test('switches swipes, projects active swipe state, and persists the selection', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const events = [];
  const unsubscribe = on('messagesChanged', event => events.push(event));
  try {
    const app = prepareChat(harness);
    app.messages = [assistantSwipesMessage()];

    app.chatRequestError = { title: 'Backend error', message: 'Previous failure.' };
    await app.switchSwipe(0, -1);
    assert.equal(app.chatRequestError, null);
    const wrapped = app.messages[0];
    assert.equal(messageDisplayText(wrapped), 'Third.');
    assert.equal(activeSwipeIndex(wrapped), 2);
    assert.equal(messageReasoningText(wrapped), '');
    assert.equal(messageGenerationOf(wrapped)?.model, undefined);

    await app.switchSwipe(0, 1);
    const first = app.messages[0];
    assert.equal(messageDisplayText(first), 'First.');
    assert.equal(activeSwipeIndex(first), 0);
    assert.equal(messageDate(first), 'f1');
    assert.equal(messageReasoningText(first), 'One.');
    assert.equal(messageGenerationOf(first).model, 'model-one');
    assert.equal(activeSwipeOf(first).startedAt, 'g1');

    const saves = harness.requests('PUT', '/api/characters/iris/chats/tavern');
    assert.equal(saves.length, 2);
    assert.ok(JSON.stringify(saves).includes('sw_1'));
    assert.deepEqual(events.map(event => event.source), ['swipe', 'swipe']);
    assert.equal(messageDisplayText(events[0].messages[0]), 'Third.');
  } finally {
    unsubscribe();
    await harness.dispose();
  }
});

test('keeps the new swipe on conflict and reverts on other save errors', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env, { conflict: true });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'msg_iris',
      activeSwipeId: 'sw_1',
      swipes: [
        { id: 'sw_1', speaker: { name: 'Iris' }, createdAt: 's1', rounds: [{ segments: [textSegment('First.')] }] },
        { id: 'sw_2', speaker: { name: 'Iris' }, createdAt: 's2', rounds: [{ segments: [textSegment('Second.')] }] }
      ]
    })];

    await app.switchSwipe(0, 1);
    assert.equal(activeSwipeIndex(app.messages[0]), 1);
    assert.equal(messageDisplayText(app.messages[0]), 'Second.');
    assert.ok(app.chatConflict);
  } finally {
    await harness.dispose();
  }

  const failing = createBrowserEnvironment();
  chatRoutes(failing, {
    save: () => jsonResponse({ error: 'disk full' }, { status: 500 })
  });
  const failingHarness = createAppHarness({ environment: failing, mount: false });
  try {
    const app = prepareChat(failingHarness);
    app.messages = [messageFixture({
      id: 'msg_iris',
      activeSwipeId: 'sw_1',
      swipes: [
        { id: 'sw_1', speaker: { name: 'Iris' }, createdAt: 's1', rounds: [{ segments: [textSegment('First.')] }] },
        { id: 'sw_2', speaker: { name: 'Iris' }, createdAt: 's2', rounds: [{ segments: [textSegment('Second.')] }] }
      ]
    })];

    await app.switchSwipe(0, 1);
    assert.equal(activeSwipeIndex(app.messages[0]), 0);
    assert.equal(messageDisplayText(app.messages[0]), 'First.');
    const toast = app.activeToasts.find(item => item.type === 'error');
    assert.equal(toast.title, 'Save failed');
    assert.equal(toast.message, 'PUT /api/characters/iris/chats/tavern failed: disk full');
  } finally {
    await failingHarness.dispose();
  }
});

test('deletes a chosen swipe and keeps the visible swipe when deleting others', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'msg_iris',
      createdAt: 's0',
      activeSwipeId: 'sw_2',
      swipes: [
        { id: 'sw_1', speaker: { name: 'Iris' }, createdAt: 's1', finishedAt: 's1', rounds: [{ segments: [textSegment('First.')] }] },
        {
          id: 'sw_2',
          speaker: { name: 'Iris' },
          createdAt: 's2',
          startedAt: 'g2',
          finishedAt: 'f2',
          rounds: [{ segments: [reasoningSegment('Two.'), textSegment('Second.')] }]
        },
        { id: 'sw_3', speaker: { name: 'Iris' }, createdAt: 's3', finishedAt: 's3', rounds: [{ segments: [textSegment('Third.')] }] }
      ]
    })];

    await app.deleteSwipe(0, 0);
    const afterFirst = app.messages[0];
    assert.deepEqual(afterFirst.swipes.map(swipe => swipe.id), ['sw_2', 'sw_3']);
    assert.equal(activeSwipeIndex(afterFirst), 0);
    assert.equal(messageDisplayText(afterFirst), 'Second.');
    assert.equal(messageReasoningText(afterFirst), 'Two.');
    assert.equal(messageDate(afterFirst), 'f2');

    await app.extensionDeleteSwipe(0, 0);
    const afterSecond = app.messages[0];
    assert.deepEqual(afterSecond.swipes.map(swipe => swipe.id), ['sw_3']);
    assert.equal(activeSwipeIndex(afterSecond), 0);
    assert.equal(messageDisplayText(afterSecond), 'Third.');
    assert.equal(messageReasoningText(afterSecond), '');
    assert.equal(messageDate(afterSecond), 's3');

    const saves = harness.requests('PUT', '/api/characters/iris/chats/tavern');
    assert.equal(saves.length, 2);
  } finally {
    await harness.dispose();
  }
});

test('generates a new swipe on the target message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'start', model: 'test-model' },
    { type: 'reasoning', text: 'Thinking again.' },
    { type: 'delta', text: 'New reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [
      userMessageFixture('Hi.', { name: 'Master' }),
      messageFixture({
        id: 'msg_old',
        swipes: [{
          id: 'sw_old',
          speaker: { name: 'Iris' },
          createdAt: '2026-01-01T00:00:00.000Z',
          rounds: [{ segments: [textSegment('Old reply.')] }]
        }]
      })
    ];

    app.followChatEnd = false;
    await app.generateReply({ swipeIndex: 1 });

    assert.equal(app.followChatEnd, true);

    const message = app.messages[1];
    assert.equal(message.swipes.length, 2);
    assert.equal(swipeText(message, 0), 'Old reply.');
    assert.equal(swipeText(message, 1), 'New reply.');
    assert.equal(activeSwipeIndex(message), 1);
    assert.equal(messageDisplayText(message), 'New reply.');
    assert.equal(messageReasoningText(message), 'Thinking again.');
    assert.equal(messageGenerationOf(message).model, 'test-model');
    assert.equal(app.messages.length, 2);

    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.messages.at(-1).content.endsWith('Hi.'), true);
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('continues after an assistant message with the empty continuation prompt', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'More story.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      swipes: [{
        id: 'sw_old',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [textSegment('Old reply.')] }]
      }]
    })];
    app.draftMessage = '';

    await app.sendMessage();

    assert.equal(app.messages.length, 1);
    assert.equal(app.messages[0].swipes.length, 2);
    const message = app.messages[0];
    assert.equal(messageDisplayText(message), 'Old reply.More story.');
    assert.equal(swipeText(message, 0), 'Old reply.');
    assert.equal(swipeText(message, 1), 'Old reply.More story.');
    assert.equal(messageGenerationOf(message).continuation, true);

    const generation = harness.request('POST', '/api/generate');
    assert.deepEqual(generation.json.messages.at(-1), {
      role: 'user',
      content: EMPTY_CONTINUATION_PROMPT
    });
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('uses chat prefill for empty-input continuation when the backend supports it', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' More story.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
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
        id: 'sw_old',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [reasoningSegment('Plan.'), textSegment('Old reply.')] }]
      }]
    })];
    app.draftMessage = '';

    await app.sendMessage();

    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.prefill, 'reasoning_text');
    assert.deepEqual(generation.json.messages.at(-1), {
      role: 'assistant',
      content: 'Old reply.',
      reasoning_content: 'Plan.'
    });
    assert.equal(messageDisplayText(app.messages[0]), 'Old reply. More story.');
  } finally {
    await harness.dispose();
  }
});

test('uses a fake sync_output tool call for empty-input continuation when prefill is unavailable', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' More story.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
    app.messages = [messageFixture({
      swipes: [{
        id: 'sw_old',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [textSegment('Old reply.')] }]
      }]
    })];
    app.draftMessage = '';

    await app.sendMessage();

    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.prefill, undefined);
    assert.deepEqual(generation.json.tools.map(tool => tool.function.name), ['sync_output']);
    const seededAssistant = generation.json.messages.at(-2);
    assert.equal(seededAssistant.role, 'assistant');
    assert.equal(seededAssistant.content, 'Old reply.');
    assert.deepEqual(seededAssistant.tool_calls, [{
      id: 'call_sync_output',
      type: 'function',
      function: { name: 'sync_output', arguments: '{}' }
    }]);
    const toolResult = generation.json.messages.at(-1);
    assert.equal(toolResult.role, 'tool');
    assert.equal(toolResult.tool_call_id, 'call_sync_output');
    const resultPayload = JSON.parse(toolResult.content);
    assert.equal(resultPayload.status, 'ok');
    assert.ok(resultPayload.instruction.includes(EMPTY_CONTINUATION_PROMPT));
    assert.equal(messageDisplayText(app.messages[0]), 'Old reply. More story.');
    assert.equal(messageGenerationOf(app.messages[0]).continuation, true);
  } finally {
    await harness.dispose();
  }
});

test('builds one prompt when the empty-input continuation tool seed is rejected', async () => {
  const unregister = registerTool({
    id: 'sync_output',
    name: 'sync_output',
    description: 'Reserved tool name.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return 'unused';
    }
  });
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' More story.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
    app.messages = [messageFixture({
      swipes: [{
        id: 'sw_old',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [textSegment('Old reply.')] }]
      }]
    })];
    app.draftMessage = '';
    const assemblePrompt = app.assemblePrompt;
    let assembleCalls = 0;
    app.assemblePrompt = async options => {
      assembleCalls += 1;
      return assemblePrompt(options);
    };

    await app.sendMessage();

    assert.equal(assembleCalls, 1);
    const generation = harness.request('POST', '/api/generate');
    assert.deepEqual(generation.json.messages.at(-1), {
      role: 'user',
      content: EMPTY_CONTINUATION_PROMPT
    });
    assert.equal(messageDisplayText(app.messages[0]), 'Old reply. More story.');
  } finally {
    await harness.dispose();
    unregister();
  }
});
