import { createHash } from 'node:crypto';
import { fetchJson } from '../../lib/model-catalog.js';
import { isPlainObject } from '../../lib/objects.js';
import { normalizeOpenAiLogprobs, openAiLogprobsRequest } from '../../lib/logprobs.js';
import { readSseData } from '../../lib/sse.js';

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const PROVIDER_SORTS = new Set(['price', 'throughput', 'latency']);
const MIDDLE_OUT_MODES = new Set(['auto', 'on', 'off']);
const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const REASONING_DETAIL_PREFIX = 'openrouter-detail:';
const REQUEST_PARAMETER_NAMES = [
  'providerSort',
  'providerOrder',
  'providerOnly',
  'providerIgnore',
  'providerQuantizations',
  'maxPricePrompt',
  'maxPriceCompletion',
  'middleOut',
  'disableFallbacks',
  'requireParameters',
  'blockDataCollection',
  'zeroDataRetention',
  'reasoning_effort',
  'reasoning_max_tokens',
  'reasoning_exclude'
];

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: 0, step: 1, description: 'Limit sampling to the K most likely tokens. 0 disables.' },
  { name: 'min_p', label: 'Min P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability relative to the most likely token.' },
  { name: 'top_a', label: 'Top A', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Dynamic sampling threshold based on the top token probability.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'repetition_penalty', label: 'Repetition penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty for repeated tokens. 1 disables.' },
  { name: 'seed', label: 'Seed', type: 'integer', group: 'Sampling', min: 0, max: 2147483647, step: 1, description: 'Best-effort deterministic sampling seed.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum tokens to generate, including reasoning.' },
  { name: 'max_completion_tokens', label: 'Max completion tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum generated tokens for newer models that use this field instead of max tokens.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line.' },
  { name: 'reasoning_effort', label: 'Reasoning effort', type: 'enum', group: 'Reasoning', options: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Effort level accepted by reasoning models. Supported values vary by model.' },
  { name: 'reasoning_max_tokens', label: 'Reasoning max tokens', type: 'integer', group: 'Reasoning', min: 1, step: 1, description: 'Token budget for reasoning. Overrides effort when set.' },
  { name: 'reasoning_exclude', label: 'Hide reasoning output', type: 'boolean', group: 'Reasoning', description: 'Ask OpenRouter to omit reasoning from the response. Reasoning is still billed.' },
  { name: 'providerSort', label: 'Provider sort', type: 'enum', group: 'Routing', options: [
    { value: 'default', label: 'OpenRouter default' },
    { value: 'price', label: 'Lowest price' },
    { value: 'throughput', label: 'Highest throughput' },
    { value: 'latency', label: 'Lowest latency' }
  ], description: 'How OpenRouter orders the providers of the chosen model.' },
  { name: 'providerOrder', label: 'Provider order', type: 'string-list', group: 'Routing', description: 'Provider slugs to try first, one per line.' },
  { name: 'providerOnly', label: 'Only providers', type: 'string-list', group: 'Routing', description: 'Allow only these provider slugs, one per line.' },
  { name: 'providerIgnore', label: 'Ignore providers', type: 'string-list', group: 'Routing', description: 'Skip these provider slugs, one per line.' },
  { name: 'providerQuantizations', label: 'Quantizations', type: 'string-list', group: 'Routing', description: 'Allow only these quantization levels, one per line, such as int4, fp8, or bf16.' },
  { name: 'maxPricePrompt', label: 'Max prompt price', type: 'number', group: 'Routing', min: 0, step: 0.01, description: 'Maximum prompt price in USD per million tokens. 0 leaves it unset.' },
  { name: 'maxPriceCompletion', label: 'Max completion price', type: 'number', group: 'Routing', min: 0, step: 0.01, description: 'Maximum completion price in USD per million tokens. 0 leaves it unset.' },
  { name: 'middleOut', label: 'Middle-out transform', type: 'enum', group: 'Routing', options: [
    { value: 'auto', label: 'Leave OpenRouter default' },
    { value: 'on', label: 'Compress long prompts' },
    { value: 'off', label: 'Do not compress' }
  ], description: 'Compresses prompts that exceed the model context by cutting the middle. Leave on auto to keep an explicit transform from the extra parameters.' },
  { name: 'disableFallbacks', label: 'Disable provider fallbacks', type: 'boolean', group: 'Routing', description: 'Fail instead of retrying on another provider when the chosen one is unavailable.' },
  { name: 'requireParameters', label: 'Require supported parameters', type: 'boolean', group: 'Routing', description: 'Only route to providers that support every parameter in the request.' },
  { name: 'blockDataCollection', label: 'Block data-collecting providers', type: 'boolean', group: 'Privacy', description: 'Route only to providers that do not store request data.' },
  { name: 'zeroDataRetention', label: 'Zero data retention only', type: 'boolean', group: 'Privacy', description: 'Route only to providers that keep no request data.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'parallel_tool_calls', label: 'Parallel tool calls', type: 'boolean', group: 'Advanced', description: 'Allow multiple tool calls in one response.' }
];

function baseUrl(config) {
  const raw = typeof config?.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, '');
}

