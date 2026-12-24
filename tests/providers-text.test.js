import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-providers-text-'));
process.env.TAVERN_STORAGE = root;
const providers = await import('../lib/providers.js');
const probe = await import('../lib/instruct-probe.js');
const instructTemplates = await import('../lib/instruct-templates.js');

const user = { handle: 'text-user' };

await instructTemplates.saveInstructTemplate(user, {
  name: 'Test ChatML',
  input_sequence: '<|im_start|>user\n',
  input_suffix: '<|im_end|>\n',
  output_sequence: '<|im_start|>assistant\n',
  output_suffix: '<|im_end|>\n',
  system_sequence: '<|im_start|>system\n',
  system_suffix: '<|im_end|>\n',
  story_string_prefix: '<|im_start|>system\n',
  story_string_suffix: '<|im_end|>\n',
  stop_sequence: '<|im_end|>',
  wrap: false,
  macro: true,
  names_behavior: 'force',
  sequences_as_stop_strings: true
}, 'test-chatml');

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

test('renders a local template and sends an OpenAI text completion request', async () => {
  await providers.saveProvider(user, 'text', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml',
    makeDefault: true
  });

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return sseResponse([
      'data: {"choices":[{"text":"Hello","index":0,"finish_reason":null}]}\n\n',
      'data: {"choices":[{"text":" world","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };

  const events = await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'system', name: 'System', content: 'Rules.' },
      { role: 'user', name: 'Master', content: 'Hi.' }
    ],
    tools: [{ type: 'function', function: { name: 'x', parameters: {} } }]
  }, { fetch: fakeFetch }));

  assert.equal(captured.url, 'http://text.test/v1/completions');
  assert.equal(captured.body.model, 'text-model');
  assert.equal(captured.body.stream, true);
  assert.equal(captured.body.messages, undefined);
  assert.equal(captured.body.tools, undefined);
  assert.equal(captured.body.stream_options, undefined);
  assert.equal(captured.body.max_tokens, 1024);
  assert.match(captured.body.prompt, /<\|im_start\|>system\nRules\.<\|im_end\|>/);
  assert.match(captured.body.prompt, /<\|im_start\|>user\nHi\.<\|im_end\|>/);
  assert.match(captured.body.prompt, /<\|im_start\|>assistant\n$/);
  assert.ok(captured.body.stop.includes('<|im_end|>'));

  const text = events.filter(event => event.type === 'delta').map(event => event.text).join('');
  assert.equal(text, 'Hello world');
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.at(-1).finishReason, 'stop');
});

test('sends a raw text prompt without applying the active template', async () => {
  await instructTemplates.saveActiveInstructTemplate(user, 'test-chatml');
  await providers.saveProvider(user, 'raw-text', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml',
    makeDefault: true
  });

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return sseResponse([
      'data: {"choices":[{"text":" more","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };

  const events = await collect(providers.streamGenerate(user, {
    textPrompt: '<|im_start|>user\nHi.<|im_end|>\n<|im_start|>assistant\n',
    textContinuation: true,
    messages: [],
    params: { max_tokens: 7, stop: ['END'] },
    logprobs: 3
  }, { fetch: fakeFetch }));

  assert.equal(captured.url, 'http://text.test/v1/completions');
  assert.equal(captured.body.prompt, '<|im_start|>user\nHi.<|im_end|>\n<|im_start|>assistant\n');
  assert.equal(captured.body.max_tokens, 7);
  assert.equal(captured.body.logprobs, 3);
  assert.ok(captured.body.stop.includes('END'));
  assert.ok(captured.body.stop.includes('<|im_end|>'));
  const text = events.filter(event => event.type === 'delta').map(event => event.text).join('');
  assert.equal(text, ' more');

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('returns raw text prompt output without splitting template reasoning markers', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Marked',
    reasoning_start: '[REASON]',
    reasoning_end: '[/REASON]',
    wrap: false,
    macro: false,
    names_behavior: 'none'
  }, 'raw-marked');
  await instructTemplates.saveActiveInstructTemplate(user, 'raw-marked');
  await providers.saveProvider(user, 'raw-marked', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'raw-marked',
    makeDefault: true
  });
  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"text":"[REASON]pl","index":0,"finish_reason":null}]}\n\n',
    'data: {"choices":[{"text":"an[/REASON]answer","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  ]);
  const events = await collect(providers.streamGenerate(user, {
    textPrompt: 'Prompt',
    messages: []
  }, { fetch: fakeFetch }));
  assert.equal(events.some(event => event.type === 'reasoning'), false);
  const text = events.filter(event => event.type === 'delta').map(event => event.text).join('');
  assert.equal(text, '[REASON]plan[/REASON]answer');
  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('normalizes llama.cpp content-shaped text completion logprobs', async () => {
  await instructTemplates.saveActiveInstructTemplate(user, '');
  await providers.saveProvider(user, 'llama-text-logprobs', {
    type: 'llamacpp-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml',
    makeDefault: true
  });
  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return sseResponse([
      'data: {"choices":[{"text":"Hi","index":0,"finish_reason":null,"logprobs":{"content":[{"token":"Hi","logprob":-0.2,"top_logprobs":[{"id":1,"token":"Hi","logprob":-0.2},{"id":2,"token":"Hello","logprob":-1.5}]}]}}]}\n\n',
      'data: {"choices":[{"text":" there","index":0,"finish_reason":"stop","logprobs":{"content":[{"token":" there","logprob":-0.1,"top_logprobs":[{"id":3,"token":" there","logprob":-0.1}]}]}}]}\n\ndata: [DONE]\n\n'
    ]);
  };
  const events = await collect(providers.streamGenerate(user, {
    textPrompt: 'Prompt',
    messages: [],
    logprobs: 5
  }, { fetch: fakeFetch }));
  assert.equal(captured.url, 'http://text.test/v1/completions');
  assert.equal(captured.body.n_probs, 5);
  assert.equal(captured.body.logprobs, undefined);
  assert.equal(captured.body.top_logprobs, undefined);
  const tokens = events.filter(event => event.type === 'logprobs').flatMap(event => event.tokens);
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].token, 'Hi');
  assert.equal(tokens[0].alternatives.length, 2);
  assert.equal(tokens[0].alternatives[1].token, 'Hello');
  assert.equal(tokens[1].token, ' there');
});

