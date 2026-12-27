import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-providers-'));
process.env.TAVERN_STORAGE = root;
const settings = await import('../lib/settings.js');
const providers = await import('../lib/providers.js');
const uiSettings = await import('../lib/ui-settings.js');

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function collect(iterator) {
  const events = [];
  for await (const event of iterator) events.push(event);
  return events;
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

test('saves providers with masked keys and preserves them on update', async () => {
  const user = { handle: 'provider-user' };
  await settings.saveSettings(user, { theme: 'dark' });

  const saved = await providers.saveProvider(user, 'local', {
    type: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1/',
    apiKey: 'secret-key',
    defaultModel: 'test-model',
    defaultParams: { temperature: 0.4 },
    makeDefault: true
  });

  assert.deepEqual(saved, {
    id: 'local',
    type: 'generic',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'test-model',
    defaultParams: { temperature: 0.4 },
    options: {},
    merge: { adjacent: 'merge', system: 'user' },
    template: '',
    timeoutMs: 30000,
    hasApiKey: true
  });
  assert.equal(saved.apiKey, undefined);
  assert.equal(saved.reasoningField, undefined);

  const listed = await providers.listProviders(user);
  assert.equal(listed.providers.length, 1);
  assert.equal(listed.providers[0].apiKey, undefined);
  assert.equal(listed.defaultProvider, 'local');

  const updated = await providers.saveProvider(user, 'local', { defaultModel: 'other-model' });
  assert.equal(updated.hasApiKey, true);
  assert.equal(updated.defaultModel, 'other-model');
  assert.equal(updated.baseUrl, 'http://127.0.0.1:8000/v1');

  const stored = await settings.loadSettings(user);
  assert.equal(stored.theme, 'dark');
  assert.equal(stored.providers.local.apiKey, 'secret-key');

  const cleared = await providers.saveProvider(user, 'local', { clearApiKey: true });
  assert.equal(cleared.hasApiKey, false);
});

test('stores merge settings per connection and normalizes invalid values', async () => {
  const user = { handle: 'merge-user' };
  const saved = await providers.saveProvider(user, 'local', {
    baseUrl: 'http://127.0.0.1:8000/v1',
    merge: { adjacent: 'keep', system: 'keep' }
  });
  assert.deepEqual(saved.merge, { adjacent: 'keep', system: 'keep' });

  const legacyTop = await providers.saveProvider(user, 'local', { merge: { adjacent: 'keep', system: 'top' } });
  assert.deepEqual(legacyTop.merge, { adjacent: 'keep', system: 'user' });

  const updated = await providers.saveProvider(user, 'local', { merge: { adjacent: 'merge', system: 'user' } });
  assert.deepEqual(updated.merge, { adjacent: 'merge', system: 'user' });

  const normalized = await providers.saveProvider(user, 'local', { merge: { adjacent: 'nope', system: 'nope' } });
  assert.deepEqual(normalized.merge, { adjacent: 'merge', system: 'user' });

  await assert.rejects(
    () => providers.saveProvider(user, 'local', { merge: 'top' }),
    /merge must be an object/
  );
});

test('activates a newly saved connection and keeps the current one on updates', async () => {
  const user = { handle: 'new-active-user' };
  await providers.saveProvider(user, 'first', { baseUrl: 'http://first.test/v1', makeDefault: true });
  await providers.saveProvider(user, 'second', { baseUrl: 'http://second.test/v1' });

  const created = await providers.listProviders(user);
  assert.equal(created.defaultProvider, 'second');

  await providers.saveProvider(user, 'first', { defaultModel: 'first-model' });
  const updated = await providers.listProviders(user);
  assert.equal(updated.defaultProvider, 'second');
});

test('streams and normalizes OpenAI SSE deltas', async () => {
  const user = { handle: 'stream-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    apiKey: 'secret',
    defaultModel: 'mock-model',
    defaultParams: { temperature: 0.2, max_tokens: 32 },
    makeDefault: true
  });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"Hel',
      'lo"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{"reasoning_content":"Think"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
      'data: [DONE]\n\n'


    ]);
  };

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }],
    params: { temperature: 0.9, stream: false, messages: [] }
  }, { fetch: fakeFetch }));

  assert.equal(captured.url, 'http://provider.test/v1/chat/completions');
  assert.equal(captured.options.headers.Authorization, 'Bearer secret');
  assert.equal(captured.options.headers.Accept, 'text/event-stream');
  assert.equal(captured.options.signal instanceof AbortSignal, true);

  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, 'mock-model');
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Hi' }]);
  assert.equal(body.temperature, 0.9);
  assert.equal(body.max_tokens, 32);

  assert.deepEqual(events, [
    { type: 'start', provider: 'mock', model: 'mock-model' },
    { type: 'delta', text: 'Hello' },
    { type: 'reasoning', text: 'Think' },
    { type: 'usage', usage: { prompt_tokens: 3, completion_tokens: 2 } },
    { type: 'done', finishReason: 'stop', usage: { prompt_tokens: 3, completion_tokens: 2 } }
  ]);
  assert.equal(body.stream_options.include_usage, true);
});


