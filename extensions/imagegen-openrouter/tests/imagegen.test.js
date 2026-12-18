import { test } from 'node:test';
import assert from 'node:assert/strict';
import imagegen from '../imagegen.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function config(overrides = {}) {
  return {
    apiKey: 'or-key',
    baseUrl: 'https://openrouter.test/api/v1',
    timeoutSeconds: 10,
    ...overrides
  };
}

test('sends OpenRouter image parameters and returns base64 images', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return jsonResponse({ data: [{ b64_json: 'aGVsbG8=', media_type: 'image/png' }] });
  };

  const result = await imagegen.generate({
    prompt: 'a cat',
    config: config(),
    params: {
      model: 'test/model',
      width: 1344,
      height: 768,
      batchSize: 2,
      seed: 42,
      quality: 'high',
      outputFormat: 'webp',
      background: 'transparent'
    }
  }, { fetch: fetchImpl });

  assert.equal(calls[0].url, 'https://openrouter.test/api/v1/images');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer or-key');
  assert.equal(calls[0].options.headers['X-Title'], 'LittleTavern');
  assert.deepEqual(calls[0].body, {
    model: 'test/model',
    prompt: 'a cat',
    response_format: 'b64_json',
    aspect_ratio: '16:9',
    resolution: '2K',
    seed: 42,
    n: 2,
    quality: 'high',
    output_format: 'webp',
    background: 'transparent'
  });
  assert.deepEqual(result.images, [{ base64: 'aGVsbG8=', mime: 'image/png', seed: 42 }]);
});

test('omits unset optional image parameters', async () => {
  let body;
  const fetchImpl = async (url, options) => {
    body = JSON.parse(options.body);
    return jsonResponse({ data: [{ b64_json: 'aGVsbG8=' }] });
  };

  const result = await imagegen.generate({
    prompt: 'a cat',
    config: config(),
    params: {
      model: 'test/model',
      width: 1024,
      height: 1024,
      batchSize: 1,
      seed: null,
      quality: 'auto',
      outputFormat: 'auto',
      background: 'auto'
    }
  }, { fetch: fetchImpl });

  assert.deepEqual(body, {
    model: 'test/model',
    prompt: 'a cat',
    response_format: 'b64_json',
    aspect_ratio: '1:1',
    resolution: '1K'
  });
  assert.deepEqual(result.images, [{ base64: 'aGVsbG8=', mime: '', seed: null }]);
});

test('downloads signed image URLs', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === 'https://openrouter.test/api/v1/images') {
      return jsonResponse({ data: [{ url: 'https://cdn.test/image.png', media_type: 'image/png' }] });
    }
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
  };

  const result = await imagegen.generate({
    prompt: 'a cat',
    config: config(),
    params: { model: 'test/model', width: 1024, height: 1024 }
  }, { fetch: fetchImpl });

  assert.deepEqual(calls, ['https://openrouter.test/api/v1/images', 'https://cdn.test/image.png']);
  assert.equal(result.images[0].mime, 'image/png');
  assert.deepEqual(result.images[0].data, PNG);
});

test('reports OpenRouter image errors', async () => {
  const fetchImpl = async () => jsonResponse({ error: { message: 'No provider supports this model' } }, 400);

  await assert.rejects(
    imagegen.generate({
      prompt: 'a cat',
      config: config(),
      params: { model: 'test/model', width: 1024, height: 1024 }
    }, { fetch: fetchImpl }),
    /No provider supports this model/
  );
});

test('requires an API key and a model', async () => {
  const fetchImpl = async () => jsonResponse({ data: [] });

  await assert.rejects(
    imagegen.generate({ prompt: 'a cat', config: config({ apiKey: '' }), params: { model: 'test/model' } }, { fetch: fetchImpl }),
    /API key is required/
  );
  await assert.rejects(
    imagegen.generate({ prompt: 'a cat', config: config(), params: { model: '' } }, { fetch: fetchImpl }),
    /image model is required/
  );
});

test('rejects unsupported image types', async () => {
  const fetchImpl = async () => jsonResponse({ data: [{ b64_json: 'aGVsbG8=', media_type: 'image/svg+xml' }] });

  await assert.rejects(
    imagegen.generate({
      prompt: 'a cat',
      config: config(),
      params: { model: 'test/model', width: 1024, height: 1024 }
    }, { fetch: fetchImpl }),
    /unsupported image type/
  );
});
