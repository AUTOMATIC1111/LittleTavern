import { isPlainObject } from './objects.js';
import { normalizeOptionList, normalizeUnique } from './normalize.js';
import { importExtensionModule, listEnabledManifests } from './extensions.js';
import { decodeImageData, detectImageMime } from './image-utils.js';
import { validateHttpUrl } from './net.js';
import { loadSettings, updateSettings } from './settings.js';

const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const FIELD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const PROFILE_NAME_MAX = 64;
const MAX_PROFILES = 100;
const MAX_CONNECTIONS = 100;
const MAX_CONFIG_FIELDS = 32;
const MAX_PARAMETERS = 64;
const MAX_PROFILE_BYTES = 64 * 1024;
const MAX_CONNECTION_BYTES = 64 * 1024;
const MAX_PROMPT_LENGTH = 8000;
const MAX_PROMPT_AFFIX_LENGTH = 4000;
const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_INFO_BYTES = 256 * 1024;
const CONFIG_TYPES = new Set(['text', 'url', 'password', 'number', 'integer', 'boolean', 'enum']);
const PARAMETER_TYPES = new Set(['text', 'textarea', 'number', 'integer', 'boolean', 'enum']);
const SECRET_CONFIG_TYPES = new Set(['password']);
const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const RESERVED_PROFILE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const RESOLUTION_ALIGNMENTS = [64, 8, 1];
const MAX_ASPECT_RATIO = 32;

export class ImagegenInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImagegenInputError';
    this.status = 400;
  }
}

export class ImagegenNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImagegenNotFoundError';
    this.status = 404;
  }
}

export class ImagegenProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImagegenProviderError';
    this.status = 502;
  }
}

function cloneValue(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fractionRatio(numerator, denominator) {
  const width = Number(numerator);
  const height = Number(denominator);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ImagegenInputError('Aspect ratio must be positive');
  }
  const ratio = width / height;
  if (ratio > MAX_ASPECT_RATIO || ratio < 1 / MAX_ASPECT_RATIO) {
    throw new ImagegenInputError(`Aspect ratio must be between 1:${MAX_ASPECT_RATIO} and ${MAX_ASPECT_RATIO}:1`);
  }
  return ratio;
}

export function parseAspectRatio(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return fractionRatio(value, 1);
  if (typeof value === 'string') {
    const match = /^\s*([0-9]*\.?[0-9]+)\s*:\s*([0-9]*\.?[0-9]+)\s*$/.exec(value);
    if (!match) throw new ImagegenInputError('Aspect ratio must look like "16:9"');
    return fractionRatio(match[1], match[2]);
  }
  if (Array.isArray(value) && value.length === 2) return fractionRatio(value[0], value[1]);
  throw new ImagegenInputError('Aspect ratio must be a number, a "16:9" string, or a [16, 9] pair');
}

export function fitAspectRatio(width, height, ratio) {
  const alignment = RESOLUTION_ALIGNMENTS.find(step => width % step === 0 && height % step === 0) ?? 1;
  const pixels = width * height;
  const align = size => Math.max(alignment, Math.round(size / alignment) * alignment);
  return {
    width: align(Math.sqrt(pixels * ratio)),
    height: align(Math.sqrt(pixels / ratio))
  };
}

function fitProfileResolution(provider, params, ratio) {
  const resolution = provider.resolution;
  if (!resolution) {
    throw new ImagegenInputError('This image generation profile does not support a different aspect ratio');
  }
  const width = params[resolution.width];
  const height = params[resolution.height];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ImagegenInputError('This image generation profile does not define a resolution');
  }

  const fitted = fitAspectRatio(width, height, ratio);
  for (const [name, value] of [[resolution.width, fitted.width], [resolution.height, fitted.height]]) {
    const field = provider.parameters.find(candidate => candidate.name === name);
    if ((Number.isFinite(field.min) && value < field.min) || (Number.isFinite(field.max) && value > field.max)) {
      throw new ImagegenInputError(`Aspect ratio does not fit the ${field.label.toLowerCase()} limits`);
    }
  }
  return { ...params, [resolution.width]: fitted.width, [resolution.height]: fitted.height };
}