test('emits reasoning before content when one delta carries both', async () => {
  const user = { handle: 'combined-delta-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"delta":{"content":"She","reasoning_content":"."},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":" leans"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n'
  ]);

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch }));

  assert.deepEqual(events, [
    { type: 'start', provider: 'mock', model: 'mock-model' },
    { type: 'reasoning', text: '.' },
    { type: 'delta', text: 'She' },
    { type: 'delta', text: ' leans' },
    { type: 'done', finishReason: 'stop', usage: null }
  ]);
});

test('requests and normalizes logprobs', async () => {
  const user = { handle: 'logprobs-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"Hi"},"logprobs":{"content":[{"token":"Hi","logprob":-0.2,"top_logprobs":[{"token":"Hi","logprob":-0.2},{"token":"Hello","logprob":-1.6}]}]},"finish_reason":null}]}\n\n',
      'data: [DONE]\n\n'
    ]);
  };

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }],
    logprobs: 3
  }, { fetch: fakeFetch }));

  const body = JSON.parse(captured.options.body);
  assert.equal(body.logprobs, true);
  assert.equal(body.top_logprobs, 3);

  const logprobs = events.find(event => event.type === 'logprobs');
  assert.ok(logprobs);
  assert.equal(logprobs.tokens.length, 1);
  assert.equal(logprobs.tokens[0].token, 'Hi');
  assert.equal(logprobs.tokens[0].logprob, -0.2);
  assert.ok(Math.abs(logprobs.tokens[0].probability - Math.exp(-0.2)) < 1e-9);
  assert.equal(logprobs.tokens[0].alternatives.length, 2);
  assert.equal(logprobs.tokens[0].alternatives[1].token, 'Hello');
});

test('fills missing logprobs tokens when later chunks carry logprobs', async () => {
  const user = { handle: 'logprobs-gap-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"delta":{"reasoning_content":"Think"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":","},"logprobs":{"content":[{"token":",","logprob":-1.2,"top_logprobs":[{"token":",","logprob":-1.2},{"token":"!","logprob":-0.7}]}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":" Auto."},"logprobs":{"content":[{"token":" Auto","logprob":-0.1},{"token":".","logprob":-0.03}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n'
  ]);

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }],
    logprobs: 2
  }, { fetch: fakeFetch }));

  const tokens = events
    .filter(event => event.type === 'logprobs')
    .flatMap(event => event.tokens);
  assert.deepEqual(tokens.map(token => [token.token, token.reasoning]), [
    ['Think', true],
    ['Hello', false],
    [',', false],
    [' Auto', false],
    ['.', false]
  ]);
  assert.equal(tokens[1].logprob, null);
  assert.equal(tokens[1].probability, null);
  assert.deepEqual(tokens[1].alternatives, []);
  assert.equal(tokens.filter(token => !token.reasoning).map(token => token.token).join(''), 'Hello, Auto.');
});

