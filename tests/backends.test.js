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
  assert.deepEqual(ids, ['generic', 'llamacpp', 'vllm']);

  const generic = list.find(backend => backend.id === 'generic');
  assert.equal(generic.name, 'Generic');
  assert.equal(generic.builtin, true);
  assert.deepEqual(generic.requestParameters, []);

  const llamacpp = list.find(backend => backend.id === 'llamacpp');
  assert.equal(llamacpp.builtin, false);
  assert.equal(llamacpp.reasoningField, 'reasoning_content');
  assert.equal(llamacpp.supportsTokenCounting, true);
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

  const vllm = list.find(backend => backend.id === 'vllm');
  assert.equal(vllm.reasoningField, 'reasoning');
  assert.equal(vllm.supportsTokenCounting, false);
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
  assert.deepEqual(list.map(backend => backend.id).sort(), ['generic', 'llamacpp']);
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

test('rejects token counting for backends that do not support it', async () => {
  await providers.saveProvider(user, 'vllm', {
    type: 'vllm',
    baseUrl: 'http://vllm.test:8000/v1',
    defaultModel: 'm'
  });

  await assert.rejects(
    providers.countTokens(user, { provider: 'vllm', text: 'Hi' }),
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

test('lists llama.cpp models with server capabilities and tests the connection', async () => {
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://llama.test:8080/v1',
    defaultModel: 'actual-model',
    makeDefault: true
  });

  const fakeFetch = async (url, options) => {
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
