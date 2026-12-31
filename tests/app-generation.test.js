import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { registerTool } from '../public/extension-core/tools.js';
import { on } from '../public/extension-core/events.js';
import { applyPromptProgress, resetPromptProgress } from '../public/prompt-progress.js';
import { activeSwipeOf, messageDisplayText, messageRenderParts } from '../public/message-view.js';
import { EMPTY_CONTINUATION_PROMPT } from '../public/prompt.js';
import { messageFixture, textMessageFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';

test('runs a tool call and feeds the result back into the model', async () => {
  const executions = [];
  const unregister = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look up a record.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false
    },
    execute(args) {
      executions.push(args);
      return { content: `ok:${args.query}`, display: `found ${args.query}`, data: { query: args.query } };
    }
  });

  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'start', model: 'test-model' },
        { type: 'reasoning', text: 'Searching the index.' },
        { type: 'delta', text: 'Looking. ' },
        { type: 'tool_call', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{"query":' },
        { type: 'tool_call', index: 0, argumentsDelta: '"ivy"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'I found Ivy.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = { lookup: true };
    app.messages = [userMessageFixture('Find Ivy.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    const generationRequests = harness.requests('POST', '/api/generate');
    assert.equal(generationRequests.length, 2);
    assert.ok(generationRequests.every(request => request.json.llmRequestType === 'chat'));

    assert.deepEqual(executions, [{ query: 'ivy' }]);
    assert.equal(app.error, '');
    assert.equal(app.isGenerating, false);
    assert.equal(app.messages.length, 2);
    assert.equal(messageDisplayText(app.messages[1]), 'Looking. I found Ivy.');

    const parts = messageRenderParts(app.messages[1]);
    assert.deepEqual(parts.map(part => part.type), ['reasoning', 'text', 'tool', 'text']);
    assert.equal(parts[2].name, 'lookup');
    assert.equal(parts[2].arguments, '{"query":"ivy"}');
    assert.equal(parts[2].result, 'ok:ivy');
    assert.equal(parts[2].display, 'found ivy');
    assert.deepEqual(parts[2].data, { query: 'ivy' });

    const generations = harness.requests('POST', '/api/generate');
    assert.equal(generations.length, 2);
    const followUp = generations[1].json.messages;
    assert.deepEqual(followUp.at(-2).tool_calls, [{
      id: 'call_1',
      type: 'function',
      function: { name: 'lookup', arguments: '{"query":"ivy"}' }
    }]);
    assert.deepEqual(followUp.at(-1), { role: 'tool', tool_call_id: 'call_1', content: 'ok:ivy' });
    assert.deepEqual(generations[0].json.tools.map(tool => tool.function.name), ['lookup']);

    const context = await app.extensionBuildMessageContext(1);
    assert.ok(!context.messages.some(message => message.role === 'tool'));
    assert.ok(!context.messages.some(message => message.content === 'I found Ivy.'));
    assert.ok(!context.segments.some(segment => segment.category === 'tool'));
  } finally {
    await harness.dispose();
    unregister();
  }
});

test('stores reasoning signatures and keeps them across tool rounds', async () => {
  const unregister = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look up a record.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false
    },
    execute(args) {
      return { content: `ok:${args.query}` };
    }
  });

  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'start', model: 'test-model' },
        { type: 'reasoning', text: 'First thought.', block: 0 },
        { type: 'reasoning_signature', signature: 'sig-1', block: 0 },
        { type: 'delta', text: 'Looking. ' },
        { type: 'tool_call', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{"query":"ivy"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'reasoning_signature', signature: 'sig-2', block: 0 },
      { type: 'delta', text: 'Found it.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = { lookup: true };
    app.messages = [userMessageFixture('Find Ivy.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    const generations = harness.requests('POST', '/api/generate');
    assert.equal(generations.length, 2);
    const assistantCall = generations[1].json.messages.find(message => (
      message.role === 'assistant' && Array.isArray(message.tool_calls)
    ));
    assert.deepEqual(assistantCall.reasoning_blocks, [
      { text: 'First thought.', signature: 'sig-1' }
    ]);

    const parts = messageRenderParts(app.messages[1]);
    assert.deepEqual(parts.map(part => part.type), ['reasoning', 'text', 'tool', 'reasoning', 'text']);
    assert.equal(parts[0].signature, 'sig-1');
    assert.equal('block' in parts[0], false);
    assert.equal(parts[3].text, '');
    assert.equal(parts[3].signature, 'sig-2');
  } finally {
    await harness.dispose();
    unregister();
  }
});

test('reports an error when a reply has no visible content', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'start', model: 'claude-haiku-5-5' },
    { type: 'reasoning_signature', signature: 'sig-thinking-only', block: 0 },
    { type: 'done', finishReason: 'length' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Who are you?', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.equal(app.messages.length, 1);
    assert.equal(app.chatRequestError?.title, 'Token limit');
    assert.match(app.chatRequestError?.message, /token limit before producing a visible reply/);
    assert.equal(app.isGenerating, false);
  } finally {
    await harness.dispose();
  }
});

