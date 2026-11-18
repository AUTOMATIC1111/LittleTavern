import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXTENSIONS_ROOT, listExtensionManifests } from './extensions.js';
import { loadSettings, saveSettings } from './settings.js';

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
const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  '[fd00:ec2::254]',
  'fd00:ec2::254'
]);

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

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normalizeOptions(options) {
  if (!Array.isArray(options)) return [];
  const result = [];
  for (const option of options) {
    if (isPlainObject(option)) {
      if (option.value === undefined || option.value === null) continue;
      result.push({
        value: option.value,
        label: typeof option.label === 'string' && option.label.trim() ? option.label.trim() : String(option.value)
      });
      continue;
    }
    if (option === undefined || option === null) continue;
    result.push({ value: option, label: String(option) });
  }
  return result;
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

  const options = type === 'enum' ? normalizeOptions(candidate.options) : [];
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

  return normalized;
}

function defaultFieldDefault(type) {
  if (type === 'boolean') return false;
  if (type === 'number' || type === 'integer') return null;
  return '';
}

function normalizeFields(fields, kind, limit) {
  if (!Array.isArray(fields)) return [];
  const seen = new Set();
  const result = [];
  for (const field of fields) {
    const normalized = normalizeField(field, kind);
    if (!normalized || seen.has(normalized.name)) continue;
    seen.add(normalized.name);
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

function publicProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    description: provider.description,
    extensionId: provider.extensionId,
    configFields: cloneValue(provider.configFields),
    parameters: cloneValue(provider.parameters)
  };
}

function validateProvider(candidate, extensionId) {
  if (!isPlainObject(candidate)) return null;
  if (typeof candidate.id !== 'string' || !PROVIDER_ID.test(candidate.id)) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;
  if (typeof candidate.generate !== 'function') return null;

  return {
    id: candidate.id,
    name: candidate.name.trim(),
    description: typeof candidate.description === 'string' ? candidate.description : '',
    configFields: normalizeFields(candidate.configFields, 'config', MAX_CONFIG_FIELDS),
    parameters: normalizeFields(candidate.parameters, 'parameters', MAX_PARAMETERS),
    generate: candidate.generate,
    extensionId
  };
}

async function loadExtensionProvider(manifest) {
  if (!manifest.hasImagegen) return null;
  const file = path.join(EXTENSIONS_ROOT, manifest.directory, 'imagegen.js');
  try {
    const stats = await fs.stat(file);
    const module = await import(`${pathToFileURL(file).href}?v=${stats.mtimeMs}`);
    const candidate = module.default ?? module.imagegen;
    return validateProvider(candidate, manifest.id);
  } catch (error) {
    console.error(`Failed to load image generation extension ${manifest.id}`, error);
    return null;
  }
}

