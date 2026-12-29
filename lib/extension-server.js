import { isPlainObject } from './objects.js';
import { ensureExtensionAsset } from './asset-cache.js';
import { readBody, readJson, sendBuffer, sendJson } from './http.js';
import { characterExportOwners, importExtensionModule, isExtensionEnabled, listExtensionManifests } from './extensions.js';
import { loadSettings } from './settings.js';
import { userExtensionDirectory } from './users.js';

const DEFAULT_BODY_LIMIT = 16 * 1024 * 1024;
const serverModules = new Map();

function sendResult(response, result) {
  if (response.headersSent || response.destroyed || response.writableEnded) return;
  const status = Number.isInteger(result?.status) ? result.status : 200;
  const headers = isPlainObject(result?.headers) ? result.headers : {};
  if (result?.json !== undefined) {
    sendJson(response, status, result.json);
    return;
  }
  if (result?.body !== undefined) {
    const body = Buffer.isBuffer(result.body)
      ? result.body
      : (result.body instanceof Uint8Array ? Buffer.from(result.body) : Buffer.from(String(result.body)));
    sendBuffer(response, status, body, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers
    });
    return;
  }
  if (status === 204 || status === 304) {
    response.writeHead(status, headers);
    response.end();
    return;
  }
  sendJson(response, status, result);
}

async function loadModule(manifest) {
  const file = await importExtensionModule(manifest, 'server.js');
  const cached = serverModules.get(manifest.id);
  if (cached && cached.mtimeMs === file.mtimeMs) return cached;

  const candidate = file.module.default ?? file.module;
  const handler = typeof candidate === 'function'
    ? candidate
    : (typeof candidate?.handle === 'function' ? candidate.handle : null);
  const startup = typeof file.module.startup === 'function'
    ? file.module.startup
    : (typeof candidate?.startup === 'function' ? candidate.startup : null);
  const publicHandler = typeof candidate?.public === 'function' ? candidate.public : null;
  const characterImports = isPlainObject(file.module.characterImports)
    ? file.module.characterImports
    : (isPlainObject(candidate?.characterImports) ? candidate.characterImports : null);
  const characterExports = isPlainObject(file.module.characterExports)
    ? file.module.characterExports
    : (isPlainObject(candidate?.characterExports) ? candidate.characterExports : null);
  const entry = { mtimeMs: file.mtimeMs, handler, startup, publicHandler, characterImports, characterExports };
  serverModules.set(manifest.id, entry);
  return entry;
}

export async function listExtensionCharacterImportProviders(user) {
  const [manifests, settings] = await Promise.all([listExtensionManifests(), loadSettings(user)]);
  const store = isPlainObject(settings.extensionData) ? settings.extensionData : {};
  const providers = [];
  for (const manifest of manifests) {
    if (!manifest.hasServer || manifest.characterImports.length === 0) continue;
    if (!isExtensionEnabled(manifest, settings)) continue;
    let entry;
    try {
      entry = await loadModule(manifest);
    } catch (error) {
      console.error(`Failed to load character import extension ${manifest.id}`, error);
      continue;
    }
    if (!entry.characterImports) continue;
    for (const declaration of manifest.characterImports) {
      const implementation = entry.characterImports[declaration.id];
      if (!isPlainObject(implementation)
        || typeof implementation.probe !== 'function'
        || typeof implementation.prepare !== 'function') continue;
      providers.push({
        ...declaration,
        extensionId: manifest.id,
        implementation,
        extensionData: isPlainObject(store[manifest.id]) ? store[manifest.id] : {}
      });
    }
  }
  return providers;
}

export async function resolveExtensionCharacterExportProvider(user, format) {
  const [manifests, settings] = await Promise.all([listExtensionManifests(), loadSettings(user)]);
  const owner = characterExportOwners(manifests, settings).get(format);
  if (!owner || !owner.manifest.hasServer) return null;
  const { manifest, declaration } = owner;
  let entry;
  try {
    entry = await loadModule(manifest);
  } catch (error) {
    console.error(`Failed to load character export extension ${manifest.id}`, error);
    return null;
  }
  const implementation = entry.characterExports?.[declaration.id];
  if (!isPlainObject(implementation) || typeof implementation.export !== 'function') return null;
  const store = isPlainObject(settings.extensionData) ? settings.extensionData : {};
  return {
    ...declaration,
    extensionId: manifest.id,
    implementation,
    extensionData: isPlainObject(store[manifest.id]) ? store[manifest.id] : {}
  };
}

async function loadHandler(manifest) {
  const entry = await loadModule(manifest);
  if (!entry.handler) throw new Error(`Extension server ${manifest.id} has no handler`);
  return entry.handler;
}

export async function startExtensionServers() {
  const manifests = await listExtensionManifests();
  for (const manifest of manifests) {
    if (!manifest.hasServer) continue;
    try {
      const entry = await loadModule(manifest);
      if (entry.startup) await entry.startup();
    } catch (error) {
      console.error(`Failed to start extension server ${manifest.id}`, error);
    }
  }
}

export async function handleExtensionPublicRequest(request, response, id, routePath, query) {
  const address = request.socket?.remoteAddress || '';
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false;

  const manifests = await listExtensionManifests();
  const manifest = manifests.find(item => item.id === id);
  if (!manifest || !manifest.hasServer) return false;

  let entry;
  try {
    entry = await loadModule(manifest);
  } catch (error) {
    console.error(`Failed to load server extension ${manifest.id}`, error);
    error.status = 500;
    throw error;
  }
  if (!entry.publicHandler) return false;

  const result = await entry.publicHandler({
    user: null,
    extension: { id: manifest.id, name: manifest.name, version: manifest.version },
    method: request.method,
    path: routePath || '/',
    query,
    request,
    response,
    readBody: limit => readBody(request, limit ?? DEFAULT_BODY_LIMIT),
    readJson: limit => readJson(request, limit ?? DEFAULT_BODY_LIMIT)
  });

  if (result === undefined || result === null) return false;
  sendResult(response, result);
  return true;
}

export async function handleExtensionRequest(request, response, user, id, routePath, query) {
  const manifests = await listExtensionManifests();
  const manifest = manifests.find(item => item.id === id);
  if (!manifest || !manifest.hasServer) return false;

  const settings = await loadSettings(user);
  if (!isExtensionEnabled(manifest, settings)) return false;

  let handler;
  try {
    handler = await loadHandler(manifest);
  } catch (error) {
    console.error(`Failed to load server extension ${manifest.id}`, error);
    error.status = 500;
    throw error;
  }

  const result = await handler({
    user,
    extension: { id: manifest.id, name: manifest.name, version: manifest.version },
    method: request.method,
    path: routePath || '/',
    query,
    dataDir: userExtensionDirectory(user, id),
    request,
    response,
    readBody: limit => readBody(request, limit ?? DEFAULT_BODY_LIMIT),
    readJson: limit => readJson(request, limit ?? DEFAULT_BODY_LIMIT),
    asset(name) {
      const declaration = manifest.assets?.[name];
      if (!declaration) {
        const error = new Error(`Unknown asset: ${name}`);
        error.status = 404;
        return Promise.reject(error);
      }
      return ensureExtensionAsset(manifest.id, name, declaration);
    }
  });

  if (result === undefined || result === null) return false;
  sendResult(response, result);
  return true;
}