test('reports an empty reply when normal generation completes without content', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.equal(app.messages.length, 1);
    assert.equal(app.chatRequestError?.title, 'Empty reply');
    assert.equal(app.chatRequestError?.message, 'The model returned an empty reply.');
    assert.equal(app.isGenerating, false);
  } finally {
    await harness.dispose();
  }
});

test('runs inline tools during generation and keeps the call in history', async () => {
  const executions = [];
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
    execute(args) {
      executions.push(args);
      return { content: 'not sent', display: 'not sent' };
    }
  });

  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Hello <inline_note>{"text":"wave"}</inline_note>' },
    { type: 'delta', text: ' world.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = { inline_note: true };
    app.messages = [userMessageFixture('Hi.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.deepEqual(executions, [{ text: 'wave' }]);
    const message = app.messages[1];
    assert.equal(messageDisplayText(message), 'Hello  world.');
    const parts = messageRenderParts(message);
    assert.deepEqual(parts.map(part => part.type), ['text', 'tool', 'text']);
    assert.equal(parts[1].inline, true);
    assert.equal(parts[1].name, 'inline_note');
    assert.equal(parts[1].arguments, '{"text":"wave"}');
    assert.equal(parts[1].result, 'not sent');

    const generation = harness.requests('POST', '/api/generate')[0];
    assert.equal(generation.json.tools, undefined);

    const built = await app.assemblePrompt({ mode: 'generation' });
    const serialized = JSON.stringify(built.messages);
    assert.match(serialized, /<inline_note>/);
    assert.doesNotMatch(serialized, /not sent/);
  } finally {
    await harness.dispose();
    unregister();
  }
});

test('still runs and renders inline macros written while inline macros are disabled', async () => {
  const executions = [];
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
    execute(args) {
      executions.push(args);
      return { content: 'note sent', display: 'note shown' };
    }
  });

  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Hello <inline_note>{"text":"wave"}</inline_note> world.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.uiSettings = { ...app.uiSettings, inlineMacros: 'disabled' };
    app.toolsDraft = { inline_note: true };
    app.messages = [userMessageFixture('Hi.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.deepEqual(executions, [{ text: 'wave' }]);
    const message = app.messages[1];
    assert.equal(messageDisplayText(message), 'Hello  world.');
    const parts = messageRenderParts(message);
    assert.deepEqual(parts.map(part => part.type), ['text', 'tool', 'text']);
    assert.equal(parts[1].inline, true);
    assert.equal(parts[1].arguments, '{"text":"wave"}');
    assert.equal(parts[1].result, 'note shown');
    assert.equal(parts[1].display, 'note shown');

    const generation = harness.requests('POST', '/api/generate')[0];
    assert.equal(generation.json.tools.some(tool => tool.function.name === 'inline_note'), true);
  } finally {
    await harness.dispose();
    unregister();
  }
});

test('places a tool-generated image at the tool call position', async () => {
  const unregister = registerTool({
    id: 'paint',
    name: 'paint',
    description: 'Paint a picture.',
    hidden: true,
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
      additionalProperties: false
    },
    execute() {
      return {
        content: 'Painted.',
        display: '',
        images: [{ base64: 'AAECAw==', mime: 'image/png', width: 4, height: 5 }]
      };
    }
  });

  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-tool', path: '/images/img-tool', mime: 'image/png', width: 4, height: 5 }
  }));
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_paint', name: 'paint', argumentsDelta: '{"prompt":"a tree"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'Here it is.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = { paint: true };
    app.messages = [userMessageFixture('Paint it.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    const message = app.messages[1];
    const part = messageRenderParts(message).find(item => item.type === 'tool');
    assert.equal(part.callId, 'call_paint');
    const swipe = activeSwipeOf(message);
    assert.equal(swipe.images.length, 1);
    assert.deepEqual(part.imageIds, ['img-tool']);
    assert.deepEqual(app.inlineImages(part, message).map(image => image.id), ['img-tool']);
    assert.deepEqual(app.messageBottomImages(message), []);
    assert.match(app.messageImageSrc(app.inlineImages(part, message)[0]), /^data:image\/png;base64,/);
  } finally {
    await harness.dispose();
    unregister();
  }
});