test('does not invent placeholder logprobs when a provider never returns logprobs', async () => {
  const user = { handle: 'no-logprobs-provider-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n'
  ]);

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }],
    logprobs: 2
  }, { fetch: fakeFetch }));

  assert.equal(events.some(event => event.type === 'logprobs'), false);
});

test('rejects invalid logprobs counts', async () => {
  const user = { handle: 'bad-logprobs-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }],
      logprobs: 21
    }, { fetch: async () => sseResponse([]) })),
    /logprobs/
  );
});

test('drops logprobs from llama.cpp requests that also use tools', async () => {
  const user = { handle: 'llama-tools-logprobs-user' };
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const tools = [{
    type: 'function',
    function: {
      name: 'roll',
      description: 'Roll dice.',
      parameters: { type: 'object', properties: {} }
    }
  }];

  let captured;
  const fakeFetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const request = {
    messages: [{ role: 'user', content: 'Roll' }],
    tools,
    logprobs: 3
  };

  await collect(providers.streamGenerate(user, request, { fetch: fakeFetch }));
  assert.equal(captured.logprobs, undefined);
  assert.equal(captured.top_logprobs, undefined);
  assert.deepEqual(captured.tools, tools);

  const saved = await providers.saveProvider(user, 'llama', {
    options: { allowToolsLogprobs: true }
  });
  assert.equal(saved.options.allowToolsLogprobs, true);

  await collect(providers.streamGenerate(user, request, { fetch: fakeFetch }));
  assert.equal(captured.logprobs, true);
  assert.equal(captured.top_logprobs, 3);
  assert.deepEqual(captured.tools, tools);
});

test('rejects non-boolean connection options', async () => {
  const user = { handle: 'bad-options-user' };
  await assert.rejects(
    providers.saveProvider(user, 'llama', {
      type: 'llamacpp',
      baseUrl: 'http://provider.test/v1',
      options: { allowToolsLogprobs: 'yes' }
    }),
    /must be a boolean/
  );
});

test('sends tool definitions and streams tool call fragments', async () => {
  const user = { handle: 'tool-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"roll","arguments":"{\\"roll\\":"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"2d6+2\\",\\"reason\\":\\"test\\"}"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: [DONE]\n\n'
    ]);
  };

  const tools = [{
    type: 'function',
    function: {
      name: 'roll',
      description: 'Roll dice.',
      parameters: { type: 'object', properties: { roll: { type: 'string' } } }
    }
  }];

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Roll' }],
    tools,
    tool_choice: 'auto'
  }, { fetch: fakeFetch }));

  const body = JSON.parse(captured.options.body);
  assert.deepEqual(body.tools, tools);
  assert.equal(body.tool_choice, 'auto');

  const calls = events.filter(event => event.type === 'tool_call');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].id, 'call_1');
  assert.equal(calls[0].name, 'roll');
  assert.equal(calls[0].argumentsDelta, '{"roll":');
  assert.equal(calls[1].argumentsDelta, '"2d6+2","reason":"test"}');
  assert.equal(events.find(event => event.type === 'done').finishReason, 'tool_calls');
});

test('rejects invalid tool definitions', async () => {
  const user = { handle: 'bad-tool-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [{ type: 'function', function: { name: '' } }]
    }, { fetch: async () => sseResponse([]) })),
    /tools\[0\]/
  );
});

test('captures usage, timings, and server model from streams', async () => {
  const user = { handle: 'metadata-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'request-model'
  });

  const fakeFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    assert.deepEqual(body.stream_options, { include_usage: true });
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":null}],"model":"server-model"}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}],"model":"server-model","timings":{"prompt_n":10}}\n\n',
      'data: {"choices":[],"model":"server-model","usage":{"total_tokens":7},"timings":{"prompt_n":10,"predicted_n":3}}\n\n',
      'data: [DONE]\n\n'

    ]);
  };

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch }));

  assert.deepEqual(events, [
    { type: 'start', provider: 'mock', model: 'request-model' },
    { type: 'delta', text: 'Hi' },
    { type: 'usage', usage: { total_tokens: 7 } },
    {
      type: 'done',
      finishReason: 'length',
      usage: { total_tokens: 7 },
      timings: { prompt_n: 10, predicted_n: 3 },
      model: 'server-model'
    }
  ]);
});

