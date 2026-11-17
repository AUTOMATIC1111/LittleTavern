import { loadSettings, saveSettings } from './settings.js';
import { getBackend, normalizeBackendId } from './backends.js';
import { describeFetchError, upstreamErrorMessage } from './net.js';

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_PROVIDERS = 32;
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  '[fd00:ec2::254]',
  'fd00:ec2::254'
]);

export class ProviderInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderInputError';
  }
}

export class ProviderConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderConfigError';
  }
}

export class ProviderResponseError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'ProviderResponseError';
    this.status = status;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertProviderId(id) {
  if (typeof id !== 'string' || !PROVIDER_ID.test(id)) {
    throw new ProviderInputError('Provider id must use lowercase letters, numbers, and hyphens');
  }
}

function validateBaseUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw new ProviderInputError('baseUrl is required');
  if (raw.length > 2048) throw new ProviderInputError('baseUrl is too long');

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderInputError('baseUrl must be a valid URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProviderInputError('baseUrl must use http or https');
  }
  if (url.username || url.password) throw new ProviderInputError('baseUrl must not contain credentials');
  if (url.search || url.hash) throw new ProviderInputError('baseUrl must not contain a query or fragment');
  if (BLOCKED_HOSTS.has(url.hostname.toLowerCase())) throw new ProviderInputError('baseUrl host is not allowed');

  return raw.replace(/\/+$/, '');
}

function validateApiKey(value) {
  const key = String(value).trim();
  if (key.length > 8192) throw new ProviderInputError('apiKey is too long');
  if (/[\r\n]/.test(key)) throw new ProviderInputError('apiKey contains a line break');
  return key;
}

function validateModel(value) {
  const model = String(value ?? '').trim();
  if (model.length > 200) throw new ProviderInputError('Model name is too long');
  if (/[\u0000-\u001f]/.test(model)) throw new ProviderInputError('Model name contains control characters');
  return model;
}

function validateTimeout(value) {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout < 0 || timeout > 600000) {
    throw new ProviderInputError('timeoutMs must be between 0 and 600000');
  }
  return Math.floor(timeout);
}

function validateParams(value) {
  if (!isPlainObject(value)) throw new ProviderInputError('params must be an object');
  return { ...value };
}

function validateLogprobs(value) {
  if (value === undefined || value === null) return 0;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 0 || count > 20) {
    throw new ProviderInputError('logprobs must be an integer between 0 and 20');
  }
  return count;
}

function validateMessages(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ProviderInputError('messages must be a non-empty array');
  }
  return value.map((message, index) => {
    if (!isPlainObject(message)) throw new ProviderInputError(`messages[${index}] must be an object`);
    if (typeof message.role !== 'string' || !message.role.trim()) {
      throw new ProviderInputError(`messages[${index}].role is required`);
    }
    const content = message.content;
    if (content !== null && typeof content !== 'string' && !Array.isArray(content)) {
      throw new ProviderInputError(`messages[${index}].content must be a string, array, or null`);
    }
    if (message.role === 'tool' && (typeof message.tool_call_id !== 'string' || !message.tool_call_id)) {
      throw new ProviderInputError(`messages[${index}].tool_call_id is required for tool messages`);
    }
    if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) {
      throw new ProviderInputError(`messages[${index}].tool_calls must be an array`);
    }
    return message;
  });
}

function validateTools(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new ProviderInputError('tools must be an array');
  if (value.length > 128) throw new ProviderInputError('At most 128 tools are supported');

  return value.map((tool, index) => {
    if (!isPlainObject(tool)) throw new ProviderInputError(`tools[${index}] must be an object`);
    if (tool.type !== 'function') throw new ProviderInputError(`tools[${index}].type must be "function"`);
    if (!isPlainObject(tool.function)) throw new ProviderInputError(`tools[${index}].function is required`);

    const name = typeof tool.function.name === 'string' ? tool.function.name.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
      throw new ProviderInputError(`tools[${index}].function.name is invalid`);
    }
    const description = tool.function.description === undefined ? '' : String(tool.function.description);
    const parameters = tool.function.parameters === undefined
      ? { type: 'object', properties: {} }
      : tool.function.parameters;
    if (!isPlainObject(parameters)) {
      throw new ProviderInputError(`tools[${index}].function.parameters must be an object`);
    }

    return {
      type: 'function',
      function: { name, description, parameters }
    };
  });
}

