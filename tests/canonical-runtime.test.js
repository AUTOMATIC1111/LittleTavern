import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { registerTool } from '../public/extension-core/tools.js';
import { on } from '../public/extension-core/events.js';
import { createCanonicalUserMessage } from '../public/chat-messages.js';
import { messageDisplayText, messageReasoningText, swipeExtensionValue } from '../public/message-view.js';
import { messageFixture, reasoningSegment, roundFixture, swipeFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';

test('canonical app generation accumulates segments, tokens, inline executions, and diagnostics', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'start', model: 'test-model' },
    { type: 'reasoning', text: 'Think.' },
    { type: 'delta', text: 'Look <artifact>Body</artifact> done.' },
    { type: 'logprobs', tokens: [
      { token: 'Think.', logprob: -0.1, reasoning: true },
      { token: 'Look', logprob: -0.2, reasoning: false },
      { token: ' <artifact>Body</artifact>', logprob: -0.3, reasoning: false },
      { token: ' done.', logprob: -0.4, reasoning: false }
    ] },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  let unregister = null;
  try {
    const app = prepareChat(harness);
    const seeded = [];
    unregister = registerTool({
      id: 'artifact',
      name: 'artifact',
      inline: true,
      description: 'Place an artifact.',
      parameters: { type: 'object', properties: { content: { type: 'string' } } },
      execute(args) {
        seeded.push(args);
        return { content: '', display: 'Card' };
      }
    });
    app.messages = [createCanonicalUserMessage('Hi.', { name: 'Master' })];
    await app.generateReply();
    await harness.settle();

    assert.deepEqual(seeded, [{ content: 'Body' }]);
    const message = app.messages[1];
    assert.equal(message.role, 'assistant');
    const swipe = message.swipes[0];
    assert.equal(messageDisplayText(message), 'Look  done.');
    assert.equal(messageReasoningText(message), 'Think.');
    const [reasoning, text] = swipe.rounds[0].segments;
    assert.equal(reasoning.tokens.map(entry => entry.token).join(''), 'Think.');
    assert.equal(text.tokens.map(entry => entry.token).join(''), text.raw);
    assert.equal(swipe.rounds[0].inlineExecutions[0].name, 'artifact');
    assert.equal(swipe.rounds[0].inlineExecutions[0].display, 'Card');
    assert.equal(typeof swipe.diagnosticsRef, 'string');
    const saved = harness.requests('PUT', '/api/characters/iris/chats/tavern')[0].json;
    assert.equal(saved.messages[1].role, 'assistant');
    assert.equal('mes' in saved.messages[1], false);
    assert.equal(saved.diagnostics[0].ref, swipe.diagnosticsRef);
    assert.equal(saved.diagnostics[0].payload.messages.length > 0, true);
  } finally {
    unregister?.();
    await harness.dispose();
  }
});

test('canonical continuation materializes a swipe with continueFrom, parent, and run-only metrics', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' more.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm1',
      swipes: [{
        id: 's1',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg1' })] })],
        generation: { model: 'parent-model', usage: { prompt_tokens: 100 } }
      }]
    })];
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    const child = message.swipes[1];
    assert.equal(message.activeSwipeId, child.id);
    assert.deepEqual(child.continueFrom, { round: 0, segment: 1 });
    assert.deepEqual(child.parent, { swipeId: 's1', cut: { round: 0, segment: 1 } });
    assert.equal(child.generation.model, undefined);
    assert.equal(child.generation.continuation, true);
    assert.equal(child.rounds[0].segments.map(segment => segment.raw).join(''), 'Hello. more.');
    assert.equal(messageDisplayText(message), 'Hello. more.');
    assert.equal(app.messages[0].swipes[0].rounds[0].segments[0].raw, 'Hello.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('continuation previews the accumulating swipe without mutating the stored message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' more' },
    { type: 'delta', text: ' detail.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const previews = [];
  let off = null;
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_preview',
      swipes: [{
        id: 's_preview',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_preview' })] })]
      }]
    })];
    off = on('streamDelta', () => {
      const message = app.messages[0];
      previews.push({
        activeSwipeId: message.activeSwipeId,
        display: messageDisplayText(message),
        stored: message.swipes[0].rounds[0].segments.map(segment => segment.raw).join('')
      });
    });
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    await harness.settle();

    assert.deepEqual(previews.map(item => item.display), ['Hello. more', 'Hello. more detail.']);
    assert.equal(previews.every(item => item.activeSwipeId !== 's_preview'), true);
    assert.deepEqual(previews.map(item => item.stored), ['Hello.', 'Hello.']);
    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    assert.equal(messageDisplayText(message), 'Hello. more detail.');
    assert.equal(message.swipes[0].rounds[0].segments[0].raw, 'Hello.');
  } finally {
    off?.();
    await handle.close();
    await harness.dispose();
  }
});

