import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-backends-'));
process.env.TAVERN_STORAGE = root;
const settings = await import('../lib/settings.js');
const backends = await import('../lib/backends.js');
const providers = await import('../lib/providers.js');
const uiSettings = await import('../lib/ui-settings.js');

const user = { handle: 'backend-user' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

test('lists the built-in backend and extension backends', async () => {
  const list = await backends.listBackends(user);
  const ids = list.map(backend => backend.id).sort();
  for (const id of ['generic', 'llamacpp', 'llamacpp-text', 'openai-text', 'opencode-go', 'openrouter', 'tabbyapi', 'tabbyapi-text', 'vllm', 'vllm-text']) {
    assert.ok(ids.includes(id), `missing backend ${id}`);
  }

  const generic = list.find(backend => backend.id === 'generic');
  assert.equal(generic.name, 'Generic');
  assert.equal(generic.kind, 'chat');
  assert.equal(generic.builtin, true);
  assert.equal(generic.reasoningPlacement, 'none');
  assert.equal(generic.supportsTools, true);
  assert.equal(generic.toolsUnsupportedReason, '');
  assert.equal(generic.supportsReasoningPrefill, false);
  assert.equal(generic.supportsReasoningTextPrefill, false);

  const llamacppText = list.find(backend => backend.id === 'llamacpp-text');
  assert.equal(llamacppText.kind, 'text');
  assert.equal(llamacppText.supportsTemplateProbe, true);
  assert.equal(llamacppText.supportsTokenCounting, true);
  assert.equal(llamacppText.supportsTools, false);
  assert.equal(llamacppText.supportsReasoningPrefill, true);
  assert.equal(llamacppText.supportsReasoningTextPrefill, true);
  assert.match(llamacppText.toolsUnsupportedReason, /not implemented for text completion/);

  const openaiText = list.find(backend => backend.id === 'openai-text');
  assert.equal(openaiText.kind, 'text');
  assert.equal(openaiText.supportsTemplateProbe, false);
  assert.equal(openaiText.supportsTools, false);
  assert.equal(openaiText.supportsReasoningPrefill, true);
  assert.equal(openaiText.supportsReasoningTextPrefill, true);
  assert.match(openaiText.toolsUnsupportedReason, /not implemented for text completion/);

  const vllmText = list.find(backend => backend.id === 'vllm-text');
  assert.equal(vllmText.kind, 'text');
  assert.equal(vllmText.supportsTemplateProbe, true);
  assert.equal(vllmText.supportsTokenCounting, true);
  assert.equal(vllmText.supportsModelListing, true);
  assert.equal(vllmText.supportsLogprobs, true);
  assert.equal(vllmText.supportsTools, false);
  assert.equal(vllmText.supportsReasoningPrefill, true);
  assert.equal(vllmText.supportsReasoningTextPrefill, true);
  assert.ok(vllmText.requestParameters.some(parameter => parameter.name === 'max_tokens'));
  assert.ok(vllmText.requestParameters.some(parameter => parameter.name === 'add_special_tokens'));
  assert.ok(vllmText.requestParameters.some(parameter => parameter.name === 'chat_template_kwargs'));
  const genericReasoning = generic.connectionOptions.find(option => option.name === 'reasoningField');
  assert.equal(genericReasoning.type, 'enum');
  assert.equal(genericReasoning.label, 'Send reasoning in field');
  assert.equal(genericReasoning.default, 'none');
  assert.deepEqual(genericReasoning.options.map(option => option.value), ['none', 'reasoning_content', 'reasoning']);
  assert.deepEqual(genericReasoning.options.map(option => option.label), ["Don't send", 'reasoning_content', 'reasoning']);
  const genericTemperature = generic.requestParameters.find(parameter => parameter.name === 'temperature');
  assert.equal(genericTemperature.type, 'number');
  assert.equal(genericTemperature.min, 0);
  assert.equal(genericTemperature.max, 2);
  assert.equal(genericTemperature.group, 'Sampling');
  assert.ok(generic.requestParameters.some(parameter => parameter.name === 'top_p'));
  assert.ok(generic.requestParameters.some(parameter => parameter.name === 'max_tokens'));

  const llamacpp = list.find(backend => backend.id === 'llamacpp');
  assert.equal(llamacpp.builtin, false);
  assert.equal(llamacpp.reasoningField, 'reasoning_content');
  assert.equal(llamacpp.reasoningPlacement, 'unknown');
  assert.equal(llamacpp.supportsTokenCounting, true);
  assert.equal(llamacpp.supportsReasoningPrefill, true);
  assert.equal(llamacpp.supportsReasoningTextPrefill, true);
  assert.ok(llamacpp.requestParameters.length > 0);

  const temperature = llamacpp.requestParameters.find(parameter => parameter.name === 'temperature');
  assert.equal(temperature.type, 'number');
  assert.equal(temperature.label, 'Temperature');
  assert.equal(temperature.min, 0);
  assert.equal(temperature.max, 2);
  assert.equal(temperature.group, 'Sampling');

  const mirostat = llamacpp.requestParameters.find(parameter => parameter.name === 'mirostat');
  assert.equal(mirostat.type, 'enum');
  assert.deepEqual(mirostat.options.map(option => option.value), [0, 1, 2]);

  const allowToolsLogprobs = llamacpp.connectionOptions.find(option => option.name === 'allowToolsLogprobs');
  assert.equal(allowToolsLogprobs.type, 'boolean');
  assert.equal(allowToolsLogprobs.label, 'Allow tools and logprobs together');
  assert.equal(allowToolsLogprobs.default, false);

  const vllm = list.find(backend => backend.id === 'vllm');
  assert.equal(vllm.reasoningField, 'reasoning');
  assert.equal(vllm.supportsTokenCounting, true);
  assert.equal(vllm.supportsModelListing, true);
  assert.equal(vllm.supportsTools, true);
  assert.equal(vllm.toolsUnsupportedReason, '');
  assert.equal(vllm.supportsReasoningPrefill, false);
  assert.equal(vllm.supportsReasoningTextPrefill, true);
  assert.ok(vllm.requestParameters.some(parameter => parameter.name === 'temperature'));
  assert.ok(vllm.requestParameters.some(parameter => parameter.name === 'top_k'));
  assert.ok(vllm.requestParameters.some(parameter => parameter.name === 'min_p'));
  const vllmEffort = vllm.requestParameters.find(parameter => parameter.name === 'reasoning_effort');
  assert.deepEqual(vllmEffort.options.map(option => option.value), ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

  const opencodeGo = list.find(backend => backend.id === 'opencode-go');
  assert.equal(opencodeGo.reasoningField, 'reasoning_content');
  assert.equal(opencodeGo.reasoningPlacement, 'trailing');
  assert.equal(opencodeGo.defaultBaseUrl, 'https://opencode.ai/inference/go/openai/v1');
  assert.equal(opencodeGo.supportsModelListing, true);
  assert.equal(opencodeGo.supportsTokenCounting, true);
  assert.equal(opencodeGo.supportsLogprobs, false);
  assert.equal(opencodeGo.requiresApiKey, true);
  assert.ok(opencodeGo.requestParameters.some(parameter => parameter.name === 'reasoning_effort'));

  const openrouter = list.find(backend => backend.id === 'openrouter');
  assert.equal(openrouter.defaultBaseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(openrouter.requiresApiKey, true);
  assert.equal(openrouter.supportsTokenCounting, false);
  assert.equal(openrouter.reasoningField, 'reasoning');
  assert.equal(openrouter.reasoningPlacement, 'all');
  const rawOpenRouter = await backends.getBackend(user, 'openrouter');
  assert.equal(rawOpenRouter.reasoningSignatures, true);
  assert.ok(openrouter.requestParameters.some(parameter => parameter.name === 'providerSort'));
  assert.ok(openrouter.requestParameters.some(parameter => parameter.name === 'disableFallbacks' && parameter.type === 'boolean'));
  assert.ok(openrouter.requestParameters.some(parameter => parameter.name === 'requireParameters' && parameter.type === 'boolean'));
  assert.ok(openrouter.requestParameters.some(parameter => parameter.name === 'blockDataCollection' && parameter.group === 'Privacy'));
  assert.ok(openrouter.requestParameters.some(parameter => parameter.name === 'zeroDataRetention' && parameter.group === 'Privacy'));
  assert.equal(openrouter.connectionOptions.length, 0);
  assert.equal(openrouter.requestParameters.some(parameter => parameter.name === 'webSearch'), false);
});

test('maps legacy openai provider types to the generic backend', async () => {
  assert.equal(backends.normalizeBackendId('openai'), 'generic');
  assert.equal(backends.normalizeBackendId(undefined), 'generic');
  const backend = await backends.getBackend(user, 'openai');
  assert.equal(backend.id, 'generic');
});

test('hides backends from disabled extensions', async () => {
  await settings.saveSettings(user, { extensions: { 'backend-vllm': false } });
  const list = await backends.listBackends(user);
  assert.equal(list.some(backend => backend.id === 'vllm'), false);
  assert.equal(await backends.getBackend(user, 'vllm'), null);
  await settings.saveSettings(user, {});
});

test('counts text tokens with the llama.cpp tokenize endpoint', async () => {
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://llama.test:8080/v1',
    defaultModel: 'm',
    makeDefault: true
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return jsonResponse({ tokens: [1, 2, 3, 4] });
  };

  const result = await providers.countTokens(user, {
    provider: 'llama',
    text: 'Hello, world!'
  }, { fetch: fakeFetch });

  assert.deepEqual(result, {
    provider: 'llama',
    backend: 'llamacpp',
    model: 'm',
    count: 4
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://llama.test:8080/tokenize');
  assert.deepEqual(calls[0].body, { content: 'Hello, world!', add_special: false });
});

test('counts message tokens through the llama.cpp chat template', async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (url.endsWith('/apply-template')) {
      return jsonResponse({ prompt: '<|user|>Hi<|assistant|>' });
    }
    return jsonResponse({ tokens: [1, 2, 3, 4, 5] });
  };

  const result = await providers.countTokens(user, {
    provider: 'llama',
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch });

  assert.equal(result.count, 5);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://llama.test:8080/apply-template');
  assert.deepEqual(calls[0].body, { messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(calls[1].url, 'http://llama.test:8080/tokenize');
  assert.deepEqual(calls[1].body, { content: '<|user|>Hi<|assistant|>', add_special: true });
});

test('sends the llama.cpp api key to model, props, and token endpoints', async () => {
  const authUser = { handle: 'llama-auth-user' };
  await providers.saveProvider(authUser, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://llama.test:8080/v1',
    apiKey: 'llama-secret',
    defaultModel: 'm',
    makeDefault: true
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    if (url.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'm' }] });
    if (url.endsWith('/props')) return jsonResponse({});
    if (url.endsWith('/apply-template')) return jsonResponse({ prompt: 'prompt' });
    return jsonResponse({ tokens: [1, 2] });
  };

  await providers.listProviderModels(authUser, 'llama', {}, { fetch: fakeFetch });
  await providers.countTokens(authUser, {
    provider: 'llama',
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch });

  assert.deepEqual(calls.map(call => call.url), [
    'http://llama.test:8080/v1/models',
    'http://llama.test:8080/props',
    'http://llama.test:8080/apply-template',
    'http://llama.test:8080/tokenize'
  ]);
  assert.ok(calls.every(call => call.headers.Authorization === 'Bearer llama-secret'));
});

test('rejects token counting for backends that do not support it', async () => {
  await providers.saveProvider(user, 'plain', {
    type: 'generic',
    baseUrl: 'http://generic.test/v1',
    defaultModel: 'm'
  });

  await assert.rejects(
    providers.countTokens(user, { provider: 'plain', text: 'Hi' }),
    providers.ProviderConfigError
  );
  await assert.rejects(
    providers.countTokens(user, { provider: 'llama' }),
    providers.ProviderInputError
  );
  await assert.rejects(
    providers.countTokens(user, { provider: 'llama', text: 5 }),
    providers.ProviderInputError
  );
});

test('lists models for the generic backend', async () => {
  await providers.saveProvider(user, 'generic', {
    type: 'generic',
    baseUrl: 'http://generic.test/v1',
    apiKey: 'secret'
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return jsonResponse({
      data: [
        {
          id: 'text-model',
          owned_by: 'test',
          architecture: { input_modalities: ['text'], output_modalities: ['text'] }
        },
        {
          id: 'vision-model',
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }
        }
      ]
    });
  };

  const result = await providers.listProviderModels(user, 'generic', {}, { fetch: fakeFetch });
  assert.equal(calls[0].url, 'http://generic.test/v1/models');
  assert.equal(calls[0].headers.Authorization, 'Bearer secret');
  assert.deepEqual(result.models.map(model => model.id), ['text-model', 'vision-model']);
  assert.deepEqual(result.models[1].capabilities, ['vision', 'completion']);
  assert.equal(result.models[0].parameters.ownedBy, 'test');
});

test('reports vision support for the default provider model', async () => {
  const visionUser = { handle: 'vision-user' };
  await providers.saveProvider(visionUser, 'generic', {
    type: 'generic',
    baseUrl: 'http://vision.test/v1',
    defaultModel: 'vision-model',
    makeDefault: true
  });

  const fakeFetch = async () => jsonResponse({
    data: [
      { id: 'text-model', architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
      { id: 'vision-model', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }
    ]
  });

  const support = await providers.getProviderVisionSupport(visionUser, { fetch: fakeFetch });
  assert.deepEqual(support, { provider: 'generic', model: 'vision-model', vision: true });

  await providers.saveProvider(visionUser, 'generic', { defaultModel: 'text-model' });
  const noSupport = await providers.getProviderVisionSupport(visionUser, { fetch: fakeFetch });
  assert.deepEqual(noSupport, { provider: 'generic', model: 'text-model', vision: false });
});

test('lists llama.cpp models with server capabilities and tests the connection', async () => {
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://llama.test:8080/v1',
    defaultModel: 'actual-model',
    makeDefault: true
  });

  const fakeFetch = async url => {
    if (url.endsWith('/v1/models')) {
      return jsonResponse({
        data: [
          {
            id: 'actual-model',
            capabilities: ['completion'],
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
            meta: { n_ctx: 32000, n_params: 7000000000 }
          }
        ]
      });
    }
    if (url.endsWith('/props')) {
      return jsonResponse({
        model_alias: 'actual-model',
        model_ftype: 'Q8_0',
        modalities: { vision: true, video: false, audio: false },
        default_generation_settings: { n_ctx: 64000 }
      });
    }
    if (url.endsWith('/tokenize')) {
      return jsonResponse({ tokens: [1, 2, 3, 4, 5, 6] });
    }
    if (url.endsWith('/apply-template')) {
      return jsonResponse({ prompt: 'prompt' });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const listed = await providers.listProviderModels(user, 'llama', {}, { fetch: fakeFetch });
  assert.equal(listed.models.length, 1);
  assert.deepEqual(listed.models[0].capabilities, ['completion', 'vision']);
  assert.equal(listed.models[0].parameters.contextLength, 64000);
  assert.equal(listed.models[0].parameters.quantization, 'Q8_0');

  const tested = await providers.testProviderConnection(user, 'llama', {}, { fetch: fakeFetch });
  assert.equal(tested.model.name, 'actual-model');
  assert.equal(tested.tokenCounting.supported, true);
  assert.equal(tested.tokenCounting.ok, true);
  assert.equal(tested.tokenCounting.count, 6);
});

test('lists vLLM models with context length and counts tokens through tokenize', async () => {
  const vllmUser = { handle: 'vllm-user' };
  await providers.saveProvider(vllmUser, 'vllm', {
    type: 'vllm',
    baseUrl: 'http://vllm.test:8080/v1',
    defaultModel: 'served-model',
    makeDefault: true
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body, headers: options.headers });
    if (url.endsWith('/v1/models')) {
      return jsonResponse({ data: [{ id: 'served-model', owned_by: 'vllm', max_model_len: 40960 }] });
    }
    if (url.endsWith('/tokenize')) {
      return jsonResponse({ count: body.messages ? 9 : 2, max_model_len: 40960 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const listed = await providers.listProviderModels(vllmUser, 'vllm', {}, { fetch: fakeFetch });
  assert.equal(listed.models[0].parameters.contextLength, 40960);
  assert.equal(listed.models[0].parameters.ownedBy, 'vllm');

  const textResult = await providers.countTokens(vllmUser, {
    provider: 'vllm',
    text: 'Hello world'
  }, { fetch: fakeFetch });
  assert.equal(textResult.count, 2);

  const messageResult = await providers.countTokens(vllmUser, {
    provider: 'vllm',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Hello' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }
        ]
      }
    ]
  }, { fetch: fakeFetch });
  assert.equal(messageResult.count, 9);

  const tokenCalls = calls.filter(call => call.url.endsWith('/tokenize'));
  assert.equal(tokenCalls[0].url, 'http://vllm.test:8080/tokenize');
  assert.deepEqual(tokenCalls[0].body, {
    model: 'served-model',
    prompt: 'Hello world',
    add_special_tokens: false
  });
  assert.deepEqual(tokenCalls[1].body, {
    model: 'served-model',
    messages: [{ role: 'user', content: 'Hello' }]
  });

  const tested = await providers.testProviderConnection(vllmUser, 'vllm', {}, { fetch: fakeFetch });
  assert.equal(tested.model.parameters.contextLength, 40960);
  assert.equal(tested.tokenCounting.supported, true);
  assert.equal(tested.tokenCounting.ok, true);
  assert.equal(tested.tokenCounting.count, 2);
});

test('tests connections with an empty model', async () => {
  await providers.saveProvider(user, 'empty', {
    type: 'generic',
    baseUrl: 'http://empty.test/v1',
    defaultModel: ''
  });

  const fakeFetch = async url => {
    if (url.endsWith('/models')) {
      return jsonResponse({ data: [{ id: 'server-model' }] });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const tested = await providers.testProviderConnection(user, 'empty', {}, { fetch: fakeFetch });
  assert.equal(tested.requestedModel, '');
  assert.equal(tested.model.id, 'server-model');
  assert.equal(tested.tokenCounting.supported, false);
});

test('lists OpenCode Go models with catalog metadata', async () => {
  const goUser = { handle: 'opencode-user' };
  await providers.saveProvider(goUser, 'go', {
    type: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKey: 'go-secret',
    defaultModel: 'deepseek-v4.1-flash',
    makeDefault: true
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return jsonResponse({
      data: [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash 1017',
          modalities: { input: ['text', 'image/png'], output: ['text'] },
          capabilities: {
            reasoning: { supported: true, effort: ['low', 'high'] },
            tools: { supported: true },
            structured_output: true
          },
          limit: { context: 1000000, output: 384000 },
          family: 'deepseek-flash',
          knowledge: '2025-05',
          release_date: '2026-10-17'
        }
      ]
    });
  };

  const result = await providers.listProviderModels(goUser, 'go', {}, { fetch: fakeFetch });
  assert.equal(calls[0].url, 'https://opencode.ai/inference/go/openai/v1/models');
  assert.equal(calls[0].headers.Authorization, 'Bearer go-secret');
  assert.deepEqual(result.models.map(model => model.id), ['deepseek-v4.1-flash']);
  assert.deepEqual(result.models[0].capabilities, ['completion', 'vision', 'reasoning', 'tools', 'structured output']);
  assert.equal(result.models[0].parameters.contextLength, 1000000);
  assert.equal(result.models[0].parameters.maxOutputTokens, 384000);
  assert.equal(result.models[0].parameters.reasoningEffort, 'low, high');
});

test('sends OpenCode Go session headers with stable conversation ids', async () => {
  const goUser = { handle: 'opencode-session-user' };
  await providers.saveProvider(goUser, 'go', {
    type: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKey: 'go-secret',
    defaultModel: 'deepseek-v4.1-flash',
    makeDefault: true
  });

  const messages = [
    { role: 'system', content: 'You are a helpful character.' },
    { role: 'user', content: 'Hello there.' }
  ];

  async function capture(messagesToSend) {
    let captured;
    const fakeFetch = async (url, options) => {
      captured = { url, options };
      return jsonResponse({
        choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }]
      });
    };
    for await (const event of providers.streamGenerate(goUser, { provider: 'go', messages: messagesToSend }, { fetch: fakeFetch })) {
      assert.ok(event.type);
    }
    return captured.options.headers;
  }

  const first = await capture(messages);
  const second = await capture([...messages, { role: 'assistant', content: 'Hi' }]);
  const other = await capture([
    { role: 'system', content: 'You are a helpful character.' },
    { role: 'user', content: 'A different conversation.' }
  ]);

  assert.equal(first.Authorization, 'Bearer go-secret');
  assert.equal(first['User-Agent'], 'LittleTavern/0.1.0');
  assert.match(first['x-opencode-session'], /^tavern-[0-9a-f]{32}$/);
  assert.equal(second['x-opencode-session'], first['x-opencode-session']);
  assert.notEqual(other['x-opencode-session'], first['x-opencode-session']);
});

test('routes OpenCode Go messages models through the Anthropic endpoint', async () => {
  const goUser = { handle: 'opencode-messages-user' };
  await providers.saveProvider(goUser, 'go-native', {
    type: 'opencode-go',
    baseUrl: 'https://opencode.test/inference/go/openai/v1',
    apiKey: 'go-secret',
    defaultModel: 'claude-haiku-5-5',
    makeDefault: true
  });
  await uiSettings.saveUiSettings(goUser, { sendReasoningBack: true });

  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, headers: options.headers, body });
    if (url.endsWith('/models')) {
      return jsonResponse({
        data: [
          {
            id: 'claude-haiku-5-5',
            name: 'Claude Haiku 5.5',
            recommended_api: 'messages',
            limit: { context: 1000000, output: 128000 },
            api: {
              messages: { base_url: 'https://opencode.test/inference/go/anthropic/v1' }
            }
          },
          {
            id: 'deepseek-v4.1-flash',
            name: 'DeepSeek V4.1 Flash',
            recommended_api: 'chat-completions',
            api: {
              'chat-completions': { base_url: 'https://opencode.test/inference/go/openai/v1' }
            }
          }
        ]
      });
    }
    if (url.endsWith('/anthropic/v1/messages')) {
      const events = [
        {
          type: 'message_start',
          message: {
            id: 'msg_go_native',
            type: 'message',
            role: 'assistant',
            model: 'claude-haiku-5-5',
            content: [],
            usage: { input_tokens: 10, output_tokens: 0 }
          }
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-go' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi there' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
        { type: 'message_stop' }
      ];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      });
    }
    if (url.endsWith('/chat/completions')) {
      return jsonResponse({
        choices: [{ message: { role: 'assistant', content: 'Deep reply' }, finish_reason: 'stop' }]
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const listed = await providers.listProviderModels(goUser, 'go-native', {}, { fetch: fakeFetch });
  assert.deepEqual(listed.models.map(model => model.id), ['claude-haiku-5-5', 'deepseek-v4.1-flash']);

  const claudeMessages = [
    { role: 'user', content: 'Earlier question.' },
    {
      role: 'assistant',
      content: 'Earlier answer.',
      reasoning_content: 'Earlier thought.',
      reasoning_blocks: [{ text: '', signature: 'sig-history' }]
    },
    { role: 'user', content: 'Hi.' }
  ];
  const claudeEvents = [];
  for await (const event of providers.streamGenerate(goUser, {
    provider: 'go-native',
    model: 'claude-haiku-5-5',
    params: { reasoning_effort: 'high' },
    messages: claudeMessages
  }, { fetch: fakeFetch })) {
    claudeEvents.push(event);
  }

  const anthropicCall = calls.find(call => call.url.endsWith('/anthropic/v1/messages'));
  assert.ok(anthropicCall);
  assert.equal(anthropicCall.url, 'https://opencode.test/inference/go/anthropic/v1/messages');
  assert.equal(anthropicCall.headers['x-api-key'], 'go-secret');
  assert.equal(anthropicCall.headers['anthropic-version'], '2023-06-01');
  assert.equal(anthropicCall.headers.Authorization, undefined);
  assert.match(anthropicCall.headers['x-opencode-session'], /^tavern-[0-9a-f]{32}$/);
  assert.equal(anthropicCall.body.model, 'claude-haiku-5-5');
  assert.equal(anthropicCall.body.max_tokens, 128000);
  assert.deepEqual(anthropicCall.body.output_config, { effort: 'high' });
  assert.deepEqual(anthropicCall.body.messages[1], {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig-history' },
      { type: 'text', text: 'Earlier answer.' }
    ]
  });
  assert.deepEqual(anthropicCall.body.messages[2], {
    role: 'user',
    content: [{ type: 'text', text: 'Hi.' }]
  });
  assert.deepEqual(
    claudeEvents.filter(event => event.type === 'reasoning_signature'),
    [{ type: 'reasoning_signature', signature: 'sig-go', block: 0 }]
  );
  assert.equal(claudeEvents.filter(event => event.type === 'delta').map(event => event.text).join(''), 'Hi there');

  const deepEvents = [];
  for await (const event of providers.streamGenerate(goUser, {
    provider: 'go-native',
    model: 'deepseek-v4.1-flash',
    messages: claudeMessages
  }, { fetch: fakeFetch })) {
    deepEvents.push(event);
  }

  const openAiCall = calls.find(call => call.url.endsWith('/chat/completions'));
  assert.ok(openAiCall);
  assert.equal(openAiCall.url, 'https://opencode.test/inference/go/openai/v1/chat/completions');
  assert.equal(openAiCall.headers.Authorization, 'Bearer go-secret');
  assert.equal(openAiCall.headers['x-api-key'], undefined);
  assert.equal(openAiCall.body.model, 'deepseek-v4.1-flash');
  assert.equal(openAiCall.body.messages[1].reasoning_content, 'Earlier thought.');
  assert.equal(openAiCall.body.messages[1].reasoning_blocks, undefined);
  assert.equal(deepEvents.filter(event => event.type === 'delta').map(event => event.text).join(''), 'Deep reply');
  assert.equal(calls.filter(call => call.url.endsWith('/models')).length, 1);
});

test('makes the OpenCode Go connection test request without a saved API key', async () => {
  const keylessUser = { handle: 'opencode-keyless-user' };
  await providers.saveProvider(keylessUser, 'go', {
    type: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    defaultModel: 'deepseek-v4.1-flash',
    makeDefault: true
  });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, headers: options.headers };
    return new Response(JSON.stringify({
      error: { type: 'authentication_error', message: 'Invalid credential' }
    }), {
      status: 401,
      headers: { 'content-type': 'application/json' }
    });
  };

  await assert.rejects(
    providers.testProviderConnection(keylessUser, 'go', {}, { fetch: fakeFetch }),
    { name: 'ProviderResponseError', message: 'Invalid credential' }
  );
  assert.equal(captured.url, 'https://opencode.ai/inference/go/openai/v1/models');
  assert.match(captured.headers.Authorization, /^Bearer\s*$/);
});