function checkParameterRange(provider, name, value, label) {
  const field = Array.isArray(provider.parameters)
    ? provider.parameters.find(candidate => candidate.name === name)
    : null;
  if (!field) return;
  if (Number.isFinite(field.min) && value < field.min) {
    throw new ImagegenInputError(`${label} must be at least ${field.min}`);
  }
  if (Number.isFinite(field.max) && value > field.max) {
    throw new ImagegenInputError(`${label} must be at most ${field.max}`);
  }
}

function normalizeDefault(type, value) {
  if (value === undefined) return undefined;
  if (type === 'number') return Number.isFinite(Number(value)) ? Number(value) : undefined;
  if (type === 'integer') {
    if (value === null) return null;
    const number = Number(value);
    return Number.isInteger(number) ? number : undefined;
  }
  if (type === 'boolean') return value === true;
  if (type === 'text' || type === 'textarea' || type === 'url' || type === 'password') {
    return value === null ? '' : String(value);
  }
  return value;
}

function normalizeField(candidate, kind) {
  if (!isPlainObject(candidate)) return null;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!FIELD_NAME.test(name)) return null;

  const allowedTypes = kind === 'config' ? CONFIG_TYPES : PARAMETER_TYPES;
  let type = typeof candidate.type === 'string' ? candidate.type.trim().toLowerCase() : 'text';
  if (type === 'string') type = 'text';
  if (!allowedTypes.has(type)) type = 'text';

  const options = type === 'enum' ? normalizeOptionList(candidate.options) : [];
  if (type === 'enum' && options.length === 0) return null;

  const defaultValue = normalizeDefault(type, candidate.default);
  const effectiveDefault = type === 'enum'
    ? (defaultValue !== undefined && options.some(option => Object.is(option.value, defaultValue))
      ? defaultValue
      : options[0].value)
    : (defaultValue === undefined ? defaultFieldDefault(type) : defaultValue);
  const normalized = {
    name,
    label: typeof candidate.label === 'string' && candidate.label.trim()
      ? candidate.label.trim()
      : name,
    type,
    default: effectiveDefault,
    description: typeof candidate.description === 'string' ? candidate.description : '',
    group: typeof candidate.group === 'string' && candidate.group.trim() ? candidate.group.trim() : 'Parameters',
    secret: kind === 'config' && (candidate.secret === true || SECRET_CONFIG_TYPES.has(type))
  };

  if (Number.isFinite(candidate.min)) normalized.min = candidate.min;
  if (Number.isFinite(candidate.max)) normalized.max = candidate.max;
  if (Number.isFinite(candidate.step)) normalized.step = candidate.step;
  if (type === 'enum') normalized.options = options;
  if (type === 'number' || type === 'integer') {
    normalized.nullable = candidate.nullable === true || normalized.default === null;
  }
  if (typeof candidate.placeholder === 'string' && candidate.placeholder) {
    normalized.placeholder = candidate.placeholder;
  }
  if (typeof candidate.unit === 'string' && candidate.unit.trim()) {
    normalized.unit = candidate.unit.trim();
  }

  return normalized;
}

function defaultFieldDefault(type) {
  if (type === 'boolean') return false;
  if (type === 'number' || type === 'integer') return null;
  return '';
}

function normalizeFields(fields, kind, limit) {
  return normalizeUnique(fields, field => normalizeField(field, kind), limit);
}

function normalizeResolution(candidate, parameters) {
  if (!isPlainObject(candidate)) return null;
  const width = typeof candidate.width === 'string' ? candidate.width : 'width';
  const height = typeof candidate.height === 'string' ? candidate.height : 'height';
  if (width === height) return null;
  const names = new Set(parameters.map(field => field.name));
  if (!names.has(width) || !names.has(height)) return null;
  return { width, height };
}

function publicProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    description: provider.description,
    extensionId: provider.extensionId,
    configFields: cloneValue(provider.configFields),
    parameters: cloneValue(provider.parameters),
    resolution: cloneValue(provider.resolution)
  };
}

function validateProvider(candidate, extensionId) {
  if (!isPlainObject(candidate)) return null;
  if (typeof candidate.id !== 'string' || !PROVIDER_ID.test(candidate.id)) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;
  if (typeof candidate.generate !== 'function') return null;

  const parameters = normalizeFields(candidate.parameters, 'parameters', MAX_PARAMETERS);
  return {
    id: candidate.id,
    name: candidate.name.trim(),
    description: typeof candidate.description === 'string' ? candidate.description : '',
    configFields: normalizeFields(candidate.configFields, 'config', MAX_CONFIG_FIELDS),
    parameters,
    resolution: normalizeResolution(candidate.resolution, parameters),
    generate: candidate.generate,
    extensionId
  };
}

