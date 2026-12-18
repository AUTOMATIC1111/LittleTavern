import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-anthropic-'));
process.env.TAVERN_STORAGE = root;
const backends = await import('../../lib/backends.js');
const providers = await import('../../lib/providers.js');

const user = { handle: 'anthropic-extension-user' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function sseResponse(events) {
  const body = events
    .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}

async function saveAnthropicProvider() {
  await providers.saveProvider(user, 'anth', {
    type: 'anthropic',
    baseUrl: 'http://anthropic.test:8080',
    apiKey: 'ant-secret',
    defaultModel: 'claude-test',
    makeDefault: true
  });
}

test('lists the Anthropic backend with its declared capabilities', async () => {
  const list = await backends.listBackends(user);
  const anthropic = list.find(backend => backend.id === 'anthropic');
  assert.ok(anthropic);
  assert.equal(anthropic.kind, 'chat');
  assert.equal(anthropic.name, 'Anthropic');
  assert.equal(anthropic.defaultBaseUrl, 'https://api.anthropic.com');
  assert.equal(anthropic.reasoningField, 'none');
  assert.equal(anthropic.reasoningPlacement, 'none');
  assert.equal(anthropic.supportsTokenCounting, true);
  assert.equal(anthropic.supportsModelListing, true);
  assert.equal(anthropic.supportsTools, true);
  assert.equal(anthropic.supportsLogprobs, false);
  assert.equal(anthropic.requiresApiKey, false);
  const rawBackend = await backends.getBackend(user, 'anthropic');
  assert.equal(rawBackend.reasoningSignatures, true);
  const sessionOption = anthropic.connectionOptions.find(option => option.name === 'opencodeSession');
  assert.equal(sessionOption.type, 'boolean');
  assert.equal(sessionOption.default, false);
  assert.ok(anthropic.requestParameters.some(parameter => parameter.name === 'max_tokens'));
  assert.ok(anthropic.requestParameters.some(parameter => parameter.name === 'reasoning_effort'));
  assert.ok(anthropic.requestParameters.some(parameter => parameter.name === 'thinking'));
  assert.ok(anthropic.requestParameters.some(parameter => parameter.name === 'output_config'));
});

test('converts an OpenAI chat request into an Anthropic Messages request', async () => {
  const backend = await backends.getBackend(user, 'anthropic');
  const makeRequest = baseUrl => ({
    url: `${baseUrl}/chat/completions`,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: 'Bearer ant-secret'
    },
    body: {
      model: 'claude-test',
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.5,
      top_p: 0.9,
      top_k: 40,
      max_completion_tokens: 1234,
      stop: ['\nHuman:'],
      frequency_penalty: 0.5,
      presence_penalty: 0.2,
      seed: 7,
      reasoning_effort: 'high',
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'system', content: [{ type: 'text', text: 'Use markdown.' }] },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Look' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
          ]
        },
        {
          role: 'assistant',
          content: 'Checking.',
          reasoning_content: 'hidden reasoning',
          reasoning_blocks: [
            { text: 'Signed thought.', signature: 'sig-1' },
            { text: '', signature: 'sig-empty' },
            { text: 'Unsigned thought.', signature: '' }
          ],
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }]
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'Sunny' },
        { role: 'user', content: 'Thanks' }
      ],
      tools: [{
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
        }
      }],
      tool_choice: { type: 'function', function: { name: 'get_weather' } },
      parallel_tool_calls: false
    }
  });

  const request = makeRequest('http://anthropic.test:8080/v1');
  await backend.prepareRequest({
    provider: 'anth',
    config: { baseUrl: 'http://anthropic.test:8080/v1', apiKey: 'ant-secret' },
    model: 'claude-test',
    messages: request.body.messages,
    body: request.body,
    headers: request.headers,
    url: request.url,
    request
  });

  assert.equal(request.url, 'http://anthropic.test:8080/v1/messages');
  assert.equal(request.headers['x-api-key'], 'ant-secret');
  assert.equal(request.headers['anthropic-version'], '2023-06-01');
  assert.equal(request.headers.Authorization, undefined);
  assert.deepEqual(request.body, {
    model: 'claude-test',
    temperature: 0.5,
    top_p: 0.9,
    top_k: 40,
    system: 'Be terse.\n\nUse markdown.',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
        ]
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Signed thought.', signature: 'sig-1' },
          { type: 'thinking', thinking: '', signature: 'sig-empty' },
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'Paris' } }
        ]
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: 'Sunny' },
          { type: 'text', text: 'Thanks' }
        ]
      }
    ],
    stream: true,
    max_tokens: 1234,
    stop_sequences: ['\nHuman:'],
    tools: [{
      name: 'get_weather',
      input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
      description: 'Weather'
    }],
    tool_choice: { type: 'tool', name: 'get_weather', disable_parallel_tool_use: true },
    output_config: { effort: 'high' }
  });

  const rootRequest = makeRequest('http://anthropic.test:8080');
  await backend.prepareRequest({
    provider: 'anth',
    config: { baseUrl: 'http://anthropic.test:8080', apiKey: '' },
    model: 'claude-test',
    messages: rootRequest.body.messages,
    body: rootRequest.body,
    headers: rootRequest.headers,
    url: rootRequest.url,
    request: rootRequest
  });
  assert.equal(rootRequest.url, 'http://anthropic.test:8080/v1/messages');
  assert.equal(rootRequest.headers['x-api-key'], undefined);
  assert.equal(rootRequest.headers.Authorization, undefined);
  assert.equal(rootRequest.body.tools[0].description, 'Weather');
});

