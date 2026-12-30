import {
  getCharacterMeta,
  getDeletedCharacterCard,
  purgeDeletedCharacter,
  queryDeletedCharacters,
  readDeletedAvatar,
  restoreDeletedCharacter
} from '../characters.js';
import { removeCharacterFromGroups, syncCharacterGroups } from '../group-chats.js';
import { sendJson } from '../http.js';
import { decodePathPart, respondJson, sendAsset, sendError } from '../route-helpers.js';

export function registerTrashRoutes(router) {
  router.get('/api/trash/characters', { auth: 'user' }, async ({ response, user, query }) => {
    sendJson(response, 200, await queryDeletedCharacters(user, {
      query: query.get('q') ?? '',
      sort: query.get('sort') ?? '',
      page: query.get('page'),
      pageSize: query.get('pageSize'),
      seed: query.get('seed')
    }));
  });

  router.get('/api/trash/characters/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const record = decodePathPart(params.id, response, 'Invalid deleted character id');
    if (record === null) return;
    await respondJson(response, async () => ({ character: await getDeletedCharacterCard(user, record) }));
  });

  router.delete('/api/trash/characters/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const record = decodePathPart(params.id, response, 'Invalid deleted character id');
    if (record === null) return;
    await respondJson(response, async () => {
      const deleted = await getDeletedCharacterCard(user, record);
      const purged = await purgeDeletedCharacter(user, record);
      try {
        if (!(await getCharacterMeta(user, deleted.originalId))) {
          await removeCharacterFromGroups(user, deleted.originalId);
        }
      } catch (error) {
        console.error('Failed to clean up group references', error);
      }
      return purged;
    });
  });

  const avatarRoute = async ({ request, response, user, params }) => {
    const record = decodePathPart(params.id, response, 'Invalid deleted character id');
    if (record === null) return;
    try {
      const avatar = await readDeletedAvatar(user, record);
      if (!avatar) {
        sendJson(response, 404, { error: 'Avatar not found' });
        return;
      }
      sendAsset(request, response, avatar, {
        'Cache-Control': 'private, max-age=0, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        ...(avatar.contentType === 'image/svg+xml' ? { 'Content-Security-Policy': "default-src 'none'; sandbox" } : {})
      });
    } catch (error) {
      sendError(response, error);
    }
  };

  router.get('/api/trash/characters/:id/avatar', { auth: 'user' }, avatarRoute);
  router.head('/api/trash/characters/:id/avatar', { auth: 'user' }, avatarRoute);

  router.post('/api/trash/characters/:id/restore', { auth: 'user' }, async ({ response, user, params }) => {
    const record = decodePathPart(params.id, response, 'Invalid deleted character id');
    if (record === null) return;
    await respondJson(response, async () => {
      const restored = await restoreDeletedCharacter(user, record);
      try {
        await syncCharacterGroups(user, restored.character.id);
      } catch (error) {
        console.error('Failed to index restored group chats', error);
      }
      return restored;
    });
  });
}