test('streams OpenRouter requests with routing, reasoning, and session fields', async () => {
  const openrouterUser = { handle: 'openrouter-user' };
  await providers.saveProvider(openrouterUser, 'openrouter', {
    type: 'openrouter',
    baseUrl: 'https://openrouter.test/api/v1',
    apiKey: 'or-secret',
    defaultModel: 'test/model',
    defaultParams: {
      providerSort: 'price',
      maxPricePrompt: 3,
      reasoning_effort: 'high',
      disableFallbacks: true
    },
    makeDefault: true
  });
  await uiSettings.saveUiSettings(openrouterUser, { sendReasoningBack: true });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options, body: JSON.parse(options.body) };
    return jsonResponse({
      choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }]
    });
  };

  const events = [];
  for await (const event of providers.streamGenerate(openrouterUser, {
    provider: 'openrouter',
    messages: [
      { role: 'system', content: 'You are a character.' },
      {
        role: 'assistant',
        content: 'Hello.',
        reasoning_content: 'A private thought.',
        reasoning_blocks: [{ text: 'A private thought.', signature: 'or-sig' }]
      },
      { role: 'user', content: 'Hi.' }
    ]
  }, { fetch: fakeFetch })) {
    events.push(event);
  }

  assert.equal(captured.url, 'https://openrouter.test/api/v1/chat/completions');
  assert.equal(captured.options.headers.Authorization, 'Bearer or-secret');
  assert.equal(captured.options.headers['X-Title'], 'LittleTavern');
  assert.equal(captured.body.provider.sort, 'price');
  assert.equal(captured.body.provider.allow_fallbacks, false);
  assert.deepEqual(captured.body.provider.max_price, { prompt: 3 });
  assert.deepEqual(captured.body.reasoning, { effort: 'high' });
  assert.equal(captured.body.messages[1].reasoning, 'A private thought.');
  assert.equal(captured.body.messages[1].reasoning_blocks, undefined);
  assert.deepEqual(captured.body.messages[1].reasoning_details, [{
    type: 'reasoning.text',
    text: 'A private thought.',
    signature: 'or-sig'
  }]);
  assert.match(captured.body.session_id, /^tavern-[0-9a-f]{32}$/);
  assert.equal(captured.body.providerSort, undefined);
  assert.equal(captured.body.maxPricePrompt, undefined);
  assert.equal(captured.body.reasoning_effort, undefined);
  assert.ok(events.some(event => event.type === 'delta' && event.text === 'Hi'));
});

