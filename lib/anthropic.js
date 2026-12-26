import { isPlainObject } from './objects.js';
import { fetchJson, normalizeOpenAiModel } from './model-catalog.js';
import { readSseData } from './sse.js';

const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;
const MODEL_PAGE_LIMIT = 1000;
const MAX_MODEL_PAGES = 5;

const EXCLUDED_FIELDS = new Set([
  'messages',
  'system',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'stream',
  'stream_options',
  'max_tokens',
  'max_completion_tokens',
  'stop',
  'stop_sequences',
  'reasoning_effort',
  'thinking',
  'output_config',
  'frequency_penalty',
  'presence_penalty',
  'logit_bias',
  'seed',
  'response_format',
  'n',
  'best_of',
  'logprobs',
  'top_logprobs',
  'echo',
  'suffix',
  'functions',
  'function_call',
  'user'
]);

const EFFORT_MAP = {
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'high',
  max: 'max'
};

const STOP_REASON_MAP = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  max_tokens: 'length',
  tool_use: 'tool_calls',
  refusal: 'content_filter',
  pause_turn: 'stop',
  model_context_window_exceeded: 'length'
};

export function anthropicEndpoint(baseUrl, ...segments) {
  const url = new URL(baseUrl);
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!/\/v1$/.test(pathname)) pathname += '/v1';
  url.pathname = `${pathname}/${segments.join('/')}`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

function apiHeaders(config, extra = {}) {
  const headers = { Accept: 'application/json', 'anthropic-version': ANTHROPIC_VERSION, ...extra };
  if (typeof config.apiKey === 'string' && config.apiKey) headers['x-api-key'] = config.apiKey;
  return headers;
}

function mapStopReason(reason) {
  return STOP_REASON_MAP[reason] || 'stop';
}

// Convert Anthropic usage, adding cache creation and read tokens into prompt_tokens.
function openAiUsage(usage) {
  const source = isPlainObject(usage) ? usage : {};
  const input = Number(source.input_tokens) || 0;
  const cacheCreation = Number(source.cache_creation_input_tokens) || 0;
  const cacheRead = Number(source.cache_read_input_tokens) || 0;
  const output = Number(source.output_tokens) || 0;
  const prompt = input + cacheCreation + cacheRead;
  const result = {
    prompt_tokens: prompt,
    completion_tokens: output,
    total_tokens: prompt + output,
    prompt_tokens_details: { cached_tokens: cacheRead }
  };
  if (cacheCreation > 0) result.cache_creation_input_tokens = cacheCreation;
  if (cacheRead > 0) result.cache_read_input_tokens = cacheRead;
  return result;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (isPlainObject(part) && part.type === 'text' && typeof part.text === 'string' && part.text) parts.push(part.text);
  }
  return parts.join('\n');
}

function imageBlock(imageUrl) {
  const url = typeof imageUrl === 'string'
    ? imageUrl
    : (isPlainObject(imageUrl) && typeof imageUrl.url === 'string' ? imageUrl.url : '');
  if (!url) return null;
  const dataMatch = /^data:([^;,]+);base64,(.+)$/s.exec(url);
  if (dataMatch) {
    return { type: 'image', source: { type: 'base64', media_type: dataMatch[1], data: dataMatch[2] } };
  }
  if (/^https?:\/\//.test(url)) return { type: 'image', source: { type: 'url', url } };
  return null;
}

function contentBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (typeof part === 'string') {
      if (part) blocks.push({ type: 'text', text: part });
      continue;
    }
    if (!isPlainObject(part)) continue;
    if (part.type === 'text' && typeof part.text === 'string' && part.text) {
      blocks.push({ type: 'text', text: part.text });
      continue;
    }
    if (part.type === 'image_url') {
      const block = imageBlock(part.image_url);
      if (block) blocks.push(block);
      continue;
    }
    if (part.type === 'image' && isPlainObject(part.source)) blocks.push(part);
  }
  return blocks;
}

function toolResultContent(content) {
  if (typeof content === 'string') return content;
  const blocks = contentBlocks(content);
  return blocks.length > 0 ? blocks : '';
}

