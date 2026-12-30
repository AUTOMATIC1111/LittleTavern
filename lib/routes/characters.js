import {
  createCharacter,
  deleteCharacter,
  exportCharacterCard,
  getCharacterCard,
  getCharacterMeta,
  importCharacterCard,
  loadCharacterGreetingImages,
  queryCharacters,
  readAvatar,
  removeAvatar,
  saveAvatar,
  updateCharacter,
  updateCharacterLorebook
} from '../characters.js';
import {
  deleteCharacterImage,
  loadCharacterCardAssets,
  readCharacterImage,
  saveCharacterImage
} from '../character-images.js';
import { loadCharacterSettings, saveCharacterSettings } from '../character-settings.js';
import { CardImportError } from '../card-import.js';
import { resolveExtensionCharacterExportProvider } from '../extension-server.js';
import { sendBuffer, sendJson } from '../http.js';
import { receiveTempUpload } from '../temp-upload.js';
import {
  MAX_AVATAR_BYTES,
  MAX_CHAT_IMAGE_BYTES,
  decodePathPart,
  headerText,
  readBytesOrSend,
  readJsonOrSend,
  respondJson,
  sendAsset,
  sendError
} from '../route-helpers.js';

const MAX_CARD_UPLOAD_BYTES = 1024 * 1024 * 1024;

function characterIdOf(params, response) {
  return decodePathPart(params.id, response, 'Invalid character id');
}