function validateToolChoice(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    if (!['auto', 'none', 'required'].includes(value)) {
      throw new ProviderInputError('tool_choice must be auto, none, or required');
    }
    return value;
  }
  if (isPlainObject(value)) return value;
  throw new ProviderInputError('tool_choice must be a string or object');
}

function publicProvider(id, config) {
  return {
    id,
    type: normalizeBackendId(config.type),
    baseUrl: config.baseUrl || '',
    defaultModel: config.defaultModel || '',
    defaultParams: isPlainObject(config.defaultParams) ? config.defaultParams : {},
    timeoutMs: Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS,
    hasApiKey: typeof config.apiKey === 'string' && config.apiKey.length > 0
  };
}

function providerList(settings) {
  const providers = isPlainObject(settings.providers) ? settings.providers : {};
  const entries = Object.entries(providers)
    .filter(([id, config]) => PROVIDER_ID.test(id) && isPlainObject(config))
    .map(([id, config]) => publicProvider(id, config));
  const configuredDefault = typeof settings.defaultProvider === 'string' ? settings.defaultProvider : null;
  const defaultProvider = entries.some(provider => provider.id === configuredDefault)
    ? configuredDefault
    : (entries[0]?.id ?? null);
  return { providers: entries, defaultProvider };
}

export async function listProviders(user) {
  return providerList(await loadSettings(user));
}

export async function saveProvider(user, id, input) {
  assertProviderId(id);
  if (!isPlainObject(input)) throw new ProviderInputError('Provider config must be an object');

  const settings = await loadSettings(user);
  const providers = isPlainObject(settings.providers) ? settings.providers : {};
  if (!isPlainObject(providers[id]) && Object.keys(providers).length >= MAX_PROVIDERS) {
    throw new ProviderInputError(`At most ${MAX_PROVIDERS} providers are supported`);
  }

  const existing = isPlainObject(providers[id]) ? providers[id] : {};
  const next = { ...existing };

  const requestedType = input.type !== undefined ? input.type : (existing.type ?? 'generic');
  const type = normalizeBackendId(requestedType);
  const backend = await getBackend(user, type);
  if (!backend) throw new ProviderInputError(`Unknown backend type: ${type}`);
  next.type = type;
  delete next.reasoningField;

  if (input.baseUrl !== undefined) next.baseUrl = validateBaseUrl(input.baseUrl);
  if (input.defaultModel !== undefined) next.defaultModel = validateModel(input.defaultModel);
  if (input.defaultParams !== undefined) next.defaultParams = validateParams(input.defaultParams);
  if (input.timeoutMs !== undefined) next.timeoutMs = validateTimeout(input.timeoutMs);
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) next.apiKey = validateApiKey(input.apiKey);
  if (input.clearApiKey === true) delete next.apiKey;

  if (!next.baseUrl) throw new ProviderInputError('baseUrl is required');

  providers[id] = next;
  settings.providers = providers;

  const hasDefault = typeof settings.defaultProvider === 'string' && isPlainObject(providers[settings.defaultProvider]);
  if (input.makeDefault === true || !hasDefault) settings.defaultProvider = id;

  await saveSettings(user, settings);
  return publicProvider(id, next);
}

export async function deleteProvider(user, id) {
  assertProviderId(id);

  const settings = await loadSettings(user);
  const providers = isPlainObject(settings.providers) ? settings.providers : {};
  if (!isPlainObject(providers[id])) throw new ProviderInputError('Unknown provider');

  delete providers[id];
  settings.providers = providers;

  if (settings.defaultProvider === id) {
    const nextId = Object.keys(providers).find(candidate => isPlainObject(providers[candidate]));
    settings.defaultProvider = nextId ?? null;
  }

  await saveSettings(user, settings);
  return providerList(settings);
}

