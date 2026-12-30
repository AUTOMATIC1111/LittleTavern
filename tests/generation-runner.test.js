import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGenerationRounds } from '../public/generation-runner.js';
import { promptProgress, resetPromptProgress } from '../public/prompt-progress.js';

function generationState() {
  return {
    model: null,
    usage: null,
    usageTotal: null,
    usageRounds: 0,
    timings: null,
    timingsTotal: null,
    timingRounds: 0,
    finishReason: null,
    logprobs: [],
    images: []
  };
}

function streaming(eventsForCall) {
  let call = 0;
  return async (conversation, signal, onEvent, requestOptions) => {
    call += 1;
    const events = eventsForCall(call, conversation, requestOptions);
    for (const event of events) onEvent(event);
  };
}

test('collects reply metadata and forwards text events', async () => {
  const conversation = [{ role: 'user', content: 'Hi.' }];
  const state = generationState();
  const texts = [];
  const reasonings = [];

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: { tools: [] },
    stream: streaming(() => [
      { type: 'start', model: 'test-model' },
      { type: 'reasoning', text: 'Thinking.' },
      { type: 'delta', text: 'Hello.' },
      { type: 'usage', usage: { prompt_tokens: 5, completion_tokens: 2 }, timings: { prompt_n: 5, prompt_ms: 1000, predicted_n: 2, predicted_ms: 1000 } },
      { type: 'logprobs', tokens: [{ token: 'Hello' }] },
      { type: 'done', finishReason: 'stop' }
    ]),
    getTool: () => null,
    chat: null,
    state,
    onText: text => texts.push(text),
    onReasoning: text => reasonings.push(text)
  });

  assert.equal(rounds, 0);
  assert.deepEqual(texts, ['Hello.']);
  assert.deepEqual(reasonings, ['Thinking.']);
  assert.equal(state.model, 'test-model');
  assert.equal(state.finishReason, 'stop');
  assert.deepEqual(state.usage, { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
  assert.deepEqual(state.timings, {
    prompt_n: 5,
    prompt_ms: 1000,
    predicted_n: 2,
    predicted_ms: 1000,
    prompt_per_second: 5,
    predicted_per_second: 2
  });
  assert.deepEqual(state.logprobs, [{ token: 'Hello' }]);
  assert.deepEqual(conversation, [{ role: 'user', content: 'Hi.' }]);
});

test('uses a provided inline runner for accepted text and drains it', async () => {
  const pushed = [];
  let drained = 0;
  const inlineRunner = {
    push(text) {
      pushed.push(text);
    },
    markBoundary() {},
    async drain() {
      drained += 1;
    }
  };

  const rounds = await runGenerationRounds({
    conversation: [{ role: 'user', content: 'Hi.' }],
    requestOptions: {},
    stream: streaming(() => [
      { type: 'delta', text: 'Hello ' },
      { type: 'delta', text: 'there.' },
      { type: 'done', finishReason: 'stop' }
    ]),
    getTool: () => null,
    chat: null,
    state: generationState(),
    inlineRunner
  });

  assert.equal(rounds, 0);
  assert.deepEqual(pushed, ['Hello ', 'there.']);
  assert.equal(drained, 1);
});

test('tracks prompt progress and clears it on the first token', async () => {
  resetPromptProgress();
  const seen = [];
  await runGenerationRounds({
    conversation: [{ role: 'user', content: 'Hi.' }],
    requestOptions: {},
    stream: async (conversation, signal, onEvent) => {
      onEvent({ type: 'progress', total: 1000, cache: 0, processed: 200, timeMs: 300 });
      seen.push({ ...promptProgress.current });
      onEvent({ type: 'delta', text: 'Hello.' });
      seen.push(promptProgress.current);
      onEvent({ type: 'done', finishReason: 'stop' });
    },
    getTool: () => null,
    chat: null,
    state: generationState()
  });

  assert.equal(seen[0].percent, 20);
  assert.equal(seen[0].processed, 200);
  assert.equal(seen[0].shown, true);
  assert.equal(seen[1], null);
  assert.equal(promptProgress.current, null);
});

