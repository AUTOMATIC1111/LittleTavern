import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-tabby-'));
process.env.TAVERN_STORAGE = root;
const settings = await import('../lib/settings.js');
const backends = await import('../lib/backends.js');
const providers = await import('../lib/providers.js');

const user = { handle: 'tabby-user' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}

async function collect(iterator) {
  const events = [];
  for await (const event of iterator) events.push(event);
  return events;
}

test('lists TabbyAPI backend metadata and parameters', async () => {
  const list = await backends.listBackends(user);
  const chat = list.find(backend => backend.id === 'tabbyapi');
  const text = list.find(backend => backend.id === 'tabbyapi-text');

  assert.ok(chat);
  assert.equal(chat.kind, 'chat');
  assert.equal(chat.reasoningField, 'reasoning_content');
  assert.equal(chat.reasoningPlacement, 'all');
  assert.equal(chat.supportsTokenCounting, true);
  assert.equal(chat.supportsLogprobs, true);
  assert.equal(chat.supportsTools, true);
  assert.equal(chat.supportsReasoningPrefill, true);
  assert.equal(chat.supportsReasoningTextPrefill, true);
  assert.ok(chat.requestParameters.some(parameter => parameter.name === 'reasoning_budget_tokens'));
  assert.ok(chat.requestParameters.some(parameter => parameter.name === 'enable_thinking'));
  assert.ok(chat.requestParameters.some(parameter => parameter.name === 'grammar_string'));
  assert.equal(chat.requestParameters.some(parameter => parameter.name === 'seed'), false);

  assert.ok(text);
  assert.equal(text.kind, 'text');
  assert.equal(text.supportsTemplateProbe, true);
  assert.equal(text.supportsTokenCounting, true);
  assert.equal(text.supportsTools, false);
  assert.equal(text.supportsReasoningPrefill, true);
  assert.equal(text.supportsReasoningTextPrefill, true);
  assert.ok(text.requestParameters.some(parameter => parameter.name === 'add_bos_token'));

  const raw = await backends.getBackend(user, 'tabbyapi');
  assert.deepEqual(raw.logprobsRequest(3), { logprobs: 3, top_logprobs: 3 });
  const request = { body: { stream: true } };
  raw.prepareRequest(request);
  assert.equal(request.body.return_progress, true);
  assert.equal(request.body.continue_final_message, undefined);
  assert.equal(request.body.add_generation_prompt, undefined);
  const reasoningRequest = { body: { stream: true }, prefill: 'reasoning' };
  raw.prepareRequest(reasoningRequest);
  assert.equal(reasoningRequest.body.continue_final_message, 'reasoning_content');
  assert.equal(reasoningRequest.body.add_generation_prompt, false);
  const textRequest = { body: { stream: true }, prefill: 'reasoning_text' };
  raw.prepareRequest(textRequest);
  assert.equal(textRequest.body.continue_final_message, 'content');
  assert.equal(textRequest.body.add_generation_prompt, false);
});

