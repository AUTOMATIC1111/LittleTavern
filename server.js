import http from 'node:http';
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

function requestHostAllowed(request) {
  // Loopback binds reject non-loopback Host and mismatched Origin headers; LAN binds skip this and rely on profile passwords.
  if (!LOOPBACK_BIND) return true;
  const hostHeader = typeof request.headers.host === 'string' ? request.headers.host : '';
  let hostUrl;
  try {
    hostUrl = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  if (hostUrl.username || hostUrl.password || !isLoopbackHostname(hostUrl.hostname)) return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    const originUrl = new URL(origin);
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;
    return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase()
      && isLoopbackHostname(originUrl.hostname);
  } catch {
    return false;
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

const server = http.createServer(async (request, response) => {
  try {
    if (!requestHostAllowed(request)) {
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
});

try {
  await ensureExistingUsers();
} catch (error) {
  console.error('Failed to initialize storage', error);
  process.exit(1);
}

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down`);
  abortActiveRequests();
  server.closeIdleConnections?.();
  const force = setTimeout(() => {
    console.error('Shutdown timed out');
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
  console.log(`Little Tavern listening on http://${HOST}:${port}`);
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
