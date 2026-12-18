import { createHash } from 'node:crypto';
import { fetchJson, fetchOpenAiModels } from '../../lib/model-catalog.js';
import {
  anthropicEndpoint,
  applyAnthropicHeaders,
  buildAnthropicBody,
  translateAnthropicResponse
} from '../../lib/anthropic.js';

const DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
const CATALOG_TTL_MS = 5 * 60 * 1000;
const catalogCache = new Map();

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: 0, step: 1, description: 'Limit sampling to the K most likely tokens. 0 disables.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum tokens to generate.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line.' },
  { name: 'reasoning_effort', label: 'Reasoning effort', type: 'enum', group: 'Reasoning', options: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Effort level accepted by reasoning models. Supported values vary by model.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object for structured output.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'parallel_tool_calls', label: 'Parallel tool calls', type: 'boolean', group: 'Advanced', description: 'Allow multiple tool calls in one response.' }
];

function addUnique(list, value) {
  if (typeof value === 'string' && value && !list.includes(value)) list.push(value);
}

function modelCapabilities(item) {
  const capabilities = [];
  const input = Array.isArray(item.modalities?.input) ? item.modalities.input : [];
  const output = Array.isArray(item.modalities?.output) ? item.modalities.output : [];

  if (output.includes('text')) addUnique(capabilities, 'completion');
  for (const modality of input) {
    if (modality.startsWith('image/')) addUnique(capabilities, 'vision');
    else if (modality.startsWith('video/')) addUnique(capabilities, 'video');
    else if (modality.startsWith('audio/')) addUnique(capabilities, 'audio');
  }
  if (item.capabilities?.reasoning?.supported === true) addUnique(capabilities, 'reasoning');
  if (item.capabilities?.tools?.supported === true) addUnique(capabilities, 'tools');
  if (item.capabilities?.structured_output === true) addUnique(capabilities, 'structured output');

  return capabilities;
}

function modelParameters(item) {
  const parameters = {};
  if (Number.isFinite(item.limit?.context)) parameters.contextLength = item.limit.context;
  if (Number.isFinite(item.limit?.output)) parameters.maxOutputTokens = item.limit.output;
  const effort = item.capabilities?.reasoning?.effort;
  if (Array.isArray(effort) && effort.length > 0) parameters.reasoningEffort = effort.join(', ');
  if (typeof item.family === 'string' && item.family) parameters.family = item.family;
  if (typeof item.knowledge === 'string' && item.knowledge) parameters.knowledge = item.knowledge;
  if (typeof item.release_date === 'string' && item.release_date) parameters.releaseDate = item.release_date;
  return parameters;
}

function normalizeModel(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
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

function catalogKey(config) {
  return `${config.baseUrl || DEFAULT_BASE_URL}|${config.apiKey ?? ''}`;
}

function rememberCatalog(config, items) {
  const byId = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (typeof item.id === 'string' && item.id) byId.set(item.id, item);
  }
  catalogCache.set(catalogKey(config), { at: Date.now(), byId });
  return byId;
}

function cachedCatalog(config) {
  const entry = catalogCache.get(catalogKey(config));
  if (!entry) return null;
  if (Date.now() - entry.at > CATALOG_TTL_MS) return null;
  return entry.byId;
}

async function catalogForRequest(config, fetchImpl, signal) {
  const cached = cachedCatalog(config);
  if (cached) return cached;
  const items = await fetchOpenAiModels({
    baseUrl: config.baseUrl || DEFAULT_BASE_URL,
    apiKey: config.apiKey || undefined,
    fetchImpl,
    signal
  });
  return rememberCatalog(config, items);
}

function usesMessagesApi(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  if (item.recommended_api === 'messages') return true;
  const api = item.api && typeof item.api === 'object' && !Array.isArray(item.api) ? item.api : null;
  return Boolean(api?.messages) && !api?.['chat-completions'];
}