test('asks llama.cpp for prompt progress and passes it through', async () => {
  const user = { handle: 'progress-user' };
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm',
    makeDefault: true
  });
  await providers.saveProvider(user, 'plain', {
    type: 'generic',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const bodies = [];
  const fakeFetch = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return sseResponse([
      'data: {"choices":[{"delta":{},"finish_reason":null}],"prompt_progress":{"total":1000,"cache":0,"processed":200,"time_ms":300}}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":null}],"prompt_progress":{"total":1000,"cache":0,"processed":0,"time_ms":0}}\n\n',
      'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n'
    ]);
  };

  const messages = [{ role: 'user', content: 'Hi' }];
  const events = await collect(providers.streamGenerate(user, { provider: 'llama', messages }, { fetch: fakeFetch }));
  await collect(providers.streamGenerate(user, { provider: 'plain', messages }, { fetch: fakeFetch }));

  assert.equal(bodies[0].return_progress, true);
  assert.equal(bodies[1].return_progress, undefined);
  assert.deepEqual(events.filter(event => event.type === 'progress'), [
    { type: 'progress', total: 1000, cache: 0, processed: 200, timeMs: 300 }
  ]);
});

test('llama.cpp chat continues reasoning and text prefixes', async () => {
  const user = { handle: 'llama-prefill-user' };
  await settings.saveSettings(user, { ui: { sendReasoningBack: false } });
  await providers.saveProvider(user, 'llama-prefill', {
    type: 'llamacpp',
    baseUrl: 'http://llama.test:8080/v1',
    defaultModel: 'm',
    defaultParams: { add_generation_prompt: true },
    makeDefault: true
  });

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: ' continued' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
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

  await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hello' }]
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, undefined);
  assert.equal(captured.add_generation_prompt, true);
});

test('vLLM chat continues reasoning and text prefixes', async () => {
  const user = { handle: 'vllm-prefill-user' };
  await settings.saveSettings(user, { ui: { sendReasoningBack: false } });
  await providers.saveProvider(user, 'vllm-prefill', {
    type: 'vllm',
    baseUrl: 'http://vllm.test:8080/v1',
    defaultModel: 'm',
    defaultParams: { add_generation_prompt: true },
    makeDefault: true
  });

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: ' continued' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'The answer is', reasoning_content: 'I thought it through.' }
    ],
    prefill: 'reasoning_text'
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, true);
  assert.equal(captured.add_generation_prompt, false);
  assert.equal(captured.messages[1].content, 'The answer is');
  assert.equal(captured.messages[1].reasoning, 'I thought it through.');
  assert.equal(captured.messages[1].reasoning_content, undefined);

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'The answer is' }
    ],
    prefill: 'reasoning_text'
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, true);
  assert.equal(captured.add_generation_prompt, false);
  assert.equal(captured.messages[1].content, 'The answer is');
  assert.equal(captured.messages[1].reasoning, undefined);

  await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hello' }]
  }, { fetch: fakeFetch }));
  assert.equal(captured.continue_final_message, undefined);
  assert.equal(captured.add_generation_prompt, true);

  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: '', reasoning_content: 'I am still thinking' }
      ],
      prefill: 'reasoning'
    }, { fetch: fakeFetch })),
    /does not support reasoning prefill/
  );
});

test('falls back to a non-streaming JSON response', async () => {
  const user = { handle: 'json-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'json-model'
  });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Complete.' }, finish_reason: 'stop' }],
      usage: { total_tokens: 5 }
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch }));

  assert.equal(captured.options.headers.Authorization, undefined);
  assert.deepEqual(events, [
    { type: 'start', provider: 'mock', model: 'json-model' },
    { type: 'delta', text: 'Complete.' },
    { type: 'usage', usage: { total_tokens: 5 } },
    { type: 'done', finishReason: 'stop', usage: { total_tokens: 5 } }
  ]);
});

