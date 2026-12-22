import { isPlainObject } from './objects.js';
import { normalizeOptionList, normalizeUnique } from './normalize.js';
import { importExtensionModule, listEnabledManifests } from './extensions.js';
import { fetchOpenAiModels, normalizeOpenAiModel } from './model-catalog.js';
import { normalizeOpenAiLogprobs, openAiLogprobsRequest } from './logprobs.js';

const BACKEND_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const REASONING_FIELDS = new Set(['none', 'reasoning_content', 'reasoning']);
const REASONING_PLACEMENTS = new Set(['all', 'trailing', 'none', 'unknown']);
const PARAMETER_TYPES = new Set(['number', 'integer', 'boolean', 'string', 'text', 'enum', 'string-list', 'json']);
const MAX_TOOLS_REASON = 200;

function normalizeToolSupport(source, kind) {
  const supported = kind === 'text' ? false : source.supportsTools !== false;
  if (supported) return { supportsTools: true, toolsUnsupportedReason: '' };
  const declared = typeof source.toolsUnsupportedReason === 'string' ? source.toolsUnsupportedReason.trim() : '';
  const fallback = kind === 'text'
    ? 'Function tools are not implemented for text completion.'
    : 'This backend does not currently support function tools.';
  return {
    supportsTools: false,
    toolsUnsupportedReason: (declared || fallback).slice(0, MAX_TOOLS_REASON)
  };
}

function normalizePrefillSupport(source) {
  return {
    supportsReasoningPrefill: source.supportsReasoningPrefill === true,
    supportsReasoningTextPrefill: source.supportsReasoningTextPrefill === true
  };
}

async function listGenericModels({ config, fetchImpl, signal }) {
  const items = await fetchOpenAiModels({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    fetchImpl,
    signal
  });
  return items.map(normalizeOpenAiModel).filter(Boolean);
}

const genericRequestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'seed', label: 'Seed', type: 'integer', group: 'Sampling', min: 0, max: 2147483647, step: 1, description: 'Best-effort deterministic sampling seed.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum tokens to generate.' },
  { name: 'max_completion_tokens', label: 'Max completion tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum generated tokens for newer models that use this field instead of max tokens.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object.' },
  { name: 'reasoning_effort', label: 'Reasoning effort', type: 'enum', group: 'Advanced', options: ['minimal', 'low', 'medium', 'high'], description: 'Reasoning effort for models that support it.' },
  { name: 'parallel_tool_calls', label: 'Parallel tool calls', type: 'boolean', group: 'Advanced', description: 'Allow multiple tool calls in one response.' }
];

const genericConnectionOptions = [
  {
    name: 'reasoningField',
    label: 'Send reasoning in field',
    type: 'enum',
    default: 'none',
    options: [
      { value: 'none', label: "Don't send" },
      { value: 'reasoning_content', label: 'reasoning_content' },
      { value: 'reasoning', label: 'reasoning' }
    ],
    description: 'Assistant message field used for stored reasoning when sending it back. Don\'t send disables reasoning replay for this connection, including tool call rounds.'
  }
];

export const genericBackend = Object.freeze({
  id: 'generic',
  kind: 'chat',
  name: 'Generic',
  description: 'Any OpenAI-compatible chat completions API.',
  reasoningField: 'none',
  reasoningPlacement: 'none',
  defaultBaseUrl: '',
  baseUrlPlaceholder: 'https://api.openai.com/v1',
  supportsTokenCounting: false,
  supportsModelListing: true,
  supportsLogprobs: true,
  supportsReasoningPrefill: false,
  supportsReasoningTextPrefill: false,
  requestParameters: genericRequestParameters,
  connectionOptions: genericConnectionOptions,
  listModels: listGenericModels,
  logprobsRequest: openAiLogprobsRequest,
  normalizeLogprobs: normalizeOpenAiLogprobs,
  builtin: true
});

export function normalizeBackendId(value) {
  const id = String(value ?? '').trim();
  if (!id || id === 'openai') return 'generic';
  return id;
}