test('shows remote model listing errors verbatim', async () => {
  const user = { handle: 'opencode-listing-error-user' };
  await providers.saveProvider(user, 'go', {
    type: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKey: 'bad-key',
    defaultModel: 'deepseek-v4.1-flash',
    makeDefault: true
  });

  const remote = 'Invalid credential';
  const fakeFetch = async () => new Response(JSON.stringify({
    error: { type: 'authentication_error', message: remote }
  }), {
    status: 401,
    headers: { 'content-type': 'application/json' }
  });

  await assert.rejects(
    providers.listProviderModels(user, 'go', {}, { fetch: fakeFetch }),
    { name: 'ProviderResponseError', message: remote }
  );
});

test('counts OpenCode Go tokens through the Anthropic endpoint', async () => {
  const user = { handle: 'opencode-token-user' };
  await providers.saveProvider(user, 'go', {
    type: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKey: 'go-secret',
    defaultModel: 'deepseek-v4.1-flash',
    makeDefault: true
  });

  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    const empty = body.messages?.length === 1 && body.messages[0].content === '';
    return jsonResponse({ input_tokens: empty ? 10 : 42 });
  };

  const textResult = await providers.countTokens(user, {
    provider: 'go',
    text: 'Hello, world!'
  }, { fetch: fakeFetch });

  assert.deepEqual(textResult, {
    provider: 'go',
    backend: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    count: 32
  });

  const textCall = calls.find(call => call.body.messages?.[0]?.content === 'Hello, world!');
  const probeCall = calls.find(call => call.body.messages?.[0]?.content === '');
  assert.equal(textCall.url, 'https://opencode.ai/inference/go/anthropic/v1/messages/count_tokens');
  assert.equal(textCall.options.headers.Authorization, 'Bearer go-secret');
  assert.deepEqual(textCall.body, {
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'Hello, world!' }]
  });
  assert.equal(probeCall.url, textCall.url);
  assert.deepEqual(probeCall.body, {
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: '' }]
  });

  const beforeCached = calls.length;
  const cachedResult = await providers.countTokens(user, {
    provider: 'go',
    text: 'Hi'
  }, { fetch: fakeFetch });
  assert.equal(cachedResult.count, 32);
  assert.equal(calls.length, beforeCached + 1);

  await providers.countTokens(user, {
    provider: 'go',
    messages: [
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'Hi' }
    ]
  }, { fetch: fakeFetch });

  assert.deepEqual(calls.at(-1).body, {
    model: 'deepseek-v4.1-flash',
    system: 'Be terse.',
    messages: [{ role: 'user', content: 'Hi' }]
  });
});

