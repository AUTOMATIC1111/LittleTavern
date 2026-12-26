import { handleExtensionPublicRequest, handleExtensionRequest } from '../extension-server.js';
import { isExtensionId, listExtensions, loadExtensionData, saveExtensionData, setExtensionEnabled, setExtensionsEnabled } from '../extensions.js';
import { sendJson } from '../http.js';
import { readJsonOrSend, requireUser } from '../route-helpers.js';

export function registerExtensionRoutes(router) {
  router.get('/api/extensions', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, { extensions: await listExtensions(user) });
  });

  router.put('/api/extensions', { auth: 'user', body: true }, async ({ response, user, body }) => {
    try {
      const extensions = await setExtensionsEnabled(user, body.extensions);
      sendJson(response, 200, { extensions });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
  });

  // These routes handle every method manually so invalid ids return 404 before auth and wrong methods return 405 before body parsing.
  router.all('/api/extensions/:id/data', async ({ request, response, params }) => {
    if (!isExtensionId(params.id)) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method === 'GET') {
      try {
        sendJson(response, 200, { data: await loadExtensionData(user, params.id) });
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return;
      try {
        sendJson(response, 200, { data: await saveExtensionData(user, params.id, parsed.body) });
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
  });

  router.all('/api/extensions/:id', async ({ request, response, params }) => {
    if (!isExtensionId(params.id)) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    if (request.method !== 'PUT') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }
    const user = await requireUser(request, response);
    if (!user) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    try {
      const extensions = await setExtensionEnabled(user, params.id, parsed.body.enabled);
      sendJson(response, 200, { extensions });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
  });

  router.all('/api/extensions/:id/*rest', async ({ request, response, params, query }) => {
    if (!isExtensionId(params.id)) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const routePath = `/${params.rest}`;
    if (routePath.startsWith('/capture')) {
      try {
        if (await handleExtensionPublicRequest(request, response, params.id, routePath, query)) return;
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 500;
        if (status >= 500) console.error(error);
        sendJson(response, status, { error: error.message || 'Extension request failed' });
        return;
      }
    }
    const user = await requireUser(request, response);
    if (!user) return;
    let handled = false;
    try {
      handled = await handleExtensionRequest(request, response, user, params.id, routePath, query);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status >= 500) console.error(error);
      sendJson(response, status, { error: error.message || 'Extension request failed' });
      return;
    }
    if (handled) return;
    sendJson(response, 404, { error: 'Not found' });
  });
}