async function loadExtensionProvider(manifest) {
  if (!manifest.hasImagegen) return null;
  try {
    const { module } = await importExtensionModule(manifest, 'imagegen.js');
    const candidate = module.default ?? module.imagegen;
    return validateProvider(candidate, manifest.id);
  } catch (error) {
    console.error(`Failed to load image generation extension ${manifest.id}`, error);
    return null;
  }
}

async function loadedProviders(user) {
  const manifests = await listEnabledManifests(user, 'hasImagegen');
  const providers = [];
  for (const manifest of manifests) {
    const provider = await loadExtensionProvider(manifest);
    if (provider) providers.push(provider);
  }
  return providers.sort((a, b) => a.name.localeCompare(b.name));
}

async function providerMap(user) {
  const providers = await loadedProviders(user);
  return new Map(providers.map(provider => [provider.id, provider]));
}

export async function listImagegenProviders(user) {
  return (await loadedProviders(user)).map(publicProvider);
}

function normalizeEntityName(value, label) {
  const name = String(value ?? '').normalize('NFKC').trim();
  if (!name) throw new ImagegenInputError(`${label} is required`);
  if (name.length > PROFILE_NAME_MAX) {
    throw new ImagegenInputError(`${label} must be at most ${PROFILE_NAME_MAX} characters`);
  }
  if (RESERVED_PROFILE_NAMES.has(name)) throw new ImagegenInputError(`${label} is reserved`);
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new ImagegenInputError(`${label} contains invalid characters`);
  }
  return name;
}

function normalizeProfileName(value) {
  return normalizeEntityName(value, 'Profile name');
}

function normalizeConnectionName(value) {
  return normalizeEntityName(value, 'Connection name');
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function connectionSignature(connection) {
  return `${connection.provider}\n${JSON.stringify(isPlainObject(connection.config) ? connection.config : {})}`;
}

function uniqueConnectionName(base, connections) {
  if (!hasOwn(connections, base)) return base;
  const fallback = `${base} connection`;
  if (!hasOwn(connections, fallback)) return fallback;
  let index = 2;
  while (hasOwn(connections, `${fallback} ${index}`)) index += 1;
  return `${fallback} ${index}`;
}

function migrateImagegen(imagegen) {
  const connections = imagegen.connections;
  const profiles = imagegen.profiles;
  const signatures = new Map();

  for (const [name, connection] of Object.entries(connections)) {
    if (isPlainObject(connection) && typeof connection.provider === 'string') {
      signatures.set(connectionSignature(connection), name);
    }
  }

  for (const [name, profile] of Object.entries(profiles)) {
    if (!isPlainObject(profile) || typeof profile.connection === 'string') continue;
    if (typeof profile.provider !== 'string') continue;
    const legacy = {
      provider: profile.provider,
      config: isPlainObject(profile.config) ? profile.config : {}
    };
    const signature = connectionSignature(legacy);
    let connectionName = signatures.get(signature);
    if (!connectionName) {
      connectionName = uniqueConnectionName(name, connections);
      connections[connectionName] = legacy;
      signatures.set(signature, connectionName);
    }
    profiles[name] = {
      connection: connectionName,
      params: isPlainObject(profile.params) ? profile.params : {}
    };
  }
}

function imagegenState(settings) {
  if (!isPlainObject(settings.imagegen)) settings.imagegen = {};
  if (!isPlainObject(settings.imagegen.connections)) settings.imagegen.connections = {};
  if (!isPlainObject(settings.imagegen.profiles)) settings.imagegen.profiles = {};
  migrateImagegen(settings.imagegen);
  return settings.imagegen;
}

async function readImagegen(user) {
  const settings = await loadSettings(user);
  const stored = isPlainObject(settings.imagegen) ? structuredClone(settings.imagegen) : {};
  return { settings, imagegen: imagegenState({ imagegen: stored }) };
}

function fieldValue(field, value, existing, kind) {
  const existingValue = existing && hasOwn(existing, field.name) ? existing[field.name] : undefined;
  const fallback = existingValue !== undefined ? existingValue : field.default;
  const input = value !== undefined ? value : fallback;

  if (field.secret && kind === 'config') {
    if (value === undefined) return existingValue === undefined ? (field.default ?? '') : existingValue;
    if (value === null) return '';
  }

  if (field.type === 'boolean') return input === true || input === 1;
  if (field.type === 'enum') {
    const match = field.options.find(option => Object.is(option.value, input) || String(option.value) === String(input));
    return match ? match.value : field.options[0].value;
  }
  if (field.type === 'number' || field.type === 'integer') {
    if (input === null || input === undefined || input === '') {
      if (field.nullable) return null;
      return field.default ?? 0;
    }
    const number = Number(input);
    if (!Number.isFinite(number)) throw new ImagegenInputError(`${field.label} must be a number`);
    const result = field.type === 'integer' ? Math.trunc(number) : number;
    if (Number.isFinite(field.min) && result < field.min) {
      throw new ImagegenInputError(`${field.label} must be at least ${field.min}`);
    }
    if (Number.isFinite(field.max) && result > field.max) {
      throw new ImagegenInputError(`${field.label} must be at most ${field.max}`);
    }
    return result;
  }

  const text = input === null || input === undefined ? '' : String(input);
  if (text.length > 8192) throw new ImagegenInputError(`${field.label} is too long`);
  if (field.type === 'password') {
    if (/[\r\n]/.test(text)) throw new ImagegenInputError(`${field.label} contains invalid characters`);
    return text;
  }
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new ImagegenInputError(`${field.label} contains invalid characters`);
  }
  if (field.type === 'url') {
    const url = text.trim();
    if (!url) throw new ImagegenInputError(`${field.label} is required`);
    try {
      return validateHttpUrl(url, field.label, { maxLength: 8192 });
    } catch (error) {
      throw new ImagegenInputError(error.message);
    }
  }
  return text.trim();
}