test('sums uncached prompt tokens and keeps all cached reads separate', async () => {
  const conversation = [{ role: 'user', content: 'Hi.' }];
  const state = generationState();

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    stream: streaming(call => (call === 1
      ? [
        { type: 'tool_call', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{}' },
        { type: 'usage', usage: { prompt_tokens: 5, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 1 } }, timings: { prompt_n: 5, cache_n: 1, prompt_ms: 100, predicted_n: 2, predicted_ms: 100 } },
        { type: 'done', finishReason: 'tool_calls' }
      ]
      : [
        { type: 'delta', text: 'Done.' },
        { type: 'usage', usage: { prompt_tokens: 8, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } }, timings: { prompt_n: 8, cache_n: 4, prompt_ms: 200, predicted_n: 3, predicted_ms: 150 } },
        { type: 'done', finishReason: 'stop' }
      ])),
    getTool: () => ({ async execute() { return 'ok'; } }),
    chat: null,
    state
  });

  assert.equal(rounds, 1);
  assert.deepEqual(state.usage, {
    prompt_tokens: 9,
    completion_tokens: 5,
    total_tokens: 14,
    prompt_tokens_details: { cached_tokens: 1 }
  });
  assert.deepEqual(state.usageTotal, {
    prompt_tokens: 13,
    completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 5 }
  });
  assert.equal(state.usageRounds, 2);
  assert.deepEqual(state.startUsage, {
    prompt_tokens: 5,
    completion_tokens: 2,
    total_tokens: 7,
    prompt_tokens_details: { cached_tokens: 1 }
  });
  assert.equal(state.startTimings.prompt_n, 5);
  assert.equal(state.startTimings.cache_n, 1);
  assert.equal(state.timings.prompt_n, 9);
  assert.equal(state.timings.cache_n, 1);
  assert.equal(state.timings.prompt_ms, 300);
  assert.equal(state.timingsTotal.prompt_n, 13);
  assert.equal(state.timingsTotal.cache_n, 5);
  assert.equal(state.timingsTotal.prompt_ms, 300);
  assert.equal(state.timingRounds, 2);
});

test('executes tools and continues the conversation', async () => {
  const conversation = [{ role: 'user', content: 'Find Ivy.' }];
  const state = generationState();
  const pending = [];
  const parts = [];
  const executions = [];

  const tool = {
    name: 'lookup',
    hidden: false,
    pendingLabel: 'Looking up',
    parameters: { type: 'object', properties: { query: { type: 'string' } } },
    async execute(args, context) {
      executions.push({ args, context });
      return {
        content: `ok:${args.query}`,
        display: `found ${args.query}`,
        data: { query: args.query },
        images: [{ base64: 'image', mime: 'image/png' }]
      };
    }
  };

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    stream: streaming((call, messages) => {
      if (call === 1) {
        return [
          { type: 'reasoning', text: 'Searching.' },
          { type: 'delta', text: 'Looking. ' },
          { type: 'tool_call', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{"query":"ivy"}' },
          { type: 'done', finishReason: 'tool_calls' }
        ];
      }
      assert.deepEqual(messages.at(-2).tool_calls, [{
        id: 'call_1',
        type: 'function',
        function: { name: 'lookup', arguments: '{"query":"ivy"}' }
      }]);
      assert.deepEqual(messages.at(-1), { role: 'tool', tool_call_id: 'call_1', content: 'ok:ivy' });
      return [{ type: 'delta', text: 'I found Ivy.' }, { type: 'done', finishReason: 'stop' }];
    }),
    getTool: name => (name === 'lookup' ? tool : null),
    chat: { name: 'tavern' },
    state,
    onToolPending: part => pending.push(part),
    onToolPart: part => parts.push(part)
  });

  assert.equal(rounds, 1);
  assert.equal(executions.length, 1);
  assert.deepEqual(executions[0].args, { query: 'ivy' });
  assert.deepEqual(executions[0].context, { chat: { name: 'tavern' }, callId: 'call_1', name: 'lookup' });
  assert.deepEqual(pending, [{
    callId: 'call_1',
    name: 'lookup',
    arguments: '{"query":"ivy"}',
    pending: true,
    pendingLabel: 'Looking up'
  }]);
  assert.deepEqual(parts, [{
    callId: 'call_1',
    name: 'lookup',
    arguments: '{"query":"ivy"}',
    result: 'ok:ivy',
    display: 'found ivy',
    error: '',
    data: { query: 'ivy' },
    hidden: false,
    round: 1,
    images: [{ base64: 'image', mime: 'image/png', width: null, height: null }]
  }]);
  assert.deepEqual(state.images, [{ base64: 'image', mime: 'image/png', width: null, height: null, callId: 'call_1' }]);
  assert.deepEqual(conversation.map(message => message.role), ['user', 'assistant', 'tool']);
});