test('shares one OpenCode Go envelope probe across concurrent counts', async () => {
  const user = { handle: 'opencode-envelope-user' };
  await providers.saveProvider(user, 'go', {
    type: 'opencode-go',
    baseUrl: 'https://probe.test/inference/go/openai/v1',
    apiKey: 'go-secret',
    defaultModel: 'probe-model',
    makeDefault: true
  });

  let releaseProbe;
  let probeCalls = 0;
  let actualCalls = 0;
  let onActual;
  const bothActual = new Promise(resolve => { onActual = resolve; });

  const fakeFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    const empty = body.messages?.length === 1 && body.messages[0].content === '';
    if (empty) {
      probeCalls += 1;
      await new Promise(resolve => { releaseProbe = resolve; });
      return jsonResponse({ input_tokens: 10 });
    }
    actualCalls += 1;
    if (actualCalls === 2) onActual();
    return jsonResponse({ input_tokens: 30 });
  };

  const first = providers.countTokens(user, { provider: 'go', text: 'Hi' }, { fetch: fakeFetch });
  const second = providers.countTokens(user, { provider: 'go', text: 'Hello' }, { fetch: fakeFetch });
  await bothActual;
  assert.equal(probeCalls, 1);
  releaseProbe();

  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map(result => result.count), [20, 20]);
  assert.equal(probeCalls, 1);
});