function normalizeConnection(provider, input, existing = null) {
  const configInput = isPlainObject(input?.config) ? input.config : {};
  const existingConfig = isPlainObject(existing?.config) ? existing.config : {};
  const config = {};
  for (const field of provider.configFields) {
    config[field.name] = fieldValue(field, configInput[field.name], existingConfig, 'config');
  }
  const connection = { provider: provider.id, config };
  if (JSON.stringify(connection).length > MAX_CONNECTION_BYTES) {
    throw new ImagegenInputError('Connection is too large');
  }
  return connection;
}

function normalizePromptAffix(value, label) {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (text.length > MAX_PROMPT_AFFIX_LENGTH) {
    throw new ImagegenInputError(`${label} must be at most ${MAX_PROMPT_AFFIX_LENGTH} characters`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw new ImagegenInputError(`${label} contains invalid characters`);
  }
  return text.trim();
}

function joinPromptText(left, right) {
  const first = left.trimEnd();
  const second = right.trimStart();
  if (!first) return second;
  if (!second) return first;
  if (/^[,.;:!?]/.test(second)) return `${first}${second}`;
  return `${first} ${second}`;
}

function composePrompt(profile, prompt) {
  return joinPromptText(joinPromptText(profile.promptPrefix, prompt), profile.promptSuffix);
}

function normalizeProfile(provider, connectionName, input, existing = null) {
  const paramsInput = isPlainObject(input?.params) ? input.params : {};
  const existingParams = isPlainObject(existing?.params) ? existing.params : {};
  const params = {};
  for (const field of provider.parameters) {
    params[field.name] = fieldValue(field, paramsInput[field.name], existingParams, 'params');
  }
  const promptPrefix = normalizePromptAffix(
    input?.promptPrefix !== undefined ? input.promptPrefix : existing?.promptPrefix,
    'Prompt prefix'
  );
  const promptSuffix = normalizePromptAffix(
    input?.promptSuffix !== undefined ? input.promptSuffix : existing?.promptSuffix,
    'Prompt suffix'
  );
  const lockAspectRatio = input?.lockAspectRatio === undefined
    ? existing?.lockAspectRatio === true
    : input.lockAspectRatio === true;
  const profile = { connection: connectionName, promptPrefix, promptSuffix, lockAspectRatio, params };
  if (JSON.stringify(profile).length > MAX_PROFILE_BYTES) {
    throw new ImagegenInputError('Profile is too large');
  }
  return profile;
}

function publicConnectionShape(name, provider) {
  return { name, provider, available: false, config: {}, secrets: [] };
}

function publicConnection(name, raw, providers) {
  const provider = providers.get(raw.provider);
  if (!provider) {
    return publicConnectionShape(name, typeof raw.provider === 'string' ? raw.provider : '');
  }

  let connection;
  try {
    connection = normalizeConnection(provider, raw, raw);
  } catch {
    connection = { provider: provider.id, config: {} };
  }

  const secrets = [];
  for (const field of provider.configFields) {
    if (!field.secret) continue;
    const value = connection.config[field.name];
    if (typeof value === 'string' && value) secrets.push(field.name);
    delete connection.config[field.name];
  }

  return {
    ...publicConnectionShape(name, provider.id),
    available: true,
    config: connection.config,
    secrets
  };
}

function publicProfileShape(name, connection, provider) {
  return { name, connection, provider, available: false, promptPrefix: '', promptSuffix: '', lockAspectRatio: false, params: {} };
}

function publicProfile(name, raw, imagegen, providers) {
  const connectionName = typeof raw.connection === 'string' ? raw.connection : '';
  const rawConnection = imagegen.connections[connectionName];
  if (!isPlainObject(rawConnection)) {
    return publicProfileShape(name, connectionName, '');
  }

  const provider = providers.get(rawConnection.provider);
  if (!provider) {
    return publicProfileShape(name, connectionName, typeof rawConnection.provider === 'string' ? rawConnection.provider : '');
  }

  let profile;
  try {
    profile = normalizeProfile(provider, connectionName, raw, raw);
  } catch {
    profile = { connection: connectionName, promptPrefix: '', promptSuffix: '', lockAspectRatio: false, params: {} };
  }

  return {
    ...publicProfileShape(name, connectionName, provider.id),
    available: true,
    promptPrefix: profile.promptPrefix,
    promptSuffix: profile.promptSuffix,
    lockAspectRatio: profile.lockAspectRatio,
    params: profile.params
  };
}

export async function listImagegenConnections(user) {
  const { imagegen } = await readImagegen(user);
  const providers = await providerMap(user);
  return Object.entries(imagegen.connections)
    .map(([name, raw]) => publicConnection(name, isPlainObject(raw) ? raw : {}, providers))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export async function createImagegenConnection(user, input) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Connection must be an object');
  const name = normalizeConnectionName(input.name);
  const providers = await providerMap(user);
  const provider = providers.get(String(input.provider ?? ''));
  if (!provider) throw new ImagegenInputError('Unknown image generation provider');

  let connection;
  await updateSettings(user, settings => {
    const imagegen = imagegenState(settings);
    if (hasOwn(imagegen.connections, name)) {
      throw new ImagegenInputError('A connection with that name already exists');
    }
    if (Object.keys(imagegen.connections).length >= MAX_CONNECTIONS) {
      throw new ImagegenInputError(`At most ${MAX_CONNECTIONS} connections are supported`);
    }
    connection = normalizeConnection(provider, input, null);
    imagegen.connections[name] = connection;
  });

  return publicConnection(name, connection, providers);
}

export async function updateImagegenConnection(user, currentName, input) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Connection must be an object');
  const originalName = normalizeConnectionName(currentName);
  const providers = await providerMap(user);

  let nextName = originalName;
  let connection;
  await updateSettings(user, settings => {
    const imagegen = imagegenState(settings);
    const existing = imagegen.connections[originalName];
    if (!isPlainObject(existing)) throw new ImagegenNotFoundError('Connection not found');

    const provider = providers.get(String(input.provider ?? existing.provider ?? ''));
    if (!provider) throw new ImagegenInputError('Unknown image generation provider');

    nextName = input.name === undefined ? originalName : normalizeConnectionName(input.name);
    if (nextName !== originalName && hasOwn(imagegen.connections, nextName)) {
      throw new ImagegenInputError('A connection with that name already exists');
    }

    connection = normalizeConnection(provider, input, existing);
    if (nextName !== originalName) {
      delete imagegen.connections[originalName];
      for (const profile of Object.values(imagegen.profiles)) {
        if (isPlainObject(profile) && profile.connection === originalName) profile.connection = nextName;
      }
    }
    imagegen.connections[nextName] = connection;
  });

  return publicConnection(nextName, connection, providers);
}

