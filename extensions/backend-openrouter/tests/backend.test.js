import { test } from 'node:test';
import assert from 'node:assert/strict';
import backend from '../backend.js';

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

function sseResponse(events) {
  return new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}

function parseSse(text) {
  return text
    .split('\n\n')
    .map(block => block.replace(/^data: /, ''))
    .filter(payload => payload && payload !== '[DONE]')
    .map(payload => JSON.parse(payload));
}

function preparedBody(messages, fields = {}) {
  const body = { ...fields, messages: messages.map(message => ({ ...message })) };
  backend.prepareRequest({
    config: {},
    model: 'test/model',
    body,
    messages: body.messages,
    headers: {},
    url: 'https://openrouter.test/api/v1/chat/completions'
  });
  return body;
}

test('lists OpenRouter models with catalog metadata', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return jsonResponse({
      data: [
        {
          id: 'anthropic/claude-x',
          canonical_slug: 'anthropic/claude-x-20240101',
          name: 'Anthropic: Claude X',
          created: 1700000000,
          knowledge_cutoff: '2024-06',
          context_length: 200000,
          architecture: {
            modality: 'text+image->text',
            input_modalities: ['text', 'image'],
            output_modalities: ['text']
          },
          pricing: {
            prompt: '0.000003',
            completion: '0.000015',
            input_cache_read: '0.0000003'
          },
          top_provider: {
            max_completion_tokens: 64000,
            is_moderated: true
          },
          supported_parameters: ['tools', 'tool_choice', 'structured_outputs', 'response_format', 'reasoning'],
          reasoning: { supported_efforts: ['high', 'low'], mandatory: false },
          endpoints: ['/api/v1/chat/completions']
        },
        {
          id: 'free/model:free',
          name: 'Free model',
          context_length: 32000,
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          pricing: { prompt: '0', completion: '0' },
          top_provider: { max_completion_tokens: 4096, is_moderated: false },
          supported_parameters: [],
          endpoints: ['/api/v1/chat/completions']
        }
      ]
    });
  };

  const models = await backend.listModels({
    config: { baseUrl: 'https://openrouter.test/api/v1', apiKey: 'or-key' },
    fetchImpl
  });

  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://openrouter.test/api/v1/models/user');
  assert.equal(url.searchParams.get('sort'), 'most-popular');
  assert.equal(url.searchParams.get('endpoints'), '/api/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer or-key');
  assert.equal(calls[0].headers['X-Title'], 'LittleTavern');

  assert.deepEqual(models.map(model => model.id), ['anthropic/claude-x', 'free/model:free']);
  assert.equal(models[0].name, 'Anthropic: Claude X');
  assert.deepEqual(models[0].capabilities, ['completion', 'vision', 'reasoning', 'tools', 'structured output']);
  assert.equal(models[0].parameters.contextLength, 200000);
  assert.equal(models[0].parameters.maxOutputTokens, 64000);
  assert.equal(models[0].parameters.promptPrice, '$3 / M');
  assert.equal(models[0].parameters.completionPrice, '$15 / M');
  assert.equal(models[0].parameters.cachedReadPrice, '$0.3 / M');
  assert.equal(models[0].parameters.reasoningEffort, 'high, low');
  assert.equal(models[0].parameters.modalities, 'text+image->text');
  assert.equal(models[0].parameters.moderated, 'Yes');
  assert.equal(models[0].parameters.knowledgeCutoff, '2024-06');
  assert.equal(models[0].parameters.created, '2023-11-14');
  assert.equal(models[0].parameters.canonicalSlug, 'anthropic/claude-x-20240101');
  assert.equal(models[1].parameters.promptPrice, 'free');
  assert.equal(models[1].parameters.moderated, 'No');
});

test('uses the public catalog without a key', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return jsonResponse({ data: [] });
  };

  const models = await backend.listModels({
    config: { baseUrl: 'https://openrouter.test/api/v1/' },
    fetchImpl
  });

  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://openrouter.test/api/v1/models');
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.deepEqual(models, []);
});

