import { isPlainObject } from './objects.js';
import { isExtensionEnabled, listExtensionManifests } from './extensions.js';
import { loadSettings, updateSettings } from './settings.js';
import { CORE_LLM_REQUEST_TYPES, isLlmRequestTypeId } from '../public/llm-request-types.js';

const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_MODEL_NAME = 200;

export class LlmRequestTypeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LlmRequestTypeError';
  }
}

function storedModel(value) {
  if (typeof value !== 'string') return '';
  const model = value.trim();
  if (model.length > MAX_MODEL_NAME || /[\u0000-\u001f]/.test(model)) return '';
  return model;
}

function normalizeStoredRoute(value) {
  if (!isPlainObject(value)) return null;
  const provider = typeof value.provider === 'string' ? value.provider.trim() : '';
  if (!CONNECTION_ID.test(provider)) return null;
  return { provider, model: storedModel(value.model) };
}

export function normalizeLlmRequestRouting(value) {
  if (!isPlainObject(value)) return {};

  const routing = {};
  for (const [id, entry] of Object.entries(value)) {
    if (!isLlmRequestTypeId(id)) continue;
    const route = normalizeStoredRoute(entry);
    if (route) routing[id] = route;
  }
  return routing;
}

export function llmRequestRoute(settings, id) {
  if (!isLlmRequestTypeId(id)) return null;
  return normalizeStoredRoute(settings?.llmRequestRouting?.[id]);
}

async function installedLlmRequestTypeIds() {
  const manifests = await listExtensionManifests();
  const ids = new Set(Object.keys(CORE_LLM_REQUEST_TYPES));
  for (const manifest of manifests) {
    for (const id of Object.keys(manifest.llmRequestTypes || {})) ids.add(id);
  }
  return ids;
}

export async function assertLlmRequestType(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new LlmRequestTypeError('llmRequestType is required');
  }
  const id = value.trim();
  if (!isLlmRequestTypeId(id)) throw new LlmRequestTypeError(`Invalid llmRequestType: ${id}`);
  if (!(await installedLlmRequestTypeIds()).has(id)) {
    throw new LlmRequestTypeError(`Unknown llmRequestType: ${id}`);
  }
  return id;
}

export async function listLlmRequestTypes(user) {
  const [manifests, settings] = await Promise.all([listExtensionManifests(), loadSettings(user)]);
  const routes = normalizeLlmRequestRouting(settings.llmRequestRouting);
  const owners = new Map();

  const addOwner = (id, owner) => {
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push(owner);
  };

  for (const [id, entry] of Object.entries(CORE_LLM_REQUEST_TYPES)) {
    addOwner(id, { id: null, name: 'Core', enabled: true, description: entry.description });
  }
  for (const manifest of manifests) {
    const enabled = isExtensionEnabled(manifest, settings);
    for (const [id, entry] of Object.entries(manifest.llmRequestTypes)) {
      addOwner(id, { id: manifest.id, name: manifest.name, enabled, description: entry.description });
    }
  }

  const requestTypes = [];
  for (const [id, list] of owners) {
    const route = routes[id] || null;
    if (!route && !list.some(owner => owner.enabled)) continue;
    requestTypes.push({ id, owners: list, route });
  }
  for (const [id, route] of Object.entries(routes)) {
    if (owners.has(id)) continue;
    requestTypes.push({ id, owners: [], route });
  }
  requestTypes.sort((left, right) => left.id.localeCompare(right.id));
  return { requestTypes };
}

export async function saveLlmRequestRoute(user, id, input) {
  const requestType = await assertLlmRequestType(id);
  if (!isPlainObject(input)) throw new LlmRequestTypeError('Route must be an object');

  const provider = typeof input.provider === 'string' ? input.provider.trim() : '';
  if (!CONNECTION_ID.test(provider)) throw new LlmRequestTypeError('A connection is required');

  const modelValue = input.model === undefined || input.model === null ? '' : input.model;
  if (typeof modelValue !== 'string') throw new LlmRequestTypeError('model must be a string');
  const model = modelValue.trim();
  if (model.length > MAX_MODEL_NAME) throw new LlmRequestTypeError('Model name is too long');
  if (/[\u0000-\u001f]/.test(model)) throw new LlmRequestTypeError('Model name contains control characters');

  let route = null;
  await updateSettings(user, settings => {
    const providers = isPlainObject(settings.providers) ? settings.providers : {};
    if (!isPlainObject(providers[provider])) throw new LlmRequestTypeError('Unknown connection');
    const routing = normalizeLlmRequestRouting(settings.llmRequestRouting);
    route = { provider, model };
    routing[requestType] = route;
    settings.llmRequestRouting = routing;
  });

  return { id: requestType, route };
}

export async function deleteLlmRequestRoute(user, id) {
  if (!isLlmRequestTypeId(id)) throw new LlmRequestTypeError('Invalid request type');
  await updateSettings(user, settings => {
    const routing = normalizeLlmRequestRouting(settings.llmRequestRouting);
    if (!routing[id]) return;
    delete routing[id];
    if (Object.keys(routing).length > 0) settings.llmRequestRouting = routing;
    else delete settings.llmRequestRouting;
  });
  return { id };
}