export async function deleteImagegenConnection(user, name) {
  const connectionName = normalizeConnectionName(name);
  await updateSettings(user, settings => {
    const imagegen = imagegenState(settings);
    if (!hasOwn(imagegen.connections, connectionName)) {
      throw new ImagegenNotFoundError('Connection not found');
    }
    const usedBy = Object.entries(imagegen.profiles)
      .filter(([, profile]) => isPlainObject(profile) && profile.connection === connectionName)
      .map(([profileName]) => profileName);
    if (usedBy.length > 0) {
      throw new ImagegenInputError(`Connection is used by profile: ${usedBy.join(', ')}`);
    }
    delete imagegen.connections[connectionName];
  });
  return { deleted: connectionName };
}

export async function listImagegenProfiles(user) {
  const { imagegen } = await readImagegen(user);
  const providers = await providerMap(user);
  return Object.entries(imagegen.profiles)
    .map(([name, raw]) => publicProfile(name, isPlainObject(raw) ? raw : {}, imagegen, providers))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export async function createImagegenProfile(user, input) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Profile must be an object');
  const name = normalizeProfileName(input.name);
  const connectionName = normalizeConnectionName(input.connection);
  const providers = await providerMap(user);

  let profile;
  const saved = await updateSettings(user, settings => {
    const imagegen = imagegenState(settings);
    const rawConnection = imagegen.connections[connectionName];
    if (!isPlainObject(rawConnection)) throw new ImagegenInputError('Unknown image generation connection');

    const provider = providers.get(rawConnection.provider);
    if (!provider) throw new ImagegenInputError('The connection provider is not available');

    if (hasOwn(imagegen.profiles, name)) {
      throw new ImagegenInputError('A profile with that name already exists');
    }
    if (Object.keys(imagegen.profiles).length >= MAX_PROFILES) {
      throw new ImagegenInputError(`At most ${MAX_PROFILES} profiles are supported`);
    }

    profile = normalizeProfile(provider, connectionName, input, null);
    imagegen.profiles[name] = profile;
  });

  return publicProfile(name, profile, imagegenState(saved), providers);
}

