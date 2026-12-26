import {
  createImagegenConnection,
  createImagegenProfile,
  deleteImagegenConnection,
  deleteImagegenProfile,
  generateImage,
  listImagegenConnections,
  listImagegenProfiles,
  listImagegenProviders,
  updateImagegenConnection,
  updateImagegenProfile
} from '../imagegen.js';
import { sendJson } from '../http.js';
import { createRequestController } from '../request-state.js';
import { decodePathPart, readJsonOrSend, respondJson } from '../route-helpers.js';

function sendImagegenError(response, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status >= 500) console.error(error);
  sendJson(response, status, { error: error?.message || 'Image generation request failed' });
}

export function registerImagegenRoutes(router) {
  router.get('/api/imagegen/providers', { auth: 'user' }, async ({ response, user }) => {
    await respondJson(response, async () => ({ providers: await listImagegenProviders(user) }));
  });

  router.get('/api/imagegen/connections', { auth: 'user' }, async ({ response, user }) => {
    await respondJson(response, async () => ({ connections: await listImagegenConnections(user) }));
  });

  router.post('/api/imagegen/connections', { auth: 'user', body: true }, async ({ response, user, body }) => {
    await respondJson(
      response,
      async () => ({ connection: await createImagegenConnection(user, body) }),
      { status: 201, onError: sendImagegenError }
    );
  });

  router.get('/api/imagegen/profiles', { auth: 'user' }, async ({ response, user }) => {
    await respondJson(response, async () => ({ profiles: await listImagegenProfiles(user) }));
  });

  router.post('/api/imagegen/profiles', { auth: 'user', body: true }, async ({ response, user, body }) => {
    await respondJson(
      response,
      async () => ({ profile: await createImagegenProfile(user, body) }),
      { status: 201, onError: sendImagegenError }
    );
  });

  router.post('/api/imagegen/generate', { auth: 'user', body: true }, async ({ response, user, body }) => {
    const { controller, release } = createRequestController(response);
    try {
      sendJson(response, 200, await generateImage(user, body, { signal: controller.signal }));
    } catch (error) {
      sendImagegenError(response, error);
    } finally {
      release();
    }
  });

  router.put('/api/imagegen/connections/:name', { auth: 'user' }, async ({ request, response, user, params }) => {
    const name = decodePathPart(params.name, response, 'Invalid connection name');
    if (name === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(
      response,
      async () => ({ connection: await updateImagegenConnection(user, name, parsed.body) }),
      { onError: sendImagegenError }
    );
  });

  router.delete('/api/imagegen/connections/:name', { auth: 'user' }, async ({ response, user, params }) => {
    const name = decodePathPart(params.name, response, 'Invalid connection name');
    if (name === null) return;
    await respondJson(response, () => deleteImagegenConnection(user, name), { onError: sendImagegenError });
  });

  router.put('/api/imagegen/profiles/:name', { auth: 'user' }, async ({ request, response, user, params }) => {
    const name = decodePathPart(params.name, response, 'Invalid profile name');
    if (name === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(
      response,
      async () => ({ profile: await updateImagegenProfile(user, name, parsed.body) }),
      { onError: sendImagegenError }
    );
  });

  router.delete('/api/imagegen/profiles/:name', { auth: 'user' }, async ({ response, user, params }) => {
    const name = decodePathPart(params.name, response, 'Invalid profile name');
    if (name === null) return;
    await respondJson(response, () => deleteImagegenProfile(user, name), { onError: sendImagegenError });
  });
}