test('maps upstream failures to ProviderResponseError', async () => {
  const user = { handle: 'error-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const fakeFetch = async () => new Response('bad key', {
    status: 401,
    headers: { 'content-type': 'text/plain' }
  });

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: fakeFetch })),
    { name: 'ProviderResponseError', message: 'bad key' }
  );
});

test('shows remote error messages verbatim', async () => {
  const user = { handle: 'remote-error-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const remote = 'logprobs are not supported by the cell router yet';
  const fakeFetch = async () => new Response(JSON.stringify({
    error: { type: 'invalid_request_error', message: remote }
  }), {
    status: 400,
    headers: { 'content-type': 'application/json' }
  });

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: fakeFetch })),
    { name: 'ProviderResponseError', message: remote }
  );
});

test('shows remote stream error messages verbatim', async () => {
  const user = { handle: 'remote-stream-error-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const fakeFetch = async () => sseResponse([
    'data: {"error":{"type":"overloaded_error","message":"model overloaded"}}\n\n'
  ]);

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: fakeFetch })),
    { name: 'ProviderResponseError', message: 'model overloaded' }
  );
});

test('shows OpenRouter provider metadata on response and choice errors', async () => {
  const user = { handle: 'openrouter-error-detail-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const httpFetch = async () => new Response(JSON.stringify({
    error: {
      message: 'Provider returned error',
      code: 429,
      metadata: {
        raw: 'Model is temporarily rate-limited upstream.',
        provider_name: 'Decart',
        provider_error_code: 'overloaded',
        retry_after_seconds: 5
      }
    }
  }), {
    status: 429,
    headers: { 'content-type': 'application/json' }
  });

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: httpFetch })),
    {
      name: 'ProviderResponseError',
      message: 'Provider returned error (Decart, overloaded, HTTP 429, retry after 5s): Model is temporarily rate-limited upstream.'
    }
  );

  const streamChoiceFetch = async () => sseResponse([
    'data: {"choices":[{"index":0,"error":{"message":"Provider returned error","code":502,"metadata":{"provider_name":"DeepInfra","raw":"Upstream is unavailable"}}}]}\n\n'
  ]);

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: streamChoiceFetch })),
    {
      name: 'ProviderResponseError',
      message: 'Provider returned error (DeepInfra, HTTP 502): Upstream is unavailable'
    }
  );

  const jsonChoiceFetch = async () => new Response(JSON.stringify({
    choices: [{
      error: {
        message: 'Provider returned error',
        code: 503,
        metadata: {
          provider_name: 'Together',
          raw: JSON.stringify({ error: { message: 'No healthy upstream' } })
        }
      }
    }]
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });

  await assert.rejects(
    collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: jsonChoiceFetch })),
    {
      name: 'ProviderResponseError',
      message: 'Provider returned error (Together, HTTP 503): No healthy upstream'
    }
  );
});

test('validates provider configuration and requests', async () => {
  const user = { handle: 'validation-user' };

  await assert.rejects(
    providers.saveProvider(user, 'Bad Id', { baseUrl: 'http://example.com/v1' }),
    providers.ProviderInputError
  );
  await assert.rejects(
    providers.saveProvider(user, 'bad', { type: 'other', baseUrl: 'http://example.com/v1' }),
    providers.ProviderInputError
  );
  await assert.rejects(
    providers.saveProvider(user, 'bad', { baseUrl: 'ftp://example.com' }),
    providers.ProviderInputError
  );
  await assert.rejects(
    providers.saveProvider(user, 'bad', { baseUrl: 'http://169.254.169.254/latest' }),
    providers.ProviderInputError
  );
  await assert.rejects(
    providers.saveProvider(user, 'bad', { defaultModel: 'm' }),
    providers.ProviderInputError
  );
  const ignored = await providers.saveProvider(user, 'bad', {
    baseUrl: 'http://example.com/v1',
    reasoningField: 'invalid'
  });
  assert.equal(ignored.reasoningField, undefined);

  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });

  const fakeFetch = async () => {
    throw new Error('must not be called');
  };

  await assert.rejects(
    collect(providers.streamGenerate(user, { messages: 'nope' }, { fetch: fakeFetch })),
    providers.ProviderInputError
  );
  await assert.rejects(
    collect(providers.streamGenerate(user, {
      provider: 'missing',
      messages: [{ role: 'user', content: 'Hi' }]
    }, { fetch: fakeFetch })),
    providers.ProviderInputError
  );

  await providers.saveProvider(user, 'no-model', {
    baseUrl: 'http://provider.test/v1',
    makeDefault: true
  });
  let emptyModelBody;
  const emptyModelFetch = async (url, options) => {
    emptyModelBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: emptyModelFetch }));
  assert.equal(emptyModelBody.model, '');
});

