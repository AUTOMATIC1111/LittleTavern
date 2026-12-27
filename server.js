import fs from 'node:fs/promises';
import http from 'node:http';
import http2 from 'node:http2';
import path from 'node:path';
import { ensureExistingUsers, listUsers } from './lib/users.js';
import { isLoopbackHostname } from './lib/identity.js';
import { sendJson } from './lib/http.js';
import { MAX_BODY_BYTES } from './lib/route-helpers.js';
import { abortActiveRequests } from './lib/request-state.js';
import { createRouter } from './lib/router.js';
import { serveStatic } from './lib/static.js';
import { warmCharacterIndexes } from './lib/characters.js';
import { listExtensionManifests } from './lib/extensions.js';
import { prefetchExtensionAssets } from './lib/asset-cache.js';
import { startFontCatalog } from './lib/font-catalog.js';
import { startExtensionServers } from './lib/extension-server.js';
import { registerAppDataRoutes } from './lib/routes/app-data.js';
import { registerAssetRoutes } from './lib/routes/assets.js';
import { registerCharacterRoutes } from './lib/routes/characters.js';
import { registerCharacterChatRoutes } from './lib/routes/character-chats.js';
import { registerExtensionRoutes } from './lib/routes/extensions.js';
import { registerFontRoutes } from './lib/routes/fonts.js';
import { registerImagegenRoutes } from './lib/routes/imagegen.js';
import { registerInstructTemplateRoutes } from './lib/routes/instruct-templates.js';
import { registerProviderRoutes } from './lib/routes/providers.js';
import { registerSystemRoutes } from './lib/routes/system.js';
import { registerTrashRoutes } from './lib/routes/trash.js';
import { registerUserRoutes } from './lib/routes/users.js';

const PORT = Number(process.env.PORT || 9123);
const HOST = process.env.HOST || '127.0.0.1';
const LOOPBACK_BIND = isLoopbackHostname(HOST);

function parseHostHeader(header, scheme) {
  if (typeof header !== 'string') return null;
  try {
    const url = new URL(`${scheme}://${header}`);
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function hostHeaderAllowed(hostUrl) {
  if (!LOOPBACK_BIND) return true;
  return hostUrl !== null && isLoopbackHostname(hostUrl.hostname);
}

function originHeaderAllowed(origin, hostUrl, scheme) {
  if (origin === undefined) return true;
  if (!hostUrl) return false;
  try {
    const originUrl = new URL(origin);
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;
    if (scheme === 'https' && originUrl.protocol !== 'https:') return false;
    return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase();
  } catch {
    return false;
  }
}

async function readTlsFile(name, filePath) {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    throw new Error(`Failed to read ${name} file ${filePath}: ${error.message}`);
  }
}

async function createAppServer(handler) {
  const certPath = String(process.env.TLS_CERT ?? '').trim();
  const keyPath = String(process.env.TLS_KEY ?? '').trim();
  if (!certPath && !keyPath) {
    return { server: http.createServer(handler), secure: false };
  }
  if (!certPath || !keyPath) {
    throw new Error('TLS_CERT and TLS_KEY must both be set to enable HTTPS');
  }
  const resolvedCert = path.resolve(certPath);
  const resolvedKey = path.resolve(keyPath);
  const [cert, key] = await Promise.all([
    readTlsFile('TLS_CERT', resolvedCert),
    readTlsFile('TLS_KEY', resolvedKey)
  ]);
  try {
    return {
      server: http2.createSecureServer({ key, cert, allowHTTP1: true }, handler),
      secure: true
    };
  } catch (error) {
    throw new Error(`Failed to configure HTTPS: ${error.message}`);
  }
}

const router = createRouter({ maxBodyBytes: MAX_BODY_BYTES });

registerAssetRoutes(router);
registerSystemRoutes(router);
registerUserRoutes(router);
registerFontRoutes(router);
registerAppDataRoutes(router);
registerExtensionRoutes(router);
registerCharacterRoutes(router);
registerCharacterChatRoutes(router);
registerTrashRoutes(router);
registerProviderRoutes(router);
registerImagegenRoutes(router);
registerInstructTemplateRoutes(router);

router.all('/api/*rest', ({ response }) => {
  sendJson(response, 404, { error: 'Not found' });
});

let scheme = 'http';
let shuttingDown = false;
const SOCKET_STATE = Symbol('tavernTlsSocketState');
const http2Sessions = new Set();
const sockets = new Set();
const tlsSockets = new Set();

function closeIdleHttp1Socket(socket) {
  if (socket.destroyed) return;
  if (typeof socket.destroySoon === 'function') socket.destroySoon();
  else socket.destroy();
}

function tlsStateFor(socket) {
  return socket?.[SOCKET_STATE] || null;
}

function trackHttp1Request(request, response) {
  const state = tlsStateFor(request.socket);
  if (!state || state.http2) return;
  state.activeRequests += 1;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    state.activeRequests = Math.max(0, state.activeRequests - 1);
    if (state.activeRequests === 0 && shuttingDown) closeIdleHttp1Socket(state.socket);
  };
  response.once('finish', finish);
  response.once('close', finish);
}