test('keeps streaming tool images available immediately', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.resetStreamState();
    const image = { base64: 'AAECAw==', mime: 'image/png', width: 4, height: 5 };
    app.pushStreamingTool({ callId: 'call_live', name: 'paint', images: [image] });

    assert.equal(app.streamingParts[0].images.length, 1);
    assert.match(app.streamingImageSrc(app.streamingParts[0].images[0]), /^data:image\/png;base64,/);

    app.openStreamingImage(app.streamingParts[0].images[0]);
    assert.equal(app.imageDialogOpen, true);
    assert.match(app.imageDialogSrc, /^data:image\/png;base64,/);
  } finally {
    await harness.dispose();
  }
});

test('keeps partial text when generation is stopped', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let started;
  const streaming = new Promise(resolve => { started = resolve; });
  env.route('POST', '/api/generate', request => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'delta', text: 'Partial reply' })}\n`));
        request.signal?.addEventListener('abort', () => {
          controller.error(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        });
        started();
      }
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  });

  const harness = createAppHarness({ environment: env, mount: false });
  const finished = [];
  const canceled = [];
  const offFinished = on('generationFinished', payload => finished.push(payload));
  const offCanceled = on('generationCanceled', payload => canceled.push(payload));
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    const generation = app.generateReply();
    await streaming;
    while (!app.streamingText) await new Promise(resolve => setTimeout(resolve, 0));
    app.stopGeneration();
    await generation;

    assert.equal(app.isGenerating, false);
    assert.equal(app.error, '');
    assert.equal(app.messages.length, 2);
    assert.equal(messageDisplayText(app.messages[1]), 'Partial reply');
    const saved = harness.requests('PUT', '/api/characters/iris/chats/tavern');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].json.messages.length, 2);
    assert.equal(finished.length, 0);
    assert.equal(canceled.length, 1);
    assert.equal(canceled[0].chat.name, 'tavern');
  } finally {
    offFinished();
    offCanceled();
    await harness.dispose();
  }
});

test('discards the draft when generation is stopped before any output', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let started;
  const streaming = new Promise(resolve => { started = resolve; });
  env.route('POST', '/api/generate', request => {
    const stream = new ReadableStream({
      start(controller) {
        request.signal?.addEventListener('abort', () => {
          controller.error(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        });
        started();
      }
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  });

  const harness = createAppHarness({ environment: env, mount: false });
  const canceled = [];
  const offCanceled = on('generationCanceled', payload => canceled.push(payload));
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    const generation = app.generateReply();
    await streaming;
    await new Promise(resolve => setTimeout(resolve, 0));
    app.stopGeneration();
    await generation;

    assert.equal(app.isGenerating, false);
    assert.equal(app.chatRequestError, null);
    assert.equal(app.messages.length, 1);
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 0);
    assert.equal(canceled.length, 1);
  } finally {
    offCanceled();
    await harness.dispose();
  }
});

test('emits generationFinished when generation completes normally', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  const finished = [];
  const canceled = [];
  const offFinished = on('generationFinished', payload => finished.push(payload));
  const offCanceled = on('generationCanceled', payload => canceled.push(payload));
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    await app.generateReply();

    assert.equal(finished.length, 1);
    assert.equal(canceled.length, 0);
    assert.equal(finished[0].chat.name, 'tavern');
  } finally {
    offFinished();
    offCanceled();
    await harness.dispose();
  }
});

test('discards partial text when the stream reports an error', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Partial reply' },
    { type: 'error', error: 'backend exploded' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.equal(app.isGenerating, false);
    assert.equal(app.messages.length, 1);
    assert.equal(app.chatRequestError.title, 'Backend error');
    assert.equal(app.chatRequestError.message, 'backend exploded');
    assert.equal(app.activeToasts.some(item => item.type === 'error'), false);
  } finally {
    await harness.dispose();
  }
});

test('shows an in-chat error when the generation request fails with no response', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => env.json({ error: 'backend down' }, { status: 500 }));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.equal(app.messages.length, 1);
    assert.equal(app.chatRequestError.title, 'Backend error');
    assert.equal(app.chatRequestError.message, 'backend down');
    assert.equal(app.activeToasts.some(item => item.type === 'error'), false);

    app.dismissChatRequestError();
    assert.equal(app.chatRequestError, null);
  } finally {
    await harness.dispose();
  }
});

test('clears the in-chat error when another message is made', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) return env.json({ error: 'backend down' }, { status: 500 });
    return streamResponse([
      { type: 'delta', text: 'Recovered.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hello.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();
    assert.equal(app.chatRequestError.title, 'Backend error');

    await app.generateReply();
    await harness.settle();

    assert.equal(app.chatRequestError, null);
    assert.equal(app.messages.length, 2);
    assert.equal(messageDisplayText(app.messages[1]), 'Recovered.');
  } finally {
    await harness.dispose();
  }
});

test('shows an in-chat error when the user message save fails', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('PUT', '/api/characters/iris/chats/tavern', () => env.json({ error: 'disk full' }, { status: 500 }));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Static.')] }] }] })];
    app.draftMessage = 'Hello.';

    await app.sendMessage();
    await harness.settle();

    assert.equal(app.messages.length, 1);
    assert.equal(app.draftMessage, 'Hello.');
    assert.equal(app.chatRequestError.title, 'Save failed');
    assert.match(app.chatRequestError.message, /disk full/);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
  } finally {
    await harness.dispose();
  }
});

test('stops before generation when the user message save conflicts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env, { conflict: true });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Static.')] }] }] })];
    app.draftMessage = 'Hello.';

    await app.sendMessage();
    await harness.settle();

    assert.equal(harness.requests('POST', '/api/generate').length, 0);
    assert.equal(app.chatConflict.source, 'user-message');
    assert.deepEqual(app.chatConflict.messages.map(message => messageDisplayText(message)), ['Static.', 'Hello.']);
    assert.equal(app.messages.length, 2);
  } finally {
    await harness.dispose();
  }
});

test('streams reasoning according to the mode and manual override', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });

  try {
    const app = prepareChat(harness);
    app.uiSettings = { ...app.uiSettings, reasoningMode: 'streaming', allowImages: false, renderChatHtml: false };

    app.resetStreamState();
    app.appendStreamingReasoning('Thinking.');
    assert.equal(app.draftReasoningOpen, true);
    app.appendStreamingText('Answer.');
    assert.equal(app.draftReasoningOpen, false);

    app.uiSettings.reasoningMode = 'hidden';
    app.resetStreamState();
    app.appendStreamingReasoning('Thinking.');
    assert.equal(app.draftReasoningOpen, false);
    app.toggleStreamingReasoning();
    assert.equal(app.draftReasoningOpen, true);
    assert.equal(app.draftReasoningOverride, true);
    app.appendStreamingText('Answer.');
    assert.equal(app.draftReasoningOpen, true);

    app.resetStreamState();
    app.uiSettings.reasoningMode = 'always';
    app.appendStreamingReasoning('Thinking.');
    assert.equal(app.draftReasoningOpen, true);
    app.appendStreamingText('Answer.');
    assert.equal(app.draftReasoningOpen, true);
    app.toggleStreamingReasoning();
    assert.equal(app.draftReasoningOpen, false);
    app.appendStreamingText('More answer.');
    app.appendStreamingReasoning('More thinking.');
    assert.equal(app.draftReasoningOpen, false);
  } finally {
    await harness.dispose();
  }
});

test('shows prompt progress only when the remaining read is long', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });

  try {
    const app = prepareChat(harness);

    applyPromptProgress({ total: 10000, cache: 0, processed: 500, timeMs: 500 });
    assert.equal(app.promptProgress.percent, 5);
    assert.equal(app.promptProgress.processed, 500);
    assert.equal(app.promptProgress.total, 10000);
    assert.equal(app.promptProgress.rate, 1000);
    assert.equal(app.promptProgress.remainingMs, 9500);
    assert.equal(app.promptProgress.shown, true);

    applyPromptProgress({ total: 10000, cache: 0, processed: 1500, timeMs: 600 });
    assert.equal(app.promptProgress.percent, 15);
    assert.equal(app.promptProgress.remainingMs, 850);
    assert.equal(app.promptProgress.shown, true);
    assert.equal(app.promptProgressVisible, true);

    app.uiSettings = { ...app.uiSettings, prefillProgress: 'off' };
    assert.equal(app.promptProgressVisible, false);
    app.uiSettings = { ...app.uiSettings, prefillProgress: 'percent' };
    assert.equal(app.promptProgressVisible, true);

    resetPromptProgress();
    assert.equal(app.promptProgress, null);

    applyPromptProgress({ total: 1200, cache: 0, processed: 600, timeMs: 800 });
    assert.equal(app.promptProgress.percent, 50);
    assert.equal(app.promptProgress.remainingMs, 800);
    assert.equal(app.promptProgress.shown, false);

    resetPromptProgress();
    applyPromptProgress({ total: 2000, cache: 1500, processed: 1600, timeMs: 200 });
    assert.equal(app.promptProgress.percent, 20);
    assert.equal(app.promptProgress.processed, 100);
    assert.equal(app.promptProgress.total, 500);
    assert.equal(app.promptProgress.shown, false);

    resetPromptProgress();
    applyPromptProgress({ total: 1000, cache: 500, processed: 400, timeMs: 100 });
    assert.equal(app.promptProgress, null);

    applyPromptProgress({ total: 1000, cache: 0, processed: 200, timeMs: 300 });
    assert.ok(app.promptProgress);
    resetPromptProgress();
    assert.equal(app.promptProgress, null);
  } finally {
    await harness.dispose();
  }
});

test('rolls back generated content and images when the assistant save fails', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('PUT', '/api/characters/iris/chats/tavern', () => env.json({ error: 'disk full' }, { status: 500 }));
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-unsaved', path: '/images/img-unsaved', mime: 'image/png', width: 4, height: 5 }
  }));
  env.route('DELETE', /^\/api\/characters\/iris\/images\/img-unsaved$/, () => ({ deleted: 'img-unsaved' }));
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_paint', name: 'paint', argumentsDelta: '{"prompt":"a tree"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'Here it is.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const unregister = registerTool({
    id: 'paint',
    name: 'paint',
    description: 'Paint a picture.',
    hidden: true,
    parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'], additionalProperties: false },
    execute() {
      return {
        content: 'Painted.',
        display: '',
        images: [{ base64: 'AAECAw==', mime: 'image/png', width: 4, height: 5 }]
      };
    }
  });
  const harness = createAppHarness({ environment: env, mount: false });

  try {
    const app = prepareChat(harness);
    app.toolsDraft = { paint: true };
    app.messages = [userMessageFixture('Paint it.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.equal(app.messages.length, 1);
    assert.equal(messageDisplayText(app.messages[0]), 'Paint it.');
    assert.equal(app.chatRequestError.title, 'Save failed');
    assert.match(app.chatRequestError.message, /disk full/);
    assert.equal(harness.requests('DELETE', '/api/characters/iris/images/img-unsaved').length, 1);
  } finally {
    unregister();
    await harness.dispose();
  }
});

test('keeps an unfinished inline macro hidden across streaming text parts', async () => {
  const unregister = registerTool({
    id: 'artifact',
    name: 'artifact',
    inline: true,
    blockBreak: true,
    description: 'Place artifact.',
    parameters: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    execute() {
      return { content: '', display: '' };
    },
    component: { template: '<div></div>' }
  });
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = { artifact: true };
    app.resetStreamState();
    app.appendStreamingText('Lead <artifact>one\nAlpha</artifact>\n\n<artifact>\ntwo\n');
    app.pushStreamingTool({
      type: 'tool',
      inline: true,
      callId: 'inline-0-1',
      name: 'artifact',
      arguments: JSON.stringify({ content: 'one\nAlpha' }),
      pending: true,
      pendingLabel: 'Placing artifact'
    });
    app.appendStreamingText('Beta</artifact> tail');

    const rendered = app.streamingSpeakerSegments
      .flatMap(segment => segment.parts)
      .filter(part => part.type === 'text')
      .map(part => (part.blocks || []).join('') + (part.draft || ''))
      .join('');
    assert.match(rendered, /Lead/);
    assert.match(rendered, /tail/);
    assert.doesNotMatch(rendered, /artifact|Alpha|two|Beta/);
    assert.equal(app.streamingParts[0].text, 'Lead <artifact>one\nAlpha</artifact>\n\n');
    assert.equal(app.streamingParts[2].text, '<artifact>\ntwo\nBeta</artifact> tail');
  } finally {
    unregister();
    await harness.dispose();
  }
});

test('runs inline macros after a tool call that follows an unclosed fence', async () => {
  const executions = [];
  const unregisterInline = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute(args) {
      executions.push(args);
      return { content: 'noted', display: 'noted' };
    }
  });
  const unregisterLookup = registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look up a record.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute() {
      return { content: 'ok', display: 'ok' };
    }
  });
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'delta', text: 'Code:\n```\nunclosed\n' },
        { type: 'tool_call', index: 0, id: 'call_lookup', name: 'lookup', argumentsDelta: '{}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'After <inline_note>{"text":"x"}</inline_note>' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = { inline_note: true, lookup: true };
    app.messages = [userMessageFixture('Go.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.deepEqual(executions, [{ text: 'x' }]);
    const parts = messageRenderParts(app.messages[1]);
    assert.equal(parts.some(part => part.type === 'tool' && part.name === 'inline_note' && part.inline === true), true);
  } finally {
    unregisterInline();
    unregisterLookup();
    await harness.dispose();
  }
});