test('moves routing, privacy, reasoning, and transform fields into the request', () => {
  const messages = [
    { role: 'system', content: 'You are a character.' },
    {
      role: 'assistant',
      content: 'Hello.',
      reasoning: 'A private thought.',
      reasoning_blocks: [{ text: 'A private thought.', signature: 'old-signature' }]
    },
    { role: 'user', content: 'Hi.' }
  ];

  const body = preparedBody(messages, {
    providerSort: 'price',
    providerOrder: 'Anthropic\nOpenAI',
    providerOnly: ['Anthropic'],
    providerIgnore: ['IgnoreMe'],
    providerQuantizations: ['fp8', 'bf16'],
    maxPricePrompt: 3,
    maxPriceCompletion: 15,
    middleOut: 'on',
    reasoning_effort: 'high',
    reasoning_max_tokens: 2000,
    reasoning_exclude: true,
    disableFallbacks: true,
    requireParameters: true,
    blockDataCollection: true,
    zeroDataRetention: true,
    temperature: 0.7
  });

  assert.deepEqual(body.provider, {
    allow_fallbacks: false,
    require_parameters: true,
    data_collection: 'deny',
    zdr: true,
    sort: 'price',
    order: ['Anthropic', 'OpenAI'],
    only: ['Anthropic'],
    ignore: ['IgnoreMe'],
    quantizations: ['fp8', 'bf16'],
    max_price: { prompt: 3, completion: 15 }
  });
  assert.deepEqual(body.reasoning, { max_tokens: 2000, exclude: true });
  assert.deepEqual(body.transforms, ['middle-out']);
  assert.equal(body.plugins, undefined);
  assert.equal(body.messages[1].reasoning, 'A private thought.');
  assert.equal(body.messages[1].reasoning_blocks, undefined);
  assert.deepEqual(body.messages[1].reasoning_details, [{
    type: 'reasoning.text',
    text: 'A private thought.',
    signature: 'old-signature'
  }]);
  assert.equal(body.temperature, 0.7);
  assert.match(body.session_id, /^tavern-[0-9a-f]{32}$/);
  for (const name of ['providerSort', 'providerOrder', 'providerOnly', 'providerIgnore', 'providerQuantizations', 'maxPricePrompt', 'maxPriceCompletion', 'middleOut', 'disableFallbacks', 'requireParameters', 'blockDataCollection', 'zeroDataRetention', 'reasoning_effort', 'reasoning_max_tokens', 'reasoning_exclude']) {
    assert.equal(Object.prototype.hasOwnProperty.call(body, name), false, `${name} should be removed`);
  }
});

test('keeps plaintext reasoning and stable session ids per conversation', () => {
  const firstMessages = [
    { role: 'system', content: 'System.' },
    { role: 'user', content: 'Hi.' },
    {
      role: 'assistant',
      content: 'Hello.',
      reasoning: 'A private thought.',
      reasoning_blocks: [{ text: 'A private thought.', signature: 'plain-signature' }]
    }
  ];
  const first = preparedBody(firstMessages);
  assert.equal(first.messages[2].reasoning, 'A private thought.');
  assert.deepEqual(first.messages[2].reasoning_details, [{
    type: 'reasoning.text',
    text: 'A private thought.',
    signature: 'plain-signature'
  }]);

  const second = preparedBody([
    { role: 'system', content: 'System.' },
    { role: 'user', content: 'Hi.' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: 'How are you?' }
  ]);
  assert.equal(second.session_id, first.session_id);

  const other = preparedBody([
    { role: 'system', content: 'System.' },
    { role: 'user', content: 'A different conversation.' }
  ]);
  assert.notEqual(other.session_id, first.session_id);
});

test('keeps an explicit transform when middle-out stays on auto', () => {
  const auto = preparedBody([{ role: 'user', content: 'Hi.' }], { transforms: ['middle-out'], middleOut: 'auto' });
  assert.deepEqual(auto.transforms, ['middle-out']);

  const off = preparedBody([{ role: 'user', content: 'Hi.' }], { transforms: ['middle-out'], middleOut: 'off' });
  assert.deepEqual(off.transforms, []);
});

