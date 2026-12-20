import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_BASE_URL_PRESETS, providerBaseUrlOptions } from '../public/provider-base-urls.js';

const backendIds = [
  'generic',
  'anthropic',
  'openrouter',
  'opencode-go',
  'opencode-zen',
  'llamacpp',
  'llamacpp-text',
  'tabbyapi',
  'tabbyapi-text',
  'vllm',
  'vllm-text',
  'openai-text'
];

test('provides base URL presets for every built-in backend type', () => {
  assert.deepEqual(Object.keys(PROVIDER_BASE_URL_PRESETS).sort(), [...backendIds].sort());
  for (const id of backendIds) {
    const options = providerBaseUrlOptions({ id });
    assert.ok(options.length > 0, `${id} should have at least one base URL preset`);
  }
});

test('base URL presets have unique non-empty labels, descriptions, and endpoint roots', () => {
  for (const [id, presets] of Object.entries(PROVIDER_BASE_URL_PRESETS)) {
    const values = new Set();
    for (const option of presets) {
      assert.ok(option.value.startsWith('http://') || option.value.startsWith('https://'), `${id}: ${option.value}`);
      assert.ok(!option.value.endsWith('/'), `${id}: ${option.value}`);
      assert.ok(!option.value.endsWith('/chat/completions'), `${id}: ${option.value}`);
      assert.ok(!option.value.endsWith('/completions'), `${id}: ${option.value}`);
      assert.ok(!option.value.endsWith('/messages'), `${id}: ${option.value}`);
      assert.ok(option.label.trim(), `${id}: missing label`);
      assert.ok(option.description.includes(option.value), `${id}: missing URL in description`);
      assert.ok(!values.has(option.value), `${id}: duplicate ${option.value}`);
      values.add(option.value);
      if (!option.value.includes('<')) assert.doesNotThrow(() => new URL(option.value), `${id}: ${option.value}`);
    }
  }
});

test('includes the expected compatibility and regional endpoints', () => {
  const generic = providerBaseUrlOptions({ id: 'generic' }).map(option => option.value);
  assert.ok(generic.includes('https://generativelanguage.googleapis.com/v1beta/openai'));
  assert.ok(generic.includes('https://api.cohere.ai/compatibility/v1'));
  assert.ok(generic.includes('https://<resource>.openai.azure.com/openai/v1'));
  assert.ok(generic.includes('https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1'));
  assert.ok(generic.includes('https://api.z.ai/api/coding/paas/v4'));
  assert.ok(generic.includes('https://api.minimaxi.com/v1'));
  assert.ok(generic.includes('http://localhost:11434/v1'));

  const anthropic = providerBaseUrlOptions({ id: 'anthropic' }).map(option => option.value);
  assert.ok(anthropic.includes('https://api.anthropic.com'));
  assert.ok(anthropic.includes('https://api.deepseek.com/anthropic'));
  assert.ok(anthropic.includes('https://api.z.ai/api/anthropic'));
  assert.ok(anthropic.includes('https://dashscope-intl.aliyuncs.com/apps/anthropic'));

  const text = providerBaseUrlOptions({ id: 'openai-text' }).map(option => option.value);
  assert.ok(text.includes('https://neuro.mancer.tech/oai/v1'));
  assert.ok(text.includes('https://dreamgen.com/api/openai/v1'));
  assert.ok(text.includes('https://api.totalgpt.ai/v1'));
  assert.ok(text.includes('http://localhost:5001/v1'));
});

test('falls back to a backend default when no preset list exists', () => {
  assert.deepEqual(providerBaseUrlOptions({
    id: 'future-backend',
    name: 'Future backend',
    defaultBaseUrl: 'http://future.test/v1'
  }), [{
    value: 'http://future.test/v1',
    label: 'Future backend',
    description: 'http://future.test/v1'
  }]);
  assert.deepEqual(providerBaseUrlOptions({ id: 'no-url' }), []);
  assert.deepEqual(providerBaseUrlOptions(null), []);
});