test('rejects a raw text prompt on chat backends', async () => {
  await providers.saveProvider(user, 'chat-provider', {
    type: 'generic',
    baseUrl: 'http://chat.test/v1',
    defaultModel: 'chat-model'
  });
  await assert.rejects(
    collect(providers.streamGenerate(user, {
      provider: 'chat-provider',
      textPrompt: 'Once upon',
      messages: [{ role: 'user', content: 'Hi.' }]
    }, { fetch: async () => sseResponse([]) })),
    /textPrompt is only supported for text completion backends/
  );
});

test('honors adjacent keep for text prompts and merges adjacent turns by default', async () => {
  await instructTemplates.saveActiveInstructTemplate(user, '');
  await providers.saveProvider(user, 'text-merge-default', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml'
  });
  await providers.saveProvider(user, 'text-merge-keep', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml',
    merge: { adjacent: 'keep', system: 'keep' }
  });

  const prompts = [];
  const fakeFetch = async (url, options) => {
    prompts.push(JSON.parse(options.body).prompt);
    return sseResponse([
      'data: {"choices":[{"text":"Hi","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };
  const messages = [
    { role: 'user', name: 'Master', content: 'One.' },
    { role: 'user', name: 'Master', content: 'Two.' }
  ];

  await collect(providers.streamGenerate(user, { provider: 'text-merge-default', messages }, { fetch: fakeFetch }));
  await collect(providers.streamGenerate(user, { provider: 'text-merge-keep', messages }, { fetch: fakeFetch }));

  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /<\|im_start\|>user\nOne\.\n\nTwo\.<\|im_end\|>/);
  assert.doesNotMatch(prompts[1], /One\.\n\nTwo\./);
  assert.equal((prompts[1].match(/<\|im_start\|>user\n/g) || []).length, 2);
});