export async function updateImagegenProfile(user, currentName, input) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Profile must be an object');
  const originalName = normalizeProfileName(currentName);
  const providers = await providerMap(user);

  let nextName = originalName;
  let profile;
  const saved = await updateSettings(user, settings => {
    const imagegen = imagegenState(settings);
    const existing = imagegen.profiles[originalName];
    if (!isPlainObject(existing)) throw new ImagegenNotFoundError('Profile not found');

    const connectionName = input.connection === undefined
      ? existing.connection
      : normalizeConnectionName(input.connection);
    const rawConnection = imagegen.connections[connectionName];
    if (!isPlainObject(rawConnection)) throw new ImagegenInputError('Unknown image generation connection');

    const provider = providers.get(rawConnection.provider);
    if (!provider) throw new ImagegenInputError('The connection provider is not available');

    nextName = input.name === undefined ? originalName : normalizeProfileName(input.name);
    if (nextName !== originalName && hasOwn(imagegen.profiles, nextName)) {
      throw new ImagegenInputError('A profile with that name already exists');
    }

    profile = normalizeProfile(provider, connectionName, input, existing);
    if (nextName !== originalName) delete imagegen.profiles[originalName];
    imagegen.profiles[nextName] = profile;
  });

  return publicProfile(nextName, profile, imagegenState(saved), providers);
}

export async function deleteImagegenProfile(user, name) {
  const profileName = normalizeProfileName(name);
  await updateSettings(user, settings => {
    const imagegen = imagegenState(settings);
    if (!hasOwn(imagegen.profiles, profileName)) throw new ImagegenNotFoundError('Profile not found');
    delete imagegen.profiles[profileName];
  });
  return { deleted: profileName };
}