test('streams Anthropic thinking, text, tool calls, usage, and finish reason', async () => {
  await saveAnthropicProvider();
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return sseResponse([
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-test',
          content: [],
          usage: { input_tokens: 10, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 0 }
        }
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-part-' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'one' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_stop', index: 1 },
      {
        type: 'content_block_start',
        index: 2,
        content_block: { type: 'tool_use', id: 'call_1', name: 'lookup', input: {} }
      },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"q":' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"x"}' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
      { type: 'message_stop' }
    ]);
  };

  const events = [];
  for await (const event of providers.streamGenerate(user, {
    provider: 'anth',
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
    tool_choice: 'auto'
  }, { fetch: fakeFetch })) {
    events.push(event);
  }

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://anthropic.test:8080/v1/messages');
  assert.equal(calls[0].options.headers['x-api-key'], 'ant-secret');
  assert.equal(calls[0].options.headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls[0].body.max_tokens, 4096);
  assert.deepEqual(calls[0].body.messages, [{
    role: 'user',
    content: [{ type: 'text', text: 'Hi' }]
  }]);
  assert.deepEqual(calls[0].body.tool_choice, { type: 'auto' });

  assert.equal(events.find(event => event.type === 'start').model, 'claude-test');
  assert.equal(events.filter(event => event.type === 'reasoning').map(event => event.text).join(''), 'Plan');
  assert.equal(events.find(event => event.type === 'reasoning').block, 0);
  assert.deepEqual(
    events.filter(event => event.type === 'reasoning_signature').map(event => [event.signature, event.block]),
    [['sig-part-', 0], ['one', 0]]
  );
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), 'Hello');
  const toolEvents = events.filter(event => event.type === 'tool_call');
  assert.equal(toolEvents[0].index, 0);
  assert.equal(toolEvents[0].id, 'call_1');
  assert.equal(toolEvents[0].name, 'lookup');
  assert.equal(toolEvents.map(event => event.argumentsDelta).join(''), '{"q":"x"}');

  const usage = {
    prompt_tokens: 15,
    completion_tokens: 7,
    total_tokens: 22,
    prompt_tokens_details: { cached_tokens: 3 },
    cache_creation_input_tokens: 2,
    cache_read_input_tokens: 3
  };
  assert.deepEqual(events.find(event => event.type === 'usage').usage, usage);
  const done = events.find(event => event.type === 'done');
  assert.equal(done.finishReason, 'tool_calls');
  assert.deepEqual(done.usage, usage);
});

test('captures signature-only thinking blocks with empty text', async () => {
  await saveAnthropicProvider();
  const fakeFetch = async () => sseResponse([
    {
      type: 'message_start',
      message: {
        id: 'msg_sig_only',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [],
        usage: { input_tokens: 10, output_tokens: 0 }
      }
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-empty' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'OK' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' }
  ]);

  const events = [];
  for await (const event of providers.streamGenerate(user, {
    provider: 'anth',
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch })) {
    events.push(event);
  }

  assert.equal(events.filter(event => event.type === 'reasoning').length, 0);
  assert.deepEqual(
    events.filter(event => event.type === 'reasoning_signature'),
    [{ type: 'reasoning_signature', signature: 'sig-empty', block: 0 }]
  );
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), 'OK');
});