test('continuation keeps partial output as a swipe when stopped', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', request => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'delta', text: ' more' })}\n`));
        request.signal?.addEventListener('abort', () => {
          controller.error(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        });
      }
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const canceled = [];
  let off = null;
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_stop',
      swipes: [{
        id: 's_stop',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_stop' })] })]
      }]
    })];
    off = on('streamDelta', () => {
      app.stopGeneration();
    });
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const offCanceled = on('generationCanceled', payload => canceled.push(payload));
    await app.continueMessage(0, { source: 'continue' });
    await harness.settle();
    offCanceled();

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    assert.equal(message.activeSwipeId, message.swipes[1].id);
    assert.equal(messageDisplayText(message), 'Hello. more');
    assert.equal(message.swipes[0].rounds[0].segments[0].raw, 'Hello.');
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 1);
    assert.equal(canceled.length, 1);
  } finally {
    off?.();
    await handle.close();
    await harness.dispose();
  }
});

test('extension message previews clone input and restore the stored message', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_api_preview',
      swipes: [{
        id: 's_api_preview',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Original', { id: 'seg_api_preview' })] })]
      }]
    })];
    const previewMessage = JSON.parse(JSON.stringify(app.messages[0]));
    previewMessage.id = 'm_api_preview_copy';
    const id = handle.api.messages.preview(0, previewMessage);
    previewMessage.id = 'mutated_after_preview';
    assert.equal(app.messages[0].id, 'm_api_preview_copy');
    assert.equal(handle.api.messages.clearPreview(0, id), true);
    assert.equal(app.messages[0].id, 'm_api_preview');
    assert.equal(messageDisplayText(app.messages[0]), 'Original');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical continuation marks the app generating until it finishes', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let release = null;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  env.route('POST', '/api/generate', async () => {
    await gate;
    return streamResponse([
      { type: 'delta', text: ' more.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_generating',
      swipes: [{
        id: 's_generating',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_generating' })] })]
      }]
    })];
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const running = app.continueMessage(0, { source: 'continue' });
    await harness.settle();
    assert.equal(app.isGenerating, true);
    release();
    await running;
    await harness.settle();
    assert.equal(app.isGenerating, false);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello. more.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('continuation emits generationFinished after releasing the session lock', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' more.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  let updateError = null;
  let finished = 0;
  let off = null;
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_lock',
      swipes: [{
        id: 's_lock',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_lock' })] })]
      }]
    })];
    off = on('generationFinished', async () => {
      finished += 1;
      try {
        await app.extensionUpdateMessage(0, app.messages[0], { source: 'test' });
      } catch (error) {
        updateError = error;
      }
    });
    await app.continueMessage(0, { source: 'continue' });
    await harness.settle();
    assert.equal(finished, 1);
    assert.equal(updateError, null);
    assert.equal(app.messages[0].swipes.length, 2);
  } finally {
    off?.();
    await harness.dispose();
  }
});

test('an empty continuation reply leaves the existing chat unchanged', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_empty',
      swipes: [{
        id: 's_empty',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_empty' })] })]
      }]
    })];
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    await harness.settle();
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(app.messages[0].activeSwipeId, 's_empty');
    assert.equal(messageDisplayText(app.messages[0]), 'Hello.');
    assert.equal(app.activeToasts.some(item => item.type === 'error'), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('empty continuation of a fully written user message resolves without an error', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('This message is already complete.', { name: 'Master' })];

    const result = await app.continueMessage(0, { source: 'continue' });
    await harness.settle();

    assert.equal(result, null);
    assert.equal(app.chatRequestError, null);
    assert.equal(app.messages.length, 1);
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(messageDisplayText(app.messages[0]), 'This message is already complete.');
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 0);
  } finally {
    await harness.dispose();
  }
});