test('vLLM text backend builds completions requests and counts tokens', async () => {
  const backend = await backends.getBackend(user, 'vllm-text');
  assert.ok(backend);

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith('/completions')) {
      return new Response('data: {"choices":[{"text":"Hi","finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      });
    }
    if (url.endsWith('/tokenize')) {
      return jsonResponse({ count: 7, tokens: [1, 2, 3] });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const events = [];
  for await (const event of backend.streamText({
    config: { baseUrl: 'http://vllm.test:8000/v1', defaultModel: 'served-model' },
    request: {
      model: 'served-model',
      prompt: 'Hello',
      stop: ['\nUser:'],
      logprobs: 3,
      params: {
        temperature: 0.7,
        stop: ['</s>'],
        messages: [{ role: 'user', content: 'ignored' }],
        tool_choice: 'auto',
        chat_template_kwargs: { enable_thinking: false }
      }
    },
    headers: { 'Content-Type': 'application/json' },
    signal: undefined,
    fetchImpl: fakeFetch
  })) {
    events.push(event);
  }

  assert.equal(calls[0].url, 'http://vllm.test:8000/v1/completions');
  assert.equal(calls[0].body.model, 'served-model');
  assert.equal(calls[0].body.prompt, 'Hello');
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls[0].body.temperature, 0.7);
  assert.equal(calls[0].body.max_tokens, 1024);
  assert.deepEqual(calls[0].body.stop, ['</s>', '\nUser:']);
  assert.equal(calls[0].body.logprobs, 3);
  assert.deepEqual(calls[0].body.stream_options, { include_usage: true });
  assert.equal(calls[0].body.messages, undefined);
  assert.equal(calls[0].body.tool_choice, undefined);
  assert.equal(calls[0].body.max_completion_tokens, undefined);
  assert.equal(calls[0].body.chat_template_kwargs, undefined);
  assert.ok(events.some(event => event.type === 'delta' && event.text === 'Hi'));
  assert.ok(events.some(event => event.type === 'done' && event.finishReason === 'stop'));

  const count = await backend.countTokens({
    config: { baseUrl: 'http://vllm.test:8000/v1', defaultModel: 'served-model' },
    model: 'served-model',
    text: 'Count me',
    addSpecial: false,
    fetchImpl: fakeFetch,
    signal: undefined
  });
  assert.equal(count, 7);
  const tokenizeCall = calls.find(call => call.url.endsWith('/tokenize'));
  assert.equal(tokenizeCall.url, 'http://vllm.test:8000/tokenize');
  assert.deepEqual(tokenizeCall.body, {
    model: 'served-model',
    prompt: 'Count me',
    add_special_tokens: false
  });
});

