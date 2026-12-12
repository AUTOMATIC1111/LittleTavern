import http from 'node:http';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUser, ensureDefaultUser, findUser, listUsers, toPublicUser } from './lib/users.js';
import { clearUserCookie, resolveUser, setUserCookie } from './lib/identity.js';
import { CardImportError } from './lib/card-import.js';
import { isPlainObject } from './lib/objects.js';
import {
  createCharacter,
  createChat,
  deleteCharacter,
  exportCharacterCard,
  getCharacterCard,
  getCharacterMeta,
  getDeletedCharacterCard,
  importCharacterCard,
  purgeDeletedCharacter,
  queryCharacters,
  queryDeletedCharacters,
  readAvatar,
  readDeletedAvatar,
  removeAvatar,
  restoreDeletedCharacter,
  saveAvatar,
  updateCharacter,
  warmCharacterIndexes
} from './lib/characters.js';
import { EXTENSIONS_ROOT, isExtensionId, listExtensionManifests, listExtensions, listFontDeclarations, loadExtensionData, readExtensionStyles, saveExtensionData, setExtensionsEnabled, setExtensionEnabled } from './lib/extensions.js';
import { ensureFontAsset, prefetchExtensionAssets } from './lib/asset-cache.js';
import { clearFontFiles, findFontFile, fontCssForFamilies, fontCssForUser, prefetchFontsForUser, refreshFonts, requiredFontSubsets, startFontCatalog } from './lib/font-catalog.js';
import { handleExtensionPublicRequest, handleExtensionRequest, startExtensionServers } from './lib/extension-server.js';
import { readBody, readJson, sendBuffer, sendJson } from './lib/http.js';
import { serializeByKey } from './lib/serialize.js';
import { createBaseStyleReader } from './lib/styles.js';
import { createIndexReader } from './lib/views.js';
import { loadUiSettings, saveUiSettings } from './lib/ui-settings.js';
import { loadContexts, saveContexts } from './lib/context.js';
import { loadToolStates, saveToolOverrides, saveToolStates } from './lib/tools.js';
import { loadCharacterSettings, saveCharacterSettings } from './lib/character-settings.js';
import {
  deleteChat,
  listArchivedChatFiles,
  listArchivedChats,
  listChats,
  loadArchivedChat,
  loadChatData,
  mergeChatData,
  readChatFile,
  saveChat,
  saveChatData
} from './lib/storage.js';
import {
  addGroupCharacter,
  archiveChatAggregate,
  decorateGroupChats,
  deleteArchivedChatAggregate,
  ensureGroupDummies,
  groupMetadata,
  removeCharacterFromGroups,
  removeGroupCharacter,
  renameGroupChat,
  resolveChatOwner,
  resolveChatTarget,
  restoreArchivedChatAggregate
} from './lib/group-chats.js';
import { deleteOldArchivedChats, listOldArchivedChats } from './lib/archived-chats.js';
import { searchChats } from './lib/chat-search.js';
import {
  deleteProvider,
  countTokens,
  getProviderVisionSupport,
  listProviderModels,
  listProviders,
  ProviderConfigError,
  ProviderInputError,
  ProviderResponseError,
  probeProviderTemplate,
  saveProvider,
  streamGenerate,
  testProviderConnection
} from './lib/providers.js';
import { listBackends } from './lib/backends.js';
import { assertLlmRequestType, deleteLlmRequestRoute, listLlmRequestTypes, LlmRequestTypeError, saveLlmRequestRoute } from './lib/llm-request-types.js';
import {
  deleteInstructTemplate,
  exportInstructTemplate,
  importInstructTemplate,
  listInstructTemplates,
  loadActiveInstructTemplateId,
  loadInstructTemplate,
  saveActiveInstructTemplate,
  saveInstructTemplate
} from './lib/instruct-templates.js';
import { deriveInstructStops, normalizeInstructTemplate, renderInstructPrompt } from './public/instruct-template.js';
import { imageMetadataForChat, rememberImageMetadataBatch } from './lib/image-metadata.js';
import { deleteCharacterImage, readCharacterImage, saveCharacterImage } from './lib/character-images.js';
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
} from './lib/imagegen.js';

const PORT = Number(process.env.PORT || 9123);
const HOST = process.env.HOST || '127.0.0.1';
const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';
const PUBLIC_ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
const MAX_CHAT_IMAGE_BYTES = 32 * 1024 * 1024;

const readBaseStyles = createBaseStyleReader(path.join(PUBLIC_ROOT, 'styles'));
const readIndexHtml = createIndexReader(PUBLIC_ROOT);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
};

async function readJsonOrSend(request, response) {
  try {
    return { ok: true, body: await readJson(request, MAX_BODY_BYTES) };
  } catch (error) {
    const tooLarge = error.status === 413;
    sendJson(response, tooLarge ? 413 : 400, {
      error: tooLarge ? 'Request body is too large' : 'Invalid JSON body'
    });
    return { ok: false };
  }
}

async function readBytesOrSend(request, response, limit, tooLargeMessage) {
  try {
    return { ok: true, body: await readBody(request, limit) };
  } catch (error) {
    if (error.status === 413) {
      sendJson(response, 413, { error: tooLargeMessage });
      return { ok: false };
    }
    throw error;
  }
}

function decodePathPart(value, response, message) {
  try {
    return decodeURIComponent(value);
  } catch {
    sendJson(response, 400, { error: message });
    return null;
  }
}

function searchQueryOf(request) {
  try {
    return String(new URL(request.url, 'http://localhost').searchParams.get('search') || '').trim();
  } catch {
    return '';
  }
}

function sendAsset(request, response, asset, headers) {
  if (request.headers['if-none-match'] === asset.etag) {
    response.writeHead(304, { ETag: asset.etag });
    response.end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': asset.contentType,
    'Content-Length': asset.data.length,
    ETag: asset.etag,
    ...headers
  });
  response.end(request.method === 'HEAD' ? undefined : asset.data);
}

function entityEtag(stats) {
  return `W/"${stats.size.toString(36)}-${Math.floor(stats.mtimeMs).toString(36)}"`;
}

function etagMatches(request, etag) {
  const header = request.headers['if-none-match'];
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some(value => value.trim() === etag);
}