test('TabbyAPI model listing reorders the loaded model and detects vision', async () => {
  const backend = await backends.getBackend(user, 'tabbyapi');
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, headers: options.headers });
    if (url.endsWith('/v1/models')) {
      return jsonResponse({
        data: [
          { id: 'idle-model', owned_by: 'tabbyAPI', meta: { n_ctx: null, size: 0 }, max_model_len: null },
          {
            id: 'loaded-model',
            owned_by: 'tabbyAPI',
            meta: { n_ctx: 131072, size: 1234 },
            max_model_len: 131072
          }
        ]
      });
    }
    if (url.endsWith('/props')) {
      return jsonResponse({
        model_path: '/models/loaded-model',
        modalities: { vision: true },
        default_generation_settings: { n_ctx: 131072 }
      });
    }
    if (url.endsWith('/v1/model')) {
      return jsonResponse({
        id: 'loaded-model',
        parameters: { use_vision: true, max_seq_len: 131072 },
        meta: { n_ctx: 131072 },
        max_model_len: 131072
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const models = await backend.listModels({
    config: { baseUrl: 'http://tabby.test:8080/v1', apiKey: 'secret' },
    fetchImpl: fakeFetch
  });

  assert.equal(models[0].id, 'loaded-model');
  assert.ok(models[0].capabilities.includes('vision'));
  assert.equal(models[0].parameters.contextLength, 131072);
  assert.equal(models[0].parameters.modelPath, '/models/loaded-model');
  assert.equal(models[1].id, 'idle-model');
  assert.equal(models[1].capabilities.includes('vision'), false);
  assert.equal(calls.find(call => call.url.endsWith('/props')).headers.Authorization, 'Bearer secret');
  assert.equal(calls.find(call => call.url.endsWith('/v1/model')).headers.Authorization, 'Bearer secret');
});

test('TabbyAPI counts text and message tokens through encode and apply-template', async () => {
  const backend = await backends.getBackend(user, 'tabbyapi');
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, headers: options.headers, body });
    if (url.endsWith('/v1/token/encode')) return jsonResponse({ tokens: [1, 2, 3], length: 3 });
    if (url.endsWith('/v1/apply-template')) return jsonResponse({ prompt: '<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\n' });
    throw new Error(`Unexpected URL: ${url}`);
  };
  const config = { baseUrl: 'http://tabby.test:8080/v1', apiKey: 'secret' };

  const textCount = await backend.countTokens({
    config,
    text: 'Hi',
    addSpecial: true,
    fetchImpl: fakeFetch
  });
  assert.equal(textCount, 3);
  assert.deepEqual(calls[0].body, {
    text: 'Hi',
    add_bos_token: true,
    encode_special_tokens: true
  });
  assert.equal(calls[0].url, 'http://tabby.test:8080/v1/token/encode');
  assert.equal(calls[0].headers.Authorization, 'Bearer secret');

  const messageCount = await backend.countTokens({
    config: {
      ...config,
      defaultParams: { chat_template_kwargs: { enable_thinking: false } }
    },
    messages: [{ role: 'user', content: 'Hi' }],
    fetchImpl: fakeFetch
  });
  assert.equal(messageCount, 3);
  assert.equal(calls[1].url, 'http://tabby.test:8080/v1/apply-template');
  assert.deepEqual(calls[1].body, {
    messages: [{ role: 'user', content: 'Hi' }],
    add_generation_prompt: true,
    template_vars: { enable_thinking: false }
  });
  assert.equal(calls[2].url, 'http://tabby.test:8080/v1/token/encode');
  assert.deepEqual(calls[2].body, {
    text: '<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\n',
    add_bos_token: false,
    encode_special_tokens: true
  });
});

test('TabbyAPI chat sends return_progress and integer logprobs', async () => {
  await settings.saveSettings(user, { ui: { sendReasoningBack: true } });
  await providers.saveProvider(user, 'tabby', {
    type: 'tabbyapi',
    baseUrl: 'http://tabby.test:8080/v1',
    defaultModel: 'loaded-model',
    makeDefault: true
  });

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return sseResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"plan"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n',
      'data: [DONE]\n\n'
    ]);
  };

  const events = await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Previous', reasoning_content: 'Old thought' },
      { role: 'user', content: 'Again' }
    ],
    logprobs: 2,
    params: { temperature: 0.7 }
  }, { fetch: fakeFetch }));

  assert.equal(captured.url, 'http://tabby.test:8080/v1/chat/completions');
  assert.equal(captured.body.return_progress, true);
  assert.equal(captured.body.logprobs, 2);
  assert.equal(captured.body.top_logprobs, 2);
  assert.equal(captured.body.messages[1].reasoning_content, 'Old thought');
  assert.ok(events.some(event => event.type === 'reasoning' && event.text === 'plan'));
  assert.ok(events.some(event => event.type === 'delta' && event.text === 'Hi'));
  assert.ok(events.some(event => event.type === 'usage'));
});