test('executes inline macros even when their tool toggle is off', async () => {
  const executions = [];
  const unregister = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute(args) {
      executions.push(args);
      return { content: 'noted', display: 'noted' };
    }
  });
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Hi <inline_note>{"text":"x"}</inline_note>' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.toolsDraft = {};
    app.messages = [userMessageFixture('Go.', { name: 'Master' })];

    await app.generateReply();
    await harness.settle();

    assert.deepEqual(executions, [{ text: 'x' }]);
    const parts = messageRenderParts(app.messages[1]);
    assert.equal(parts.some(part => part.type === 'tool' && part.name === 'inline_note' && part.inline === true), true);

    const generation = harness.requests('POST', '/api/generate')[0];
    assert.equal(generation.json.tools, undefined);
    assert.doesNotMatch(JSON.stringify(generation.json.messages), /A macro is a plain text tag/);
  } finally {
    unregister();
    await harness.dispose();
  }
});

test('sends an image-only composer message as prompt image parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-e2e', path: '/images/img-e2e', mime: 'image/png' }
  }));
  env.route('GET', '/api/characters/iris/images/img-e2e', () => new Response(
    new Uint8Array([1, 2, 3]),
    { headers: { 'content-type': 'image/png' } }
  ));
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'I see it.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.addComposerImages([new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })]);

    await app.sendMessage();
    await harness.settle();

    assert.equal(app.messages.length, 2);
    assert.equal(app.messages[0].attachments.images[0].id, 'img-e2e');
    const generation = harness.requests('POST', '/api/generate')[0];
    const user = generation.json.messages.find(message => message.role === 'user' && Array.isArray(message.content));
    assert.deepEqual(user.content, [{
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AQID' }
    }]);
  } finally {
    await harness.dispose();
  }
});