function parseToolInput(args) {
  if (isPlainObject(args)) return args;
  if (typeof args !== 'string') return {};
  const trimmed = args.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : { value: parsed };
  } catch {
    return {};
  }
}

function appendMessage(result, role, content) {
  const empty = typeof content === 'string'
    ? !content
    : (!Array.isArray(content) || content.length === 0);
  if (empty) return;
  const last = result[result.length - 1];
  if (last && last.role === role) {
    const previous = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
    const next = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    last.content = [...previous, ...next];
    return;
  }
  result.push({ role, content });
}

function convertMessages(messages) {
  const systemParts = [];
  const result = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isPlainObject(message)) continue;

    if (message.role === 'system' || message.role === 'developer') {
      const text = contentText(message.content);
      if (text) systemParts.push(text);
      continue;
    }

    if (message.role === 'tool') {
      appendMessage(result, 'user', [{
        type: 'tool_result',
        tool_use_id: typeof message.tool_call_id === 'string' ? message.tool_call_id : '',
        content: toolResultContent(message.content)
      }]);
      continue;
    }

    if (message.role === 'assistant') {
      const blocks = [];
      for (const block of Array.isArray(message.reasoning_blocks) ? message.reasoning_blocks : []) {
        if (!isPlainObject(block)) continue;
        const thinking = typeof block.text === 'string'
          ? block.text
          : (typeof block.thinking === 'string' ? block.thinking : '');
        const signature = typeof block.signature === 'string' ? block.signature : '';
        // Anthropic accepts only signed thinking blocks; never replay unsigned reasoning_content as thinking.
        if (!signature) continue;
        blocks.push({ type: 'thinking', thinking, signature });
      }
      blocks.push(...contentBlocks(message.content));
      if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          if (!isPlainObject(call)) continue;
          const fn = isPlainObject(call.function) ? call.function : {};
          const name = typeof fn.name === 'string' ? fn.name : '';
          if (!name) continue;
          const id = typeof call.id === 'string' && call.id ? call.id : `call_${blocks.length}`;
          blocks.push({ type: 'tool_use', id, name, input: parseToolInput(fn.arguments) });
        }
      }
      appendMessage(result, 'assistant', blocks);
      continue;
    }

    appendMessage(result, 'user', contentBlocks(message.content));
  }
  return { system: systemParts.join('\n\n'), messages: result };
}

function convertTools(tools) {
  const converted = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!isPlainObject(tool) || !isPlainObject(tool.function)) continue;
    const fn = tool.function;
    const name = typeof fn.name === 'string' ? fn.name : '';
    if (!name) continue;
    const schema = isPlainObject(fn.parameters) ? { ...fn.parameters } : {};
    if (!schema.type) schema.type = 'object';
    const entry = { name, input_schema: schema };
    if (typeof fn.description === 'string' && fn.description) entry.description = fn.description;
    converted.push(entry);
  }
  return converted;
}

function convertToolChoice(value) {
  if (typeof value === 'string') {
    if (value === 'auto') return { type: 'auto' };
    if (value === 'none') return { type: 'none' };
    if (value === 'required') return { type: 'any' };
    return null;
  }
  if (!isPlainObject(value)) return null;
  if (value.type === 'function') {
    const name = isPlainObject(value.function) && typeof value.function.name === 'string'
      ? value.function.name
      : (typeof value.name === 'string' ? value.name : '');
    return name ? { type: 'tool', name } : null;
  }
  if (['auto', 'any', 'tool', 'none'].includes(value.type)) {
    const converted = { type: value.type };
    if (value.type === 'tool' && typeof value.name === 'string') converted.name = value.name;
    if (value.disable_parallel_tool_use === true) converted.disable_parallel_tool_use = true;
    return converted;
  }
  return null;
}