function messagesBaseUrl(config, item) {
  const declared = typeof item?.api?.messages?.base_url === 'string' ? item.api.messages.base_url.trim() : '';
  if (declared) return declared;
  const url = new URL(config.baseUrl || DEFAULT_BASE_URL);
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (/\/openai\/v1$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/openai\/v1$/, '/anthropic/v1');
  else if (!/\/anthropic\/v1$/.test(url.pathname)) url.pathname = `${url.pathname}/anthropic/v1`;
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

async function listModels({ config, fetchImpl, signal }) {
  const items = await fetchOpenAiModels({
    baseUrl: config.baseUrl || DEFAULT_BASE_URL,
    apiKey: config.apiKey ?? '',
    fetchImpl,
    signal
  });
  rememberCatalog(config, items);
  return items.map(normalizeModel).filter(Boolean);
}

function countTokensUrl(baseUrl) {
  const url = new URL(baseUrl || DEFAULT_BASE_URL);
  const match = url.pathname.replace(/\/+$/, '').match(/^(.*\/inference\/go)(?:\/.*)?$/);
  url.pathname = `${match ? match[1] : url.pathname.replace(/\/+$/, '')}/anthropic/v1/messages/count_tokens`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

const PROBE_TIMEOUT_MS = 15000;
const envelopeCounts = new Map();
const envelopeProbes = new Map();

function countHeaders(config) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${config.apiKey ?? ''}`,
    'User-Agent': 'LittleTavern/0.1.0'
  };
}

async function requestCount({ config, payload, fetchImpl, signal }) {
  const data = await fetchJson(fetchImpl, countTokensUrl(config.baseUrl), {
    method: 'POST',
    headers: countHeaders(config),
    body: JSON.stringify(payload),
    signal
  });

  if (!Number.isFinite(data?.input_tokens)) {
    throw new Error('Token count response did not include input_tokens');
  }
  return data.input_tokens;
}

function envelopeKey(config, model) {
  return `${countTokensUrl(config.baseUrl)}|${model}`;
}

async function measureEnvelope({ config, model, fetchImpl }) {
  return requestCount({
    config,
    payload: { model, messages: [{ role: 'user', content: '' }] },
    fetchImpl,
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
  });
}

function envelopeTokens({ config, model, fetchImpl }) {
  const key = envelopeKey(config, model);
  if (envelopeCounts.has(key)) return Promise.resolve(envelopeCounts.get(key));

  let probe = envelopeProbes.get(key);
  if (!probe) {
    probe = measureEnvelope({ config, model, fetchImpl })
      .then(value => {
        envelopeCounts.set(key, value);
        return value;
      })
      .finally(() => {
        envelopeProbes.delete(key);
      });
    envelopeProbes.set(key, probe);
  }
  return probe;
}

function textContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
}

function toAnthropicMessages(messages) {
  const system = [];
  const result = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const content = textContent(message.content);
    if (message.role === 'system') {
      if (content) system.push(content);
      continue;
    }
    result.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content });
  }
  return { system: system.join('\n\n'), messages: result };
}

async function countTokens({ config, model, text, messages, fetchImpl, signal }) {
  const payload = { model };
  if (typeof text === 'string') {
    payload.messages = [{ role: 'user', content: text }];
  } else {
    const converted = toAnthropicMessages(messages || []);
    if (converted.system) payload.system = converted.system;
    payload.messages = converted.messages;
  }

  const count = requestCount({ config, payload, fetchImpl, signal });
  if (typeof text !== 'string') return count;

  const envelope = envelopeTokens({ config, model, fetchImpl }).catch(() => 0);
  const [value, overhead] = await Promise.all([count, envelope]);
  const content = Math.max(0, value - overhead);
  return text.trim() ? Math.max(1, content) : content;
}

function sessionId(messages) {
  const anchor = Array.isArray(messages)
    ? (messages.find(message => message && message.role !== 'system' && message.role !== 'tool') ?? messages[0])
    : null;
  const source = anchor ? JSON.stringify([anchor.role, anchor.content]) : 'default';
  return `tavern-${createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
}

function openAiBody(body) {
  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages || !messages.some(message => message && typeof message === 'object' && 'reasoning_blocks' in message)) return body;
  return {
    ...body,
    messages: messages.map(message => {
      if (!message || typeof message !== 'object' || !('reasoning_blocks' in message)) return message;
      const next = { ...message };
      delete next.reasoning_blocks;
      return next;
    })
  };
}

function requestHeaders({ messages }) {
  return {
    'User-Agent': 'LittleTavern/0.1.0',
    'x-opencode-session': sessionId(messages)
  };
}

async function request({ config, model, url, headers, body, fetchImpl, signal }) {
  let catalogItem = null;
  try {
    const catalog = await catalogForRequest(config, fetchImpl, signal);
    catalogItem = catalog.get(model) || null;
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
  }

  if (usesMessagesApi(catalogItem)) {
    const defaultMaxTokens = Number.isFinite(catalogItem?.limit?.output) && catalogItem.limit.output > 0
      ? catalogItem.limit.output
      : undefined;
    const converted = buildAnthropicBody(body, { defaultMaxTokens });
    const targetUrl = anthropicEndpoint(messagesBaseUrl(config, catalogItem), 'messages');
    applyAnthropicHeaders(headers, config);
    const upstream = await fetchImpl(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(converted),
      signal,
      redirect: 'error'
    });
    return translateAnthropicResponse(upstream, config.defaultModel || model);
  }

  return fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(openAiBody(body)),
    signal,
    redirect: 'error'
  });
}

export default {
  id: 'opencode-go',
  name: 'OpenCode Go',
  description: 'OpenCode Go subscription over its OpenAI-compatible and Anthropic Messages APIs.',
  reasoningField: 'reasoning_content',
  reasoningPlacement: 'trailing',
  defaultBaseUrl: DEFAULT_BASE_URL,
  baseUrlPlaceholder: DEFAULT_BASE_URL,
  supportsTokenCounting: true,
  supportsModelListing: true,
  supportsLogprobs: false,
  requiresApiKey: true,
  reasoningSignatures: true,
  requestParameters,
  listModels,
  countTokens,
  requestHeaders,
  request
};
