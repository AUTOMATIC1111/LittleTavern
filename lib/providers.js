import { isPlainObject } from './objects.js';
import { loadSettings, updateSettings } from './settings.js';
import { getBackend, normalizeBackendId } from './backends.js';
import { assertLlmRequestType, llmRequestRoute, normalizeLlmRequestRouting } from './llm-request-types.js';
import { createTimeoutSignal, describeFetchError, upstreamErrorMessage, validateHttpUrl } from './net.js';
import { readSseData } from './sse.js';
import { loadActiveInstructTemplateId, loadInstructTemplate } from './instruct-templates.js';
import { deriveInstructStops, instructPromptNames, renderInstructPrompt } from '../public/instruct-template.js';
import { coreDefault } from '../public/settings.js';
import { createReasoningSplitter, splitReasoningEvents } from './reasoning-stream.js';
import { probeInstructTemplate } from './instruct-probe.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_PROVIDERS = 32;
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MERGE_ADJACENT = new Set(['keep', 'merge']);
const MERGE_SYSTEM = new Set(['keep', 'user']);
const DEFAULT_MERGE = Object.freeze({ adjacent: 'merge', system: 'user' });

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

function assertProviderId(id) {
  if (typeof id !== 'string' || !PROVIDER_ID.test(id)) {
    throw new ProviderInputError('Provider id must use lowercase letters, numbers, and hyphens');
  }
}

function validateBaseUrl(value) {
  try {
    return validateHttpUrl(value, 'baseUrl');
  } catch (error) {
    throw new ProviderInputError(error.message);
  }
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

function validateInstructTemplateId(value) {
  const id = String(value ?? '').trim();
  if (!id || id.length > 100 || id === '.' || id === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(id)) {
    throw new ProviderInputError('template must be a template id');
  }
  return id;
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

function normalizeMerge(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    adjacent: MERGE_ADJACENT.has(source.adjacent) ? source.adjacent : DEFAULT_MERGE.adjacent,
    system: MERGE_SYSTEM.has(source.system) ? source.system : DEFAULT_MERGE.system
  };
}

function validateMerge(value) {
  if (!isPlainObject(value)) throw new ProviderInputError('merge must be an object');
  return normalizeMerge(value);
}

function validateConnectionOptions(backend, value) {
  if (!isPlainObject(value)) throw new ProviderInputError('options must be an object');
  const known = new Map((backend.connectionOptions || []).map(option => [option.name, option]));
  const options = {};

  for (const [name, raw] of Object.entries(value)) {
    const definition = known.get(name);
    if (!definition) continue;
    if (definition.type === 'enum') {
      if (typeof raw !== 'string' || !definition.options.some(option => option.value === raw)) {
        throw new ProviderInputError(`options.${name} is not a valid option`);
      }
      options[name] = raw;
      continue;
    }
    if (typeof raw !== 'boolean') {
      throw new ProviderInputError(`options.${name} must be a boolean`);
    }
    options[name] = raw;
  }

  return options;
}

function validateLogprobs(value) {
  if (value === undefined || value === null) return 0;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 0 || count > 20) {
    throw new ProviderInputError('logprobs must be an integer between 0 and 20');
  }
  return count;
}

function validateTextContinuation(value) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') {
    throw new ProviderInputError('textContinuation must be a boolean');
  }
  return value;
}

function validateTextPrompt(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new ProviderInputError('textPrompt must be a string');
  }
  if (value.length > 4_000_000) {
    throw new ProviderInputError('textPrompt is too long');
  }
  return value;
}

const PREFILL_CAPABILITIES = new Map([
  ['reasoning', { flag: 'supportsReasoningPrefill', label: 'reasoning' }],
  ['reasoning_text', { flag: 'supportsReasoningTextPrefill', label: 'reasoning and text' }]
]);

function validatePrefill(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!PREFILL_CAPABILITIES.has(value)) {
    throw new ProviderInputError('prefill must be reasoning or reasoning_text');
  }
  return value;
}

function assertPrefillSupport(backend, prefill) {
  if (!prefill) return;
  const { flag, label } = PREFILL_CAPABILITIES.get(prefill);
  if (backend[flag] === true) return;
  throw new ProviderConfigError(`Backend "${backend.name}" does not support ${label} prefill`);
}