function jsonObject(value) {
  if (isPlainObject(value)) return { ...value };
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeEffort(value) {
  if (typeof value !== 'string') return '';
  const effort = value.trim().toLowerCase();
  if (effort === 'off') return 'none';
  return effort;
}

function mergedStops(...values) {
  const result = [];
  for (const value of values) {
    const list = typeof value === 'string' ? [value] : (Array.isArray(value) ? value : []);
    for (const stop of list) {
      if (typeof stop === 'string' && stop && !result.includes(stop)) result.push(stop);
    }
  }
  return result;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

export function buildAnthropicBody(body, options = {}) {
  const convertedMessages = convertMessages(body.messages);
  const result = {};
  for (const [key, value] of Object.entries(body)) {
    if (EXCLUDED_FIELDS.has(key) || value === undefined) continue;
    result[key] = value;
  }

  const fallbackMaxTokens = Number.isFinite(options.defaultMaxTokens) && options.defaultMaxTokens > 0
    ? Math.floor(options.defaultMaxTokens)
    : DEFAULT_MAX_TOKENS;
  result.model = body.model;
  result.messages = convertedMessages.messages;
  result.stream = true;
  result.max_tokens = positiveInteger(
    body.max_tokens !== undefined ? body.max_tokens : body.max_completion_tokens,
    fallbackMaxTokens
  );
  if (convertedMessages.system) result.system = convertedMessages.system;

  const stops = mergedStops(body.stop, body.stop_sequences);
  if (stops.length > 0) result.stop_sequences = stops;

  const tools = convertTools(body.tools);
  if (tools.length > 0) {
    result.tools = tools;
    let toolChoice = convertToolChoice(body.tool_choice);
    if (body.parallel_tool_calls === false) {
      toolChoice = { ...(toolChoice || { type: 'auto' }), disable_parallel_tool_use: true };
    }
    if (toolChoice) result.tool_choice = toolChoice;
  }

  const effort = normalizeEffort(body.reasoning_effort);
  const thinking = jsonObject(body.thinking);
  const outputConfig = jsonObject(body.output_config);
  if (thinking) result.thinking = thinking;
  else if (effort === 'none') result.thinking = { type: 'disabled' };
  if (outputConfig) result.output_config = outputConfig;
  else if (effort && effort !== 'none' && EFFORT_MAP[effort]) result.output_config = { effort: EFFORT_MAP[effort] };

  return result;
}

function normalizeAnthropicModel(item) {
  const model = normalizeOpenAiModel(item);
  if (!model) return null;
  if (typeof item.display_name === 'string' && item.display_name.trim()) model.name = item.display_name.trim();
  const hasModalities = isPlainObject(item.architecture)
    || (isPlainObject(item.modalities) && Array.isArray(item.modalities.input))
    || Array.isArray(item.input_modalities);
  if (!hasModalities && /^claude/i.test(model.id) && !model.capabilities.includes('vision')) {
    model.capabilities.push('vision');
  }
  return model;
}

export async function listAnthropicModels({ config, fetchImpl, signal }) {
  const items = [];
  let afterId = '';
  for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
    const url = new URL(anthropicEndpoint(config.baseUrl, 'models'));
    url.searchParams.set('limit', String(MODEL_PAGE_LIMIT));
    if (afterId) url.searchParams.set('after_id', afterId);
    const data = await fetchJson(fetchImpl, url.toString(), {
      method: 'GET',
      headers: apiHeaders(config),
      signal
    });
    const pageItems = Array.isArray(data?.data)
      ? data.data
      : (Array.isArray(data?.models) ? data.models : []);
    items.push(...pageItems);
    const lastId = typeof data?.last_id === 'string' && data.last_id
      ? data.last_id
      : (typeof pageItems.at(-1)?.id === 'string' ? pageItems.at(-1).id : '');
    if (data?.has_more !== true || !lastId || lastId === afterId) break;
    afterId = lastId;
  }
  return items.map(normalizeAnthropicModel).filter(Boolean);
}

export async function countAnthropicTokens({ config, model, text, messages, fetchImpl, signal }) {
  const payload = { model };
  if (typeof text === 'string') {
    payload.messages = [{ role: 'user', content: text }];
  } else {
    const converted = convertMessages(messages || []);
    if (converted.system) payload.system = converted.system;
    payload.messages = converted.messages;
  }
  const data = await fetchJson(fetchImpl, anthropicEndpoint(config.baseUrl, 'messages', 'count_tokens'), {
    method: 'POST',
    headers: apiHeaders(config, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal
  });
  if (!Number.isFinite(data?.input_tokens)) throw new Error('Token count response did not include input_tokens');
  return data.input_tokens;
}

function anthropicMessageToOpenAi(data, fallbackModel) {
  const content = Array.isArray(data?.content) ? data.content : [];
  const text = [];
  const reasoning = [];
  const reasoningBlocks = [];
  const toolCalls = [];
  for (const block of content) {
    if (!isPlainObject(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') text.push(block.text);
    else if (block.type === 'thinking' && typeof block.thinking === 'string') {
      reasoning.push(block.thinking);
      reasoningBlocks.push({
        text: block.thinking,
        signature: typeof block.signature === 'string' ? block.signature : ''
      });
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: typeof block.id === 'string' && block.id ? block.id : `call_${toolCalls.length}`,
        type: 'function',
        function: {
          name: typeof block.name === 'string' ? block.name : '',
          arguments: JSON.stringify(isPlainObject(block.input) ? block.input : {})
        }
      });
    }
  }
  const message = {
    role: 'assistant',
    content: text.length > 0 ? text.join('') : null
  };
  if (reasoning.length > 0) message.reasoning_content = reasoning.join('');
  if (reasoningBlocks.length > 0) message.reasoning_blocks = reasoningBlocks;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  return {
    id: typeof data?.id === 'string' ? data.id : 'msg_anthropic',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: typeof data?.model === 'string' && data.model ? data.model : fallbackModel,
    choices: [{ index: 0, message, finish_reason: mapStopReason(data?.stop_reason) }],
    usage: openAiUsage(data?.usage)
  };
}

function streamState(fallbackModel) {
  return {
    fallbackModel,
    id: 'msg_stream',
    created: Math.floor(Date.now() / 1000),
    model: '',
    started: false,
    finished: false,
    stopReason: null,
    usage: {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 0
    },
    blockTypes: new Map(),
    toolIndexes: new Map(),
    nextToolIndex: 0
  };
}

// Each stream event carries only some usage fields; keep values from any event that includes them.
function mergeUsage(state, usage) {
  if (!isPlainObject(usage)) return;
  for (const key of Object.keys(state.usage)) {
    if (typeof usage[key] === 'number' && Number.isFinite(usage[key])) state.usage[key] = usage[key];
  }
}

function streamChunk(state, delta, finishReason = null) {
  return {
    id: state.id,
    object: 'chat.completion.chunk',
    created: state.created,
    model: state.model || state.fallbackModel,
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  };
}

function finalStreamChunk(state) {
  const chunk = streamChunk(state, {}, mapStopReason(state.stopReason));
  chunk.usage = openAiUsage(state.usage);
  return chunk;
}

function translateEvent(state, event) {
  const chunks = [];
  if (!isPlainObject(event)) return chunks;
  const type = event.type;

  if (type === 'message_start') {
    const message = isPlainObject(event.message) ? event.message : {};
    if (typeof message.id === 'string' && message.id) state.id = message.id;
    if (typeof message.model === 'string' && message.model) state.model = message.model;
    mergeUsage(state, message.usage);
    if (!state.started) {
      state.started = true;
      chunks.push(streamChunk(state, { role: 'assistant' }));
    }
    return chunks;
  }

  if (type === 'content_block_start') {
    const index = Number.isInteger(event.index) ? event.index : 0;
    const block = isPlainObject(event.content_block) ? event.content_block : {};
    state.blockTypes.set(index, block.type);
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      chunks.push(streamChunk(state, { content: block.text }));
    } else if (block.type === 'thinking') {
      // Adaptive thinking can emit an empty thinking block with a real signature; keep signature-only blocks.
      if (typeof block.thinking === 'string' && block.thinking) {
        chunks.push(streamChunk(state, { reasoning_content: block.thinking, reasoning_block: index }));
      }
      if (typeof block.signature === 'string' && block.signature) {
        chunks.push(streamChunk(state, { reasoning_signature: block.signature, reasoning_block: index }));
      }
    } else if (block.type === 'tool_use') {
      const toolIndex = state.nextToolIndex;
      state.nextToolIndex += 1;
      state.toolIndexes.set(index, toolIndex);
      const initial = isPlainObject(block.input) && Object.keys(block.input).length > 0
        ? JSON.stringify(block.input)
        : '';
      chunks.push(streamChunk(state, {
        tool_calls: [{
          index: toolIndex,
          id: typeof block.id === 'string' ? block.id : '',
          type: 'function',
          function: {
            name: typeof block.name === 'string' ? block.name : '',
            arguments: initial
          }
        }]
      }));
    }
    return chunks;
  }

  if (type === 'content_block_delta') {
    const index = Number.isInteger(event.index) ? event.index : 0;
    const delta = isPlainObject(event.delta) ? event.delta : {};
    if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
      chunks.push(streamChunk(state, { content: delta.text }));
    } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
      chunks.push(streamChunk(state, { reasoning_content: delta.thinking, reasoning_block: index }));
    } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string' && delta.signature) {
      chunks.push(streamChunk(state, { reasoning_signature: delta.signature, reasoning_block: index }));
    } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json) {
      const toolIndex = state.toolIndexes.get(index) ?? 0;
      chunks.push(streamChunk(state, {
        tool_calls: [{ index: toolIndex, function: { arguments: delta.partial_json } }]
      }));
    }
    return chunks;
  }

  if (type === 'message_delta') {
    const delta = isPlainObject(event.delta) ? event.delta : {};
    if (typeof delta.stop_reason === 'string' && delta.stop_reason) state.stopReason = delta.stop_reason;
    mergeUsage(state, event.usage);
    return chunks;
  }

  if (type === 'message_stop') {
    chunks.push(finalStreamChunk(state));
    state.finished = true;
    return chunks;
  }

  if (type === 'error') {
    chunks.push({
      error: isPlainObject(event.error)
        ? event.error
        : { type: 'error', message: typeof event.error === 'string' ? event.error : 'Anthropic stream error' }
    });
    state.finished = true;
  }

  return chunks;
}

