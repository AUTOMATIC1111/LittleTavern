import { loadSettings, saveSettings } from './settings.js';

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
    return message;
  });
}

function publicProvider(id, config) {
  return {
    id,
    type: config.type || 'openai',
    baseUrl: config.baseUrl || '',
    defaultModel: config.defaultModel || '',
    defaultParams: isPlainObject(config.defaultParams) ? config.defaultParams : {},
    timeoutMs: Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS,
    reasoningField: config.reasoningField || 'reasoning_content',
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

  if (input.type !== undefined) {
    if (input.type !== 'openai') throw new ProviderInputError('Only the openai provider type is supported');
    next.type = 'openai';
  }
  if (input.baseUrl !== undefined) next.baseUrl = validateBaseUrl(input.baseUrl);
  if (input.defaultModel !== undefined) next.defaultModel = validateModel(input.defaultModel);
  if (input.defaultParams !== undefined) next.defaultParams = validateParams(input.defaultParams);
  if (input.timeoutMs !== undefined) next.timeoutMs = validateTimeout(input.timeoutMs);
  if (input.reasoningField !== undefined) {
    const reasoningField = String(input.reasoningField);
    if (!['none', 'reasoning_content', 'reasoning'].includes(reasoningField)) {
      throw new ProviderInputError('reasoningField must be none, reasoning_content, or reasoning');
    }
    next.reasoningField = reasoningField;
  }
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) next.apiKey = validateApiKey(input.apiKey);
  if (input.clearApiKey === true) delete next.apiKey;

  if (!next.type) next.type = 'openai';
  if (!next.reasoningField) next.reasoningField = 'reasoning_content';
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
  if (config.type && config.type !== 'openai') {
    throw new ProviderConfigError(`Unsupported provider type: ${config.type}`);
  }
  if (!config.baseUrl) throw new ProviderConfigError(`Provider "${id}" has no baseUrl`);

  return { id, config };
}

function buildHeaders(config) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream'
  };
  if (typeof config.apiKey === 'string' && config.apiKey.length > 0) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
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

function errorMessage(error) {
  if (typeof error === 'string') return error;
  if (isPlainObject(error) && typeof error.message === 'string') return error.message;
  return 'Provider error';
}

async function readErrorBody(upstream) {
  try {
    const text = await upstream.text();
    return text.trim().slice(0, 500);
  } catch {
    return '';
  }
}

async function* parseJsonCompletion(upstream) {
  let parsed;
  try {
    parsed = JSON.parse(await upstream.text());
  } catch {
    throw new ProviderResponseError('Provider returned invalid JSON');
  }
  if (!isPlainObject(parsed)) throw new ProviderResponseError('Provider returned invalid JSON');
  if (parsed.error) throw new ProviderResponseError(errorMessage(parsed.error));

  const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
  const content = choice?.message?.content;
  if (typeof content === 'string' && content) yield { type: 'delta', text: content };
  if (parsed.usage) yield { type: 'usage', usage: parsed.usage };
  yield { type: 'done', finishReason: choice?.finish_reason ?? null, usage: parsed.usage ?? null };
}

export async function* streamGenerate(user, input, options = {}) {
  if (!isPlainObject(input)) throw new ProviderInputError('Request body must be an object');

  const { id, config } = await selectProvider(user, input.provider);
  const model = validateModel(input.model || config.defaultModel || '');
  if (!model) throw new ProviderInputError('A model is required');
  const messages = validateMessages(input.messages);
  const params = input.params === undefined ? {} : validateParams(input.params);
  const reasoningField = config.reasoningField || 'reasoning_content';
  const providerMessages = mapReasoningFields(messages, reasoningField);
  const body = {
    ...(isPlainObject(config.defaultParams) ? config.defaultParams : {}),
    ...params,
    model,
    messages: providerMessages,
    stream: true
  };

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
        headers: buildHeaders(config),
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error'
      });
    } catch (error) {
      if (timedOut) throw new ProviderResponseError('Provider request timed out');
      if (error?.name === 'AbortError') throw new ProviderResponseError('Provider request was aborted');
      throw new ProviderResponseError(`Provider request failed: ${error?.message || 'unknown error'}`);
    }

    if (!upstream.ok) {
      const detail = await readErrorBody(upstream);
      throw new ProviderResponseError(`Provider returned ${upstream.status}${detail ? `: ${detail}` : ''}`, upstream.status);
    }

    yield { type: 'start', provider: id, model };

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      yield* parseJsonCompletion(upstream);
      return;
    }

    let finishReason = null;
    let usage = null;

    try {
      for await (const payload of readSseData(upstream.body)) {
        if (payload === '[DONE]') break;
        const parsed = parsePayload(payload);
        if (parsed.error) throw new ProviderResponseError(errorMessage(parsed.error));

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
          if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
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

    yield { type: 'done', finishReason, usage };
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
  }
}