test('translates reasoning_details into signed reasoning blocks and replays them', async () => {
  const upstream = await backend.request({
    config: {},
    model: 'test/model',
    url: 'https://openrouter.test/api/v1/chat/completions',
    headers: {},
    body: {},
    signal: null,
    fetchImpl: async () => sseResponse([
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{
          index: 0,
          delta: {
            role: 'assistant',
            reasoning: 'duplicate plaintext',
            reasoning_details: [{
              type: 'reasoning.text',
              text: 'First ',
              id: 'text-1',
              index: 0,
              format: 'anthropic-claude-v1'
            }]
          }
        }]
      },
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.text', text: 'block.', id: 'text-1', index: 0 }] } }]
      },
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{
          index: 0,
          delta: {
            reasoning_details: [{
              type: 'reasoning.text',
              text: '',
              signature: 'sig-1',
              id: 'text-1',
              index: 0
            }]
          }
        }]
      },
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{
          index: 0,
          delta: {
            reasoning_details: [{
              type: 'reasoning.text',
              text: 'Second thought.',
              signature: 'sig-2',
              id: 'text-2',
              index: 1
            }]
          }
        }]
      },
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{
          index: 0,
          delta: {
            reasoning_details: [{ type: 'reasoning.summary', summary: 'Summary.', id: 'summary-1', index: 2 }]
          }
        }]
      },
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{
          index: 0,
          delta: {
            reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque-blob', id: 'encrypted-1', index: 3 }]
          }
        }]
      },
      {
        id: 'chat-1',
        model: 'test/model',
        choices: [{ index: 0, delta: { content: 'Answer' }, finish_reason: 'stop' }]
      },
      { id: 'chat-1', model: 'test/model', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
    ])
  });

  const chunks = parseSse(await upstream.text());
  const deltas = chunks.flatMap(chunk => chunk.choices?.[0]?.delta ?? {});
  const reasoning = deltas.filter(delta => typeof delta.reasoning === 'string');
  assert.deepEqual(
    reasoning.map(delta => [delta.reasoning, delta.reasoning_block]),
    [
      ['First ', 0],
      ['block.', 0],
      ['Second thought.', 1],
      ['Summary.', 2]
    ]
  );
  assert.equal(deltas.filter(delta => delta.content === 'Answer').length, 1);
  assert.equal(chunks.some(chunk => chunk.usage?.total_tokens === 2), true);
  const signatures = deltas
    .filter(delta => typeof delta.reasoning_signature === 'string')
    .map(delta => ({ block: delta.reasoning_block, signature: delta.reasoning_signature }));
  assert.deepEqual(signatures.map(item => item.block), [0, 1, 2, 3]);

  const blocks = signatures.map(item => ({
    text: reasoning
      .filter(delta => delta.reasoning_block === item.block)
      .map(delta => delta.reasoning)
      .join(''),
    signature: item.signature
  }));
  const body = {
    messages: [
      { role: 'user', content: 'Hi.' },
      {
        role: 'assistant',
        content: 'Answer',
        reasoning: 'First block.Second thought.Summary.',
        reasoning_blocks: blocks
      }
    ]
  };
  backend.prepareRequest({
    config: {},
    model: 'test/model',
    body,
    messages: body.messages,
    headers: {},
    url: 'https://openrouter.test/api/v1/chat/completions'
  });

  assert.equal(body.messages[1].reasoning_blocks, undefined);
  assert.equal(body.messages[1].reasoning, 'First block.Second thought.Summary.');
  assert.deepEqual(body.messages[1].reasoning_details, [
    {
      type: 'reasoning.text',
      text: 'First block.',
      signature: 'sig-1',
      id: 'text-1',
      index: 0,
      format: 'anthropic-claude-v1'
    },
    {
      type: 'reasoning.text',
      text: 'Second thought.',
      signature: 'sig-2',
      id: 'text-2',
      index: 1
    },
    { type: 'reasoning.summary', summary: 'Summary.', id: 'summary-1', index: 2 },
    { type: 'reasoning.encrypted', data: 'opaque-blob', id: 'encrypted-1', index: 3 }
  ]);
});

test('preserves plain streamed reasoning and translates non-streaming reasoning details', async () => {
  const streamUpstream = await backend.request({
    config: {},
    model: 'test/model',
    url: 'https://openrouter.test/api/v1/chat/completions',
    headers: {},
    body: {},
    signal: null,
    fetchImpl: async () => sseResponse([
      { choices: [{ index: 0, delta: { reasoning: 'Plain thought.' } }] },
      { choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop' }] }
    ])
  });
  const streamText = await streamUpstream.text();
  assert.match(streamText, /"reasoning":"Plain thought\."/);
  assert.doesNotMatch(streamText, /reasoning_signature/);
  assert.match(streamText, /data: \[DONE\]/);

  const jsonUpstream = await backend.request({
    config: {},
    model: 'test/model',
    url: 'https://openrouter.test/api/v1/chat/completions',
    headers: {},
    body: {},
    signal: null,
    fetchImpl: async () => jsonResponse({
      choices: [{
        message: {
          role: 'assistant',
          content: 'Hi',
          reasoning_details: [{
            type: 'reasoning.text',
            text: 'Thought.',
            signature: 'sig-json',
            id: 'text-json',
            index: 0
          }]
        },
        finish_reason: 'stop'
      }]
    })
  });
  const data = await jsonUpstream.json();
  const message = data.choices[0].message;
  assert.equal(message.reasoning_details, undefined);
  assert.equal(message.reasoning_blocks.length, 1);
  assert.equal(message.reasoning_blocks[0].text, 'Thought.');

  const body = {
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hi', reasoning_blocks: message.reasoning_blocks }
    ]
  };
  backend.prepareRequest({
    config: {},
    model: 'test/model',
    body,
    messages: body.messages,
    headers: {},
    url: 'https://openrouter.test/api/v1/chat/completions'
  });
  assert.deepEqual(body.messages[1].reasoning_details, [{
    type: 'reasoning.text',
    text: 'Thought.',
    signature: 'sig-json',
    id: 'text-json',
    index: 0
  }]);
});

test('sends OpenRouter attribution headers', () => {
  assert.deepEqual(backend.requestHeaders(), {
    'User-Agent': 'LittleTavern/0.1.0',
    'X-Title': 'LittleTavern'
  });
});