async function providerTestConfig(user, id, input) {
  assertProviderId(id);
  if (input !== undefined && !isPlainObject(input)) {
    throw new ProviderInputError('Provider config must be an object');
  }

  const settings = await loadSettings(user);
  const providers = isPlainObject(settings.providers) ? settings.providers : {};
  const existing = isPlainObject(providers[id]) ? providers[id] : {};
  const next = { ...existing };
  const payload = input || {};

  const requestedType = payload.type !== undefined ? payload.type : (existing.type ?? 'generic');
  const type = normalizeBackendId(requestedType);
  const backend = await getBackend(user, type);
  if (!backend) throw new ProviderInputError(`Unknown backend type: ${type}`);
  next.type = type;
  delete next.reasoningField;

  if (payload.baseUrl !== undefined) next.baseUrl = validateBaseUrl(payload.baseUrl);
  if (payload.defaultModel !== undefined) next.defaultModel = validateModel(payload.defaultModel);
  if (payload.defaultParams !== undefined) next.defaultParams = validateParams(payload.defaultParams);
  if (payload.timeoutMs !== undefined) next.timeoutMs = validateTimeout(payload.timeoutMs);
  if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) next.apiKey = validateApiKey(payload.apiKey);
  if (payload.clearApiKey === true) delete next.apiKey;

  if (!next.baseUrl) throw new ProviderInputError('baseUrl is required');

  return { id, config: next, backend };
}

function publicModel(model) {
  if (!isPlainObject(model)) return null;
  const id = typeof model.id === 'string' ? model.id.trim() : '';
  if (!id) return null;
  const capabilities = Array.isArray(model.capabilities)
    ? model.capabilities.filter(capability => typeof capability === 'string')
    : [];
  return {
    id,
    name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : id,
    capabilities,
    parameters: isPlainObject(model.parameters) ? { ...model.parameters } : {}
  };
}

async function runBackendTask(config, options, task) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new ProviderConfigError('No fetch implementation is available');

  const timeoutMs = options.timeoutMs ?? (Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs) : null;
  const onAbort = () => controller.abort();

  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    try {
      return await task({ fetchImpl, signal: controller.signal });
    } catch (error) {
      if (timedOut) throw new ProviderResponseError('Provider request timed out');
      if (error?.name === 'AbortError') throw new ProviderResponseError('Provider request was aborted');
      throw error;
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
  }
}

export async function listProviderModels(user, id, input, options = {}) {
  const { config, backend } = await providerTestConfig(user, id, input);
  if (typeof backend.listModels !== 'function') {
    throw new ProviderConfigError(`Backend "${backend.name}" does not list models`);
  }

  try {
    return await runBackendTask(config, options, async ({ fetchImpl, signal }) => {
      const listed = await backend.listModels({ config, fetchImpl, signal });
      const models = (Array.isArray(listed) ? listed : []).map(publicModel).filter(Boolean);
      return { provider: id, backend: backend.id, models };
    });
  } catch (error) {
    if (error instanceof ProviderInputError || error instanceof ProviderConfigError || error instanceof ProviderResponseError) {
      throw error;
    }
    throw new ProviderResponseError(describeFetchError(error));
  }
}

export async function testProviderConnection(user, id, input, options = {}) {
  const { config, backend } = await providerTestConfig(user, id, input);

  try {
    return await runBackendTask(config, options, async ({ fetchImpl, signal }) => {
      let models = [];
      if (typeof backend.listModels === 'function') {
        const listed = await backend.listModels({ config, fetchImpl, signal });
        models = (Array.isArray(listed) ? listed : []).map(publicModel).filter(Boolean);
      }

      const requestedModel = config.defaultModel || '';
      let model = models.find(item => item.id === requestedModel || item.name === requestedModel) || null;
      if (!model && requestedModel) {
        model = { id: requestedModel, name: requestedModel, capabilities: [], parameters: {} };
      }
      if (!model && models.length > 0) model = models[0];

      const tokenCounting = {
        supported: Boolean(backend.supportsTokenCounting && typeof backend.countTokens === 'function')
      };
      if (tokenCounting.supported) {
        try {
          const count = await backend.countTokens({
            config,
            model: model ? model.id : requestedModel,
            text: 'Test connection',
            fetchImpl,
            signal
          });
          tokenCounting.ok = Number.isFinite(count);
          tokenCounting.count = Number.isFinite(count) ? Math.floor(count) : null;
        } catch (error) {
          tokenCounting.ok = false;
          tokenCounting.error = describeFetchError(error);
        }
      }

      return {
        provider: id,
        backend: backend.id,
        requestedModel,
        model,
        models,
        tokenCounting
      };
    });
  } catch (error) {
    if (error instanceof ProviderInputError || error instanceof ProviderConfigError || error instanceof ProviderResponseError) {
      throw error;
    }
    throw new ProviderResponseError(describeFetchError(error));
  }
}