test('sends OpenCode session headers when the connection option is enabled', async () => {
  await providers.saveProvider(user, 'go-anth', {
    type: 'anthropic',
    baseUrl: 'https://opencode.ai/inference/go/anthropic/v1',
    apiKey: 'go-secret',
    defaultModel: 'claude-haiku-5-5',
    options: { opencodeSession: true }
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return jsonResponse({
      id: 'msg_go',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: [{ type: 'text', text: 'OK' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 }
    });
  };

  const run = async messages => {
    for await (const event of providers.streamGenerate(user, { provider: 'go-anth', messages }, { fetch: fakeFetch })) void event;
  };
  await run([{ role: 'user', content: 'Same conversation.' }]);
  await run([
    { role: 'user', content: 'Same conversation.' },
    { role: 'assistant', content: 'OK' }
  ]);
  await run([{ role: 'user', content: 'Another conversation.' }]);

  assert.equal(calls[0].url, 'https://opencode.ai/inference/go/anthropic/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'go-secret');
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[0].headers['User-Agent'], 'LittleTavern/0.1.0');
  assert.match(calls[0].headers['x-opencode-session'], /^tavern-[0-9a-f]{32}$/);
  assert.equal(calls[1].headers['x-opencode-session'], calls[0].headers['x-opencode-session']);
  assert.notEqual(calls[2].headers['x-opencode-session'], calls[0].headers['x-opencode-session']);
});

test('translates a non-streaming Anthropic JSON response', async () => {
  await saveAnthropicProvider();
  const fakeFetch = async () => jsonResponse({
    id: 'msg_json',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: [
      { type: 'thinking', thinking: 'Think', signature: 'sig-json' },
      { type: 'text', text: 'Result' },
      { type: 'tool_use', id: 'call_j', name: 'lookup', input: { q: 'x' } }
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 4, output_tokens: 5 }
  });

  const events = [];
  for await (const event of providers.streamGenerate(user, {
    provider: 'anth',
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch })) {
    events.push(event);
  }

  assert.equal(events.filter(event => event.type === 'reasoning').map(event => event.text).join(''), 'Think');
  assert.equal(events.find(event => event.type === 'reasoning').block, 0);
  assert.deepEqual(events.find(event => event.type === 'reasoning_signature'), {
    type: 'reasoning_signature',
    signature: 'sig-json',
    block: 0
  });
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), 'Result');
  const toolEvent = events.find(event => event.type === 'tool_call');
  assert.equal(toolEvent.id, 'call_j');
  assert.equal(toolEvent.name, 'lookup');
  assert.equal(toolEvent.argumentsDelta, '{"q":"x"}');
  const done = events.find(event => event.type === 'done');
  assert.equal(done.finishReason, 'tool_calls');
  assert.equal(done.usage.prompt_tokens, 4);
  assert.equal(done.usage.completion_tokens, 5);
  assert.equal(done.usage.total_tokens, 9);
});

test('surfaces Anthropic HTTP and stream errors', async () => {
  await saveAnthropicProvider();
  const httpError = async () => jsonResponse({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'max_tokens: must be positive' }
  }, 400);

  await assert.rejects(
    async () => {
      for await (const event of providers.streamGenerate(user, {
        provider: 'anth',
        messages: [{ role: 'user', content: 'Hi' }]
      }, { fetch: httpError })) {
        void event;
      }
    },
    { name: 'ProviderResponseError', message: 'max_tokens: must be positive' }
  );

  const streamError = async () => sseResponse([
    {
      type: 'message_start',
      message: { id: 'msg_e', model: 'claude-test', usage: { input_tokens: 1, output_tokens: 0 } }
    },
    {
      type: 'error',
      error: { type: 'overloaded_error', message: 'Overloaded' }
    }
  ]);

  await assert.rejects(
    async () => {
      for await (const event of providers.streamGenerate(user, {
        provider: 'anth',
        messages: [{ role: 'user', content: 'Hi' }]
      }, { fetch: streamError })) {
        void event;
      }
    },
    { name: 'ProviderResponseError', message: 'Overloaded' }
  );
});