test('maps reasoning into the backend field', async () => {
  const user = { handle: 'reasoning-user' };
  await providers.saveProvider(user, 'mock', {
    type: 'vllm',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });
  await uiSettings.saveUiSettings(user, { sendReasoningBack: true });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello', reasoning_content: 'thought' }
    ]
  }, { fetch: fakeFetch }));

  assert.equal(captured.messages[1].reasoning, 'thought');
  assert.equal(captured.messages[1].reasoning_content, undefined);
  assert.equal(captured.messages[0].reasoning, undefined);
});

test('uses the reasoning field defined by each backend', async () => {
  const user = { handle: 'reasoning-mode-user' };
  await providers.saveProvider(user, 'plain', {
    type: 'generic',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });
  await uiSettings.saveUiSettings(user, { sendReasoningBack: true });

  const captured = {};
  const fakeFetch = async (url, options) => {
    captured.body = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const messages = [
    { role: 'assistant', content: 'hello', reasoning_content: 'thought' }
  ];

  await collect(providers.streamGenerate(user, { provider: 'plain', messages }, { fetch: fakeFetch }));
  assert.equal(captured.body.messages[0].reasoning, undefined);
  assert.equal(captured.body.messages[0].reasoning_content, undefined);

  await collect(providers.streamGenerate(user, { provider: 'llama', messages }, { fetch: fakeFetch }));
  assert.equal(captured.body.messages[0].reasoning_content, 'thought');
});

test('gates reasoning replay with the global setting, connection field, and tool continuations', async () => {
  const user = { handle: 'reasoning-replay-user' };
  await providers.saveProvider(user, 'plain', {
    type: 'generic',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm',
    options: { reasoningField: 'reasoning_content' }
  });
  await providers.saveProvider(user, 'llama', {
    type: 'llamacpp',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });
  await assert.rejects(
    () => providers.saveProvider(user, 'plain', { options: { reasoningField: 'invalid' } }),
    /options\.reasoningField is not a valid option/
  );

  let captured;
  const fakeFetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const history = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello', reasoning_content: 'earlier thought' },
    { role: 'user', content: 'again' }
  ];

  await uiSettings.saveUiSettings(user, { sendReasoningBack: false });
  await collect(providers.streamGenerate(user, { provider: 'plain', messages: history }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, undefined);
  await collect(providers.streamGenerate(user, { provider: 'llama', messages: history }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, undefined);

  await uiSettings.saveUiSettings(user, { sendReasoningBack: true });
  await collect(providers.streamGenerate(user, { provider: 'plain', messages: history }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, 'earlier thought');
  await collect(providers.streamGenerate(user, { provider: 'llama', messages: history }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, 'earlier thought');

  await uiSettings.saveUiSettings(user, { sendReasoningBack: false });
  const toolHistory = [
    { role: 'user', content: 'hi' },
    {
      role: 'assistant',
      content: null,
      reasoning_content: 'tool thought',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }]
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'ok' }
  ];
  await collect(providers.streamGenerate(user, { provider: 'plain', messages: toolHistory }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, 'tool thought');
  await collect(providers.streamGenerate(user, { provider: 'llama', messages: toolHistory }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, 'tool thought');

  await providers.saveProvider(user, 'plain', { options: { reasoningField: 'none' } });
  await collect(providers.streamGenerate(user, { provider: 'plain', messages: toolHistory }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning_content, undefined);

  await providers.saveProvider(user, 'plain', { options: { reasoningField: 'reasoning' } });
  await uiSettings.saveUiSettings(user, { sendReasoningBack: true });
  await collect(providers.streamGenerate(user, { provider: 'plain', messages: history }, { fetch: fakeFetch }));
  assert.equal(captured.messages[1].reasoning, 'earlier thought');
  assert.equal(captured.messages[1].reasoning_content, undefined);
});

test('deletes providers and picks a new default', async () => {
  const user = { handle: 'delete-user' };
  await providers.saveProvider(user, 'one', {
    baseUrl: 'http://one.test/v1',
    defaultModel: 'one',
    makeDefault: true
  });
  await providers.saveProvider(user, 'two', {
    baseUrl: 'http://two.test/v1',
    defaultModel: 'two'
  });

  const result = await providers.deleteProvider(user, 'one');
  assert.equal(result.providers.length, 1);
  assert.equal(result.providers[0].id, 'two');
  assert.equal(result.defaultProvider, 'two');
});

test('keeps logprobs without content as normal tokens unless reasoning is present', async () => {
  const user = { handle: 'logprobs-phase-user' };
  await providers.saveProvider(user, 'mock', {
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'mock-model'
  });

  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"delta":{"reasoning_content":"Hmm"},"logprobs":{"content":[{"token":"Hm","logprob":-0.1}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":""},"logprobs":{"content":[{"token":"bye","logprob":-0.2}]},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[{"delta":{},"logprobs":{"content":[{"token":"end","logprob":-0.3}]},"finish_reason":null}]}\n\n',
    'data: [DONE]\n\n'
  ]);

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi' }],
    logprobs: 2
  }, { fetch: fakeFetch }));

  const tokens = events
    .filter(event => event.type === 'logprobs')
    .flatMap(event => event.tokens);
  assert.deepEqual(tokens.map(token => [token.token, token.reasoning]), [
    ['Hm', true],
    ['bye', false],
    ['end', false]
  ]);
});

test('validates chat prefill mode, backend support, and prefix messages', async () => {
  const user = { handle: 'prefill-user' };
  await providers.saveProvider(user, 'plain', {
    type: 'generic',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm'
  });
  await providers.saveProvider(user, 'tabby', {
    type: 'tabbyapi',
    baseUrl: 'http://provider.test/v1',
    defaultModel: 'm',
    makeDefault: true
  });
  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n'
  ]);
  const reasoningMessage = { role: 'assistant', content: '', reasoning_content: 'Thinking' };
  const reasoningTextMessage = { role: 'assistant', content: 'Prefix', reasoning_content: 'Thinking' };

  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      messages: [reasoningMessage],
      prefill: 'invalid'
    }, { fetch: fakeFetch })),
    /prefill must be reasoning or reasoning_text/
  );
  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      provider: 'plain',
      messages: [reasoningMessage],
      prefill: 'reasoning'
    }, { fetch: fakeFetch })),
    /does not support reasoning prefill/
  );
  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      provider: 'plain',
      messages: [reasoningTextMessage],
      prefill: 'reasoning_text'
    }, { fetch: fakeFetch })),
    /does not support reasoning and text prefill/
  );
  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      messages: [{ role: 'user', content: 'Hello' }],
      prefill: 'reasoning'
    }, { fetch: fakeFetch })),
    /final message to have the assistant role/
  );
  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      messages: [{ role: 'assistant', content: '', reasoning_content: '' }],
      prefill: 'reasoning'
    }, { fetch: fakeFetch })),
    /requires reasoning on the final assistant message/
  );
  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      messages: [reasoningTextMessage],
      prefill: 'reasoning'
    }, { fetch: fakeFetch })),
    /requires empty content/
  );
  await assert.rejects(
    () => collect(providers.streamGenerate(user, {
      messages: [reasoningMessage],
      prefill: 'reasoning_text'
    }, { fetch: fakeFetch })),
    /requires content on the final assistant message/
  );
});