function validatePrefillMessages(messages, prefill) {
  if (!prefill) return;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') {
    throw new ProviderInputError('Prefill requires the final message to have the assistant role');
  }
  const reasoning = typeof last.reasoning_content === 'string'
    ? last.reasoning_content
    : (typeof last.reasoning === 'string' ? last.reasoning : '');
  if (prefill === 'reasoning') {
    if (!reasoning) {
      throw new ProviderInputError('Reasoning prefill requires reasoning on the final assistant message');
    }
    if (last.content !== undefined && last.content !== null && last.content !== '') {
      throw new ProviderInputError('Reasoning-only prefill requires empty content on the final assistant message');
    }
    return;
  }
  if (typeof last.content !== 'string' || !last.content) {
    throw new ProviderInputError('Text prefill requires content on the final assistant message');
  }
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
    options: isPlainObject(config.options) ? { ...config.options } : {},
    merge: normalizeMerge(config.merge),
    template: typeof config.template === 'string' ? config.template : '',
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
  return {
    providers: entries,
    defaultProvider,
    routing: normalizeLlmRequestRouting(settings.llmRequestRouting)
  };
}

export async function listProviders(user) {
  return providerList(await loadSettings(user));
}

async function buildProviderConfig(user, existing, input) {
  const next = { ...existing };
  const requestedType = input.type !== undefined ? input.type : (existing.type ?? 'generic');
  const type = normalizeBackendId(requestedType);
  const backend = await getBackend(user, type);
  if (!backend) throw new ProviderInputError(`Unknown backend type: ${type}`);
  next.type = type;
  delete next.reasoningField;

  if (backend.kind === 'text') {
    next.template = validateInstructTemplateId(input.template !== undefined ? input.template : (existing.template || 'alpaca'));
  } else {
    delete next.template;
  }

  if (input.baseUrl !== undefined) next.baseUrl = validateBaseUrl(input.baseUrl);
  if (input.defaultModel !== undefined) next.defaultModel = validateModel(input.defaultModel);
  if (input.defaultParams !== undefined) next.defaultParams = validateParams(input.defaultParams);
  if (input.options !== undefined) next.options = validateConnectionOptions(backend, input.options);
  if (input.merge !== undefined) next.merge = validateMerge(input.merge);
  if (input.timeoutMs !== undefined) next.timeoutMs = validateTimeout(input.timeoutMs);
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) next.apiKey = validateApiKey(input.apiKey);
  if (input.clearApiKey === true) delete next.apiKey;

  if (!next.baseUrl) throw new ProviderInputError('baseUrl is required');
  return { config: next, backend };
}

export async function saveProvider(user, id, input) {
  assertProviderId(id);
  if (!isPlainObject(input)) throw new ProviderInputError('Provider config must be an object');

  let next;
  await updateSettings(user, async settings => {
    const providers = isPlainObject(settings.providers) ? settings.providers : {};
    if (!isPlainObject(providers[id]) && Object.keys(providers).length >= MAX_PROVIDERS) {
      throw new ProviderInputError(`At most ${MAX_PROVIDERS} providers are supported`);
    }

    const existing = isPlainObject(providers[id]) ? providers[id] : {};
    ({ config: next } = await buildProviderConfig(user, existing, input));

    const isNew = !isPlainObject(providers[id]);
    providers[id] = next;
    settings.providers = providers;

    const hasDefault = typeof settings.defaultProvider === 'string' && isPlainObject(providers[settings.defaultProvider]);
    if (isNew || input.makeDefault === true || !hasDefault) settings.defaultProvider = id;
  });

  return publicProvider(id, next);
}

export async function deleteProvider(user, id) {
  assertProviderId(id);

  const settings = await updateSettings(user, settings => {
    const providers = isPlainObject(settings.providers) ? settings.providers : {};
    if (!isPlainObject(providers[id])) throw new ProviderInputError('Unknown provider');

    delete providers[id];
    settings.providers = providers;

    if (settings.defaultProvider === id) {
      const nextId = Object.keys(providers).find(candidate => isPlainObject(providers[candidate]));
      settings.defaultProvider = nextId ?? null;
    }

    const routing = normalizeLlmRequestRouting(settings.llmRequestRouting);
    const remaining = Object.fromEntries(Object.entries(routing).filter(([, route]) => route.provider !== id));
    if (Object.keys(remaining).length > 0) settings.llmRequestRouting = remaining;
    else delete settings.llmRequestRouting;
  });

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
  const { config, backend } = await buildProviderConfig(user, existing, input || {});

  return { id, config, backend };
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

function providerResponseError(error) {
  if (error instanceof ProviderInputError || error instanceof ProviderConfigError || error instanceof ProviderResponseError) {
    return error;
  }
  return new ProviderResponseError(describeFetchError(error));
}

function rethrowTaskAbort(control, error, label = 'Provider request') {
  if (control.timedOut()) throw new ProviderResponseError(`${label} timed out`);
  if (error?.name === 'AbortError') throw new ProviderResponseError(`${label} was aborted`);
}

function backendFetchOptions(config, options) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new ProviderConfigError('No fetch implementation is available');
  const timeoutMs = options.timeoutMs ?? (Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS);
  return { fetchImpl, timeoutMs };
}

