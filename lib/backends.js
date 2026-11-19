import { isPlainObject } from './objects.js';
import { importExtensionModule, listEnabledManifests } from './extensions.js';
import { fetchOpenAiModels, normalizeOpenAiModel } from './model-catalog.js';
import { normalizeOpenAiLogprobs, openAiLogprobsRequest } from './logprobs.js';

const BACKEND_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const REASONING_FIELDS = new Set(['none', 'reasoning_content', 'reasoning']);
const PARAMETER_TYPES = new Set(['number', 'integer', 'boolean', 'string', 'text', 'enum', 'string-list', 'json']);

async function listGenericModels({ config, fetchImpl, signal }) {
  const items = await fetchOpenAiModels({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    fetchImpl,
    signal
  });
  return items.map(normalizeOpenAiModel).filter(Boolean);
}

export const genericBackend = Object.freeze({
  id: 'generic',
  name: 'Generic',
  description: 'Any OpenAI-compatible chat completions API.',
  reasoningField: 'none',
  defaultBaseUrl: '',
  baseUrlPlaceholder: 'https://api.openai.com/v1',
  supportsTokenCounting: false,
  supportsModelListing: true,
  supportsLogprobs: true,
  requestParameters: [],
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
    normalized.options = (Array.isArray(parameter.options) ? parameter.options : [])
      .map(option => {
        if (isPlainObject(option)) {
          if (option.value === undefined || option.value === null) return null;
          return {
            value: option.value,
            label: typeof option.label === 'string' && option.label.trim()
              ? option.label.trim()
              : String(option.value)
          };
        }
        if (option === undefined || option === null) return null;
        return { value: option, label: String(option) };
      })
      .filter(Boolean);
  }

  return normalized;
}

function normalizeParameters(parameters) {
  if (!Array.isArray(parameters)) return [];
  const seen = new Set();
  const result = [];
  for (const parameter of parameters) {
    const normalized = normalizeParameter(parameter);
    if (!normalized || seen.has(normalized.name)) continue;
    seen.add(normalized.name);
    result.push(normalized);
  }
  return result;
}

function normalizeConnectionOption(option) {
  if (!isPlainObject(option)) return null;
  if (typeof option.name !== 'string' || !option.name.trim()) return null;
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(option.name)) return null;
  if (option.type !== 'boolean') return null;

  return {
    name: option.name,
    label: typeof option.label === 'string' && option.label.trim()
      ? option.label.trim()
      : option.name,
    type: 'boolean',
    default: option.default === true,
    description: typeof option.description === 'string' ? option.description : ''
  };
}

function normalizeConnectionOptions(options) {
  if (!Array.isArray(options)) return [];
  const seen = new Set();
  const result = [];
  for (const option of options) {
    const normalized = normalizeConnectionOption(option);
    if (!normalized || seen.has(normalized.name)) continue;
    seen.add(normalized.name);
    result.push(normalized);
  }
  return result;
}

function publicBackend(backend) {
  return {
    id: backend.id,
    name: backend.name,
    description: backend.description,
    reasoningField: backend.reasoningField,
    defaultBaseUrl: backend.defaultBaseUrl,
    baseUrlPlaceholder: backend.baseUrlPlaceholder,
    supportsTokenCounting: backend.supportsTokenCounting,
    supportsModelListing: backend.supportsModelListing,
    supportsLogprobs: backend.supportsLogprobs === true,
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

  const reasoningField = REASONING_FIELDS.has(candidate.reasoningField)
    ? candidate.reasoningField
    : 'none';
  const supportsTokenCounting = candidate.supportsTokenCounting === true
    && typeof candidate.countTokens === 'function';
  const supportsModelListing = typeof candidate.listModels === 'function';
  const supportsLogprobs = candidate.supportsLogprobs === true
    && typeof candidate.logprobsRequest === 'function'
    && typeof candidate.normalizeLogprobs === 'function';

  return {
    id: candidate.id,
    name: candidate.name.trim(),
    description: typeof candidate.description === 'string' ? candidate.description : '',
    reasoningField,
    defaultBaseUrl: typeof candidate.defaultBaseUrl === 'string' ? candidate.defaultBaseUrl : '',
    baseUrlPlaceholder: typeof candidate.baseUrlPlaceholder === 'string'
      ? candidate.baseUrlPlaceholder
      : (typeof candidate.defaultBaseUrl === 'string' ? candidate.defaultBaseUrl : ''),
    supportsTokenCounting,
    supportsModelListing,
    supportsLogprobs,
    requiresApiKey: candidate.requiresApiKey === true,
    requestParameters: normalizeParameters(candidate.requestParameters),
    connectionOptions: normalizeConnectionOptions(candidate.connectionOptions),
    requestHeaders: typeof candidate.requestHeaders === 'function' ? candidate.requestHeaders : null,
    prepareRequest: typeof candidate.prepareRequest === 'function' ? candidate.prepareRequest : null,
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