test('passes signed reasoning blocks only to backends that replay them', async () => {
  await saveAnthropicProvider();
  await providers.saveProvider(user, 'plain', {
    type: 'generic',
    baseUrl: 'http://plain.test/v1',
    defaultModel: 'm'
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (url.includes('anthropic.test')) {
      return jsonResponse({
        id: 'msg_s',
        type: 'message',
        role: 'assistant',
        model: 'claude-test',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 }
      });
    }
    return jsonResponse({
      choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    });
  };

  const messages = [
    { role: 'user', content: 'Hi' },
    {
      role: 'assistant',
      content: 'Call.',
      reasoning_content: 'Signed thought.',
      reasoning_blocks: [{ text: 'Signed thought.', signature: 'sig-1' }],
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }]
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'ok' }
  ];

  for await (const event of providers.streamGenerate(user, { provider: 'anth', messages }, { fetch: fakeFetch })) void event;
  for await (const event of providers.streamGenerate(user, { provider: 'plain', messages }, { fetch: fakeFetch })) void event;

  assert.deepEqual(calls[0].body.messages[1].content, [
    { type: 'thinking', thinking: 'Signed thought.', signature: 'sig-1' },
    { type: 'text', text: 'Call.' },
    { type: 'tool_use', id: 'call_1', name: 'lookup', input: {} }
  ]);
  assert.equal(calls[1].body.messages[1].reasoning_blocks, undefined);
  assert.equal(calls[1].body.messages[1].reasoning_content, undefined);
});

test('lists Anthropic and OpenAI-shaped models with pagination', async () => {
  await saveAnthropicProvider();
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if (!url.includes('after_id=')) {
      return jsonResponse({
        data: [{ type: 'model', id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5', created_at: '2026-01-01T00:00:00Z' }],
        has_more: true,
        last_id: 'claude-sonnet-4-5'
      });
    }
    return jsonResponse({
      object: 'list',
      data: [{
        id: 'qwen4-atomicchat-uncensored-q6k',
        object: 'model',
        max_model_len: 1048576,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }
      }],
      has_more: false
    });
  };

  const result = await providers.listProviderModels(user, 'anth', {}, { fetch: fakeFetch });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://anthropic.test:8080/v1/models?limit=1000');
  assert.equal(calls[1].url, 'http://anthropic.test:8080/v1/models?limit=1000&after_id=claude-sonnet-4-5');
  assert.equal(calls[0].options.headers['x-api-key'], 'ant-secret');
  assert.equal(calls[0].options.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(result.models.map(model => model.id), ['claude-sonnet-4-5', 'qwen4-atomicchat-uncensored-q6k']);
  assert.equal(result.models[0].name, 'Claude Sonnet 4.5');
  assert.ok(result.models[0].capabilities.includes('vision'));
  assert.ok(result.models[1].capabilities.includes('vision'));
  assert.equal(result.models[1].parameters.contextLength, 1048576);
});

test('counts tokens through the Anthropic count_tokens endpoint', async () => {
  await saveAnthropicProvider();
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return jsonResponse({ input_tokens: 12 });
  };

  const messageResult = await providers.countTokens(user, {
    provider: 'anth',
    messages: [
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'Hi' }
    ]
  }, { fetch: fakeFetch });

  assert.deepEqual(messageResult, {
    provider: 'anth',
    backend: 'anthropic',
    model: 'claude-test',
    count: 12
  });
  assert.equal(calls[0].url, 'http://anthropic.test:8080/v1/messages/count_tokens');
  assert.equal(calls[0].options.headers['x-api-key'], 'ant-secret');
  assert.equal(calls[0].options.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(calls[0].body, {
    model: 'claude-test',
    system: 'Be terse.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }]
  });

  const textResult = await providers.countTokens(user, {
    provider: 'anth',
    text: 'Hello'
  }, { fetch: fakeFetch });
  assert.equal(textResult.count, 12);
  assert.deepEqual(calls[1].body, {
    model: 'claude-test',
    messages: [{ role: 'user', content: 'Hello' }]
  });
});