async function selectProvider(user, providerId) {
  const settings = await loadSettings(user);
  const providers = isPlainObject(settings.providers) ? settings.providers : {};
  const available = Object.keys(providers).filter(id => PROVIDER_ID.test(id) && isPlainObject(providers[id]));

  if (available.length === 0) throw new ProviderInputError('No provider is configured');

  let id = typeof providerId === 'string' && providerId.trim() ? providerId.trim() : null;
  if (!id) {
    const preferred = typeof settings.defaultProvider === 'string' ? settings.defaultProvider : null;
    id = preferred && available.includes(preferred) ? preferred : available[0];
  }
  if (!available.includes(id)) throw new ProviderInputError('Unknown provider');

  const config = providers[id];
  const backend = await getBackend(user, config.type);
  if (!backend) {
    throw new ProviderConfigError(`Unsupported backend type: ${normalizeBackendId(config.type)}`);
  }
  if (!config.baseUrl) throw new ProviderConfigError(`Provider "${id}" has no baseUrl`);

  return { id, config, backend };
}

function buildHeaders(config, extraHeaders) {
  const headers = {
    ...(isPlainObject(extraHeaders) ? extraHeaders : {}),
    'Content-Type': 'application/json',
    Accept: 'text/event-stream'
  };
  if (typeof config.apiKey === 'string' && config.apiKey.length > 0) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
}

async function backendRequestHeaders(backend, context) {
  if (typeof backend.requestHeaders !== 'function') return null;

  const headers = await backend.requestHeaders(context);
  if (!isPlainObject(headers)) return null;

  const safe = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    safe[name] = String(value);
  }
  return safe;
}

function mapReasoningFields(messages, field) {
  const target = field === 'reasoning' ? 'reasoning' : field === 'reasoning_content' ? 'reasoning_content' : null;

  return messages.map(message => {
    const next = { ...message };
    const reasoning = typeof message.reasoning_content === 'string'
      ? message.reasoning_content
      : (typeof message.reasoning === 'string' ? message.reasoning : '');

    delete next.reasoning_content;
    delete next.reasoning;

    if (target && message.role === 'assistant' && reasoning) {
      next[target] = reasoning;
    }

    return next;
  });
}

function ssePayload(line) {
  if (!line.startsWith('data:')) return null;
  const value = line.slice(5).trim();
  return value || null;
}

async function* readSseData(body) {
  if (!body) return;

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        const payload = ssePayload(line);
        if (payload !== null) yield payload;
      }
    }

    buffer += decoder.decode();
    const payload = ssePayload(buffer.replace(/\r$/, ''));
    if (payload !== null) yield payload;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function parsePayload(payload) {
  try {
    const parsed = JSON.parse(payload);
    if (!isPlainObject(parsed)) throw new Error('Not an object');
    return parsed;
  } catch {
    throw new ProviderResponseError('Provider sent malformed stream data');
  }
}

async function readErrorBody(upstream) {
  try {
    const text = await upstream.text();
    return text.trim();
  } catch {
    return '';
  }
}

