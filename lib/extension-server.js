import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXTENSIONS_ROOT, isExtensionEnabled, listExtensionManifests } from './extensions.js';
import { loadSettings } from './settings.js';
import { userExtensionDirectory } from './users.js';

const DEFAULT_BODY_LIMIT = 16 * 1024 * 1024;
const serverModules = new Map();

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function readBody(request, limit = DEFAULT_BODY_LIMIT) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) {
      const error = new Error('Request body too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request, limit = DEFAULT_BODY_LIMIT) {
  const body = await readBody(request, limit);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    throw error;
  }
}

function sendJson(response, status, payload) {
  if (response.headersSent || response.destroyed || response.writableEnded) return;
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(body);
}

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
    response.writeHead(status, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers
    });
    response.end(body);
    return;
  }
  if (status === 204) {
    response.writeHead(status, headers);
    response.end();
    return;
  }
  sendJson(response, status, result);
}

async function loadHandler(manifest) {
  const file = path.join(EXTENSIONS_ROOT, manifest.directory, 'server.js');
  const stats = await fs.stat(file);
  const cached = serverModules.get(manifest.id);
  if (cached && cached.mtimeMs === stats.mtimeMs) return cached.handler;

  const module = await import(`${pathToFileURL(file).href}?v=${stats.mtimeMs}`);
  const candidate = module.default ?? module;
  const handler = typeof candidate === 'function'
    ? candidate
    : (typeof candidate?.handle === 'function' ? candidate.handle : null);
  if (!handler) throw new Error(`Extension server ${manifest.id} has no handler`);

  serverModules.set(manifest.id, { mtimeMs: stats.mtimeMs, handler });
  return handler;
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
    readJson: limit => readJson(request, limit ?? DEFAULT_BODY_LIMIT)
  });

  if (result === undefined || result === null) return false;
  sendResult(response, result);
  return true;
}