async function loadedProviders(user) {
  const manifests = await listExtensionManifests();
  const settings = await loadSettings(user);
  const configured = isPlainObject(settings.extensions) ? settings.extensions : {};
  const providers = [];

  for (const manifest of manifests) {
    if (!manifest.hasImagegen) continue;
    const enabled = typeof configured[manifest.id] === 'boolean'
      ? configured[manifest.id]
      : manifest.enabledByDefault;
    if (!enabled) continue;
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

export async function getImagegenProvider(user, id) {
  if (typeof id !== 'string' || !PROVIDER_ID.test(id)) return null;
  return (await providerMap(user)).get(id) ?? null;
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
  return { settings, imagegen: imagegenState(settings) };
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
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new ImagegenInputError(`${field.label} must be a valid URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ImagegenInputError(`${field.label} must use http or https`);
    }
    if (parsed.username || parsed.password) {
      throw new ImagegenInputError(`${field.label} must not contain credentials`);
    }
    if (parsed.search || parsed.hash) {
      throw new ImagegenInputError(`${field.label} must not contain a query or fragment`);
    }
    if (BLOCKED_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new ImagegenInputError(`${field.label} host is not allowed`);
    }
    return url.replace(/\/+$/, '');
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
  const profile = { connection: connectionName, promptPrefix, promptSuffix, params };
  if (JSON.stringify(profile).length > MAX_PROFILE_BYTES) {
    throw new ImagegenInputError('Profile is too large');
  }
  return profile;
}

function publicConnection(name, raw, providers) {
  const provider = providers.get(raw.provider);
  if (!provider) {
    return {
      name,
      provider: typeof raw.provider === 'string' ? raw.provider : '',
      available: false,
      config: {},
      secrets: []
    };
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
    name,
    provider: provider.id,
    available: true,
    config: connection.config,
    secrets
  };
}

function publicProfile(name, raw, imagegen, providers) {
  const connectionName = typeof raw.connection === 'string' ? raw.connection : '';
  const rawConnection = imagegen.connections[connectionName];
  if (!isPlainObject(rawConnection)) {
    return { name, connection: connectionName, provider: '', available: false, promptPrefix: '', promptSuffix: '', params: {} };
  }

  const provider = providers.get(rawConnection.provider);
  if (!provider) {
    return {
      name,
      connection: connectionName,
      provider: typeof rawConnection.provider === 'string' ? rawConnection.provider : '',
      available: false,
      promptPrefix: '',
      promptSuffix: '',
      params: {}
    };
  }

  let profile;
  try {
    profile = normalizeProfile(provider, connectionName, raw, raw);
  } catch {
    profile = { connection: connectionName, promptPrefix: '', promptSuffix: '', params: {} };
  }

  return {
    name,
    connection: connectionName,
    provider: provider.id,
    available: true,
    promptPrefix: profile.promptPrefix,
    promptSuffix: profile.promptSuffix,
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

  const { settings, imagegen } = await readImagegen(user);
  if (hasOwn(imagegen.connections, name)) {
    throw new ImagegenInputError('A connection with that name already exists');
  }
  if (Object.keys(imagegen.connections).length >= MAX_CONNECTIONS) {
    throw new ImagegenInputError(`At most ${MAX_CONNECTIONS} connections are supported`);
  }

  const connection = normalizeConnection(provider, input, null);
  imagegen.connections[name] = connection;
  await saveSettings(user, settings);
  return publicConnection(name, connection, providers);
}

export async function updateImagegenConnection(user, currentName, input) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Connection must be an object');
  const originalName = normalizeConnectionName(currentName);
  const { settings, imagegen } = await readImagegen(user);
  const existing = imagegen.connections[originalName];
  if (!isPlainObject(existing)) throw new ImagegenNotFoundError('Connection not found');

  const providers = await providerMap(user);
  const provider = providers.get(String(input.provider ?? existing.provider ?? ''));
  if (!provider) throw new ImagegenInputError('Unknown image generation provider');

  const nextName = input.name === undefined ? originalName : normalizeConnectionName(input.name);
  if (nextName !== originalName && hasOwn(imagegen.connections, nextName)) {
    throw new ImagegenInputError('A connection with that name already exists');
  }

  const connection = normalizeConnection(provider, input, existing);
  if (nextName !== originalName) {
    delete imagegen.connections[originalName];
    for (const profile of Object.values(imagegen.profiles)) {
      if (isPlainObject(profile) && profile.connection === originalName) profile.connection = nextName;
    }
  }
  imagegen.connections[nextName] = connection;
  await saveSettings(user, settings);
  return publicConnection(nextName, connection, providers);
}

export async function deleteImagegenConnection(user, name) {
  const connectionName = normalizeConnectionName(name);
  const { settings, imagegen } = await readImagegen(user);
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
  await saveSettings(user, settings);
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
  const { settings, imagegen } = await readImagegen(user);
  const rawConnection = imagegen.connections[connectionName];
  if (!isPlainObject(rawConnection)) throw new ImagegenInputError('Unknown image generation connection');

  const providers = await providerMap(user);
  const provider = providers.get(rawConnection.provider);
  if (!provider) throw new ImagegenInputError('The connection provider is not available');

  if (hasOwn(imagegen.profiles, name)) {
    throw new ImagegenInputError('A profile with that name already exists');
  }
  if (Object.keys(imagegen.profiles).length >= MAX_PROFILES) {
    throw new ImagegenInputError(`At most ${MAX_PROFILES} profiles are supported`);
  }

  const profile = normalizeProfile(provider, connectionName, input, null);
  imagegen.profiles[name] = profile;
  await saveSettings(user, settings);
  return publicProfile(name, profile, imagegen, providers);
}

export async function updateImagegenProfile(user, currentName, input) {
  if (!isPlainObject(input)) throw new ImagegenInputError('Profile must be an object');
  const originalName = normalizeProfileName(currentName);
  const { settings, imagegen } = await readImagegen(user);
  const existing = imagegen.profiles[originalName];
  if (!isPlainObject(existing)) throw new ImagegenNotFoundError('Profile not found');

  const connectionName = input.connection === undefined
    ? existing.connection
    : normalizeConnectionName(input.connection);
  const rawConnection = imagegen.connections[connectionName];
  if (!isPlainObject(rawConnection)) throw new ImagegenInputError('Unknown image generation connection');

  const providers = await providerMap(user);
  const provider = providers.get(rawConnection.provider);
  if (!provider) throw new ImagegenInputError('The connection provider is not available');

  const nextName = input.name === undefined ? originalName : normalizeProfileName(input.name);
  if (nextName !== originalName && hasOwn(imagegen.profiles, nextName)) {
    throw new ImagegenInputError('A profile with that name already exists');
  }

  const profile = normalizeProfile(provider, connectionName, input, existing);
  if (nextName !== originalName) delete imagegen.profiles[originalName];
  imagegen.profiles[nextName] = profile;
  await saveSettings(user, settings);
  return publicProfile(nextName, profile, imagegen, providers);
}

export async function deleteImagegenProfile(user, name) {
  const profileName = normalizeProfileName(name);
  const { settings, imagegen } = await readImagegen(user);
  if (!hasOwn(imagegen.profiles, profileName)) throw new ImagegenNotFoundError('Profile not found');
  delete imagegen.profiles[profileName];
  await saveSettings(user, settings);
  return { deleted: profileName };
}

function detectMime(buffer) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 6 && buffer.subarray(0, 3).toString('ascii') === 'GIF') {
    return 'image/gif';
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return 'image/png';
}

function imageBuffer(item) {
  const value = item?.data ?? item?.base64;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') {
    const encoded = value.includes(',') && value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value;
    return Buffer.from(encoded, 'base64');
  }
  return null;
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
    const buffer = imageBuffer(item);
    if (!buffer || buffer.length === 0) throw new ImagegenProviderError('Image provider returned an empty image');
    if (buffer.length > MAX_IMAGE_BYTES) throw new ImagegenProviderError('Generated image is too large');
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) throw new ImagegenProviderError('Generated images are too large');

    const mime = IMAGE_MIME_TYPES.has(item.mime) ? item.mime : detectMime(buffer);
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
  const finalPrompt = composePrompt(profile, prompt);
  let result;
  try {
    result = await provider.generate(
      {
        prompt: finalPrompt,
        config: connection.config,
        params: profile.params,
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