function normalizeParameter(parameter) {
  if (!isPlainObject(parameter)) return null;
  if (typeof parameter.name !== 'string' || !parameter.name.trim()) return null;
  if (/[\u0000-\u001f]/.test(parameter.name)) return null;

  const type = PARAMETER_TYPES.has(parameter.type) ? parameter.type : 'string';
  const normalized = {
    name: parameter.name.trim(),
    label: typeof parameter.label === 'string' && parameter.label.trim()
      ? parameter.label.trim()
      : parameter.name.trim(),
    type,
    group: typeof parameter.group === 'string' && parameter.group.trim() ? parameter.group.trim() : 'Parameters',
    description: typeof parameter.description === 'string' ? parameter.description : ''
  };

  if (Number.isFinite(parameter.min)) normalized.min = parameter.min;
  if (Number.isFinite(parameter.max)) normalized.max = parameter.max;
  if (Number.isFinite(parameter.step)) normalized.step = parameter.step;

  if (type === 'enum') {
    normalized.options = normalizeOptionList(parameter.options);
  }

  return normalized;
}

function normalizeParameters(parameters) {
  return normalizeUnique(parameters, normalizeParameter);
}

function normalizeConnectionOption(option) {
  if (!isPlainObject(option)) return null;
  if (typeof option.name !== 'string' || !option.name.trim()) return null;
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(option.name)) return null;

  const name = option.name;
  const label = typeof option.label === 'string' && option.label.trim()
    ? option.label.trim()
    : name;
  const description = typeof option.description === 'string' ? option.description : '';

  if (option.type === 'enum') {
    const options = normalizeOptionList(option.options)
      .filter(item => typeof item.value === 'string' && item.value);
    if (options.length === 0) return null;
    const fallback = options[0].value;
    const defaultValue = options.some(item => item.value === option.default) ? option.default : fallback;
    return { name, label, type: 'enum', default: defaultValue, options, description };
  }

  if (option.type !== 'boolean') return null;

  return {
    name,
    label,
    type: 'boolean',
    default: option.default === true,
    description
  };
}

function normalizeConnectionOptions(options) {
  return normalizeUnique(options, normalizeConnectionOption);
}

function publicBackend(backend) {
  const toolSupport = normalizeToolSupport(backend, backend.kind === 'text' ? 'text' : 'chat');
  const prefillSupport = normalizePrefillSupport(backend);
  return {
    id: backend.id,
    kind: backend.kind === 'text' ? 'text' : 'chat',
    name: backend.name,
    description: backend.description,
    reasoningField: backend.reasoningField,
    reasoningPlacement: backend.reasoningPlacement,
    defaultBaseUrl: backend.defaultBaseUrl,
    baseUrlPlaceholder: backend.baseUrlPlaceholder,
    apiKeyPlaceholder: backend.apiKeyPlaceholder,
    supportsTokenCounting: backend.supportsTokenCounting,
    supportsModelListing: backend.supportsModelListing,
    supportsLogprobs: backend.supportsLogprobs === true,
    supportsTools: toolSupport.supportsTools,
    toolsUnsupportedReason: toolSupport.toolsUnsupportedReason,
    supportsReasoningPrefill: prefillSupport.supportsReasoningPrefill,
    supportsReasoningTextPrefill: prefillSupport.supportsReasoningTextPrefill,
    supportsTemplateProbe: backend.kind === 'text' && typeof backend.applyChatTemplate === 'function',
    requiresApiKey: backend.requiresApiKey === true,
    requestParameters: normalizeParameters(backend.requestParameters),
    connectionOptions: normalizeConnectionOptions(backend.connectionOptions),
    builtin: backend.builtin === true
  };
}