function translatedStream(upstream, fallbackModel) {
  const encoder = new TextEncoder();
  const state = streamState(fallbackModel);
  return new ReadableStream({
    start(controller) {
      const send = payload => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {}
      };
      const keepalive = () => send(streamChunk(state, {}));
      const pump = async () => {
        try {
          for await (const payload of readSseData(upstream.body, keepalive)) {
            if (payload === '[DONE]') continue;
            const event = JSON.parse(payload);
            let failed = false;
            for (const chunk of translateEvent(state, event)) {
              send(chunk);
              if (chunk.error) failed = true;
            }
            if (failed) {
              controller.close();
              return;
            }
            if (state.finished) break;
          }
          if (!state.finished) {
            if (state.started) send(finalStreamChunk(state));
            state.finished = true;
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        } catch (error) {
          try {
            controller.error(error);
          } catch {}
        }
      };
      pump();
    }
  });
}

export function applyAnthropicHeaders(headers, config, options = {}) {
  if (!headers || typeof headers !== 'object') return;
  headers['Content-Type'] = 'application/json';
  headers.Accept = options.accept || 'text/event-stream';
  headers['anthropic-version'] = ANTHROPIC_VERSION;
  delete headers.Authorization;
  delete headers.authorization;
  if (typeof config.apiKey === 'string' && config.apiKey) headers['x-api-key'] = config.apiKey;
  else delete headers['x-api-key'];
}

export async function translateAnthropicResponse(upstream, fallbackModel) {
  if (!upstream.ok) return upstream;

  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    let data;
    try {
      data = await upstream.json();
    } catch {
      return new Response(JSON.stringify({ error: { message: 'Provider returned invalid JSON' } }), {
        status: 502,
        headers: { 'content-type': 'application/json' }
      });
    }
    const converted = isPlainObject(data?.error)
      ? { error: data.error }
      : anthropicMessageToOpenAi(data, fallbackModel);
    return new Response(JSON.stringify(converted), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }

  return new Response(translatedStream(upstream, fallbackModel), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}