test('counts tokens from a rendered text prompt', async () => {
  await providers.saveProvider(user, 'text', {
    type: 'llamacpp-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml'
  });

  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    return new Response(JSON.stringify({ tokens: [1, 2, 3, 4] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const result = await providers.countTokens(user, {
    provider: 'text',
    messages: [{ role: 'user', content: 'Hi.' }]
  }, { fetch: fakeFetch });

  assert.equal(result.count, 4);
  assert.equal(calls[0].url, 'http://text.test/tokenize');
  assert.match(calls[0].body.content, /<\|im_start\|>user\nHi\.<\|im_end\|>/);
  assert.equal(calls[0].body.add_special, false);
});

test('honors adjacent keep when rendering text prompts for token counting', async () => {
  await instructTemplates.saveActiveInstructTemplate(user, '');
  await providers.saveProvider(user, 'count-keep', {
    type: 'llamacpp-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model',
    template: 'test-chatml',
    merge: { adjacent: 'keep', system: 'keep' }
  });
  let content = '';
  const fakeFetch = async (url, options = {}) => {
    content = JSON.parse(options.body).content;
    return new Response(JSON.stringify({ tokens: [1, 2] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const result = await providers.countTokens(user, {
    provider: 'count-keep',
    messages: [{ role: 'user', content: 'One.' }, { role: 'user', content: 'Two.' }]
  }, { fetch: fakeFetch });
  assert.equal(result.count, 2);
  assert.doesNotMatch(content, /One\.\n\nTwo\./);
  assert.equal((content.match(/<\|im_start\|>user\n/g) || []).length, 2);
});

test('reports text providers as not vision capable', async () => {
  const result = await providers.getProviderVisionSupport(user);
  assert.equal(result.vision, false);
});

test('uses the active template instead of the connection template', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Active Only',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    system_sequence: 'S<',
    system_suffix: '>S',
    story_string_prefix: 'S<',
    story_string_suffix: '>S',
    wrap: false,
    macro: false
  }, 'active-only');
  await instructTemplates.saveActiveInstructTemplate(user, 'active-only');

  let captured = null;
  const fakeFetch = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return sseResponse([
      'data: {"choices":[{"text":"Hi","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };

  await collect(providers.streamGenerate(user, {
    provider: 'text',
    messages: [{ role: 'user', content: 'Hi.' }]
  }, { fetch: fakeFetch }));

  assert.match(captured.body.prompt, /U<Hi\.>U/);
  assert.match(captured.body.prompt, /A<$/);
  assert.doesNotMatch(captured.body.prompt, /<\|im_start\|>/);

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('renders an open text completion turn for continuations', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Continuation',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    last_input_sequence: 'LU<',
    wrap: false,
    macro: false
  }, 'continuation-only');
  await instructTemplates.saveActiveInstructTemplate(user, 'continuation-only');

  const prompts = [];
  const fakeFetch = async (url, options) => {
    prompts.push(JSON.parse(options.body).prompt);
    return sseResponse([
      'data: {"choices":[{"text":"more","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };

  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hi.' },
      { role: 'assistant', content: 'Hello.' }
    ],
    textContinuation: true
  }, { fetch: fakeFetch }));
  await collect(providers.streamGenerate(user, {
    messages: [
      { role: 'user', content: 'Hi.' },
      { role: 'assistant', content: 'Hello.' },
      { role: 'user', content: '' }
    ],
    textContinuation: true
  }, { fetch: fakeFetch }));

  assert.equal(prompts[0], 'LU<Hi.>UA<Hello.');
  assert.equal(prompts[1], 'U<Hi.>UA<Hello.>ALU<');

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('renders prefill modes as open text completion turns', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Prefill reasoning',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    reasoning_start: '[r]',
    reasoning_end: '[/r]',
    wrap: false,
    macro: false
  }, 'prefill-reasoning');
  await instructTemplates.saveActiveInstructTemplate(user, 'prefill-reasoning');
  await providers.saveProvider(user, 'prefill-text', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model'
  });

  const prompts = [];
  const fakeFetch = async (url, options) => {
    prompts.push(JSON.parse(options.body).prompt);
    return sseResponse([
      'data: {"choices":[{"text":" more[/r]done","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };

  await collect(providers.streamGenerate(user, {
    provider: 'prefill-text',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello' }
    ],
    prefill: 'reasoning_text'
  }, { fetch: fakeFetch }));
  await collect(providers.streamGenerate(user, {
    provider: 'prefill-text',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello', reasoning_content: 'Think' }
    ],
    prefill: 'reasoning_text'
  }, { fetch: fakeFetch }));
  const reasoningEvents = await collect(providers.streamGenerate(user, {
    provider: 'prefill-text',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: '', reasoning_content: 'Think' }
    ],
    prefill: 'reasoning'
  }, { fetch: fakeFetch }));

  assert.equal(prompts[0], 'U<Hi>UA<Hello');
  assert.equal(prompts[1], 'U<Hi>UA<[r]Think[/r]Hello');
  assert.equal(prompts[2], 'U<Hi>UA<[r]Think');
  assert.deepEqual(reasoningEvents.filter(event => event.type === 'reasoning').map(event => event.text), [' more']);
  assert.deepEqual(reasoningEvents.filter(event => event.type === 'delta').map(event => event.text), ['done']);

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('discards reasoning-only prefill when the template has no reasoning markers', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Markerless',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    wrap: false,
    macro: false
  }, 'markerless');
  await instructTemplates.saveActiveInstructTemplate(user, 'markerless');
  await providers.saveProvider(user, 'markerless-text', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model'
  });

  let prompt = '';
  const fakeFetch = async (url, options) => {
    prompt = JSON.parse(options.body).prompt;
    return sseResponse([
      'data: {"choices":[{"text":"Normal answer.","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    ]);
  };
  const events = await collect(providers.streamGenerate(user, {
    provider: 'markerless-text',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: '', reasoning_content: 'Unsaved thoughts.', name: 'Iris' }
    ],
    prefill: 'reasoning'
  }, { fetch: fakeFetch }));

  assert.equal(prompt, 'U<Hi>UA<');
  assert.deepEqual(events.filter(event => event.type === 'reasoning'), []);
  assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), ['Normal answer.']);

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('streams text between reasoning markers as reasoning', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Reasoning',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    reasoning_start: '[think]',
    reasoning_end: '[/think]',
    wrap: false,
    macro: false
  }, 'reasoning-only');
  await instructTemplates.saveActiveInstructTemplate(user, 'reasoning-only');

  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"text":"Hello [thi","index":0,"finish_reason":null}]}\n\n',
    'data: {"choices":[{"text":"nk]plan[/think] answer","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  ]);

  const events = await collect(providers.streamGenerate(user, {
    messages: [{ role: 'user', content: 'Hi.' }]
  }, { fetch: fakeFetch }));

  assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), ['Hello ', ' answer']);
  assert.deepEqual(events.filter(event => event.type === 'reasoning').map(event => event.text), ['plan']);
  assert.equal(events.at(-1).type, 'done');

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('streams reasoning when generated prompt already opens reasoning', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Embedded reasoning',
    input_sequence: '<|im_start|>user\n',
    input_suffix: '<|im_end|>\n',
    output_sequence: '<|im_start|>assistant\n',
    output_suffix: '<|im_end|>\n',
    reasoning_start: '<think>',
    reasoning_end: '</think>',
    wrap: false,
    macro: false
  }, 'embedded-reasoning');
  await instructTemplates.saveActiveInstructTemplate(user, 'embedded-reasoning');
  await providers.saveProvider(user, 'embedded-reasoning', {
    type: 'openai-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model'
  });

  const fakeFetch = async () => sseResponse([
    'data: {"choices":[{"text":"plan</thi","index":0,"finish_reason":null}]}\n\n',
    'data: {"choices":[{"text":"nk> answer","index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  ]);

  const events = await collect(providers.streamGenerate(user, {
    provider: 'embedded-reasoning',
    messages: [{ role: 'user', content: 'Hi.' }]
  }, { fetch: fakeFetch }));

  assert.deepEqual(events.filter(event => event.type === 'reasoning').map(event => event.text), ['plan']);
  assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), [' answer']);

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('restores embedded reasoning end token from native llama.cpp output', async () => {
  await instructTemplates.saveInstructTemplate(user, {
    name: 'Native embedded reasoning',
    input_sequence: '<|im_start|>user\n',
    input_suffix: '<|im_end|>\n',
    output_sequence: '<|im_start|>assistant\n',
    output_suffix: '<|im_end|>\n',
    reasoning_start: '<think>',
    reasoning_end: '</think>',
    wrap: false,
    macro: false
  }, 'native-embedded-reasoning');
  await instructTemplates.saveActiveInstructTemplate(user, 'native-embedded-reasoning');
  await providers.saveProvider(user, 'native-embedded-reasoning', {
    type: 'llamacpp-text',
    baseUrl: 'http://text.test/v1',
    defaultModel: 'text-model'
  });

  const calls = [];
  const fakeFetch = async url => {
    calls.push(url);
    if (url.endsWith('/tokenize')) {
      return new Response(JSON.stringify({ tokens: [248069] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.endsWith('/completion')) {
      return sseResponse([
        'data: {"content":"plan","tokens":[1],"stop":false}\n\n',
        'data: {"content":"","tokens":[248069],"stop":false}\n\n',
        'data: {"content":" answer","tokens":[2],"stop":false}\n\n',
        'data: {"content":"","tokens":[],"stop":true,"stop_type":"eos","tokens_evaluated":1,"tokens_predicted":2}\n\n'
      ]);
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const events = await collect(providers.streamGenerate(user, {
    provider: 'native-embedded-reasoning',
    messages: [{ role: 'user', content: 'Hi.' }]
  }, { fetch: fakeFetch }));

  assert.ok(calls.some(url => url.endsWith('/completion')));
  assert.ok(calls.some(url => url.endsWith('/tokenize')));
  assert.deepEqual(events.filter(event => event.type === 'reasoning').map(event => event.text), ['plan']);
  assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), [' answer']);

  await instructTemplates.saveActiveInstructTemplate(user, '');
});

test('derives a local template from a probed server template', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'chatml' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        prompt += `<|im_start|>${message.role}\n${message.content}<|im_end|>\n`;
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.input_sequence, '<|im_start|>user\n');
  assert.equal(result.template.input_suffix, '<|im_end|>\n');
  assert.equal(result.template.output_sequence, '<|im_start|>assistant\n');
  assert.equal(result.template.output_suffix, '<|im_end|>\n');
  assert.equal(result.template.story_string_prefix, '');
  assert.equal(result.template.story_string_suffix, '');
  assert.equal(result.template.last_output_sequence, '');
  assert.equal(result.template.stop_sequence, '<|im_end|>');
});

test('derives reasoning channel markers from rendered prompts', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'reasoning channel template' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        const reasoning = message.reasoning_content && Array.isArray(message.tool_calls)
          ? `<|channel>thought\n${message.reasoning_content}<channel|>`
          : '';
        prompt += `<|im_start|>${message.role}\n${reasoning}${message.content ?? ''}<|im_end|>\n`;
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.reasoning_start, '<|channel>thought\n');
  assert.equal(result.template.reasoning_end, '<channel|>');
  assert.equal(result.template.include_past_reasoning, false);
});