test('waits for an in-flight vision support check before sending an image', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-e2e', path: '/images/img-e2e', mime: 'image/png' }
  }));
  env.route('GET', '/api/characters/iris/images/img-e2e', () => new Response(
    new Uint8Array([1, 2, 3]),
    { headers: { 'content-type': 'image/png' } }
  ));
  let releaseVision;
  const visionGate = new Promise(resolve => { releaseVision = resolve; });
  env.route('GET', '/api/vision-support', async () => {
    await visionGate;
    return { vision: true };
  });
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'I see it.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.addComposerImages([new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })]);

    const sending = app.sendMessage();
    await new Promise(resolve => setTimeout(resolve, 10));
    releaseVision();
    await sending;
    await harness.settle();

    const generation = harness.requests('POST', '/api/generate')[0];
    const user = generation.json.messages.find(message => message.role === 'user' && Array.isArray(message.content));
    assert.deepEqual(user.content, [{
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AQID' }
    }]);
    assert.equal(harness.requests('GET', '/api/vision-support').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('builds raw prompt text for the message context in text mode', async () => {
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
        system_sequence: 'S<',
        system_suffix: '>S',
        story_string_prefix: 'S<',
        story_string_suffix: '>S',
        wrap: false,
        macro: false
      }
    }],
    active: 'raw'
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.backends = [{ id: 'openai-text', kind: 'text' }];
    app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
    app.activeProviderId = 'txt';
    app.messages = [userMessageFixture('Hi.', { name: 'Master' })];

    const context = await app.extensionBuildMessageContext(0);
    assert.equal(typeof context.promptText, 'string');
    assert.equal(context.promptText, 'S<You are Iris. Stay in character.>SU<A radio operator.>UU<Hi.>UA<');
    assert.match(context.promptText, /A<$/);
    assert.equal(context.promptText.includes('<|im_start|>'), false);
    assert.equal(Array.isArray(context.promptTextSections), true);
    assert.equal(context.promptTextSections.map(section => section.text).join(''), context.promptText);
    assert.equal(context.promptTextSections.some(section => section.template === true), true);
    assert.equal(context.promptTextSections.some(section => section.role === 'user' && section.template === false), true);

    const continued = await app.extensionBuildMessageContext(0, { textContinuation: true });
    assert.equal(continued.promptText, context.promptText.replace(/>UA<$/, ''));
    assert.equal(continued.messages.length, context.messages.length);
    assert.equal(continued.textContinuation, true);
    assert.equal(context.textContinuation, false);

    const drafted = await app.extensionBuildMessageContext(0, {
      textContinuation: true,
      continuationUser: true,
      continuationText: 'And then'
    });
    assert.equal(drafted.messages.at(-1).content, 'And then');
    assert.match(drafted.promptText, /And then$/);

    const impersonated = await app.extensionBuildMessageContext(0, {
      textContinuation: true,
      continuationUser: true,
      continuationText: ''
    });
    assert.equal(impersonated.promptText, continued.promptText);

    app.messages = [
      userMessageFixture('Hi.', { name: 'Master' }),
      textMessageFixture('', { reasoning: 'Unsaved thoughts.', speaker: { name: 'Iris' } })
    ];
    const discarded = await app.extensionBuildMessageContext(1, {
      includeTarget: true,
      mode: 'continue',
      prefill: 'reasoning',
      skipStored: true
    });
    assert.equal(discarded.prefill, 'reasoning');
    assert.equal(discarded.promptText, context.promptText);

    app.backends = [{ id: 'generic' }];
    app.providers = [{ id: 'chat', type: 'generic' }];
    app.activeProviderId = 'chat';
    const chatContext = await app.extensionBuildMessageContext(0);
    assert.equal(chatContext.promptText, null);
  } finally {
    await harness.dispose();
  }
});