async function listBackendModels(backend, context) {
  const listed = await backend.listModels(context);
  return (Array.isArray(listed) ? listed : []).map(publicModel).filter(Boolean);
}

async function runBackendTask(config, options, task) {
  const { fetchImpl, timeoutMs } = backendFetchOptions(config, options);
  const control = createTimeoutSignal(options.signal, timeoutMs);

  try {
    try {
      return await task({ fetchImpl, signal: control.signal });
    } catch (error) {
      rethrowTaskAbort(control, error);
      throw error;
    }
  } finally {
    control.cleanup();
  }
}

export async function listProviderModels(user, id, input, options = {}) {
  const { config, backend } = await providerTestConfig(user, id, input);
  if (typeof backend.listModels !== 'function') {
    throw new ProviderConfigError(`Backend "${backend.name}" does not list models`);
  }

  try {
    return await runBackendTask(config, options, async ({ fetchImpl, signal }) => {
      const models = await listBackendModels(backend, { config, fetchImpl, signal });
      return { provider: id, backend: backend.id, models };
    });
  } catch (error) {
    throw providerResponseError(error);
  }
}

export async function getProviderVisionSupport(user, options = {}) {
  const llmRequestType = options.llmRequestType ? await assertLlmRequestType(options.llmRequestType) : null;

  let selected;
  try {
    selected = await selectProvider(user, null, llmRequestType);
  } catch (error) {
    if (error instanceof ProviderInputError) return { provider: null, model: null, vision: false };
    throw error;
  }

  const { id: defaultProvider, config, backend, routeModel } = selected;
  if (backend?.kind === 'text') {
    return { provider: defaultProvider, model: routeModel || config.defaultModel || null, vision: false };
  }
  if (!backend || typeof backend.listModels !== 'function') {
    return { provider: defaultProvider, model: routeModel || config.defaultModel || null, vision: false };
  }

  let models;
  try {
    models = await runBackendTask(config, options, async ({ fetchImpl, signal }) => (
      listBackendModels(backend, { config, fetchImpl, signal })
    ));
  } catch (error) {
    throw providerResponseError(error);
  }

  const requested = routeModel || (typeof config.defaultModel === 'string' ? config.defaultModel : '');
  const model = models.find(item => item.id === requested || item.name === requested)
    || (requested ? null : models[0] || null);
  return {
    provider: defaultProvider,
    model: model ? model.id : (requested || null),
    vision: Boolean(model && model.capabilities.includes('vision'))
  };
}

export async function probeProviderTemplate(user, id, options = {}) {
  const { config, backend } = await selectProvider(user, id);
  if (backend.kind !== 'text' || typeof backend.applyChatTemplate !== 'function') {
    throw new ProviderConfigError(`Backend "${backend.name}" does not support prompt template probing`);
  }
  const model = validateModel(config.defaultModel || '');
  const { fetchImpl, timeoutMs } = backendFetchOptions(config, options);
  const control = createTimeoutSignal(options.signal, timeoutMs);

  try {
    return await probeInstructTemplate({
      backend,
      config,
      model,
      fetchImpl,
      signal: control.signal
    });
  } catch (error) {
    rethrowTaskAbort(control, error, 'Template probe');
    throw providerResponseError(error);
  } finally {
    control.cleanup();
  }
}

export async function testProviderConnection(user, id, input, options = {}) {
  const { config, backend } = await providerTestConfig(user, id, input);

  try {
    return await runBackendTask(config, options, async ({ fetchImpl, signal }) => {
      let models = [];
      if (typeof backend.listModels === 'function') {
        models = await listBackendModels(backend, { config, fetchImpl, signal });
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
        kind: backend.kind,
        template: config.template || '',
        requestedModel,
        model,
        models,
        tokenCounting
      };
    });
  } catch (error) {
    throw providerResponseError(error);
  }
}

