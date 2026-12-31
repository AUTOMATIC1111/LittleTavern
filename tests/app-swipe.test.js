import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, jsonResponse, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { on } from '../public/extension-core/events.js';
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

test('empty send after an assistant message creates a new reply with the empty input prompt', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'More story.' },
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

    assert.equal(app.messages.length, 2);
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(messageDisplayText(app.messages[0]), 'Old reply.');
    const reply = app.messages[1];
    assert.equal(messageDisplayText(reply), 'More story.');
    assert.equal(messageGenerationOf(reply).continuation, undefined);
    assert.equal(messageGenerationOf(reply).emptyInput, true);
    const context = await app.extensionBuildMessageContext(1, { skipStored: true });
    assert.equal(context.messages.some(message => String(message.content ?? '').includes(EMPTY_CONTINUATION_PROMPT)), true);

    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.prefill, undefined);
    assert.equal(generation.json.tools, undefined);
    assert.equal(generation.json.messages.some(message => message.role === 'tool'), false);
    assert.deepEqual(generation.json.messages.at(-2), {
      role: 'assistant',
      content: 'Old reply.',
      reasoning_content: 'Plan.'
    });
    assert.deepEqual(generation.json.messages.at(-1), {
      role: 'user',
      content: EMPTY_CONTINUATION_PROMPT
    });
    const saves = harness.requests('PUT', '/api/characters/iris/chats/tavern');
    assert.equal(saves.length, 1);
    assert.equal(saves[0].json.messages.length, 2);
  } finally {
    await harness.dispose();
  }
});

test('empty send in an empty chat requests a new reply with the empty input prompt', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'First reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.draftMessage = '';

    await app.sendMessage();

    assert.equal(app.messages.length, 1);
    assert.equal(messageDisplayText(app.messages[0]), 'First reply.');
    assert.equal(messageGenerationOf(app.messages[0]).emptyInput, true);
    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.messages.at(-1).role, 'user');
    assert.equal(generation.json.messages.at(-1).content.includes(EMPTY_CONTINUATION_PROMPT), true);
  } finally {
    await harness.dispose();
  }
});

test('empty send after a user message requests a reply without the empty input prompt', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hi.', { name: 'Master' })];
    app.draftMessage = '';

    await app.sendMessage();

    assert.equal(app.messages.length, 2);
    assert.equal(messageDisplayText(app.messages[1]), 'Reply.');
    assert.equal(messageGenerationOf(app.messages[1]).emptyInput, undefined);
    const generation = harness.request('POST', '/api/generate');
    const messages = generation.json.messages;
    assert.equal(messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT), false);
    assert.equal(messages.at(-1).role, 'user');
    assert.equal(messages.at(-1).content.endsWith('Hi.'), true);
    const context = await app.extensionBuildMessageContext(1, { skipStored: true });
    assert.equal(context.messages.some(message => String(message.content ?? '').includes(EMPTY_CONTINUATION_PROMPT)), false);
  } finally {
    await harness.dispose();
  }
});

test('Generate reply shortcut creates a new reply after an assistant message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Shortcut reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      swipes: [{
        id: 'sw_shortcut',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [textSegment('Old reply.')] }]
      }]
    })];
    const event = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      ctrlKey: true,
      shiftKey: false,
      altKey: true,
      metaKey: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault() {
        this.defaultPrevented = true;
      }
    };
    app.handleKeydown(event);
    for (let attempt = 0; attempt < 100 && (!app.isGenerating || app.messages.length < 2); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    await harness.settle();

    assert.equal(event.defaultPrevented, true);
    assert.equal(app.messages.length, 2);
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(messageDisplayText(app.messages[1]), 'Shortcut reply.');
    assert.equal(messageGenerationOf(app.messages[1]).emptyInput, true);
    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.prefill, undefined);
    assert.equal(generation.json.messages.at(-1).role, 'user');
    assert.equal(generation.json.messages.at(-1).content.includes(EMPTY_CONTINUATION_PROMPT), true);
  } finally {
    await harness.dispose();
  }
});