test('empty send after an assistant message creates a new text-mode reply with the empty input prompt', async () => {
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
        system_sequence: 'S<',
        system_suffix: '>S',
        story_string_prefix: 'S<',
        story_string_suffix: '>S',
        wrap: false,
        macro: false
      }
    }],
    active: 'raw'
  }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Another paragraph.' },
    { type: 'done', finishReason: 'stop' }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.backends = [{
      id: 'openai-text',
      kind: 'text',
      supportsReasoningPrefill: true,
      supportsReasoningTextPrefill: true
    }];
    app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
    app.activeProviderId = 'txt';
    app.messages = [textMessageFixture('First paragraph.', {
      speaker: { name: 'Iris' },
      reasoning: 'Plan.'
    })];
    app.draftMessage = '';

    await app.sendMessage();
    await harness.settle();

    assert.equal(app.messages.length, 2);
    assert.equal(app.messages[0].swipes.length, 1);
    assert.equal(messageDisplayText(app.messages[1]), 'Another paragraph.');
    const generation = harness.request('POST', '/api/generate');
    assert.equal(generation.json.prefill, undefined);
    assert.equal(generation.json.messages.at(-2).role, 'assistant');
    assert.equal(generation.json.messages.at(-2).content, 'First paragraph.');
    assert.equal(generation.json.messages.at(-1).role, 'user');
    assert.equal(generation.json.messages.at(-1).content, EMPTY_CONTINUATION_PROMPT);
    const context = await app.extensionBuildMessageContext(1, { skipStored: true });
    assert.equal(context.promptText.includes(EMPTY_CONTINUATION_PROMPT), true);
    assert.equal(context.promptText.endsWith('A<'), true);
  } finally {
    await harness.dispose();
  }
});

test('reports a failed context load instead of generating', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [userMessageFixture('Hi.', { name: 'Master' })];
  app.contextDoc = null;
  app.contextLoadFailed = true;
  app.contextError = 'Context unavailable.';

  try {
    await app.generateReply();
    await harness.settle();

    assert.equal(harness.request('POST', '/api/generate'), null);
    assert.equal(app.chatRequestError?.message, 'Context unavailable.');
    assert.equal(app.isGenerating, false);
  } finally {
    await harness.dispose();
  }
});