function normalizeGeneratedImages(result) {
  if (!isPlainObject(result)) throw new ImagegenProviderError('Image provider returned an invalid result');
  const items = Array.isArray(result.images) ? result.images : [];
  if (items.length === 0) throw new ImagegenProviderError('Image provider returned no images');
  if (items.length > MAX_IMAGES) throw new ImagegenProviderError(`At most ${MAX_IMAGES} images are supported`);

  const images = [];
  let totalBytes = 0;
  for (const item of items) {
    if (!isPlainObject(item)) throw new ImagegenProviderError('Image provider returned an invalid image');
    const buffer = decodeImageData(item);
    if (!buffer || buffer.length === 0) throw new ImagegenProviderError('Image provider returned an empty image');
    if (buffer.length > MAX_IMAGE_BYTES) throw new ImagegenProviderError('Generated image is too large');
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) throw new ImagegenProviderError('Generated images are too large');

    const mime = IMAGE_MIME_TYPES.has(item.mime) ? item.mime : detectImageMime(buffer);
    const image = {
      mime,
      base64: buffer.toString('base64'),
      width: Number.isInteger(item.width) && item.width > 0 ? item.width : null,
      height: Number.isInteger(item.height) && item.height > 0 ? item.height : null,
      seed: Number.isFinite(item.seed) ? item.seed : null
    };
    if (isPlainObject(item.info)) {
      let info;
      try {
        info = JSON.stringify(item.info);
      } catch {
        info = '';
      }
      if (info && info.length <= MAX_INFO_BYTES) image.info = cloneValue(item.info);
    }
    images.push(image);
  }
  return { images };
}

export async function generateImage(user, input, options = {}) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Request body must be an object');
  const profileName = normalizeProfileName(input.profile);
  if (typeof input.prompt !== 'string') throw new ImagegenInputError('Prompt is required');
  const prompt = input.prompt.trim();
  if (!prompt) throw new ImagegenInputError('Prompt is required');
  if (prompt.length > MAX_PROMPT_LENGTH) {
    throw new ImagegenInputError(`Prompt must be at most ${MAX_PROMPT_LENGTH} characters`);
  }
  const ratio = parseAspectRatio(input.aspectRatio);
  const seed = input.seed === undefined || input.seed === null ? null : input.seed;
  if (seed !== null && !Number.isInteger(seed)) {
    throw new ImagegenInputError('Seed must be an integer');
  }
  const batchSize = input.batchSize === undefined || input.batchSize === null ? null : input.batchSize;
  if (batchSize !== null && (!Number.isInteger(batchSize) || batchSize < 1)) {
    throw new ImagegenInputError('Batch size must be a positive integer');
  }

  const { imagegen } = await readImagegen(user);
  const raw = imagegen.profiles[profileName];
  if (!isPlainObject(raw)) throw new ImagegenNotFoundError('Profile not found');

  const connectionName = typeof raw.connection === 'string' ? raw.connection : '';
  const rawConnection = imagegen.connections[connectionName];
  if (!isPlainObject(rawConnection)) throw new ImagegenNotFoundError('Image generation connection is not available');

  const providers = await providerMap(user);
  const provider = providers.get(rawConnection.provider);
  if (!provider) throw new ImagegenNotFoundError('Image generation provider is not available');

  const connection = normalizeConnection(provider, rawConnection, rawConnection);
  const profile = normalizeProfile(provider, connectionName, raw, raw);
  const fitted = ratio === null || profile.lockAspectRatio
    ? profile.params
    : fitProfileResolution(provider, profile.params, ratio);
  const params = seed === null && batchSize === null
    ? fitted
    : { ...fitted, ...(seed === null ? {} : { seed }), ...(batchSize === null ? {} : { batchSize }) };
  if (seed !== null) checkParameterRange(provider, 'seed', seed, 'Seed');
  if (batchSize !== null) checkParameterRange(provider, 'batchSize', batchSize, 'Batch size');
  const finalPrompt = composePrompt(profile, prompt);
  let result;
  try {
    result = await provider.generate(
      {
        prompt: finalPrompt,
        config: connection.config,
        params,
        signal: options.signal
      },
      { fetch: options.fetch }
    );
  } catch (error) {
    if (error instanceof ImagegenProviderError || error instanceof ImagegenInputError) throw error;
    if (error?.name === 'AbortError') throw new ImagegenProviderError('Image generation was cancelled');
    throw new ImagegenProviderError(error?.message || 'Image generation failed');
  }

  return normalizeGeneratedImages(result);
}