function requestHeaders() {
  return {
    'User-Agent': 'LittleTavern/0.1.0',
    'X-Title': 'LittleTavern'
  };
}

function catalogHeaders(config) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'LittleTavern/0.1.0',
    'X-Title': 'LittleTavern'
  };
  if (typeof config.apiKey === 'string' && config.apiKey.length > 0) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
}

function addUnique(list, value) {
  if (typeof value === 'string' && value && !list.includes(value)) list.push(value);
}

function formatTokenPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  if (number === -1) return 'variable';
  if (number === 0) return 'free';
  const perMillion = Number((number * 1e6).toFixed(3));
  return `$${perMillion} / M`;
}

function formatRequestPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  if (number === -1) return 'variable';
  if (number === 0) return 'free';
  const rounded = Number(number.toFixed(5));
  return `$${rounded} / request`;
}

function modelCapabilities(item) {
  const capabilities = [];
  const input = Array.isArray(item.architecture?.input_modalities) ? item.architecture.input_modalities : [];
  const output = Array.isArray(item.architecture?.output_modalities) ? item.architecture.output_modalities : [];
  const supported = Array.isArray(item.supported_parameters) ? item.supported_parameters : [];

  if (output.includes('text')) addUnique(capabilities, 'completion');
  for (const modality of input) {
    if (modality === 'image') addUnique(capabilities, 'vision');
    else if (modality === 'video') addUnique(capabilities, 'video');
    else if (modality === 'audio') addUnique(capabilities, 'audio');
  }
  if (item.reasoning || supported.includes('reasoning') || supported.includes('reasoning_effort')) {
    addUnique(capabilities, 'reasoning');
  }
  if (supported.includes('tools')) addUnique(capabilities, 'tools');
  if (supported.includes('structured_outputs')) addUnique(capabilities, 'structured output');

  return capabilities;
}

function modelParameters(item) {
  const parameters = {};
  if (Number.isFinite(item.context_length)) parameters.contextLength = item.context_length;
  if (Number.isFinite(item.top_provider?.max_completion_tokens)) {
    parameters.maxOutputTokens = item.top_provider.max_completion_tokens;
  }

  const pricing = isPlainObject(item.pricing) ? item.pricing : {};
  const promptPrice = formatTokenPrice(pricing.prompt);
  if (promptPrice) parameters.promptPrice = promptPrice;
  const completionPrice = formatTokenPrice(pricing.completion);
  if (completionPrice) parameters.completionPrice = completionPrice;
  const cachedReadPrice = formatTokenPrice(pricing.input_cache_read);
  if (cachedReadPrice) parameters.cachedReadPrice = cachedReadPrice;
  const cachedWritePrice = formatTokenPrice(pricing.input_cache_write);
  if (cachedWritePrice) parameters.cachedWritePrice = cachedWritePrice;
  const requestPrice = formatRequestPrice(pricing.request);
  if (requestPrice) parameters.requestPrice = requestPrice;

  if (Array.isArray(item.reasoning?.supported_efforts) && item.reasoning.supported_efforts.length > 0) {
    parameters.reasoningEffort = item.reasoning.supported_efforts.join(', ');
  }
  if (item.reasoning?.mandatory === true) parameters.reasoningRequired = 'Yes';
  if (typeof item.architecture?.modality === 'string' && item.architecture.modality) {
    parameters.modalities = item.architecture.modality;
  }
  if (typeof item.top_provider?.is_moderated === 'boolean') {
    parameters.moderated = item.top_provider.is_moderated ? 'Yes' : 'No';
  }
  if (typeof item.knowledge_cutoff === 'string' && item.knowledge_cutoff) {
    parameters.knowledgeCutoff = item.knowledge_cutoff;
  }
  if (Number.isFinite(item.created)) {
    const date = new Date(item.created * 1000);
    if (!Number.isNaN(date.getTime())) parameters.created = date.toISOString().slice(0, 10);
  }
  if (typeof item.expiration_date === 'string' && item.expiration_date) {
    parameters.expires = item.expiration_date;
  }
  if (typeof item.canonical_slug === 'string' && item.canonical_slug && item.canonical_slug !== item.id) {
    parameters.canonicalSlug = item.canonical_slug;
  }

  return parameters;
}