async function* parseJsonCompletion(upstream, backend) {
  let parsed;
  try {
    parsed = JSON.parse(await upstream.text());
  } catch {
    throw new ProviderResponseError('Provider returned invalid JSON');
  }
  if (!isPlainObject(parsed)) throw new ProviderResponseError('Provider returned invalid JSON');
        if (parsed.error) throw new ProviderResponseError(upstreamErrorMessage(parsed.error));

  const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
  const message = isPlainObject(choice?.message) ? choice.message : {};
  const content = message.content;
  if (typeof content === 'string' && content) yield { type: 'delta', text: content };
  const reasoning = typeof message.reasoning_content === 'string'
    ? message.reasoning_content
    : (typeof message.reasoning === 'string' ? message.reasoning : '');
  if (reasoning) yield { type: 'reasoning', text: reasoning };
  if (Array.isArray(message.tool_calls)) {
    for (let index = 0; index < message.tool_calls.length; index += 1) {
      const call = message.tool_calls[index];
      if (!isPlainObject(call)) continue;
      const fn = isPlainObject(call.function) ? call.function : {};
      yield {
        type: 'tool_call',
        index,
        id: typeof call.id === 'string' ? call.id : '',
        name: typeof fn.name === 'string' ? fn.name : '',
        argumentsDelta: typeof fn.arguments === 'string' ? fn.arguments : ''
      };
    }
  }
  const logprobs = typeof backend?.normalizeLogprobs === 'function' ? backend.normalizeLogprobs(choice) : [];
  if (Array.isArray(logprobs) && logprobs.length > 0) yield { type: 'logprobs', tokens: logprobs };
  if (parsed.usage) yield { type: 'usage', usage: parsed.usage };

  const done = { type: 'done', finishReason: choice?.finish_reason ?? null, usage: parsed.usage ?? null };
  if (isPlainObject(parsed.timings)) done.timings = parsed.timings;
  if (typeof parsed.model === 'string' && parsed.model) done.model = parsed.model;
  yield done;
}

export async function* streamGenerate(user, input, options = {}) {
  if (!isPlainObject(input)) throw new ProviderInputError('Request body must be an object');

  const { id, config, backend } = await selectProvider(user, input.provider);
  const model = validateModel(input.model !== undefined ? input.model : (config.defaultModel || ''));
  const messages = validateMessages(input.messages);
  const params = input.params === undefined ? {} : validateParams(input.params);
  const tools = validateTools(input.tools);
  const toolChoice = validateToolChoice(input.tool_choice);
  const logprobsCount = validateLogprobs(input.logprobs);
  const logprobsParams = logprobsCount > 0 && backend.supportsLogprobs && typeof backend.logprobsRequest === 'function'
    ? backend.logprobsRequest(logprobsCount)
    : {};
  const reasoningField = backend.reasoningField || 'none';
  const providerMessages = mapReasoningFields(messages, reasoningField);
  const extraHeaders = await backendRequestHeaders(backend, {
    provider: id,
    config,
    model,
    messages: providerMessages
  });
  const streamOptions = isPlainObject(params.stream_options)
    ? params.stream_options
    : (isPlainObject(config.defaultParams?.stream_options) ? config.defaultParams.stream_options : {});
  const body = {
    ...(isPlainObject(config.defaultParams) ? config.defaultParams : {}),
    ...params,
    ...logprobsParams,
    model,
    messages: providerMessages,
    stream: true,
    stream_options: { ...streamOptions, include_usage: true }
  };
  if (tools && tools.length > 0) body.tools = tools;
  if (toolChoice !== undefined) body.tool_choice = toolChoice;

  const endpoint = `${validateBaseUrl(config.baseUrl)}/chat/completions`;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new ProviderConfigError('No fetch implementation is available');

  const timeoutMs = options.timeoutMs ?? (Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs) : null;
  const onAbort = () => controller.abort();

  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    let upstream;
    try {
      upstream = await fetchImpl(endpoint, {
        method: 'POST',
        headers: buildHeaders(config, extraHeaders),
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error'
      });
    } catch (error) {
      if (timedOut) throw new ProviderResponseError('Provider request timed out');
      if (error?.name === 'AbortError') throw new ProviderResponseError('Provider request was aborted');
      throw new ProviderResponseError(`Provider request failed: ${describeFetchError(error)}`);
    }

    if (!upstream.ok) {
      const detail = await readErrorBody(upstream);
      throw new ProviderResponseError(upstreamErrorMessage(detail) || `HTTP ${upstream.status}`, upstream.status);
    }

    yield { type: 'start', provider: id, model };

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      yield* parseJsonCompletion(upstream, backend);
      return;
    }

    let finishReason = null;
    let usage = null;
    let timings = null;
    let responseModel = null;

    try {
      for await (const payload of readSseData(upstream.body)) {
        if (payload === '[DONE]') break;
        const parsed = parsePayload(payload);
  if (parsed.error) throw new ProviderResponseError(upstreamErrorMessage(parsed.error));

        if (typeof parsed.model === 'string' && parsed.model) responseModel = parsed.model;
        if (isPlainObject(parsed.timings)) timings = parsed.timings;

        const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
        if (choice) {
          const delta = isPlainObject(choice.delta) ? choice.delta : (isPlainObject(choice.message) ? choice.message : {});
          if (typeof delta.content === 'string' && delta.content) {
            yield { type: 'delta', text: delta.content };
          }
          const reasoning = typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
          if (reasoning) yield { type: 'reasoning', text: reasoning };
          if (Array.isArray(delta.tool_calls)) {
            for (const call of delta.tool_calls) {
              if (!isPlainObject(call)) continue;
              const fn = isPlainObject(call.function) ? call.function : {};
              yield {
                type: 'tool_call',
                index: Number.isInteger(call.index) ? call.index : 0,
                id: typeof call.id === 'string' ? call.id : '',
                name: typeof fn.name === 'string' ? fn.name : '',
                argumentsDelta: typeof fn.arguments === 'string' ? fn.arguments : ''
              };
            }
          }
          if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
          const logprobs = typeof backend.normalizeLogprobs === 'function' ? backend.normalizeLogprobs(choice, parsed) : [];
          if (Array.isArray(logprobs) && logprobs.length > 0) {
            const isReasoning = !(typeof delta.content === 'string' && delta.content);
            yield { type: 'logprobs', tokens: logprobs.map(token => ({ ...token, reasoning: isReasoning })) };
          }
        }

        if (parsed.usage) {
          usage = parsed.usage;
          yield { type: 'usage', usage };
        }
      }
    } catch (error) {
      if (timedOut) throw new ProviderResponseError('Provider request timed out');
      if (error?.name === 'AbortError') throw new ProviderResponseError('Provider request was aborted');
      throw error;
    }

    const done = { type: 'done', finishReason, usage };
    if (timings) done.timings = timings;
    if (responseModel) done.model = responseModel;
    yield done;
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
  }
}