test('empty continuation still reports token limit and stream errors', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'done', finishReason: 'length' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({
      id: 'm_limit',
      swipes: [{
        id: 's_limit',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_limit' })] })]
      }]
    })];
    await assert.rejects(
      () => app.continueMessage(0, { source: 'continue' }),
      error => error.title === 'Token limit'
    );
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 0);
  } finally {
    await harness.dispose();
  }

  const errorEnv = createBrowserEnvironment();
  chatRoutes(errorEnv);
  errorEnv.route('POST', '/api/generate', () => streamResponse([
    { type: 'error', error: 'backend exploded' }
  ]));
  const errorHarness = createAppHarness({ environment: errorEnv, mount: false });
  try {
    const app = prepareChat(errorHarness);
    app.messages = [messageFixture({
      id: 'm_error',
      swipes: [{
        id: 's_error',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_error' })] })]
      }]
    })];
    await assert.rejects(
      () => app.continueMessage(0, { source: 'continue' }),
      /backend exploded/
    );
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(errorHarness.requests('PUT', '/api/characters/iris/chats/tavern').length, 0);
  } finally {
    await errorHarness.dispose();
  }
});

test('continuation does not restore stale autosuggest values from the prefix', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' more.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const continueHandle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const autosuggestHandle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });
  try {
    const app = prepareChat(harness);
    const raw = 'Hello.<suggestions>\n- old\n</suggestions>';
    app.messages = [messageFixture({
      id: 'm_suggest',
      swipes: [{
        id: 's_suggest',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({
          segments: [textSegment(raw, { id: 'seg_suggest' })],
          inlineExecutions: [{
            id: 'ie_suggest',
            name: 'suggestions',
            anchor: {
              start: { segmentId: 'seg_suggest', offset: 6 },
              end: { segmentId: 'seg_suggest', offset: raw.length }
            },
            stripFromDisplay: true,
            stripFromHistory: true
          }]
        })],
        extensions: { autosuggest: ['old'] }
      }]
    })];
    continueHandle.api.events.emit('chatOpened', { messages: app.messages });
    await continueHandle.api.messages.continueAt(0, { source: 'continue' });
    await harness.settle();
    const child = app.messages[0].swipes[1];
    assert.equal(swipeExtensionValue({ ...app.messages[0], activeSwipeId: child.id }, 'autosuggest'), undefined);
  } finally {
    await autosuggestHandle.close();
    await continueHandle.close();
    await harness.dispose();
  }
});

test('canonical continuation parses suggestions whose tag opened in the prefix', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: '\n- hide\n</suggestions>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const continueHandle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  const autosuggestHandle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });
  try {
    const app = prepareChat(harness);
    const prefix = 'Hello.\n<suggestions>\n- run';
    app.messages = [messageFixture({
      id: 'm_split_suggest',
      swipes: [{
        id: 's_split_suggest',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({
          segments: [textSegment(prefix, { id: 'seg_split_suggest' })]
        })]
      }]
    })];
    continueHandle.api.events.emit('chatOpened', { messages: app.messages });
    await continueHandle.api.messages.continueAt(0, { source: 'continue' });
    await harness.settle();
    await harness.settle();
    const message = app.messages[0];
    const child = message.swipes[1];
    const active = { ...message, activeSwipeId: child.id };
    assert.deepEqual(swipeExtensionValue(active, 'autosuggest'), ['run', 'hide']);
    assert.equal(messageDisplayText(active).trim(), 'Hello.');
  } finally {
    await autosuggestHandle.close();
    await continueHandle.close();
    await harness.dispose();
  }
});