test('vLLM text backend probes chat template with round-trip verification', async () => {
  const backend = await backends.getBackend(user, 'vllm-text');
  assert.ok(backend);

  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    if (url.endsWith('/tokenize')) {
      if (Array.isArray(body.messages)) return jsonResponse({ count: 2, tokens: [10, 11] });
      return jsonResponse({ count: 2, tokens: [10, 11] });
    }
    if (url.endsWith('/detokenize')) {
      return jsonResponse({ prompt: '<|user|>Hi<|assistant|>' });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const prompt = await backend.applyChatTemplate({
    config: {
      baseUrl: 'http://vllm.test:8000/v1',
      defaultModel: 'served-model',
      defaultParams: { chat_template_kwargs: { enable_thinking: false } }
    },
    messages: [{ role: 'user', content: 'Hi' }],
    addGenerationPrompt: true,
    fetchImpl: fakeFetch,
    signal: undefined
  });

  assert.equal(prompt, '<|user|>Hi<|assistant|>');
  assert.deepEqual(calls[0].body, {
    messages: [{ role: 'user', content: 'Hi' }],
    add_generation_prompt: true,
    model: 'served-model',
    chat_template_kwargs: { enable_thinking: false }
  });
  assert.deepEqual(calls[1].body, { tokens: [10, 11], model: 'served-model' });
  assert.deepEqual(calls[2].body, {
    model: 'served-model',
    prompt: '<|user|>Hi<|assistant|>',
    add_special_tokens: false
  });
});

test('vLLM text backend rejects templates that do not round-trip', async () => {
  const backend = await backends.getBackend(user, 'vllm-text');
  assert.ok(backend);

  const fakeFetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.endsWith('/tokenize')) {
      if (Array.isArray(body.messages)) return jsonResponse({ count: 2, tokens: [10, 11] });
      return jsonResponse({ count: 2, tokens: [10, 999] });
    }
    if (url.endsWith('/detokenize')) {
      return jsonResponse({ prompt: 'broken' });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  await assert.rejects(
    backend.applyChatTemplate({
      config: { baseUrl: 'http://vllm.test:8000/v1', defaultModel: 'served-model' },
      messages: [{ role: 'user', content: 'Hi' }],
      addGenerationPrompt: true,
      fetchImpl: fakeFetch,
      signal: undefined
    }),
    /could not be represented as plain text/
  );
});

test('vLLM text backend names the probe from the served model', async () => {
  const backend = await backends.getBackend(user, 'vllm-text');
  assert.ok(backend);

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    if (url.endsWith('/v1/models')) {
      return jsonResponse({ data: [{ id: 'served-model', owned_by: 'vllm', max_model_len: 40960 }] });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const info = await backend.getChatTemplateInfo({
    config: { baseUrl: 'http://vllm.test:8000/v1' },
    fetchImpl: fakeFetch
  });

  assert.deepEqual(info, { source: '', caps: {}, model: 'served-model' });
  assert.equal(calls[0].url, 'http://vllm.test:8000/v1/models');
});