export async function countTokens(user, input, options = {}) {
  if (!isPlainObject(input)) throw new ProviderInputError('Request body must be an object');

  const { id, config, backend } = await selectProvider(user, input.provider);
  if (!backend.supportsTokenCounting || typeof backend.countTokens !== 'function') {
    throw new ProviderConfigError(`Backend "${backend.name}" does not support token counting`);
  }

  const hasText = input.text !== undefined;
  const hasMessages = input.messages !== undefined;
  if (hasText === hasMessages) {
    throw new ProviderInputError('Provide either text or messages');
  }

  let text = null;
  let messages = null;
  if (hasText) {
    if (typeof input.text !== 'string') throw new ProviderInputError('text must be a string');
    if (input.text.length > 4_000_000) throw new ProviderInputError('text is too long');
    text = input.text;
  } else {
    messages = validateMessages(input.messages);
  }

  if (input.addSpecial !== undefined && typeof input.addSpecial !== 'boolean') {
    throw new ProviderInputError('addSpecial must be a boolean');
  }

  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new ProviderConfigError('No fetch implementation is available');

  const timeoutMs = options.timeoutMs ?? (Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs) : null;
  const onAbort = () => controller.abort();

  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    let count;
    try {
      count = await backend.countTokens({
        config,
        model: validateModel(input.model !== undefined ? input.model : (config.defaultModel || '')),
        text,
        messages,
        addSpecial: input.addSpecial,
        fetchImpl,
        signal: controller.signal
      });
    } catch (error) {
      if (timedOut) throw new ProviderResponseError('Token counting timed out');
      if (error?.name === 'AbortError') throw new ProviderResponseError('Token counting was aborted');
      if (error instanceof ProviderInputError || error instanceof ProviderConfigError || error instanceof ProviderResponseError) {
        throw error;
      }
      throw new ProviderResponseError(describeFetchError(error));
    }

    if (!Number.isFinite(count) || count < 0) {
      throw new ProviderResponseError('Backend returned an invalid token count');
    }

    return {
      provider: id,
      backend: backend.id,
      model: validateModel(input.model !== undefined ? input.model : (config.defaultModel || '')),
      count: Math.floor(count)
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
  }
}