test('TabbyAPI chat continues reasoning and text prefixes', async () => {
  await settings.saveSettings(user, { ui: { sendReasoningBack: false } });
  await providers.saveProvider(user, 'tabby-prefill', {
    type: 'tabbyapi',
    baseUrl: 'http://tabby.test:8080/v1',
    defaultModel: 'loaded-model',
    defaultParams: { add_generation_prompt: true },
    makeDefault: true
  });

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return jsonResponse({
      choices: [{ message: { content: ' continued' }, finish_reason: 'stop' }]
    });
  };

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'The answer is', reasoning_content: 'I thought it through.' }
    ],
    prefill: 'reasoning_text'
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, 'content');
  assert.equal(captured.add_generation_prompt, false);
  assert.equal(captured.messages[1].content, 'The answer is');
  assert.equal(captured.messages[1].reasoning_content, 'I thought it through.');

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: '', reasoning_content: 'I am still thinking' }
    ],
    prefill: 'reasoning'
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, 'reasoning_content');
  assert.equal(captured.add_generation_prompt, false);
  assert.equal(captured.messages[1].content, '');
  assert.equal(captured.messages[1].reasoning_content, 'I am still thinking');

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'The answer is' }
    ],
    prefill: 'reasoning_text'
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, 'content');
  assert.equal(captured.add_generation_prompt, false);
  assert.equal(captured.messages[1].content, 'The answer is');
  assert.equal(captured.messages[1].reasoning_content, undefined);
});

test('TabbyAPI text backend builds completion requests and probes templates', async () => {
  const backend = await backends.getBackend(user, 'tabbyapi-text');
  assert.ok(backend);
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    if (url.endsWith('/v1/completions')) {
      return sseResponse([
        'data: {"choices":[{"text":"Hi","finish_reason":"stop","logprobs":{"tokens":["Hi"],"token_logprobs":[-0.1],"top_logprobs":[{"Hi":-0.1}]}}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n',
        'data: [DONE]\n\n'
      ]);
    }
    if (url.endsWith('/v1/apply-template')) {
      return jsonResponse({ prompt: `<|im_start|>${body.messages[0].role}\n${body.messages[0].content}<|im_end|>\n` });
    }
    if (url.endsWith('/props')) {
      return jsonResponse({
        model_path: '/models/loaded-model',
        chat_template: '<|im_start|>',
        chat_template_caps: { supports_system_role: true }
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const events = await collect(backend.streamText({
    config: { baseUrl: 'http://tabby.test:8080/v1', defaultModel: 'loaded-model' },
    request: {
      model: 'loaded-model',
      prompt: 'Hello',
      stop: ['\nUser:'],
      logprobs: 2,
      params: {
        temperature: 0.7,
        stop: ['</s>'],
        messages: [{ role: 'user', content: 'ignored' }],
        tool_choice: 'auto',
        chat_template_kwargs: { enable_thinking: false }
      }
    },
    headers: { 'Content-Type': 'application/json' },
    fetchImpl: fakeFetch
  }));

  const completionCall = calls.find(call => call.url.endsWith('/v1/completions'));
  assert.equal(completionCall.body.model, 'loaded-model');
  assert.equal(completionCall.body.prompt, 'Hello');
  assert.equal(completionCall.body.stream, true);
  assert.equal(completionCall.body.max_tokens, 1024);
  assert.equal(completionCall.body.logprobs, 2);
  assert.equal(completionCall.body.top_logprobs, 2);
  assert.deepEqual(completionCall.body.stop, ['</s>', '\nUser:']);
  assert.deepEqual(completionCall.body.stream_options, { include_usage: true });
  assert.equal(completionCall.body.messages, undefined);
  assert.equal(completionCall.body.chat_template_kwargs, undefined);
  assert.ok(events.some(event => event.type === 'delta' && event.text === 'Hi'));
  assert.ok(events.some(event => event.type === 'logprobs'));

  const prompt = await backend.applyChatTemplate({
    config: {
      baseUrl: 'http://tabby.test:8080/v1',
      defaultParams: { chat_template_kwargs: { enable_thinking: false } }
    },
    messages: [{ role: 'user', content: 'Hi' }],
    addGenerationPrompt: true,
    fetchImpl: fakeFetch
  });
  assert.equal(prompt, '<|im_start|>user\nHi<|im_end|>\n');
  assert.deepEqual(calls.find(call => call.url.endsWith('/v1/apply-template')).body, {
    messages: [{ role: 'user', content: 'Hi' }],
    add_generation_prompt: true,
    template_vars: { enable_thinking: false }
  });

  const info = await backend.getChatTemplateInfo({
    config: { baseUrl: 'http://tabby.test:8080/v1' },
    fetchImpl: fakeFetch
  });
  assert.deepEqual(info, {
    source: '<|im_start|>',
    caps: { supports_system_role: true },
    model: '/models/loaded-model'
  });
});
