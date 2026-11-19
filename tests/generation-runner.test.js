import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGenerationRounds } from '../public/generation-runner.js';

function generationState() {
  return {
    model: null,
    usage: null,
    timings: null,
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
  assert.deepEqual(state.usage, { prompt_tokens: 5, completion_tokens: 2 });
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
    hidden: false
  }]);
  assert.deepEqual(state.images, [{ base64: 'image', mime: 'image/png', width: null, height: null }]);
  assert.deepEqual(conversation.map(message => message.role), ['user', 'assistant', 'tool']);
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