function normalizeModel(item) {
  if (!isPlainObject(item)) return null;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (!id) return null;
  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
  return {
    id,
    name,
    capabilities: modelCapabilities(item),
    parameters: modelParameters(item)
  };
}

async function listModels({ config, fetchImpl, signal }) {
  const hasKey = typeof config.apiKey === 'string' && config.apiKey.length > 0;
  const url = new URL(`${baseUrl(config)}/${hasKey ? 'models/user' : 'models'}`);
  url.searchParams.set('sort', 'most-popular');
  url.searchParams.set('endpoints', '/api/v1/chat/completions');

  const data = await fetchJson(fetchImpl, url.toString(), {
    method: 'GET',
    headers: catalogHeaders(config),
    signal
  });

  const items = Array.isArray(data?.data) ? data.data : [];
  return items.map(normalizeModel).filter(Boolean);
}

function sessionId(messages) {
  const anchor = Array.isArray(messages)
    ? (messages.find(message => message && message.role !== 'system' && message.role !== 'tool') ?? messages[0])
    : null;
  const source = anchor ? JSON.stringify([anchor.role, anchor.content]) : 'default';
  return `tavern-${createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
}

function stringList(value) {
  const items = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/\r?\n/) : []);
  return items
    .filter(item => typeof item === 'string' && item.trim())
    .map(item => item.trim());
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function detailText(detail) {
  if (!isPlainObject(detail)) return '';
  if (detail.type === 'reasoning.summary') return typeof detail.summary === 'string' ? detail.summary : '';
  if (detail.type === 'reasoning.text') return typeof detail.text === 'string' ? detail.text : '';
  return '';
}

function encodeReasoningDetail(detail) {
  const payload = { ...detail };
  if (detail.type === 'reasoning.summary') delete payload.summary;
  else if (detail.type === 'reasoning.text') delete payload.text;
  return `${REASONING_DETAIL_PREFIX}${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
}

function decodeReasoningBlock(block) {
  if (!isPlainObject(block)) return null;
  const text = typeof block.text === 'string' ? block.text : '';
  const signature = typeof block.signature === 'string' ? block.signature : '';
  if (signature.startsWith(REASONING_DETAIL_PREFIX)) {
    try {
      const payload = JSON.parse(Buffer.from(signature.slice(REASONING_DETAIL_PREFIX.length), 'base64url').toString('utf8'));
      if (isPlainObject(payload) && typeof payload.type === 'string' && payload.type) {
        if (payload.type === 'reasoning.summary') return { ...payload, summary: text };
        if (payload.type === 'reasoning.text') return { ...payload, text };
        return payload;
      }
    } catch {}
  }
  if (!text && !signature) return null;
  return { type: 'reasoning.text', text, signature: signature || null };
}

function accumulateReasoningDetails(accumulated, details) {
  const appended = [];
  for (const raw of Array.isArray(details) ? details : []) {
    if (!isPlainObject(raw)) continue;
    const detail = { ...raw };
    const lastIndex = accumulated.length - 1;
    const last = lastIndex >= 0 ? accumulated[lastIndex] : null;

    if (detail.type === 'reasoning.text') {
      if (last && last.type === 'reasoning.text' && !last.signature) {
        last.text = (typeof last.text === 'string' ? last.text : '') + (typeof detail.text === 'string' ? detail.text : '');
        if (!last.signature && typeof detail.signature === 'string' && detail.signature) last.signature = detail.signature;
        if (!last.format && detail.format) last.format = detail.format;
        appended.push({ index: lastIndex, visibleText: typeof detail.text === 'string' ? detail.text : '' });
      } else {
        accumulated.push(detail);
        appended.push({ index: accumulated.length - 1, visibleText: typeof detail.text === 'string' ? detail.text : '' });
      }
      continue;
    }

    if (detail.type === 'reasoning.summary') {
      if (last && last.type === 'reasoning.summary') {
        last.summary = (typeof last.summary === 'string' ? last.summary : '') + (typeof detail.summary === 'string' ? detail.summary : '');
        if (!last.format && detail.format) last.format = detail.format;
        appended.push({ index: lastIndex, visibleText: typeof detail.summary === 'string' ? detail.summary : '' });
      } else {
        accumulated.push(detail);
        appended.push({ index: accumulated.length - 1, visibleText: typeof detail.summary === 'string' ? detail.summary : '' });
      }
      continue;
    }

    accumulated.push(detail);
    appended.push({ index: accumulated.length - 1, visibleText: '' });
  }
  return appended;
}

function syntheticChunk(source, index, delta) {
  return {
    id: typeof source?.id === 'string' && source.id ? source.id : 'chatcmpl-openrouter',
    object: typeof source?.object === 'string' && source.object ? source.object : 'chat.completion.chunk',
    created: Number.isFinite(source?.created) ? source.created : Math.floor(Date.now() / 1000),
    model: typeof source?.model === 'string' ? source.model : '',
    choices: [{ index, delta }]
  };
}

function translatedStream(upstream) {
  const encoder = new TextEncoder();
  const accumulated = [];
  return new ReadableStream({
    start(controller) {
      let closed = false;
      const send = payload => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`));
        } catch {}
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {}
      };
      const pump = async () => {
        try {
          let failed = false;
          for await (const payload of readSseData(upstream.body, () => send(syntheticChunk({}, 0, {})))) {
            if (payload === '[DONE]') break;
            let parsed;
            try {
              parsed = JSON.parse(payload);
            } catch {
              send(payload);
              continue;
            }
            if (!isPlainObject(parsed)) {
              send(payload);
              continue;
            }
            if (parsed.error) {
              send(parsed);
              failed = true;
              break;
            }
            const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
            const delta = isPlainObject(choice?.delta)
              ? choice.delta
              : (isPlainObject(choice?.message) ? choice.message : null);
            if (delta && Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0) {
              const appended = accumulateReasoningDetails(accumulated, delta.reasoning_details);
              delete delta.reasoning_details;
              delete delta.reasoning;
              delete delta.reasoning_content;
              const index = Number.isInteger(choice.index) ? choice.index : 0;
              for (const item of appended) {
                if (item.visibleText) {
                  send(syntheticChunk(parsed, index, { reasoning: item.visibleText, reasoning_block: item.index }));
                }
              }
              send(parsed);
            } else {
              send(parsed);
            }
          }
          if (!failed) {
            for (let index = 0; index < accumulated.length; index += 1) {
              send(syntheticChunk({}, 0, {
                reasoning_signature: encodeReasoningDetail(accumulated[index]),
                reasoning_block: index
              }));
            }
            send('[DONE]');
          }
          finish();
        } catch (error) {
          closed = true;
          try {
            controller.error(error);
          } catch {}
        }
      };
      pump();
    }
  });
}

async function translateJsonResponse(upstream) {
  const text = await upstream.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Response(text, { status: upstream.status, headers: { 'content-type': 'application/json' } });
  }
  if (!isPlainObject(parsed)) {
    return new Response(text, { status: upstream.status, headers: { 'content-type': 'application/json' } });
  }
  const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
  const message = isPlainObject(choice?.message) ? choice.message : null;
  if (message && Array.isArray(message.reasoning_details) && message.reasoning_details.length > 0) {
    const blocks = [];
    for (const detail of message.reasoning_details) {
      if (!isPlainObject(detail)) continue;
      blocks.push({ text: detailText(detail), signature: encodeReasoningDetail(detail) });
    }
    if (blocks.length > 0) {
      message.reasoning_blocks = blocks;
      delete message.reasoning_details;
      delete message.reasoning;
      delete message.reasoning_content;
    }
  }
  return new Response(JSON.stringify(parsed), { status: upstream.status, headers: { 'content-type': 'application/json' } });
}

async function request({ url, headers, body, fetchImpl, signal }) {
  const upstream = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
    redirect: 'error'
  });
  if (!upstream.ok) return upstream;
  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) return translateJsonResponse(upstream);
  return new Response(translatedStream(upstream), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}

function prepareRequest({ body, messages }) {
  const provider = isPlainObject(body.provider) ? { ...body.provider } : {};

  if (body.disableFallbacks === true) provider.allow_fallbacks = false;
  if (body.requireParameters === true) provider.require_parameters = true;
  if (body.blockDataCollection === true) provider.data_collection = 'deny';
  if (body.zeroDataRetention === true) provider.zdr = true;

  const sort = typeof body.providerSort === 'string' ? body.providerSort.trim().toLowerCase() : '';
  if (sort === 'default') delete provider.sort;
  else if (PROVIDER_SORTS.has(sort)) provider.sort = sort;

  const order = stringList(body.providerOrder);
  if (order.length > 0) provider.order = order;
  const only = stringList(body.providerOnly);
  if (only.length > 0) provider.only = only;
  const ignore = stringList(body.providerIgnore);
  if (ignore.length > 0) provider.ignore = ignore;
  const quantizations = stringList(body.providerQuantizations);
  if (quantizations.length > 0) provider.quantizations = quantizations;

  const maxPricePrompt = positiveNumber(body.maxPricePrompt);
  const maxPriceCompletion = positiveNumber(body.maxPriceCompletion);
  if (maxPricePrompt !== null || maxPriceCompletion !== null) {
    provider.max_price = {
      ...(isPlainObject(provider.max_price) ? provider.max_price : {}),
      ...(maxPricePrompt === null ? {} : { prompt: maxPricePrompt }),
      ...(maxPriceCompletion === null ? {} : { completion: maxPriceCompletion })
    };
  }

  if (Object.keys(provider).length > 0) body.provider = provider;
  else delete body.provider;

  const reasoning = isPlainObject(body.reasoning) ? { ...body.reasoning } : {};
  const effort = typeof body.reasoning_effort === 'string' ? body.reasoning_effort.trim() : '';
  if (REASONING_EFFORTS.has(effort)) reasoning.effort = effort;
  const maxTokens = positiveNumber(body.reasoning_max_tokens);
  if (maxTokens !== null) {
    reasoning.max_tokens = Math.floor(maxTokens);
    delete reasoning.effort;
  }
  if (body.reasoning_exclude === true) reasoning.exclude = true;
  else if (body.reasoning_exclude === false) delete reasoning.exclude;
  if (Object.keys(reasoning).length > 0) body.reasoning = reasoning;
  else delete body.reasoning;

  const middleOut = typeof body.middleOut === 'string' ? body.middleOut.trim() : '';
  if (MIDDLE_OUT_MODES.has(middleOut)) {
    if (middleOut === 'on') body.transforms = ['middle-out'];
    else if (middleOut === 'off') body.transforms = [];
  }

  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      if (!isPlainObject(message)) continue;
      const blocks = Array.isArray(message.reasoning_blocks) ? message.reasoning_blocks : null;
      delete message.reasoning_blocks;
      if (message.role !== 'assistant') continue;
      if (blocks && blocks.length > 0) {
        const details = blocks.map(decodeReasoningBlock).filter(Boolean);
        if (details.length > 0) message.reasoning_details = details;
      }
    }
  }

  if (!body.session_id) body.session_id = sessionId(messages);

  for (const name of REQUEST_PARAMETER_NAMES) delete body[name];
}

export default {
  id: 'openrouter',
  name: 'OpenRouter',
  description: 'One API for hundreds of models with provider routing, live pricing, and failover.',
  reasoningField: 'reasoning',
  reasoningPlacement: 'all',
  defaultBaseUrl: DEFAULT_BASE_URL,
  baseUrlPlaceholder: DEFAULT_BASE_URL,
  apiKeyPlaceholder: 'sk-or-v1-...',
  supportsTokenCounting: false,
  supportsModelListing: true,
  supportsLogprobs: true,
  requiresApiKey: true,
  reasoningSignatures: true,
  requestParameters,
  listModels,
  requestHeaders,
  prepareRequest,
  request,
  logprobsRequest: openAiLogprobsRequest,
  normalizeLogprobs: normalizeOpenAiLogprobs
};