test('forwards the abort signal to tool execution', async () => {
  const conversation = [{ role: 'user', content: 'Wait.' }];
  const state = generationState();
  const controller = new AbortController();
  let received = null;

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    signal: controller.signal,
    stream: streaming(call => (call === 1
      ? [
        { type: 'tool_call', index: 0, id: 'call_1', name: 'ask', argumentsDelta: '{}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]
      : [{ type: 'delta', text: 'Done.' }, { type: 'done', finishReason: 'stop' }])),
    getTool: () => ({
      async execute(args, context) {
        received = context.signal;
        return 'ok';
      }
    }),
    chat: null,
    state
  });

  assert.equal(rounds, 1);
  assert.equal(received, controller.signal);
});

test('reports unknown tools as failed tool results', async () => {
  const conversation = [{ role: 'user', content: 'Call it.' }];
  const state = generationState();
  const parts = [];

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    stream: streaming(call => (call === 1
      ? [
        { type: 'tool_call', index: 0, id: 'call_1', name: 'missing', argumentsDelta: '{}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]
      : [{ type: 'delta', text: 'Done.' }, { type: 'done', finishReason: 'stop' }])),
    getTool: () => null,
    chat: null,
    state,
    onToolPart: part => parts.push(part)
  });

  assert.equal(rounds, 1);
  assert.equal(parts[0].error, 'Unknown tool: missing');
  assert.equal(parts[0].result, 'Error: Unknown tool: missing');
  assert.deepEqual(conversation.at(-1), {
    role: 'tool',
    tool_call_id: 'call_1',
    content: 'Error: Unknown tool: missing'
  });
});

test('stops after the tool round limit', async () => {
  const conversation = [{ role: 'user', content: 'Loop.' }];
  const state = generationState();
  let limited = 0;
  let streams = 0;
  let executions = 0;

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    maxRounds: 1,
    stream: streaming(() => {
      streams += 1;
      return [
        { type: 'tool_call', index: 0, name: 'lookup', argumentsDelta: '{}' },
        { type: 'done', finishReason: 'tool_calls' }
      ];
    }),
    getTool: () => ({
      hidden: false,
      async execute() {
        executions += 1;
        return 'ok';
      }
    }),
    chat: null,
    state,
    onToolLimit: () => { limited += 1; }
  });

  assert.equal(rounds, 2);
  assert.equal(streams, 2);
  assert.equal(executions, 1);
  assert.equal(limited, 1);
});

