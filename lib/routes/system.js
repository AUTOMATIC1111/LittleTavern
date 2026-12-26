import path from 'node:path';
import { listUsers } from '../users.js';
import { isLoopbackAddress, isLoopbackHostname } from '../identity.js';
import { listExtensionRoots } from '../extensions.js';
import { sendJson } from '../http.js';
import { readJsonOrSend } from '../route-helpers.js';
import { PUBLIC_ROOT } from '../static.js';

function comparablePath(value) {
  const resolved = path.resolve(String(value));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function registerSystemRoutes(router) {
  router.get('/api/health', async ({ response }) => {
    try {
      const users = await listUsers();
      const listedUsers = users.filter(user => !user.hiddenFromLogin);
      sendJson(response, 200, {
        ok: true,
        users: listedUsers.length,
        uptime: Math.round(process.uptime())
      });
    } catch (error) {
      console.error('Health check failed', error);
      sendJson(response, 503, { ok: false, error: 'Storage unavailable' });
    }
  });

  router.post('/api/server/check-dirs', async ({ request, response }) => {
    if (!isLoopbackAddress(request.socket?.remoteAddress)) {
      sendJson(response, 403, { error: 'Loopback requests only' });
      return;
    }
    const originHeader = request.headers.origin;
    if (originHeader) {
      let originHost = '';
      try {
        originHost = new URL(originHeader).hostname;
      } catch {
      }
      if (!isLoopbackHostname(originHost)) {
        sendJson(response, 403, { error: 'Loopback requests only' });
        return;
      }
    }
    // Parse only after loopback and Origin checks so untrusted callers are rejected without buffering a body.
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const dirs = parsed.body?.dirs;
    if (!Array.isArray(dirs) || dirs.length === 0 || dirs.some(dir => typeof dir !== 'string' || !dir.trim())) {
      sendJson(response, 400, { error: 'dirs must be a non-empty array of directory paths' });
      return;
    }
    const served = new Set([PUBLIC_ROOT, ...listExtensionRoots()].map(comparablePath));
    sendJson(response, 200, {
      ok: true,
      app: 'little-tavern',
      match: dirs.every(dir => served.has(comparablePath(dir)))
    });
  });
}