test('canonical token reroll keeps the original swipe and the replacement alternatives', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' answer.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    const app = prepareChat(harness);
    const alternatives = [
      { token: ' verdict', logprob: -0.2 },
      { token: ' answer', logprob: -0.4 }
    ];
    app.messages = [messageFixture({
      id: 'm1',
      swipes: [{
        id: 's1',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [{
          id: 'seg1',
          type: 'text',
          raw: 'Final verdict',
          tokens: [{ token: 'Final', logprob: -0.1 }, { token: ' verdict', logprob: -0.2, alternatives }]
        }] }]
      }]
    })];
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.messages.continueAt(0, {
      source: 'logprobs',
      tokenReroll: {
        roundIndex: 0,
        segmentIndex: 0,
        tokenIndex: 1,
        replacementToken: { token: ' answer', logprob: -0.4 }
      }
    });
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    assert.equal(message.swipes[0].rounds[0].segments[0].raw, 'Final verdict');
    const child = message.swipes[1];
    assert.equal(child.continueFrom.segment, 1);
    const prefix = child.rounds[0].segments[0];
    assert.equal(prefix.raw, 'Final answer');
    assert.deepEqual(prefix.tokens.map(entry => entry.token), ['Final', ' answer']);
    assert.deepEqual(prefix.tokens[1].alternatives, alternatives);
    assert.equal(child.rounds[0].segments[1].raw, ' answer.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('continuation uses the active instruct template when one is loaded', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' more.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    const app = prepareChat(harness);
    app.instructTemplatesLoaded = true;
    app.instructTemplates = [{
      id: 'raw',
      name: 'Raw',
      builtin: false,
      template: {
        name: 'Raw',
        user_continuation_unsupported: true
      }
    }];
    app.instructTemplateSelectedId = 'raw';
    app.instructTemplateOriginalId = 'raw';
    app.instructTemplateActiveId = 'raw';
    app.messages = [messageFixture({
      id: 'm1',
      swipes: [{
        id: 's1',
        speaker: { name: 'Iris' },
        createdAt: '2026-01-01T00:00:00.000Z',
        rounds: [{ segments: [textSegment('Hello.', { id: 'seg1' })] }]
      }]
    })];
    handle.api.events.emit('chatOpened', { messages: app.messages });
    await handle.api.continuation.run();
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    assert.equal(messageDisplayText(message), 'Hello. more.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('hidden reasoning does not split display text across continuation segments', () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.uiSettings = { ...app.uiSettings, reasoningMode: 'hidden' };
    app.messages = [messageFixture({
      id: 'm_cont',
      swipes: [swipeFixture({
        id: 's_cont',
        speaker: { name: 'Iris' },
        rounds: [roundFixture({
          segments: [
            textSegment('Hello', { id: 'seg_prefix' }),
            reasoningSegment('Think more.', { id: 'seg_think' }),
            textSegment(' world', { id: 'seg_cont' })
          ]
        })]
      })]
    })];
    const hiddenParts = app.messageDisplayParts(app.messages[0]);
    const hiddenTexts = hiddenParts.filter(part => part.type === 'text');
    assert.equal(hiddenTexts.length, 1);
    assert.equal(hiddenTexts[0].text, 'Hello world');
    assert.equal(hiddenParts.some(part => part.type === 'reasoning'), false);

    app.openReasoning[0] = true;
    const shownParts = app.messageDisplayParts(app.messages[0]);
    assert.equal(shownParts.filter(part => part.type === 'text').length, 2);
    assert.equal(shownParts.some(part => part.type === 'reasoning'), true);
  } finally {
    harness.dispose();
  }
});

test('canonical rendering projects display text, inline placement, and group speakers', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.chatHeader = { chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } } };
    app.groupCards = { alice: { id: 'alice', name: 'Alice' }, bob: { id: 'bob', name: 'Bob' } };
    const raw = 'One <emotion>joy</emotion> two <speaker>Bob</speaker>three';
    app.messages = [messageFixture({
      id: 'm1',
      swipes: [{
        id: 's1',
        speaker: { id: 'alice', name: 'Alice' },
        rounds: [roundFixture({
          segments: [textSegment(raw, { id: 'seg1' })],
          inlineExecutions: [{
            id: 'ie_em',
            name: 'emotion',
            arguments: { emotion: 'joy' },
            anchor: { start: { segmentId: 'seg1', offset: 4 }, end: { segmentId: 'seg1', offset: 26 } },
            stripFromDisplay: true,
            stripFromHistory: true
          }]
        })]
      }]
    })];
    const parts = app.messageDisplayParts(app.messages[0]);
    assert.equal(parts.filter(part => part.type === 'text').map(part => part.text).join(''), 'One  two three');
    const segments = app.messageSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker?.name), ['Alice', 'Bob']);
    assert.deepEqual(
      segments.map(segment => segment.parts.filter(part => part.type === 'text').map(part => part.text).join('')),
      ['One  two', 'three']
    );
    assert.equal(app.messageDisplayParts(userMessageFixture('Plain.', { id: 'u1' })).map(part => part.text).join(''), 'Plain.');
  } finally {
    await harness.dispose();
  }
});