function validateBackend(candidate, extensionId) {
  if (!isPlainObject(candidate)) return null;
  if (typeof candidate.id !== 'string' || !BACKEND_ID.test(candidate.id)) return null;
  if (candidate.id === genericBackend.id) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;

  const kind = candidate.kind === 'text' ? 'text' : 'chat';
  if (kind === 'text' && typeof candidate.streamText !== 'function') return null;
  const reasoningField = REASONING_FIELDS.has(candidate.reasoningField)
    ? candidate.reasoningField
    : 'none';
  const reasoningPlacement = REASONING_PLACEMENTS.has(candidate.reasoningPlacement)
    ? candidate.reasoningPlacement
    : (reasoningField === 'none' ? 'none' : 'unknown');
  const supportsTokenCounting = candidate.supportsTokenCounting === true
    && typeof candidate.countTokens === 'function';
  const supportsModelListing = typeof candidate.listModels === 'function';
  const supportsLogprobs = kind === 'text'
    ? candidate.supportsLogprobs === true
    : candidate.supportsLogprobs === true
      && typeof candidate.logprobsRequest === 'function'
      && typeof candidate.normalizeLogprobs === 'function';
  const toolSupport = normalizeToolSupport(candidate, kind);
  const prefillSupport = normalizePrefillSupport(candidate);

  return {
    id: candidate.id,
    kind,
    name: candidate.name.trim(),
    description: typeof candidate.description === 'string' ? candidate.description : '',
    reasoningField,
    reasoningPlacement,
    defaultBaseUrl: typeof candidate.defaultBaseUrl === 'string' ? candidate.defaultBaseUrl : '',
    baseUrlPlaceholder: typeof candidate.baseUrlPlaceholder === 'string'
      ? candidate.baseUrlPlaceholder
      : (typeof candidate.defaultBaseUrl === 'string' ? candidate.defaultBaseUrl : ''),
    apiKeyPlaceholder: typeof candidate.apiKeyPlaceholder === 'string' ? candidate.apiKeyPlaceholder : '',
    supportsTokenCounting,
    supportsModelListing,
    supportsLogprobs,
    supportsTools: toolSupport.supportsTools,
    toolsUnsupportedReason: toolSupport.toolsUnsupportedReason,
    supportsReasoningPrefill: prefillSupport.supportsReasoningPrefill,
    supportsReasoningTextPrefill: prefillSupport.supportsReasoningTextPrefill,
    requiresApiKey: candidate.requiresApiKey === true,
    reasoningSignatures: candidate.reasoningSignatures === true,
    requestParameters: normalizeParameters(candidate.requestParameters),
    connectionOptions: normalizeConnectionOptions(candidate.connectionOptions),
    requestHeaders: typeof candidate.requestHeaders === 'function' ? candidate.requestHeaders : null,
    prepareRequest: typeof candidate.prepareRequest === 'function' ? candidate.prepareRequest : null,
    request: typeof candidate.request === 'function' ? candidate.request : null,
    streamText: typeof candidate.streamText === 'function' ? candidate.streamText : null,
    applyChatTemplate: typeof candidate.applyChatTemplate === 'function' ? candidate.applyChatTemplate : null,
    getChatTemplateInfo: typeof candidate.getChatTemplateInfo === 'function' ? candidate.getChatTemplateInfo : null,
    countTokens: supportsTokenCounting ? candidate.countTokens : null,
    listModels: supportsModelListing ? candidate.listModels : null,
    logprobsRequest: supportsLogprobs ? candidate.logprobsRequest : null,
    normalizeLogprobs: supportsLogprobs ? candidate.normalizeLogprobs : null,
    extensionId,
    builtin: false
  };
}

async function loadExtensionBackend(manifest) {
  if (!manifest.hasBackend) return null;
  try {
    const { module } = await importExtensionModule(manifest, 'backend.js');
    const candidate = module.default ?? module.backend;
    return validateBackend(candidate, manifest.id);
  } catch (error) {
    console.error(`Failed to load backend extension ${manifest.id}`, error);
    return null;
  }
}

async function loadedExtensionBackends(user) {
  const manifests = await listEnabledManifests(user, 'hasBackend');
  const backends = [];
  for (const manifest of manifests) {
    const backend = await loadExtensionBackend(manifest);
    if (backend) backends.push(backend);
  }
  return backends;
}

export async function listBackends(user) {
  const backends = await loadedExtensionBackends(user);
  return [
    publicBackend(genericBackend),
    ...backends
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(publicBackend)
  ];
}

export async function getBackend(user, type) {
  const id = normalizeBackendId(type);
  if (id === genericBackend.id) return genericBackend;

  const backends = await loadedExtensionBackends(user);
  return backends.find(backend => backend.id === id) ?? null;
}
