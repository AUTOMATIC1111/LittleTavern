import { prefetchFontsForUser } from '../font-catalog.js';
import { sendJson } from '../http.js';
import { loadContexts, saveContexts } from '../context.js';
import { loadToolStates, saveToolOverrides, saveToolStates } from '../tools.js';
import { deleteOldArchivedChats, listOldArchivedChats } from '../archived-chats.js';
import { rememberImageMetadataBatch } from '../image-metadata.js';
import { loadUiSettings, saveUiSettings } from '../ui-settings.js';

export function registerAppDataRoutes(router) {
  router.get('/api/ui-settings', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, await loadUiSettings(user));
  });

  router.put('/api/ui-settings', { auth: 'user', body: true }, async ({ response, user, body }) => {
    try {
      sendJson(response, 200, { settings: await saveUiSettings(user, body) });
      prefetchFontsForUser(user).catch(error => console.error(error.message));
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
  });

  router.get('/api/archived-chats', { auth: 'user' }, async ({ response, user, query }) => {
    const days = query.get('olderThanDays');
    try {
      sendJson(response, 200, { count: (await listOldArchivedChats(user, days)).length });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: 'Failed to list archived chats' });
    }
  });

  router.delete('/api/archived-chats', { auth: 'user' }, async ({ response, user, query }) => {
    const days = query.get('olderThanDays');
    try {
      sendJson(response, 200, await deleteOldArchivedChats(user, days));
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: 'Failed to delete archived chats' });
    }
  });

  router.get('/api/context', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, await loadContexts(user));
  });

  router.put('/api/context', { auth: 'user', body: true }, async ({ response, user, body }) => {
    try {
      sendJson(response, 200, await saveContexts(user, body));
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
  });

  router.get('/api/tools', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, await loadToolStates(user));
  });

  router.put('/api/tools', { auth: 'user', body: true }, async ({ response, user, body }) => {
    try {
      const saved = await saveToolStates(user, body.tools, body.groups);
      if (body.characterId !== undefined && body.characterId !== null) {
        const overrideState = await saveToolOverrides(user, body.characterId, body.overrides);
        sendJson(response, 200, { ...saved, characterId: String(body.characterId), ...overrideState });
      } else {
        sendJson(response, 200, saved);
      }
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
  });

  router.post('/api/image-metadata', { auth: 'user', body: true }, async ({ response, body }) => {
    const entries = Array.isArray(body?.images) ? body.images : [body];
    try {
      sendJson(response, 200, { images: await rememberImageMetadataBatch(entries) });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: 'Failed to save image metadata' });
    }
  });
}