async function handleRequest(request, response) {
  if (scheme === 'https' && request.httpVersionMajor !== 2) trackHttp1Request(request, response);
  try {
    const authority = request.headers[':authority'];
    const host = request.headers.host;
    if (authority !== undefined && host !== undefined && authority.toLowerCase() !== host.toLowerCase()) {
      sendJson(response, 403, { error: 'Host is not allowed' });
      return;
    }
    const hostUrl = parseHostHeader(authority ?? host, scheme);
    if (!hostHeaderAllowed(hostUrl) || !originHeaderAllowed(request.headers.origin, hostUrl, scheme)) {
      sendJson(response, 403, { error: 'Host is not allowed' });
      return;
    }
    const url = new URL(request.url, 'http://localhost');
    if (await router.handle(request, response, url)) return;
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error(error);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    sendJson(response, 500, { error: 'Internal server error' });
  }
}

let server;
try {
  const created = await createAppServer(handleRequest);
  server = created.server;
  if (created.secure) scheme = 'https';
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (scheme === 'https') {
  server.on('session', session => {
    http2Sessions.add(session);
    const socket = session.socket;
    if (socket) {
      const state = tlsStateFor(socket);
      if (state) state.http2 = true;
      else socket[SOCKET_STATE] = { socket, activeRequests: 0, http2: true };
    }
    session.once('close', () => http2Sessions.delete(session));
  });
  server.on('sessionError', error => {
    if (error?.code === 'ECONNRESET') return;
    console.error('HTTP/2 session error', error);
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('secureConnection', socket => {
    const existing = tlsStateFor(socket);
    if (existing) {
      existing.socket = socket;
      if (socket.alpnProtocol === 'h2') existing.http2 = true;
    } else {
      socket[SOCKET_STATE] = { socket, activeRequests: 0, http2: socket.alpnProtocol === 'h2' };
    }
    tlsSockets.add(socket);
    socket.once('close', () => tlsSockets.delete(socket));
  });
}

try {
  await ensureExistingUsers();
} catch (error) {
  console.error('Failed to initialize storage', error);
  process.exit(1);
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down`);
  abortActiveRequests();
  for (const socket of [...tlsSockets]) {
    const state = tlsStateFor(socket);
    if (state?.http2) continue;
    if (!state || state.activeRequests === 0) closeIdleHttp1Socket(socket);
  }
  for (const session of [...http2Sessions]) session.close();
  server.closeIdleConnections?.();
  const force = setTimeout(() => {
    console.error('Shutdown timed out');
    for (const session of [...http2Sessions]) session.destroy();
    for (const socket of [...tlsSockets]) socket.destroy();
    for (const socket of [...sockets]) socket.destroy();
    server.closeAllConnections?.();
    process.exit(1);
  }, 5000);
  force.unref();
  server.close(error => {
    clearTimeout(force);
    if (error) {
      console.error('Shutdown failed', error);
      process.exitCode = 1;
    }
    process.exit();
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

if (process.env.TAVERN_SHUTDOWN_STDIN === '1' && process.stdin) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    if (String(chunk).includes('shutdown')) shutdown('stdin');
  });
  process.stdin.on('end', () => shutdown('stdin'));
  process.stdin.on('error', () => shutdown('stdin'));
  process.stdin.resume();
}

server.listen(PORT, HOST, async () => {
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : PORT;
  console.log(`Little Tavern listening on ${scheme}://${HOST}:${port}`);
  startFontCatalog().catch(error => console.error(error.message));
  try {
    await warmCharacterIndexes(await listUsers());
  } catch (error) {
    console.error('Failed to warm character index', error);
  }
  try {
    const manifests = await listExtensionManifests();
    for (const manifest of manifests) {
      if (Object.keys(manifest.assets || {}).length > 0) prefetchExtensionAssets(manifest);
    }
  } catch (error) {
    console.error('Failed to prefetch extension assets', error);
  }
  try {
    await startExtensionServers();
  } catch (error) {
    console.error('Failed to start extension servers', error);
  }
});