test('derives reasoning markers for a separate reasoning block before the content header', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'recipient template' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        if (message.role === 'assistant') {
          if (message.reasoning_content) {
            prompt += `<|start|>assistant to=self<|message|>${message.reasoning_content}<|eom|>`;
          }
          const recipient = Array.isArray(message.tool_calls) ? 'commentary' : 'user';
          prompt += `<|start|>assistant to=${recipient}<|message|>${message.content ?? ''}<|eot|>`;
          continue;
        }
        if (message.role === 'tool') {
          prompt += `<|start|>tool<|message|>${message.content}<|eot|>`;
          continue;
        }
        prompt += `<|start|>${message.role}<|message|>${message.content}<|eot|>`;
      }
      if (addGenerationPrompt) prompt += '<|start|>assistant';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.output_sequence, '<|start|>assistant to=user<|message|>');
  assert.equal(result.template.last_output_sequence, '<|start|>assistant');
  assert.equal(result.template.reasoning_start, ' to=self<|message|>');
  assert.equal(result.template.reasoning_end, '<|start|>assistant to=user<|message|>');
  assert.equal(result.template.include_past_reasoning, false);
});

test('derives generic reasoning markers from rendered prompts', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'generic template' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        const reasoning = message.reasoning_content
          ? `<begin_reason>\n${message.reasoning_content}<end_reason>`
          : '';
        prompt += `<|im_start|>${message.role}\n${reasoning}${message.content ?? ''}<|im_end|>\n`;
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.reasoning_start, '<begin_reason>\n');
  assert.equal(result.template.reasoning_end, '<end_reason>');
  assert.equal(result.template.include_past_reasoning, true);
});

