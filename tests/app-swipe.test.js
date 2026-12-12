import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, jsonResponse, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { on } from '../public/extension-core/events.js';
import { EMPTY_CONTINUATION_PROMPT } from '../public/prompt.js';

test('switches swipes, restores swipe extras, and persists the selection', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const events = [];
  const unsubscribe = on('messagesChanged', event => events.push(event));
  try {
    const app = prepareChat(harness);
    app.messages = [{
      name: 'Iris',
      is_user: false,
      mes: 'First.',
      send_date: 's0',
      extra: { reasoning: 'Old.' },
      swipes: ['First.', 'Second.', 'Third.'],
      swipe_id: 0,
      swipe_info: [
        { send_date: 's1', gen_started: 'g1', gen_finished: 'f1', extra: { reasoning: 'One.', model: 'model-one' } },
        { send_date: 's2', gen_started: 'g2', gen_finished: 'f2', extra: { reasoning: 'Two.', model: 'model-two' } },
        { send_date: 's3', extra: {} }
      ]
    }];

    app.chatRequestError = { title: 'Backend error', message: 'Previous failure.' };
    await app.switchSwipe(0, -1);
    assert.equal(app.chatRequestError, null);
    const wrapped = app.messages[0];
    assert.equal(wrapped.mes, 'Third.');
    assert.equal(wrapped.swipe_id, 2);
    assert.equal(wrapped.extra.reasoning, undefined);
    assert.equal(wrapped.extra.model, undefined);

    await app.switchSwipe(0, 1);
    const first = app.messages[0];
    assert.equal(first.mes, 'First.');
    assert.equal(first.swipe_id, 0);
    assert.equal(first.send_date, 's1');
    assert.equal(first.gen_started, 'g1');
    assert.equal(first.gen_finished, 'f1');
    assert.equal(first.extra.reasoning, 'One.');
    assert.equal(first.extra.model, 'model-one');

    const saves = harness.requests('PUT', '/api/characters/iris/chats/tavern');
    assert.equal(saves.length, 2);
    assert.equal(saves[1].json.messages[0].swipe_id, 0);
    assert.equal(saves[1].json.messages[0].mes, 'First.');
    assert.deepEqual(events.map(event => event.source), ['swipe', 'swipe']);
    assert.equal(events[0].messages[0].mes, 'Third.');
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
    app.messages = [{
      name: 'Iris',
      is_user: false,
      mes: 'First.',
      extra: {},
      swipes: ['First.', 'Second.'],
      swipe_id: 0,
      swipe_info: [{ extra: {} }, { extra: {} }]
    }];

    await app.switchSwipe(0, 1);
    assert.equal(app.messages[0].swipe_id, 1);
    assert.equal(app.messages[0].mes, 'Second.');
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
    app.messages = [{
      name: 'Iris',
      is_user: false,
      mes: 'First.',
      extra: {},
      swipes: ['First.', 'Second.'],
      swipe_id: 0,
      swipe_info: [{ extra: {} }, { extra: {} }]
    }];

    await app.switchSwipe(0, 1);
    assert.equal(app.messages[0].swipe_id, 0);
    assert.equal(app.messages[0].mes, 'First.');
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
    app.messages = [{
      name: 'Iris',
      is_user: false,
      mes: 'Second.',
      send_date: 's2',
      extra: { reasoning: 'Two.' },
      swipes: ['First.', 'Second.', 'Third.'],
      swipe_id: 1,
      swipe_info: [
        { send_date: 's1', extra: {} },
        { send_date: 's2', gen_started: 'g2', gen_finished: 'f2', extra: { reasoning: 'Two.' } },
        { send_date: 's3', extra: {} }
      ]
    }];

    await app.deleteSwipe(0, 0);
    const afterFirst = app.messages[0];
    assert.deepEqual(afterFirst.swipes, ['Second.', 'Third.']);
    assert.deepEqual(afterFirst.swipe_info.map(item => item.send_date), ['s2', 's3']);
    assert.equal(afterFirst.swipe_id, 0);
    assert.equal(afterFirst.mes, 'Second.');
    assert.equal(afterFirst.extra.reasoning, 'Two.');
    assert.equal(afterFirst.send_date, 's2');

    await app.extensionDeleteSwipe(0, 0);
    const afterSecond = app.messages[0];
    assert.deepEqual(afterSecond.swipes, ['Third.']);
    assert.deepEqual(afterSecond.swipe_info.map(item => item.send_date), ['s3']);
    assert.equal(afterSecond.swipe_id, 0);
    assert.equal(afterSecond.mes, 'Third.');
    assert.equal(afterSecond.extra.reasoning, undefined);
    assert.equal(afterSecond.send_date, 's3');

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
      { name: 'Master', is_user: true, is_system: false, mes: 'Hi.', extra: {} },
      {
        name: 'Iris',
        is_user: false,
        mes: 'Old reply.',
        extra: {},
        swipes: ['Old reply.'],
        swipe_id: 0,
        swipe_info: [{ extra: {} }]
      }
    ];

    app.followChatEnd = false;
    await app.generateReply({ swipeIndex: 1 });

    assert.equal(app.followChatEnd, true);

    const message = app.messages[1];
    assert.equal(message.swipes.length, 2);
    assert.equal(message.swipes[0], 'Old reply.');
    assert.equal(message.swipes[1], 'New reply.');
    assert.equal(message.swipe_id, 1);
    assert.equal(message.mes, 'New reply.');
    assert.equal(message.extra.reasoning, 'Thinking again.');
    assert.equal(message.extra.model, 'test-model');
    assert.equal(message.swipe_info[1].extra.reasoning, 'Thinking again.');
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
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Old reply.', extra: {} }];
    app.draftMessage = '';

    await app.sendMessage();

    assert.equal(app.messages.length, 2);
    assert.equal(app.messages[1].mes, 'More story.');
    assert.equal(app.messages[1].extra.continuation, true);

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