async function selectProvider(user, providerId, llmRequestType) {
  const settings = await loadSettings(user);
  const route = llmRequestType ? llmRequestRoute(settings, llmRequestType) : null;
  const providers = isPlainObject(settings.providers) ? settings.providers : {};
  const available = Object.keys(providers).filter(id => PROVIDER_ID.test(id) && isPlainObject(providers[id]));

  if (available.length === 0) throw new ProviderInputError('No provider is configured');

  let id = typeof providerId === 'string' && providerId.trim() ? providerId.trim() : null;
  if (!id && route && available.includes(route.provider)) id = route.provider;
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

  const routeModel = route && route.provider === id ? route.model : '';
  return { id, config, backend, routeModel, settings };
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

function connectionReasoningField(backend, config) {
  if (backend.id === 'generic') {
    const field = config?.options?.reasoningField;
    return field === 'reasoning_content' || field === 'reasoning' ? field : 'none';
  }
  return backend.reasoningField || 'none';
}

function mapReasoningFields(messages, field, keepReasoningBlocks = false, sendReasoningBack = false, prefill = null) {
  const target = field === 'reasoning' ? 'reasoning' : field === 'reasoning_content' ? 'reasoning_content' : null;

  return messages.map((message, index) => {
    const next = { ...message };
    const reasoning = typeof message.reasoning_content === 'string'
      ? message.reasoning_content
      : (typeof message.reasoning === 'string' ? message.reasoning : '');

    delete next.reasoning_content;
    delete next.reasoning;
    delete next.name;

    const toolContinuation = message.role === 'assistant'
      && Array.isArray(message.tool_calls)
      && message.tool_calls.length > 0
      && messages[index + 1]?.role === 'tool';
    const prefillTarget = prefill !== null && index === messages.length - 1;
    const replay = sendReasoningBack || toolContinuation || prefillTarget;
    if (!keepReasoningBlocks || !replay) delete next.reasoning_blocks;

    if (target && message.role === 'assistant' && reasoning && replay) {
      next[target] = reasoning;
    }

    return next;
  });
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
  if (isPlainObject(choice?.error)) throw new ProviderResponseError(upstreamErrorMessage(choice.error));
  const message = isPlainObject(choice?.message) ? choice.message : {};
  const content = message.content;
  if (typeof content === 'string' && content) yield { type: 'delta', text: content };
  const reasoningBlocks = Array.isArray(message.reasoning_blocks) ? message.reasoning_blocks : null;
  if (reasoningBlocks && reasoningBlocks.length > 0) {
    for (let index = 0; index < reasoningBlocks.length; index += 1) {
      const block = reasoningBlocks[index];
      if (!isPlainObject(block)) continue;
      const reasoningText = typeof block.text === 'string'
        ? block.text
        : (typeof block.thinking === 'string' ? block.thinking : '');
      if (reasoningText) yield { type: 'reasoning', text: reasoningText, block: index };
      if (typeof block.signature === 'string' && block.signature) {
        yield { type: 'reasoning_signature', signature: block.signature, block: index };
      }
    }
  } else {
    const reasoning = typeof message.reasoning_content === 'string'
      ? message.reasoning_content
      : (typeof message.reasoning === 'string' ? message.reasoning : '');
    if (reasoning) yield { type: 'reasoning', text: reasoning };
  }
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

function stopList(value) {
  if (typeof value === 'string') return value ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.filter(entry => typeof entry === 'string' && entry.length > 0);
}

function textMergeAdjacent(config) {
  return normalizeMerge(config?.merge).adjacent === 'merge';
}

function mergedStops(...lists) {
  const result = [];
  for (const list of lists) {
    for (const stop of list) {
      if (!result.includes(stop)) result.push(stop);
    }
  }
  return result;
}

async function loadTextTemplate(user, config) {
  const active = await loadActiveInstructTemplateId(user);
  if (active) {
    const entry = await loadInstructTemplate(user, active).catch(() => null);
    if (entry) return entry;
  }
  try {
    return await loadInstructTemplate(user, config.template || 'alpaca');
  } catch (error) {
    throw new ProviderConfigError(error.message);
  }
}

export async function* streamGenerate(user, input, options = {}) {
  if (!isPlainObject(input)) throw new ProviderInputError('Request body must be an object');

  const llmRequestType = options.validatedLlmRequestType
    ?? (input.llmRequestType ? await assertLlmRequestType(input.llmRequestType) : null);
  const { id, config, backend, routeModel, settings } = await selectProvider(user, input.provider, llmRequestType);
  const storedReasoningPreference = isPlainObject(settings?.ui) && typeof settings.ui.sendReasoningBack === 'boolean'
    ? settings.ui.sendReasoningBack
    : coreDefault('sendReasoningBack');
  const sendReasoningBack = storedReasoningPreference === true;
  const model = validateModel(input.model !== undefined ? input.model : (routeModel || config.defaultModel || ''));
  const rawPrompt = validateTextPrompt(input.textPrompt);
  if (rawPrompt !== null && backend.kind !== 'text') {
    throw new ProviderInputError('textPrompt is only supported for text completion backends');
  }
  const messages = rawPrompt === null ? validateMessages(input.messages) : [];
  const params = input.params === undefined ? {} : validateParams(input.params);
  const logprobsCount = validateLogprobs(input.logprobs);
  const prefill = validatePrefill(input.prefill);
  assertPrefillSupport(backend, prefill);
  if (rawPrompt !== null && prefill) {
    throw new ProviderInputError('textPrompt cannot be combined with prefill');
  }
  if (rawPrompt === null) validatePrefillMessages(messages, prefill);

  if (backend.kind === 'text') {
    yield* streamTextCompletion({
      user,
      id,
      config,
      backend,
      model,
      messages,
      rawPrompt,
      params,
      logprobsCount,
      prefill,
      input,
      options
    });
    return;
  }
  yield* streamChatCompletion({
    id,
    config,
    backend,
    model,
    messages,
    params,
    logprobsCount,
    prefill,
    sendReasoningBack,
    llmRequestType,
    input,
    options
  });
}

async function* streamTextCompletion({
  user,
  id,
  config,
  backend,
  model,
  messages,
  rawPrompt,
  params,
  logprobsCount,
  prefill,
  input,
  options
}) {
  const templateEntry = await loadTextTemplate(user, config);
  const template = templateEntry.template;
  const promptNames = instructPromptNames(messages);
  const discardReasoningPrefill = prefill === 'reasoning'
    && !template.reasoning_start
    && !template.reasoning_end;
  const promptMessages = discardReasoningPrefill ? messages.slice(0, -1) : messages;
  const promptPrefill = discardReasoningPrefill ? null : prefill;
  const requestedContinuation = rawPrompt === null
    && (validateTextContinuation(input.textContinuation) || Boolean(promptPrefill));
  const lastMessage = messages[messages.length - 1];
  const textContinuation = requestedContinuation
    && !(template.user_continuation_unsupported === true && lastMessage?.role === 'user');
  const openReasoning = promptPrefill === 'reasoning';
  const names = {
    ...promptNames,
    group: input.group === true,
    continuation: textContinuation,
    openReasoning
  };
  const defaultParams = isPlainObject(config.defaultParams) ? { ...config.defaultParams } : {};
  const prompt = rawPrompt !== null
    ? rawPrompt
    : renderInstructPrompt(promptMessages, template, {
      ...names,
      mergeAdjacent: textMergeAdjacent(config)
    });
  const stop = mergedStops(
    deriveInstructStops(template, names),
    stopList(defaultParams.stop),
    stopList(params.stop)
  );
  delete defaultParams.stop;
  delete params.stop;
  const extraHeaders = await backendRequestHeaders(backend, {
    provider: id,
    config,
    model,
    messages
  });
  const splitReasoning = rawPrompt === null;
  const request = {
    model,
    prompt,
    stop,
    logprobs: logprobsCount,
    reasoningStart: splitReasoning ? template.reasoning_start : '',
    reasoningEnd: splitReasoning ? template.reasoning_end : '',
    params: {
      ...defaultParams,
      ...params
    }
  };
  const headers = buildHeaders(config, extraHeaders);
  const splitter = splitReasoning
    ? createReasoningSplitter({
      start: template.reasoning_start,
      end: template.reasoning_end,
      startInReasoning: openReasoning
        || Boolean(template.reasoning_start && prompt.endsWith(template.reasoning_start))
    })
    : null;
  const { fetchImpl, timeoutMs } = backendFetchOptions(config, options);
  const control = createTimeoutSignal(options.signal, timeoutMs);

  try {
    try {
      const stream = backend.streamText({
        provider: id,
        config,
        model,
        request,
        headers,
        signal: control.signal,
        fetchImpl,
        onActivity: () => control.reset()
      });
      if (splitter) yield* splitReasoningEvents(stream, splitter);
      else yield* stream;
    } catch (error) {
      rethrowTaskAbort(control, error);
      if (error instanceof ProviderResponseError) throw error;
      throw providerResponseError(error);
    }
  } finally {
    control.cleanup();
  }
  return;
}

async function* streamChatCompletion({
  id,
  config,
  backend,
  model,
  messages,
  params,
  logprobsCount,
  prefill,
  sendReasoningBack,
  llmRequestType,
  input,
  options
}) {
  const tools = validateTools(input.tools);
  const toolChoice = validateToolChoice(input.tool_choice);
  const logprobsParams = logprobsCount > 0 && backend.supportsLogprobs && typeof backend.logprobsRequest === 'function'
    ? backend.logprobsRequest(logprobsCount)
    : {};
  const reasoningField = connectionReasoningField(backend, config);
  const providerMessages = mapReasoningFields(
    messages,
    reasoningField,
    backend.reasoningSignatures === true,
    sendReasoningBack,
    prefill
  );
  const extraHeaders = await backendRequestHeaders(backend, {
    provider: id,
    config,
    model,
    messages: providerMessages,
    prefill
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

  const request = {
    url: `${validateBaseUrl(config.baseUrl)}/chat/completions`,
    headers: buildHeaders(config, extraHeaders),
    body
  };
  if (typeof backend.prepareRequest === 'function') {
    await backend.prepareRequest({
      provider: id,
      config,
      model,
      messages: providerMessages,
      prefill,
      body: request.body,
      headers: request.headers,
      url: request.url,
      request
    });
  }
  const endpoint = validateBaseUrl(request.url);
  const { fetchImpl, timeoutMs } = backendFetchOptions(config, options);
  const control = createTimeoutSignal(options.signal, timeoutMs);

  try {
    let upstream;
    try {
      if (typeof backend.request === 'function') {
        upstream = await backend.request({
          provider: id,
          config,
          model,
          url: endpoint,
          headers: request.headers,
          body: request.body,
          signal: control.signal,
          fetchImpl
        });
        if (!upstream || typeof upstream.headers?.get !== 'function' || !Number.isInteger(upstream.status)) {
          throw new Error('Backend request did not return a valid response');
        }
      } else {
        upstream = await fetchImpl(endpoint, {
          method: 'POST',
          headers: request.headers,
          body: JSON.stringify(request.body),
          signal: control.signal,
          redirect: 'error'
        });
      }
    } catch (error) {
      rethrowTaskAbort(control, error);
      if (error instanceof ProviderResponseError) throw error;
      throw new ProviderResponseError(`Provider request failed: ${describeFetchError(error)}`);
    }

    if (!upstream.ok) {
      const detail = await readErrorBody(upstream);
      throw new ProviderResponseError(upstreamErrorMessage(detail) || `HTTP ${upstream.status}`, upstream.status);
    }

    control.reset();
    const startEvent = { type: 'start', provider: id, model };
    if (llmRequestType) startEvent.llmRequestType = llmRequestType;
    yield startEvent;

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      yield* parseJsonCompletion(upstream, backend);
      return;
    }

    let finishReason = null;
    let usage = null;
    let timings = null;
    let responseModel = null;
    const expectsLogprobs = logprobsCount > 0
      && backend.supportsLogprobs
      && typeof backend.normalizeLogprobs === 'function';
    let sawLogprobs = false;
    const pendingLogprobs = [];

    try {
      for await (const payload of readSseData(upstream.body, () => control.reset())) {
        if (payload === '[DONE]') break;
        const parsed = parsePayload(payload);
        if (parsed.error) throw new ProviderResponseError(upstreamErrorMessage(parsed.error));

        if (typeof parsed.model === 'string' && parsed.model) responseModel = parsed.model;
        if (isPlainObject(parsed.timings)) timings = parsed.timings;

        if (isPlainObject(parsed.prompt_progress)) {
          const total = Number(parsed.prompt_progress.total);
          const cache = Number(parsed.prompt_progress.cache);
          const processed = Number(parsed.prompt_progress.processed);
          const timeMs = Number(parsed.prompt_progress.time_ms);
          if (Number.isFinite(total) && total > 0
            && Number.isFinite(cache) && cache >= 0 && cache < total
            && Number.isFinite(processed) && processed > cache && processed <= total
            && Number.isFinite(timeMs) && timeMs > 0) {
            yield { type: 'progress', total, cache, processed, timeMs };
          }
        }

        const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
        if (isPlainObject(choice?.error)) throw new ProviderResponseError(upstreamErrorMessage(choice.error));
        if (choice) {
          const delta = isPlainObject(choice.delta) ? choice.delta : (isPlainObject(choice.message) ? choice.message : {});
          const reasoning = typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
          const reasoningBlock = Number.isInteger(delta.reasoning_block) ? delta.reasoning_block : null;
          if (reasoning) {
            const event = { type: 'reasoning', text: reasoning };
            if (reasoningBlock !== null) event.block = reasoningBlock;
            yield event;
          }
          if (typeof delta.reasoning_signature === 'string' && delta.reasoning_signature) {
            const event = { type: 'reasoning_signature', signature: delta.reasoning_signature };
            if (reasoningBlock !== null) event.block = reasoningBlock;
            yield event;
          }
          if (typeof delta.content === 'string' && delta.content) {
            yield { type: 'delta', text: delta.content };
          }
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
            sawLogprobs = true;
            const isReasoning = Boolean(reasoning) && !(typeof delta.content === 'string' && delta.content);
            const tokens = logprobs.map(token => ({ ...token, reasoning: isReasoning }));
            // Placeholder tokens cover chunks that omitted logprobs; flush them with the first real logprobs, or drop them at done.
            if (pendingLogprobs.length > 0) tokens.unshift(...pendingLogprobs.splice(0));
            yield { type: 'logprobs', tokens };
          } else if (expectsLogprobs) {
            if (typeof delta.content === 'string' && delta.content) {
              pendingLogprobs.push({
                token: delta.content,
                logprob: null,
                probability: null,
                alternatives: [],
                reasoning: false
              });
            }
            if (reasoning) {
              pendingLogprobs.push({
                token: reasoning,
                logprob: null,
                probability: null,
                alternatives: [],
                reasoning: true
              });
            }
          }
        }

        if (parsed.usage) {
          usage = parsed.usage;
          yield { type: 'usage', usage };
        }
      }
    } catch (error) {
      rethrowTaskAbort(control, error);
      throw error;
    }

    if (pendingLogprobs.length > 0 && sawLogprobs) {
      yield { type: 'logprobs', tokens: pendingLogprobs.splice(0) };
    }

    const done = { type: 'done', finishReason, usage };
    if (timings) done.timings = timings;
    if (responseModel) done.model = responseModel;
    yield done;
  } finally {
    control.cleanup();
  }
}

export async function countTokens(user, input, options = {}) {
  if (!isPlainObject(input)) throw new ProviderInputError('Request body must be an object');

  const llmRequestType = input.llmRequestType ? await assertLlmRequestType(input.llmRequestType) : null;
  const { id, config, backend, routeModel } = await selectProvider(user, input.provider, llmRequestType);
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

  let addSpecial = input.addSpecial;
  if (backend.kind === 'text' && messages) {
    const templateEntry = await loadTextTemplate(user, config);
    text = renderInstructPrompt(messages, templateEntry.template, {
      ...instructPromptNames(messages),
      mergeAdjacent: textMergeAdjacent(config)
    });
    messages = null;
    if (addSpecial === undefined) addSpecial = false;
  }

  if (addSpecial !== undefined && typeof addSpecial !== 'boolean') {
    throw new ProviderInputError('addSpecial must be a boolean');
  }

  const model = validateModel(input.model !== undefined ? input.model : (routeModel || config.defaultModel || ''));
  const { fetchImpl, timeoutMs } = backendFetchOptions(config, options);
  const control = createTimeoutSignal(options.signal, timeoutMs);

  try {
    let count;
    try {
      count = await backend.countTokens({
        config,
        model,
        text,
        messages,
        addSpecial,
        fetchImpl,
        signal: control.signal
      });
    } catch (error) {
      rethrowTaskAbort(control, error, 'Token counting');
      throw providerResponseError(error);
    }

    if (!Number.isFinite(count) || count < 0) {
      throw new ProviderResponseError('Backend returned an invalid token count');
    }

    return {
      provider: id,
      backend: backend.id,
      model,
      count: Math.floor(count)
    };
  } finally {
    control.cleanup();
  }
}