function sendError(response, error, fallbackStatus = 500) {
  const status = Number.isInteger(error?.status) ? error.status : fallbackStatus;
  if (status >= 500) console.error(error);
  sendJson(response, status, { error: error?.message || 'Request failed' });
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function requireUser(request, response) {
  const user = await resolveUser(request);
  if (!user) {
    if (request.headers.cookie) clearUserCookie(response);
    sendJson(response, 401, { error: 'Select a user first' });
    return null;
  }
  return user;
}

const activeControllers = new Set();

function createRequestController(response) {
  const controller = new AbortController();
  activeControllers.add(controller);
  const onClose = () => {
    if (!response.writableEnded) controller.abort();
  };
  response.on('close', onClose);
  return {
    controller,
    release() {
      response.off('close', onClose);
      activeControllers.delete(controller);
    }
  };
}

function headerText(value) {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function handleImportCharacter(request, response) {
  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  const user = await requireUser(request, response);
  if (!user) return;

  const parsed = await readBytesOrSend(request, response, MAX_IMPORT_BYTES, 'Card file is too large');
  if (!parsed.ok) return;
  const body = parsed.body;

  if (body.length === 0) {
    sendJson(response, 400, { error: 'Card file is empty' });
    return;
  }

  try {
    const character = await importCharacterCard(user, {
      data: body,
      filename: headerText(request.headers['x-card-filename'])
    });
    sendJson(response, 201, { character });
  } catch (error) {
    if (error instanceof CardImportError || !error.code) {
      sendError(response, error, 400);
      return;
    }
    throw error;
  }
}

function sendProviderError(response, error) {
  if (error instanceof LlmRequestTypeError) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  if (error instanceof ProviderInputError || error instanceof ProviderConfigError) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  if (error instanceof ProviderResponseError) {
    sendJson(response, 502, { error: error.message });
    return;
  }
  throw error;
}

function writeNdjson(response, event) {
  if (response.destroyed || response.writableEnded) return Promise.resolve();
  if (response.write(`${JSON.stringify(event)}\n`)) return Promise.resolve();

  return new Promise(resolve => {
    const done = () => {
      response.off('drain', done);
      response.off('close', done);
      resolve();
    };
    response.on('drain', done);
    response.on('close', done);
  });
}

async function handleGenerate(request, response) {
  const user = await requireUser(request, response);
  if (!user) return;

  const parsed = await readJsonOrSend(request, response);
  if (!parsed.ok) return;
  const body = parsed.body;

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(response, 400, { error: 'Request body must be an object' });
    return;
  }

  let validatedLlmRequestType;
  try {
    validatedLlmRequestType = await assertLlmRequestType(body.llmRequestType);
  } catch (error) {
    sendProviderError(response, error);
    return;
  }

  const { controller, release } = createRequestController(response);

  const iterator = streamGenerate(user, body, { signal: controller.signal, validatedLlmRequestType });

  let first;
  try {
    first = await iterator.next();
  } catch (error) {
    release();
    try {
      sendProviderError(response, error);
    } catch {
      console.error(error);
      sendJson(response, 500, { error: 'Internal server error' });
    }
    return;
  }

  if (first.done) {
    release();
    sendJson(response, 200, { ok: true });
    return;
  }

  response.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  try {
    await writeNdjson(response, first.value);
    while (true) {
      const next = await iterator.next();
      if (next.done) break;
      await writeNdjson(response, next.value);
    }
    if (!response.writableEnded) response.end();
  } catch (error) {
    if (!response.destroyed && !response.writableEnded) {
      await writeNdjson(response, { type: 'error', error: error.message });
      response.end();
    }
  } finally {
    release();
    await iterator.return().catch(() => {});
  }
}

async function handleTrashRoutes(request, response, pathname) {
  const avatarMatch = pathname.match(/^\/api\/trash\/characters\/([^/]+)\/avatar$/);
  const restoreMatch = pathname.match(/^\/api\/trash\/characters\/([^/]+)\/restore$/);
  const cardMatch = pathname.match(/^\/api\/trash\/characters\/([^/]+)$/);
  const listMatch = pathname === '/api/trash/characters';
  if (!avatarMatch && !restoreMatch && !cardMatch && !listMatch) return false;

  const user = await requireUser(request, response);
  if (!user) return true;

  if (listMatch) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const params = new URL(request.url, 'http://localhost').searchParams;
    sendJson(response, 200, await queryDeletedCharacters(user, {
      query: params.get('q') ?? '',
      sort: params.get('sort') ?? '',
      page: params.get('page'),
      pageSize: params.get('pageSize'),
      seed: params.get('seed')
    }));
    return true;
  }

  const record = decodePathPart((avatarMatch || restoreMatch || cardMatch)[1], response, 'Invalid deleted character id');
  if (record === null) return true;

  if (avatarMatch) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    try {
      const avatar = await readDeletedAvatar(user, record);
      if (!avatar) {
        sendJson(response, 404, { error: 'Avatar not found' });
        return true;
      }
      sendAsset(request, response, avatar, { 'Cache-Control': 'private, max-age=0, must-revalidate' });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (restoreMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    try {
      sendJson(response, 200, await restoreDeletedCharacter(user, record));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (cardMatch) {
    if (request.method === 'GET') {
      try {
        sendJson(response, 200, { character: await getDeletedCharacterCard(user, record) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'DELETE') {
      try {
        const deleted = await getDeletedCharacterCard(user, record);
        const purged = await purgeDeletedCharacter(user, record);
        try {
          if (!(await getCharacterMeta(user, deleted.originalId))) {
            await removeCharacterFromGroups(user, deleted.originalId);
          }
        } catch (error) {
          console.error('Failed to clean up group references', error);
        }
        sendJson(response, 200, purged);
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  return false;
}

function chatContentWithData(content, data) {
  if (!isPlainObject(data) || Object.keys(data).length === 0) return content;
  const newline = content.indexOf('\n');
  const line = newline === -1 ? content : content.slice(0, newline);
  const bom = line.charCodeAt(0) === 0xFEFF ? '\uFEFF' : '';
  const clean = bom ? line.slice(1) : line;
  if (!clean.trim()) return content;
  let header;
  try {
    header = JSON.parse(clean);
  } catch {
    return content;
  }
  if (!isPlainObject(header)) return content;
  header.chat_data = data;
  const rest = newline === -1 ? '' : content.slice(newline);
  return `${bom}${JSON.stringify(header)}${rest}`;
}

async function handleCharacterRoutes(request, response, pathname) {
  const avatarMatch = pathname.match(/^\/api\/characters\/([^/]+)\/avatar$/);
  const metaMatch = pathname.match(/^\/api\/characters\/([^/]+)\/meta$/);
  const settingsMatch = pathname.match(/^\/api\/characters\/([^/]+)\/settings$/);
  const exportMatch = pathname.match(/^\/api\/characters\/([^/]+)\/export$/);
  const imagesMatch = pathname.match(/^\/api\/characters\/([^/]+)\/images$/);
  const imageMatch = pathname.match(/^\/api\/characters\/([^/]+)\/images\/([^/]+)$/);
  const cardMatch = pathname.match(/^\/api\/characters\/([^/]+)$/);
  const downloadMatch = pathname.match(/^\/api\/characters\/([^/]+)\/chats\/([^/]+)\/download$/);
  const chatDataMatch = pathname.match(/^\/api\/characters\/([^/]+)\/chats\/([^/]+)\/data$/);
  const groupMemberMatch = pathname.match(/^\/api\/characters\/([^/]+)\/chats\/([^/]+)\/group\/([^/]+)\/remove$/);
  const groupMatch = pathname.match(/^\/api\/characters\/([^/]+)\/chats\/([^/]+)\/group$/);
  const chatMatch = pathname.match(/^\/api\/characters\/([^/]+)\/chats\/([^/]+)$/);
  const listMatch = pathname.match(/^\/api\/characters\/([^/]+)\/chats$/);
  const archivedRestoreMatch = pathname.match(/^\/api\/characters\/([^/]+)\/archived-chats\/([^/]+)\/restore$/);
  const archivedChatMatch = pathname.match(/^\/api\/characters\/([^/]+)\/archived-chats\/([^/]+)$/);
  const archivedListMatch = pathname.match(/^\/api\/characters\/([^/]+)\/archived-chats$/);
  const characterMatch = avatarMatch || metaMatch || settingsMatch || exportMatch || imagesMatch || imageMatch
    || cardMatch || downloadMatch || chatDataMatch || groupMemberMatch || groupMatch || chatMatch || listMatch
    || archivedRestoreMatch || archivedChatMatch || archivedListMatch;
  if (!characterMatch) return false;

  const user = await requireUser(request, response);
  if (!user) return true;

  const characterId = decodePathPart(characterMatch[1], response, 'Invalid character id');
  if (characterId === null) return true;

  if (archivedListMatch) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const search = searchQueryOf(request);
    try {
      if (search) {
        sendJson(response, 200, { matches: await searchChats(user, characterId, search, { archived: true }) });
        return true;
      }
      sendJson(response, 200, { chats: await listArchivedChats(user, characterId) });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (archivedRestoreMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const name = decodePathPart(archivedRestoreMatch[2], response, 'Invalid chat name');
    if (name === null) return true;
    try {
      sendJson(response, 200, { chat: await restoreArchivedChatAggregate(user, characterId, name) });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (archivedChatMatch) {
    if (request.method === 'GET') {
      const name = decodePathPart(archivedChatMatch[2], response, 'Invalid chat name');
      if (name === null) return true;
      try {
        const chat = await loadArchivedChat(user, characterId, name);
        let imageMetadata = {};
        try {
          imageMetadata = await imageMetadataForChat(chat.messages);
        } catch (error) {
          console.error('Failed to load image metadata', error);
        }
        sendJson(response, 200, { ...chat, archived: true, imageMetadata });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method !== 'DELETE') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const name = decodePathPart(archivedChatMatch[2], response, 'Invalid chat name');
    if (name === null) return true;
    try {
      sendJson(response, 200, await deleteArchivedChatAggregate(user, characterId, name));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (exportMatch) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    try {
      sendJson(response, 200, { card: await exportCharacterCard(user, characterId) });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (metaMatch) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const character = await getCharacterMeta(user, characterId);
    if (!character) {
      sendJson(response, 404, { error: 'Character not found' });
      return true;
    }
    sendJson(response, 200, { character });
    return true;
  }

  if (settingsMatch) {
    if (request.method === 'GET') {
      try {
        sendJson(response, 200, { settings: await loadCharacterSettings(user, characterId) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      try {
        sendJson(response, 200, { settings: await saveCharacterSettings(user, characterId, parsed.body.settings) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (avatarMatch) {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const avatar = await readAvatar(user, characterId);
      if (!avatar) {
        sendJson(response, 404, { error: 'Avatar not found' });
        return true;
      }
      sendAsset(request, response, avatar, {
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff'
      });
      return true;
    }
    if (request.method === 'PUT') {
      const parsed = await readBytesOrSend(request, response, MAX_AVATAR_BYTES, 'Avatar image is too large');
      if (!parsed.ok) return true;
      const body = parsed.body;
      if (body.length === 0) {
        sendJson(response, 400, { error: 'Avatar image is empty' });
        return true;
      }
      try {
        sendJson(response, 200, await saveAvatar(user, characterId, body));
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'DELETE') {
      try {
        sendJson(response, 200, await removeAvatar(user, characterId));
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (imagesMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const chatName = new URL(request.url, 'http://localhost').searchParams.get('chat') || '';
    let targetId = characterId;
    if (chatName) {
      try {
        targetId = await resolveChatOwner(user, characterId, chatName);
      } catch (error) {
        sendError(response, error);
        return true;
      }
    }
    const parsed = await readBytesOrSend(request, response, MAX_CHAT_IMAGE_BYTES, 'Image is too large');
    if (!parsed.ok) return true;
    const body = parsed.body;
    try {
      const image = await saveCharacterImage(user, targetId, body, request.headers['x-image-id']);
      sendJson(response, 201, { image });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (imageMatch) {
    const fileName = decodePathPart(imageMatch[2], response, 'Invalid image name');
    if (fileName === null) return true;
    const chatName = new URL(request.url, 'http://localhost').searchParams.get('chat') || '';
    let targetId = characterId;
    if (chatName) {
      try {
        targetId = await resolveChatOwner(user, characterId, chatName);
      } catch (error) {
        sendError(response, error);
        return true;
      }
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      try {
        const image = await readCharacterImage(user, targetId, fileName);
        sendAsset(request, response, image, {
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff'
        });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }

    if (request.method === 'DELETE') {
      try {
        sendJson(response, 200, await deleteCharacterImage(user, targetId, fileName));
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }

    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (cardMatch) {
    if (request.method === 'GET') {
      sendJson(response, 200, { character: await getCharacterCard(user, characterId) });
      return true;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      const body = parsed.body;
      try {
        sendJson(response, 200, { character: await updateCharacter(user, characterId, body) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'DELETE') {
      try {
        sendJson(response, 200, await deleteCharacter(user, characterId));
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  let chatName = null;
  if (chatMatch || downloadMatch || chatDataMatch || groupMatch || groupMemberMatch) {
    chatName = decodePathPart((chatMatch || downloadMatch || chatDataMatch || groupMatch || groupMemberMatch)[2], response, 'Invalid chat name');
    if (chatName === null) return true;
  }

  if (downloadMatch) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    let target;
    let content;
    try {
      target = await resolveChatTarget(user, characterId, chatName);
      content = await readChatFile(user, target.characterId, target.chatName);
    } catch (error) {
      sendError(response, error);
      return true;
    }
    let data = {};
    try {
      data = await loadChatData(user, target.characterId, target.chatName);
    } catch (error) {
      console.error('Failed to load chat data for export', error);
    }
    content = chatContentWithData(content, data);
    const exportName = target.chatName;
    const body = Buffer.from(content, 'utf8');
    response.writeHead(200, {
      'Content-Type': 'application/jsonl; charset=utf-8',
      'Content-Length': body.length,
      'Content-Disposition': `attachment; filename="${exportName.replace(/["\\\r\n]/g, '_')}.jsonl"; filename*=UTF-8''${encodeURIComponent(exportName)}.jsonl`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : body);
    return true;
  }

  if (chatDataMatch) {
    if (request.method === 'GET') {
      try {
        const target = await resolveChatTarget(user, characterId, chatName);
        sendJson(response, 200, { data: await loadChatData(user, target.characterId, target.chatName) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      try {
        const target = await resolveChatTarget(user, characterId, chatName);
        sendJson(response, 200, { data: await saveChatData(user, target.characterId, target.chatName, parsed.body.data) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'PATCH') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      const key = typeof parsed.body?.key === 'string' ? parsed.body.key.trim() : '';
      if (!isExtensionId(key)) {
        sendJson(response, 400, { error: 'Invalid chat data key' });
        return true;
      }
      if (!isPlainObject(parsed.body.value)) {
        sendJson(response, 400, { error: 'Chat data must be an object' });
        return true;
      }
      try {
        const target = await resolveChatTarget(user, characterId, chatName);
        sendJson(response, 200, { data: await mergeChatData(user, target.characterId, target.chatName, key, parsed.body.value) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (groupMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    const addedId = typeof body?.characterId === 'string' ? body.characterId : '';
    if (!addedId) {
      sendJson(response, 400, { error: 'Character id is required' });
      return true;
    }
    try {
      const target = await resolveChatTarget(user, characterId, chatName);
      sendJson(response, 200, await addGroupCharacter(user, target.characterId, target.chatName, addedId, {
        expectedRevision: body?.expectedRevision
      }));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (groupMemberMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    const removeId = decodePathPart(groupMemberMatch[3], response, 'Invalid character id');
    if (removeId === null) return true;
    try {
      const target = await resolveChatTarget(user, characterId, chatName);
      sendJson(response, 200, await removeGroupCharacter(user, target.characterId, target.chatName, removeId, {
        expectedRevision: body?.expectedRevision
      }));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (chatMatch && request.method === 'PATCH') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.name !== 'string') {
      sendJson(response, 400, { error: 'Invalid chat name' });
      return true;
    }
    try {
      const result = await renameGroupChat(user, characterId, chatName, body.name);
      sendJson(response, 200, { chat: result.chat, group: { dummies: result.dummies } });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (chatMatch && request.method === 'DELETE') {
    try {
      sendJson(response, 200, await archiveChatAggregate(user, characterId, chatName));
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (listMatch && request.method === 'POST') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { error: 'Invalid chat data' });
      return true;
    }
    try {
      const chat = await createChat(user, characterId, body);
      if (groupMetadata(chat.header)) {
        try {
          await ensureGroupDummies(user, characterId, chat.name, chat.header);
        } catch (error) {
          console.error('Failed to create group chat links', error);
        }
      }
      if (isPlainObject(body.data) && Object.keys(body.data).length > 0) {
        try {
          await saveChatData(user, characterId, chat.name, body.data);
        } catch (error) {
          await deleteChat(user, characterId, chat.name).catch(() => {});
          throw error;
        }
      }
      sendJson(response, 201, { chat });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (chatMatch && request.method === 'PUT') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { error: 'Invalid chat data' });
      return true;
    }
    const hasOps = Array.isArray(body.ops);
    if (hasOps && body.messages !== undefined) {
      sendJson(response, 400, { error: 'Send either messages or ops' });
      return true;
    }
    if (!hasOps && !Array.isArray(body.messages)) {
      sendJson(response, 400, { error: 'Invalid chat data' });
      return true;
    }
    if (hasOps) {
      if (body.force === true) {
        sendJson(response, 400, { error: 'Forced saves must send messages' });
        return true;
      }
      if (!Number.isInteger(body.baseCount) || body.baseCount < 0) {
        sendJson(response, 400, { error: 'Chat operation base count is invalid' });
        return true;
      }
    }
    try {
      const target = await resolveChatTarget(user, characterId, chatName);
      const saved = await saveChat(user, target.characterId, target.chatName, {
        header: body.header,
        messages: hasOps ? undefined : body.messages
      }, {
        expectedRevision: body.expectedRevision,
        force: body.force === true,
        ...(hasOps ? { ops: body.ops, baseCount: body.baseCount } : {})
      });
      sendJson(response, 200, { revision: saved.revision, warnings: saved.warnings });
    } catch (error) {
      sendError(response, error);
    }
    return true;
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (listMatch) {
    const search = searchQueryOf(request);
    if (search) {
      try {
        sendJson(response, 200, { matches: await searchChats(user, characterId, search) });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    const chats = await listChats(user, characterId);
    sendJson(response, 200, {
      chats: await decorateGroupChats(user, characterId, chats),
      archivedCount: (await listArchivedChatFiles(user, characterId)).length
    });
    return true;
  }

  try {
    const target = await resolveChatTarget(user, characterId, chatName, { withChat: true });
    const chat = target.chat;
    let imageMetadata = {};
    try {
      imageMetadata = await imageMetadataForChat(chat.messages);
    } catch (error) {
      console.error('Failed to load image metadata', error);
    }
    const group = groupMetadata(chat.header);
    const groupSource = target.source
      ? {
        characterId: target.characterId,
        chatName: target.chatName,
        characterName: group?.characters.find(item => item.id === target.characterId)?.name
          || target.ref?.characterName
          || target.characterId
      }
      : null;
    sendJson(response, 200, {
      ...chat,
      ...(group ? { group } : {}),
      ...(groupSource ? { groupSource } : {}),
      imageMetadata
    });
  } catch (error) {
    sendError(response, error);
  }
  return true;
}

function sendImagegenError(response, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status >= 500) console.error(error);
  sendJson(response, status, { error: error?.message || 'Image generation request failed' });
}

async function handleImagegenRoutes(request, response, pathname) {
  if (pathname === '/api/imagegen/providers') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const user = await requireUser(request, response);
    if (!user) return true;
    sendJson(response, 200, { providers: await listImagegenProviders(user) });
    return true;
  }

  if (pathname === '/api/imagegen/connections') {
    const user = await requireUser(request, response);
    if (!user) return true;
    if (request.method === 'GET') {
      sendJson(response, 200, { connections: await listImagegenConnections(user) });
      return true;
    }
    if (request.method === 'POST') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      const body = parsed.body;
      try {
        sendJson(response, 201, { connection: await createImagegenConnection(user, body) });
      } catch (error) {
        sendImagegenError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (pathname === '/api/imagegen/profiles') {
    const user = await requireUser(request, response);
    if (!user) return true;
    if (request.method === 'GET') {
      sendJson(response, 200, { profiles: await listImagegenProfiles(user) });
      return true;
    }
    if (request.method === 'POST') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      const body = parsed.body;
      try {
        sendJson(response, 201, { profile: await createImagegenProfile(user, body) });
      } catch (error) {
        sendImagegenError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (pathname === '/api/imagegen/generate') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const user = await requireUser(request, response);
    if (!user) return true;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    const { controller, release } = createRequestController(response);
    try {
      sendJson(response, 200, await generateImage(user, body, { signal: controller.signal }));
    } catch (error) {
      sendImagegenError(response, error);
    } finally {
      release();
    }
    return true;
  }

  const connectionMatch = pathname.match(/^\/api\/imagegen\/connections\/([^/]+)$/);
  const profileMatch = pathname.match(/^\/api\/imagegen\/profiles\/([^/]+)$/);
  if (!connectionMatch && !profileMatch) return false;

  const user = await requireUser(request, response);
  if (!user) return true;

  const entityName = connectionMatch ? 'connection' : 'profile';
  const name = decodePathPart((connectionMatch || profileMatch)[1], response, `Invalid ${entityName} name`);
  if (name === null) return true;

  if (connectionMatch) {
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      const body = parsed.body;
      try {
        sendJson(response, 200, { connection: await updateImagegenConnection(user, name, body) });
      } catch (error) {
        sendImagegenError(response, error);
      }
      return true;
    }
    if (request.method === 'DELETE') {
      try {
        sendJson(response, 200, await deleteImagegenConnection(user, name));
      } catch (error) {
        sendImagegenError(response, error);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (request.method === 'PUT') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    try {
      sendJson(response, 200, { profile: await updateImagegenProfile(user, name, body) });
    } catch (error) {
      sendImagegenError(response, error);
    }
    return true;
  }

  if (request.method === 'DELETE') {
    try {
      sendJson(response, 200, await deleteImagegenProfile(user, name));
    } catch (error) {
      sendImagegenError(response, error);
    }
    return true;
  }

  sendJson(response, 405, { error: 'Method not allowed' });
  return true;
}

async function handleLlmRequestTypeRoutes(request, response, pathname) {
  const listMatch = pathname === '/api/llm-request-types';
  const itemMatch = pathname.match(/^\/api\/llm-request-types\/([^/]+)$/);
  if (!listMatch && !itemMatch) return false;

  const user = await requireUser(request, response);
  if (!user) return true;

  if (listMatch) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    sendJson(response, 200, await listLlmRequestTypes(user));
    return true;
  }

  const id = decodePathPart(itemMatch[1], response, 'Invalid request type');
  if (id === null) return true;

  if (request.method === 'PUT') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    try {
      sendJson(response, 200, await saveLlmRequestRoute(user, id, parsed.body));
    } catch (error) {
      sendProviderError(response, error);
    }
    return true;
  }

  if (request.method === 'DELETE') {
    try {
      sendJson(response, 200, await deleteLlmRequestRoute(user, id));
    } catch (error) {
      sendProviderError(response, error);
    }
    return true;
  }

  sendJson(response, 405, { error: 'Method not allowed' });
  return true;
}

async function handleProviderRoutes(request, response, pathname) {
  const match = pathname.match(/^\/api\/providers\/([^/]+)(?:\/(models|test|template))?$/);
  if (!match) return false;

  const user = await requireUser(request, response);
  if (!user) return true;

  const id = decodePathPart(match[1], response, 'Invalid provider id');
  if (id === null) return true;

  const action = match[2] || null;

  if (action) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return true;
    }
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    try {
      if (action === 'models') {
        sendJson(response, 200, await listProviderModels(user, id, body));
      } else if (action === 'template') {
        sendJson(response, 200, await probeProviderTemplate(user, id));
      } else {
        sendJson(response, 200, await testProviderConnection(user, id, body));
      }
    } catch (error) {
      sendProviderError(response, error);
    }
    return true;
  }

  if (request.method === 'PUT') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    const body = parsed.body;
    try {
      sendJson(response, 200, { provider: await saveProvider(user, id, body) });
    } catch (error) {
      sendProviderError(response, error);
    }
    return true;
  }

  if (request.method === 'DELETE') {
    try {
      sendJson(response, 200, await deleteProvider(user, id));
    } catch (error) {
      sendProviderError(response, error);
    }
    return true;
  }

  sendJson(response, 405, { error: 'Method not allowed' });
  return true;
}

async function handleInstructTemplateRoutes(request, response, pathname) {
  const user = await requireUser(request, response);
  if (!user) return true;

  if (pathname === '/api/instruct-templates') {
    if (request.method === 'GET') {
      try {
        const templates = await listInstructTemplates(user);
        const active = await loadActiveInstructTemplateId(user);
        sendJson(response, 200, { templates, active });
      } catch (error) {
        sendError(response, error);
      }
      return true;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      try {
        const active = await saveActiveInstructTemplate(user, parsed.body.active || '');
        sendJson(response, 200, { active });
      } catch (error) {
        sendError(response, error, 400);
      }
      return true;
    }
    if (request.method === 'POST') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return true;
      try {
        const body = parsed.body;
        const template = await saveInstructTemplate(user, body.template, body.originalId || '');
        sendJson(response, 200, { template });
      } catch (error) {
        sendError(response, error, 400);
      }
      return true;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/instruct-templates/import') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    try {
      const body = parsed.body;
      const template = await importInstructTemplate(user, body.data, body.fileName || '');
      sendJson(response, 200, { template });
    } catch (error) {
      sendError(response, error, 400);
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/instruct-templates/preview') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return true;
    try {
      const body = parsed.body;
      const template = normalizeInstructTemplate(body.template);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const prompt = renderInstructPrompt(messages, template, {
        charName: typeof body.charName === 'string' ? body.charName : '',
        userName: typeof body.userName === 'string' ? body.userName : '',
        group: body.group === true
      });
      const stops = deriveInstructStops(template, {
        charName: typeof body.charName === 'string' ? body.charName : '',
        userName: typeof body.userName === 'string' ? body.userName : '',
        group: body.group === true
      });
      sendJson(response, 200, { prompt, stops });
    } catch (error) {
      sendError(response, error, 400);
    }
    return true;
  }

  const match = pathname.match(/^\/api\/instruct-templates\/([^/]+)$/);
  if (!match) return false;
  const id = decodePathPart(match[1], response, 'Invalid template id');
  if (id === null) return true;

  if (request.method === 'GET') {
    try {
      const template = await loadInstructTemplate(user, id);
      sendJson(response, 200, { template: exportInstructTemplate(template), id: template.id, name: template.name, builtin: template.builtin });
    } catch (error) {
      sendError(response, error, 404);
    }
    return true;
  }

  if (request.method === 'DELETE') {
    try {
      await deleteInstructTemplate(user, id);
      sendJson(response, 200, { ok: true });
    } catch (error) {
      sendError(response, error, 400);
    }
    return true;
  }

  sendJson(response, 405, { error: 'Method not allowed' });
  return true;
}

async function serveStyles(request, response) {
  let css;
  try {
    css = await readBaseStyles();
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }

  const user = await resolveUser(request);
  const fontCss = await fontCssForUser(user);
  if (fontCss) css += `\n\n/* extension fonts */\n${fontCss}\n`;
  for (const style of await readExtensionStyles(user)) {
    css += `\n\n/* ${style.source} */\n${style.content}\n`;
  }

  const etag = `W/"${createHash('sha1').update(css).digest('base64url')}"`;
  const headers = {
    'Content-Type': 'text/css; charset=utf-8',
    'Cache-Control': 'no-cache',
    Vary: 'Cookie, Accept-Encoding',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff'
  };
  if (etagMatches(request, etag)) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  sendBuffer(response, 200, Buffer.from(css, 'utf8'), headers);
}

async function extensionPreloadTags() {
  const manifests = await listExtensionManifests();
  return manifests
    .filter(manifest => manifest.hasClient)
    .map(manifest => `<link rel="modulepreload" href="/extensions/${encodeURIComponent(manifest.directory)}/client.js?v=${encodeURIComponent(manifest.version)}" fetchpriority="low">`)
    .join('\n');
}

async function serveIndex(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  let page;
  try {
    page = await readIndexHtml();
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }

  const preload = await extensionPreloadTags();
  const html = preload ? page.html.replace('</head>', `${preload}\n</head>`) : page.html;
  const etag = preload
    ? `W/"${createHash('sha1').update(page.etag).update(preload).digest('base64url')}"`
    : page.etag;
  const headers = {
    'Content-Type': MIME_TYPES['.html'],
    'Cache-Control': 'no-cache',
    Vary: 'Accept-Encoding',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff'
  };
  if (etagMatches(request, etag)) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  sendBuffer(response, 200, Buffer.from(html, 'utf8'), headers);
}

const FONT_FILE = /^\/api\/fonts\/([a-z0-9][a-z0-9._-]{0,199})$/;

async function serveFont(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }
  const match = FONT_FILE.exec(pathname);
  if (!match) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }
  const font = await findFontFile(match[1]);
  if (!font) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }
  const readFont = async () => {
    const target = await ensureFontAsset(font);
    const stats = await fs.stat(target);
    const data = await fs.readFile(target);
    return { stats, data };
  };
  let result;
  try {
    result = await readFont();
  } catch (error) {
    if (error.code !== 'ENOENT') {
      sendJson(response, error.status || 503, { error: error.message });
      return;
    }
    try {
      result = await readFont();
    } catch (retryError) {
      const status = retryError.status || (retryError.code === 'ENOENT' ? 404 : 503);
      sendJson(response, status, { error: retryError.message });
      return;
    }
  }
  const etag = entityEtag(result.stats);
  if (etagMatches(request, etag)) {
    response.writeHead(304, { ETag: etag });
    response.end();
    return;
  }
  sendBuffer(response, 200, result.data, {
    'Content-Type': MIME_TYPES[`.${font.extension}`] || 'application/octet-stream',
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff'
  });
}

async function serveStaticFile(request, response, root, relative) {
  const target = path.resolve(root, relative);
  if (!isInside(root, target)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  try {
    const stats = await fs.stat(target);
    if (!stats.isFile()) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const etag = entityEtag(stats);
    const headers = {
      'Cache-Control': 'no-cache',
      ETag: etag,
      'Last-Modified': stats.mtime.toUTCString(),
      Vary: 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff'
    };
    if (etagMatches(request, etag)) {
      response.writeHead(304, headers);
      response.end();
      return;
    }
    const data = await fs.readFile(target);
    sendBuffer(response, 200, data, {
      ...headers,
      'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream'
    });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }
}

async function serveExtensionAsset(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  const decoded = decodePathPart(pathname, response, 'Invalid path');
  if (decoded === null) return;

  const relative = decoded.replace(/^\/extensions\/?/, '');
  const segments = relative.split(/[\\/]/).map(segment => segment.toLowerCase());
  const fileName = relative.split(/[\\/]/).pop().toLowerCase().replace(/[. ]+$/g, '');
  if (!relative || fileName === 'server.js' || segments[1] === 'tests' || segments[1] === 'books') {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  await serveStaticFile(request, response, EXTENSIONS_ROOT, relative);
}

async function serveStatic(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  const decoded = decodePathPart(pathname, response, 'Invalid path');
  if (decoded === null) return;

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  await serveStaticFile(request, response, PUBLIC_ROOT, relative);
}

async function handleApi(request, response, pathname) {
  if (request.method === 'GET' && pathname === '/api/health') {
    try {
      const users = await listUsers();
      sendJson(response, 200, {
        ok: true,
        users: users.length,
        uptime: Math.round(process.uptime())
      });
    } catch (error) {
      console.error('Health check failed', error);
      sendJson(response, 503, { ok: false, error: 'Storage unavailable' });
    }
    return;
  }

  if (request.method === 'GET' && pathname === '/api/users') {
    sendJson(response, 200, { users: await listUsers() });
    return;
  }

  if (request.method === 'POST' && pathname === '/api/users') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    try {
      const user = await createUser(body.name);
      setUserCookie(response, user.id, SECURE_COOKIES);
      sendJson(response, 201, { user });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (request.method === 'POST' && pathname === '/api/users/select') {
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    const user = await findUser(body.userId);
    if (!user) {
      sendJson(response, 404, { error: 'Unknown user' });
      return;
    }
    setUserCookie(response, user.id, SECURE_COOKIES);
    sendJson(response, 200, { user: toPublicUser(user) });
    return;
  }

  if (request.method === 'DELETE' && pathname === '/api/users/select') {
    clearUserCookie(response);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === 'GET' && pathname === '/api/me') {
    const user = await resolveUser(request);
    if (!user && request.headers.cookie) clearUserCookie(response);
    sendJson(response, 200, { user: user ? toPublicUser(user) : null });
    return;
  }

  if (pathname === '/api/fonts/subsets') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }
    const required = await requiredFontSubsets();
    const declarations = await listFontDeclarations();
    const families = new Map();
    for (const font of declarations) {
      const key = font.family.toLowerCase();
      if (!families.has(key)) families.set(key, font.family);
    }
    sendJson(response, 200, {
      required,
      families: [...families.values()].sort((left, right) => left.localeCompare(right))
    });
    return;
  }

  if (pathname === '/api/fonts/resolve') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    try {
      const settings = await loadUiSettings(user);
      const css = await serializeByKey('font-cache', () => (
        fontCssForFamilies(parsed.body?.families, settings.settings.fontSubsets)
      ));
      sendJson(response, 200, { css });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: error.message });
    }
    return;
  }

  if (pathname === '/api/fonts/refresh' || pathname === '/api/fonts/clear') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }
    try {
      await serializeByKey('font-cache', async () => {
        if (pathname === '/api/fonts/refresh') await refreshFonts(user);
        else await clearFontFiles();
      });
      sendJson(response, 200, { ok: true });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: error.message });
    }
    return;
  }

  if (pathname === '/api/ui-settings') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method === 'GET') {
      sendJson(response, 200, await loadUiSettings(user));
      return;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return;
      const body = parsed.body;
      try {
        sendJson(response, 200, { settings: await saveUiSettings(user, body) });
        prefetchFontsForUser(user).catch(error => console.error(error.message));
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  if (pathname === '/api/archived-chats') {
    const user = await requireUser(request, response);
    if (!user) return;
    const params = new URL(request.url, 'http://localhost').searchParams;
    const days = params.get('olderThanDays');
    if (request.method === 'GET') {
      try {
        sendJson(response, 200, { count: (await listOldArchivedChats(user, days)).length });
      } catch (error) {
        console.error(error);
        sendJson(response, 500, { error: 'Failed to list archived chats' });
      }
      return;
    }
    if (request.method === 'DELETE') {
      try {
        sendJson(response, 200, await deleteOldArchivedChats(user, days));
      } catch (error) {
        console.error(error);
        sendJson(response, 500, { error: 'Failed to delete archived chats' });
      }
      return;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  if (pathname === '/api/context') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method === 'GET') {
      sendJson(response, 200, await loadContexts(user));
      return;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return;
      try {
        sendJson(response, 200, await saveContexts(user, parsed.body));
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  if (pathname === '/api/tools') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method === 'GET') {
      sendJson(response, 200, await loadToolStates(user));
      return;
    }
    if (request.method === 'PUT') {
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return;
      const body = parsed.body;
      try {
        const saved = await saveToolStates(user, body.tools);
        if (body.characterId !== undefined && body.characterId !== null) {
          const overrideState = await saveToolOverrides(user, body.characterId, body.overrides);
          sendJson(response, 200, { ...saved, characterId: String(body.characterId), ...overrideState });
        } else {
          sendJson(response, 200, saved);
        }
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  if (pathname === '/api/image-metadata') {
    const user = await requireUser(request, response);
    if (!user) return;
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const entries = Array.isArray(parsed.body?.images) ? parsed.body.images : [parsed.body];
    try {
      sendJson(response, 200, { images: await rememberImageMetadataBatch(entries) });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: 'Failed to save image metadata' });
    }
    return;
  }

  if (pathname.startsWith('/api/imagegen/')) {
    const handled = await handleImagegenRoutes(request, response, pathname);
    if (handled) return;
  }

  if (pathname === '/api/llm-request-types' || pathname.startsWith('/api/llm-request-types/')) {
    const handled = await handleLlmRequestTypeRoutes(request, response, pathname);
    if (handled) return;
  }

  if (request.method === 'GET' && pathname === '/api/extensions') {
    const user = await requireUser(request, response);
    if (!user) return;
    sendJson(response, 200, { extensions: await listExtensions(user) });
    return;
  }

  if (request.method === 'PUT' && pathname === '/api/extensions') {
    const user = await requireUser(request, response);
    if (!user) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    try {
      const extensions = await setExtensionsEnabled(user, body.extensions);
      sendJson(response, 200, { extensions });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (pathname.startsWith('/api/extensions/')) {
    const dataMatch = pathname.match(/^\/api\/extensions\/([a-z0-9][a-z0-9-]{0,31})\/data$/);
    if (dataMatch) {
      const user = await requireUser(request, response);
      if (!user) return;
      if (request.method === 'GET') {
        try {
          sendJson(response, 200, { data: await loadExtensionData(user, dataMatch[1]) });
        } catch (error) {
          sendJson(response, 400, { error: error.message });
        }
        return;
      }
      if (request.method === 'PUT') {
        const parsed = await readJsonOrSend(request, response);
        if (!parsed.ok) return;
        const body = parsed.body;
        try {
          sendJson(response, 200, { data: await saveExtensionData(user, dataMatch[1], body) });
        } catch (error) {
          sendJson(response, 400, { error: error.message });
        }
        return;
      }
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }

    const match = pathname.match(/^\/api\/extensions\/([a-z0-9][a-z0-9-]{0,31})$/);
    if (match) {
      if (request.method !== 'PUT') {
        sendJson(response, 405, { error: 'Method not allowed' });
        return;
      }
      const user = await requireUser(request, response);
      if (!user) return;
      const parsed = await readJsonOrSend(request, response);
      if (!parsed.ok) return;
      const body = parsed.body;
      try {
        const extensions = await setExtensionEnabled(user, match[1], body.enabled);
        sendJson(response, 200, { extensions });
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }

    const routeMatch = pathname.match(/^\/api\/extensions\/([a-z0-9][a-z0-9-]{0,31})(\/.*)$/);
    if (!routeMatch) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const requestUrl = new URL(request.url, 'http://localhost');
    if (routeMatch[2].startsWith('/capture')) {
      try {
        if (await handleExtensionPublicRequest(request, response, routeMatch[1], routeMatch[2], requestUrl.searchParams)) return;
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
      handled = await handleExtensionRequest(request, response, user, routeMatch[1], routeMatch[2], requestUrl.searchParams);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status >= 500) console.error(error);
      sendJson(response, status, { error: error.message || 'Extension request failed' });
      return;
    }
    if (handled) return;
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  if (request.method === 'POST' && pathname === '/api/characters/import') {
    await handleImportCharacter(request, response);
    return;
  }

  if (request.method === 'GET' && pathname === '/api/characters') {
    const user = await requireUser(request, response);
    if (!user) return;
    const params = new URL(request.url, 'http://localhost').searchParams;
    sendJson(response, 200, await queryCharacters(user, {
      query: params.get('q') ?? '',
      sort: params.get('sort') ?? '',
      page: params.get('page'),
      pageSize: params.get('pageSize'),
      seed: params.get('seed')
    }));
    return;
  }

  if (request.method === 'POST' && pathname === '/api/characters') {
    const user = await requireUser(request, response);
    if (!user) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    try {
      sendJson(response, 201, { character: await createCharacter(user, body) });
    } catch (error) {
      sendError(response, error);
    }
    return;
  }

  if (pathname === '/api/trash/characters' || pathname.startsWith('/api/trash/characters/')) {
    const handled = await handleTrashRoutes(request, response, pathname);
    if (handled) return;
  }

  if (pathname.startsWith('/api/characters/')) {
    const handled = await handleCharacterRoutes(request, response, pathname);
    if (handled) return;
  }

  if (request.method === 'GET' && pathname === '/api/backends') {
    const user = await requireUser(request, response);
    if (!user) return;
    sendJson(response, 200, { backends: await listBackends(user) });
    return;
  }

  if (request.method === 'POST' && pathname === '/api/token-count') {
    const user = await requireUser(request, response);
    if (!user) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    const { controller, release } = createRequestController(response);
    try {
      sendJson(response, 200, await countTokens(user, body, { signal: controller.signal }));
    } catch (error) {
      sendProviderError(response, error);
    } finally {
      release();
    }
    return;
  }

  if (request.method === 'GET' && pathname === '/api/vision-support') {
    const user = await requireUser(request, response);
    if (!user) return;
    const params = new URL(request.url, 'http://localhost').searchParams;
    const llmRequestType = params.get('type') || null;
    try {
      sendJson(response, 200, await getProviderVisionSupport(user, { timeoutMs: 10000, llmRequestType }));
    } catch (error) {
      sendProviderError(response, error);
    }
    return;
  }

  if (pathname === '/api/instruct-templates' || pathname.startsWith('/api/instruct-templates/')) {
    const handled = await handleInstructTemplateRoutes(request, response, pathname);
    if (handled) return;
  }

  if (request.method === 'GET' && pathname === '/api/providers') {
    const user = await requireUser(request, response);
    if (!user) return;
    sendJson(response, 200, await listProviders(user));
    return;
  }

  if (pathname.startsWith('/api/providers/')) {
    const handled = await handleProviderRoutes(request, response, pathname);
    if (handled) return;
  }

  if (request.method === 'POST' && pathname === '/api/generate') {
    await handleGenerate(request, response);
    return;
  }

  sendJson(response, 404, { error: 'Not found' });
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/styles/style.css') {
      await serveStyles(request, response);
      return;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      await serveIndex(request, response);
      return;
    }
    if (url.pathname.startsWith('/api/fonts/')
      && url.pathname !== '/api/fonts/refresh'
      && url.pathname !== '/api/fonts/clear'
      && url.pathname !== '/api/fonts/resolve'
      && url.pathname !== '/api/fonts/subsets') {
      await serveFont(request, response, url.pathname);
      return;
    }
    if (url.pathname.startsWith('/extensions/')) {
      await serveExtensionAsset(request, response, url.pathname);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      await handleApi(request, response, url.pathname);
      return;
    }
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
  await ensureDefaultUser();
} catch (error) {
  console.error('Failed to initialize storage', error);
  process.exit(1);
}

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down`);
  for (const controller of activeControllers) controller.abort();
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