test('carries signed reasoning blocks into tool rounds', async () => {
  const conversation = [{ role: 'user', content: 'Go.' }];
  const state = generationState();
  const reasoningEvents = [];
  const signatureEvents = [];
  let secondRequestConversation = null;

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    stream: streaming((call, currentConversation) => {
      if (call === 1) {
        return [
          { type: 'reasoning', text: 'Plan ', block: 0 },
          { type: 'reasoning', text: 'one.', block: 0 },
          { type: 'reasoning_signature', signature: 'sig-a', block: 0 },
          { type: 'reasoning', text: 'Plan two.', block: 2 },
          { type: 'reasoning_signature', signature: 'sig-b', block: 2 },
          { type: 'reasoning_signature', signature: 'sig-empty', block: 4 },
          { type: 'delta', text: 'Calling.' },
          { type: 'tool_call', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{}' },
          { type: 'done', finishReason: 'tool_calls' }
        ];
      }
      secondRequestConversation = JSON.parse(JSON.stringify(currentConversation));
      return [
        { type: 'delta', text: 'Done.' },
        { type: 'done', finishReason: 'stop' }
      ];
    }),
    getTool: () => ({ async execute() { return 'ok'; } }),
    chat: null,
    state,
    onReasoning: (text, block) => reasoningEvents.push([text, block]),
    onReasoningSignature: (signature, block) => signatureEvents.push([signature, block])
  });

  assert.equal(rounds, 1);
  assert.deepEqual(signatureEvents, [['sig-a', 0], ['sig-b', 2], ['sig-empty', 4]]);
  assert.deepEqual(reasoningEvents, [['Plan ', 0], ['one.', 0], ['Plan two.', 2]]);
  assert.equal(conversation[1].reasoning_content, 'Plan one.Plan two.');
  assert.deepEqual(conversation[1].reasoning_blocks, [
    { text: 'Plan one.', signature: 'sig-a' },
    { text: 'Plan two.', signature: 'sig-b' },
    { text: '', signature: 'sig-empty' }
  ]);
  assert.deepEqual(secondRequestConversation[1].reasoning_blocks, conversation[1].reasoning_blocks);
});

test('runs transparent tools without emitting parts or starting a visible round', async () => {
  const conversation = [{ role: 'user', content: 'Hello.' }];
  const state = generationState();
  const starts = [];
  const parts = [];
  let secondRequestConversation = null;

  const rounds = await runGenerationRounds({
    conversation,
    requestOptions: {},
    stream: streaming((call, currentConversation) => {
      if (call === 1) {
        return [
          { type: 'tool_call', index: 0, id: 'call_sync', name: 'sync_output', argumentsDelta: '{}' },
          { type: 'done', finishReason: 'tool_calls' }
        ];
      }
      secondRequestConversation = JSON.parse(JSON.stringify(currentConversation));
      return [
        { type: 'delta', text: ' More.' },
        { type: 'done', finishReason: 'stop' }
      ];
    }),
    getTool: name => (name === 'sync_output'
      ? { transparent: true, async execute() { return '{"status":"ok"}'; } }
      : null),
    chat: null,
    state,
    onRoundStart: index => starts.push(index),
    onToolPart: part => parts.push(part)
  });

  assert.equal(rounds, 1);
  assert.deepEqual(starts, [0]);
  assert.deepEqual(parts, []);
  assert.deepEqual(secondRequestConversation.at(-2).tool_calls[0].function, {
    name: 'sync_output',
    arguments: '{}'
  });
  assert.deepEqual(secondRequestConversation.at(-1), {
    role: 'tool',
    tool_call_id: 'call_sync',
    content: '{"status":"ok"}'
  });
});

test('aborts and throws when the stream reports an error', async () => {
  const conversation = [{ role: 'user', content: 'Hi.' }];
  const state = generationState();
  let aborted = 0;

  await assert.rejects(runGenerationRounds({
    conversation,
    requestOptions: {},
    stream: streaming(() => [
      { type: 'delta', text: 'Partial.' },
      { type: 'error', error: 'backend exploded' }
    ]),
    getTool: () => null,
    chat: null,
    state,
    onAbort: () => { aborted += 1; }
  }), /backend exploded/);

  assert.equal(aborted, 1);
  assert.deepEqual(conversation, [{ role: 'user', content: 'Hi.' }]);
});