function contentDisposition(filename) {
  const name = String(filename ?? '').replace(/[\r\n]+/g, ' ').trim() || 'character';
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const RESERVED_EXPORT_HEADERS = new Set([
  'content-type',
  'content-disposition',
  'cache-control',
  'x-content-type-options',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'vary'
]);

function exportProviderHeaders(headers) {
  const filtered = {};
  for (const [name, value] of Object.entries(headers)) {
    if (RESERVED_EXPORT_HEADERS.has(String(name).toLowerCase())) continue;
    filtered[name] = value;
  }
  return filtered;
}

export function registerCharacterRoutes(router) {
  router.post('/api/characters/import', { auth: 'user' }, async ({ request, response, user }) => {
    const filename = headerText(request.headers['x-card-filename']);
    let upload;
    try {
      upload = await receiveTempUpload(request, MAX_CARD_UPLOAD_BYTES);
    } catch (error) {
      if (error.status === 413) {
        sendJson(response, 413, { error: 'Card file is too large' });
        return;
      }
      throw error;
    }
    try {
      if (upload.size === 0) {
        sendJson(response, 400, { error: 'Card file is empty' });
        return;
      }
      try {
        const character = await importCharacterCard(user, {
          path: upload.path,
          filename,
          mime: request.headers['content-type'] || '',
          duplicatePolicy: headerText(request.headers['x-card-duplicate-policy']) || undefined
        });
        sendJson(response, 201, { character });
      } catch (error) {
        if (error instanceof CardImportError || !error.code) {
          sendError(response, error, 400);
          return;
        }
        throw error;
      }
    } finally {
      await upload.cleanup();
    }
  });

  router.get('/api/characters', { auth: 'user' }, async ({ response, user, query }) => {
    sendJson(response, 200, await queryCharacters(user, {
      query: query.get('q') ?? '',
      sort: query.get('sort') ?? '',
      page: query.get('page'),
      pageSize: query.get('pageSize'),
      seed: query.get('seed')
    }));
  });

  router.post('/api/characters', { auth: 'user', body: true }, async ({ response, user, body }) => {
    try {
      sendJson(response, 201, { character: await createCharacter(user, body) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get('/api/characters/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    sendJson(response, 200, { character: await getCharacterCard(user, characterId) });
  });

  router.put('/api/characters/:id', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(response, async () => ({ character: await updateCharacter(user, characterId, parsed.body) }));
  });

  router.delete('/api/characters/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    await respondJson(response, () => deleteCharacter(user, characterId));
  });

  router.get('/api/characters/:id/meta', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const character = await getCharacterMeta(user, characterId);
    if (!character) {
      sendJson(response, 404, { error: 'Character not found' });
      return;
    }
    sendJson(response, 200, { character });
  });

  router.get('/api/characters/:id/settings', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    try {
      sendJson(response, 200, { settings: await loadCharacterSettings(user, characterId) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.put('/api/characters/:id/settings', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    try {
      sendJson(response, 200, { settings: await saveCharacterSettings(user, characterId, parsed.body.settings) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get('/api/characters/:id/export', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    await respondJson(response, async () => ({ card: await exportCharacterCard(user, characterId) }));
  });

  router.get('/api/characters/:id/export/:format', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const format = decodePathPart(params.format, response, 'Invalid export format');
    if (format === null) return;
    try {
      const provider = await resolveExtensionCharacterExportProvider(user, format);
      if (!provider) {
        sendJson(response, 404, { error: 'Unsupported export format' });
        return;
      }
      const card = await exportCharacterCard(user, characterId);
      const [avatar, assets, greetingImages] = await Promise.all([
        readAvatar(user, characterId),
        loadCharacterCardAssets(user, characterId),
        loadCharacterGreetingImages(user, characterId)
      ]);
      const readImage = async filePath => {
        const fileName = typeof filePath === 'string' ? filePath.split('/').pop() : '';
        if (!fileName) return null;
        try {
          return (await readCharacterImage(user, characterId, fileName)).data;
        } catch (error) {
          if (error?.status === 404) return null;
          throw error;
        }
      };
      const result = await provider.implementation.export({
        user,
        characterId,
        card,
        avatar,
        assets,
        greetingImages,
        extensionData: provider.extensionData,
        readAsset: asset => readImage(asset?.path),
        readGreetingImage: record => readImage(record?.path)
      });
      if (!result || typeof result !== 'object' || Array.isArray(result)
        || !(Buffer.isBuffer(result.body) || result.body instanceof Uint8Array)) {
        throw new Error('Export provider returned an invalid archive');
      }
      const body = Buffer.isBuffer(result.body) ? result.body : Buffer.from(result.body);
      const filename = typeof result.filename === 'string' && result.filename.trim()
        ? result.filename.trim()
        : `${characterId}.${format}`;
      const contentType = typeof result.contentType === 'string' && result.contentType.trim()
        ? result.contentType.trim()
        : 'application/octet-stream';
      const headers = result.headers && typeof result.headers === 'object' && !Array.isArray(result.headers)
        ? result.headers
        : {};
      sendBuffer(response, 200, body, {
        ...exportProviderHeaders(headers),
        'Content-Type': contentType,
        'Content-Disposition': contentDisposition(filename),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.put('/api/characters/:id/lorebook', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(response, async () => ({
      character: await updateCharacterLorebook(user, characterId, parsed.body?.lorebook)
    }));
  });

  const avatarReadRoute = async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const avatar = await readAvatar(user, characterId);
    if (!avatar) {
      sendJson(response, 404, { error: 'Avatar not found' });
      return;
    }
    sendAsset(request, response, avatar, {
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      ...(avatar.contentType === 'image/svg+xml' ? { 'Content-Security-Policy': "default-src 'none'; sandbox" } : {})
    });
  };

  router.get('/api/characters/:id/assets', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    sendJson(response, 200, { assets: await loadCharacterCardAssets(user, characterId) });
  });

  router.get('/api/characters/:id/avatar', { auth: 'user' }, avatarReadRoute);
  router.head('/api/characters/:id/avatar', { auth: 'user' }, avatarReadRoute);

  router.put('/api/characters/:id/avatar', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const parsed = await readBytesOrSend(request, response, MAX_AVATAR_BYTES, 'Avatar image is too large');
    if (!parsed.ok) return;
    const body = parsed.body;
    if (body.length === 0) {
      sendJson(response, 400, { error: 'Avatar image is empty' });
      return;
    }
    await respondJson(response, () => saveAvatar(user, characterId, body));
  });

  router.delete('/api/characters/:id/avatar', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    await respondJson(response, () => removeAvatar(user, characterId));
  });

  router.post('/api/characters/:id/images', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const parsed = await readBytesOrSend(request, response, MAX_CHAT_IMAGE_BYTES, 'Image is too large');
    if (!parsed.ok) return;
    const body = parsed.body;
    await respondJson(
      response,
      async () => ({ image: await saveCharacterImage(user, characterId, body, request.headers['x-image-id']) }),
      { status: 201 }
    );
  });

  const imageReadRoute = async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const fileName = decodePathPart(params.fileName, response, 'Invalid image name');
    if (fileName === null) return;
    try {
      const image = await readCharacterImage(user, characterId, fileName);
      sendAsset(request, response, image, {
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff'
      });
    } catch (error) {
      sendError(response, error);
    }
  };

  router.get('/api/characters/:id/images/:fileName', { auth: 'user' }, imageReadRoute);
  router.head('/api/characters/:id/images/:fileName', { auth: 'user' }, imageReadRoute);

  router.delete('/api/characters/:id/images/:fileName', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const fileName = decodePathPart(params.fileName, response, 'Invalid image name');
    if (fileName === null) return;
    await respondJson(response, () => deleteCharacterImage(user, characterId, fileName));
  });
}