test('derives reasoning from empty markers embedded in assistant output', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'embedded reasoning template' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        const role = message.role;
        const content = String(message.content ?? '').trim();
        if (role === 'assistant') {
          const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content.trim() : '';
          prompt += `<|im_start|>assistant\n<think>${reasoning}</think>${content}<|im_end|>\n`;
        } else {
          prompt += `<|im_start|>${role}\n${content}<|im_end|>\n`;
        }
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n<think>';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.output_sequence, '<|im_start|>assistant\n');
  assert.equal(result.template.last_output_sequence, '');
  assert.equal(result.template.reasoning_start, '<think>');
  assert.equal(result.template.reasoning_end, '</think>');
  assert.equal(result.template.include_past_reasoning, true);
});

test('llama.cpp text backend reads props, applies a template, and counts tokens', async () => {
  const llamacppText = (await import('../extensions/backend-llamacpp-text/backend.js')).default;
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    const pathName = new URL(url).pathname;
    calls.push({ pathName, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (pathName.endsWith('/props')) {
      return new Response(JSON.stringify({
        model_path: '/models/test.gguf',
        chat_template: '<|im_start|>',
        chat_template_caps: { supports_system_role: true }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (pathName.endsWith('/apply-template')) {
      const body = JSON.parse(options.body);
      let prompt = '';
      for (const message of body.messages) {
        prompt += `<|im_start|>${message.role}\n${message.content}<|im_end|>\n`;
      }
      if (body.add_generation_prompt) prompt += '<|im_start|>assistant\n';
      return new Response(JSON.stringify({ prompt }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (pathName.endsWith('/tokenize')) {
      return new Response(JSON.stringify({ tokens: [1, 2, 3] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };

  const info = await llamacppText.getChatTemplateInfo({ config: { baseUrl: 'http://text.test/v1' }, fetchImpl: fakeFetch });
  assert.equal(info.model, '/models/test.gguf');
  assert.equal(info.source, '<|im_start|>');
  assert.equal(info.caps.supports_system_role, true);

  const prompt = await llamacppText.applyChatTemplate({
    config: { baseUrl: 'http://text.test/v1' },
    messages: [{ role: 'user', content: 'Hi.' }],
    addGenerationPrompt: true,
    fetchImpl: fakeFetch
  });
  assert.equal(prompt, '<|im_start|>user\nHi.<|im_end|>\n<|im_start|>assistant\n');

  const count = await llamacppText.countTokens({
    config: { baseUrl: 'http://text.test/v1' },
    text: 'Hi.',
    addSpecial: false,
    fetchImpl: fakeFetch
  });
  assert.equal(count, 3);
  assert.equal(calls.at(-1).pathName, '/tokenize');
  assert.equal(calls.at(-1).body.add_special, false);
});

test('derives empty think block from generation prompt when reasoning content is dropped', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'qwen3' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        prompt += `<|im_start|>${message.role}\n${message.content ?? ''}<|im_end|>\n`;
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n<think>\n\n</think>\n\n';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.output_sequence, '<|im_start|>assistant\n');
  assert.equal(result.template.last_output_sequence, '<|im_start|>assistant\n<think>\n\n</think>\n\n');
  assert.equal(result.template.reasoning_start, '<think>\n\n');
  assert.equal(result.template.reasoning_end, '</think>\n\n');
});

test('derives the dynamic system block inserted between assistant and user turns', async () => {
  const backend = {
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'dynamic' };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (let index = 0; index < messages.length; index += 1) {
        const message = messages[index];
        prompt += `<|im_start|>${message.role}\n${message.content}<|im_end|>\n`;
        if (message.role === 'assistant' && index < messages.length - 1) {
          prompt += '<|im_start|>system\nReasoning effort is set to high.<|im_end|>\n';
        }
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n';
      return prompt;
    }
  };

  const result = await probe.probeInstructTemplate({
    backend,
    config: { baseUrl: 'http://text.test/v1' },
    model: 'text-model',
    fetchImpl: fetch
  });

  assert.equal(result.match, true);
  assert.equal(result.template.output_suffix, '<|im_end|>\n<|im_start|>system\nReasoning effort is set to high.<|im_end|>\n');
});

test('derives a template name from a llama.cpp model path', async () => {
  const backendFor = modelPath => ({
    async getChatTemplateInfo() {
      return { caps: { supports_system_role: true }, source: 'chatml', model: modelPath };
    },
    async applyChatTemplate({ messages, addGenerationPrompt }) {
      let prompt = '';
      for (const message of messages) {
        prompt += `<|im_start|>${message.role}\n${message.content}<|im_end|>\n`;
      }
      if (addGenerationPrompt) prompt += '<|im_start|>assistant\n';
      return prompt;
    }
  });

  const multipart = await probe.probeInstructTemplate({
    backend: backendFor('/models/unsloth-Qwen4-35B-00001-of-00002.gguf'),
    config: { baseUrl: 'http://text.test/v1' },
    model: '',
    fetchImpl: fetch
  });
  assert.equal(multipart.template.name, 'unsloth-Qwen4-35B');

  const windows = await probe.probeInstructTemplate({
    backend: backendFor('C:\\models\\My Model.gguf'),
    config: { baseUrl: 'http://text.test/v1' },
    model: '',
    fetchImpl: fetch
  });
  assert.equal(windows.template.name, 'My Model');
});
