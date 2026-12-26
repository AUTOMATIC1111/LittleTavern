import { createChat } from '../characters.js';
import {
  deleteChat,
  listArchivedChatFiles,
  listArchivedChats,
  listChats,
  loadArchivedChat,
  loadChat,
  loadChatData,
  mergeChatData,
  readChatFile,
  saveChat,
  saveChatData
} from '../storage.js';
import {
  addGroupCharacter,
  archiveChatAggregate,
  deleteArchivedChatAggregate,
  groupMetadata,
  mergeGroupChats,
  registerGroupChat,
  removeGroupCharacter,
  renameGroupChat,
  restoreArchivedChatAggregate
} from '../group-chats.js';
import { searchChats } from '../chat-search.js';
import { readDiagnosticsSnapshot } from '../diagnostics.js';
import { imageMetadataForChat } from '../image-metadata.js';
import { decodeChatText } from '../../public/chat-codec.js';
import { exportChatV2ToLegacy, prepareChatImport } from '../chat-legacy.js';
import { isPlainObject } from '../objects.js';
import { isExtensionId } from '../extensions.js';
import { sendJson } from '../http.js';
import { decodePathPart, readJsonOrSend, respondJson, sendError } from '../route-helpers.js';

function characterIdOf(params, response) {
  return decodePathPart(params.id, response, 'Invalid character id');
}

function chatNameOf(params, response) {
  return decodePathPart(params.name, response, 'Invalid chat name');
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

export function registerCharacterChatRoutes(router) {
  router.get('/api/characters/:id/archived-chats', { auth: 'user' }, async ({ response, user, params, query }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const search = String(query.get('search') || '').trim();
    if (search) {
      await respondJson(response, async () => ({ matches: await searchChats(user, characterId, search, { archived: true }) }));
      return;
    }
    await respondJson(response, async () => ({ chats: await listArchivedChats(user, characterId) }));
  });

  router.post('/api/characters/:id/archived-chats/:name/restore', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const name = chatNameOf(params, response);
    if (name === null) return;
    await respondJson(response, async () => ({ chat: await restoreArchivedChatAggregate(user, characterId, name) }));
  });

  router.get('/api/characters/:id/archived-chats/:name', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const name = chatNameOf(params, response);
    if (name === null) return;
    await respondJson(response, async () => {
      const chat = await loadArchivedChat(user, characterId, name);
      let imageMetadata = {};
      try {
        imageMetadata = await imageMetadataForChat(chat.messages);
      } catch (error) {
        console.error('Failed to load image metadata', error);
      }
      return { ...chat, archived: true, imageMetadata };
    });
  });

  router.delete('/api/characters/:id/archived-chats/:name', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const name = chatNameOf(params, response);
    if (name === null) return;
    await respondJson(response, () => deleteArchivedChatAggregate(user, characterId, name));
  });

  router.get('/api/characters/:id/archived-chats/:name/diagnostics/:ref', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const name = chatNameOf(params, response);
    if (name === null) return;
    const ref = decodePathPart(params.ref, response, 'Invalid diagnostics reference');
    if (ref === null) return;
    await respondJson(response, async () => ({
      snapshot: await readDiagnosticsSnapshot(user, characterId, name, ref, { archived: true })
    }));
  });

  router.get('/api/characters/:id/chats', { auth: 'user' }, async ({ response, user, params, query }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const search = String(query.get('search') || '').trim();
    if (search) {
      await respondJson(response, async () => ({ matches: await searchChats(user, characterId, search) }));
      return;
    }
    await respondJson(response, async () => {
      const chats = await listChats(user, characterId);
      return {
        chats: await mergeGroupChats(user, characterId, chats),
        archivedCount: (await listArchivedChatFiles(user, characterId)).length
      };
    });
  });

  router.post('/api/characters/:id/chats', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { error: 'Invalid chat data' });
      return;
    }
    await respondJson(response, async () => {
      const chat = await createChat(user, characterId, prepareChatImport(body));
      if (groupMetadata(chat.header)) {
        try {
          await registerGroupChat(user, characterId, chat.name, chat.header);
        } catch (error) {
          await deleteChat(user, characterId, chat.name).catch(() => {});
          throw error;
        }
      }
      if (isPlainObject(body.data) && Object.keys(body.data).length > 0) {
        try {
          await saveChatData(user, characterId, chat.name, body.data);
        } catch (error) {
          await deleteChat(user, characterId, chat.name).catch(() => {});
          await registerGroupChat(user, characterId, chat.name).catch(() => {});
          throw error;
        }
      }
      return { chat };
    }, { status: 201 });
  });

  router.get('/api/characters/:id/chats/:name', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    await respondJson(response, async () => {
      const chat = await loadChat(user, characterId, chatName);
      let imageMetadata = {};
      try {
        imageMetadata = await imageMetadataForChat(chat.messages);
      } catch (error) {
        console.error('Failed to load image metadata', error);
      }
      const group = groupMetadata(chat.header);
      return {
        ...chat,
        ...(group ? { group } : {}),
        imageMetadata
      };
    });
  });

  router.put('/api/characters/:id/chats/:name', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { error: 'Invalid chat data' });
      return;
    }
    const hasOps = Array.isArray(body.ops);
    if (hasOps && body.messages !== undefined) {
      sendJson(response, 400, { error: 'Send either messages or ops' });
      return;
    }
    if (!hasOps && !Array.isArray(body.messages)) {
      sendJson(response, 400, { error: 'Invalid chat data' });
      return;
    }
    if (hasOps) {
      if (body.force === true) {
        sendJson(response, 400, { error: 'Forced saves must send messages' });
        return;
      }
      if (!Number.isInteger(body.baseCount) || body.baseCount < 0) {
        sendJson(response, 400, { error: 'Chat operation base count is invalid' });
        return;
      }
    }
    await respondJson(response, async () => {
      const saved = await saveChat(user, characterId, chatName, {
        header: body.header,
        messages: hasOps ? undefined : body.messages
      }, {
        expectedRevision: body.expectedRevision,
        force: body.force === true,
        ...(hasOps ? { ops: body.ops, baseCount: body.baseCount } : {}),
        ...(Array.isArray(body.diagnostics) ? { diagnostics: body.diagnostics } : {})
      });
      return { revision: saved.revision, warnings: saved.warnings };
    });
  });

  router.patch('/api/characters/:id/chats/:name', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.name !== 'string') {
      sendJson(response, 400, { error: 'Invalid chat name' });
      return;
    }
    await respondJson(response, async () => {
      const result = await renameGroupChat(user, characterId, chatName, body.name);
      return { chat: result.chat };
    });
  });

  router.delete('/api/characters/:id/chats/:name', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    await respondJson(response, () => archiveChatAggregate(user, characterId, chatName));
  });

  const downloadRoute = async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    let content;
    try {
      content = await readChatFile(user, characterId, chatName);
    } catch (error) {
      sendError(response, error);
      return;
    }
    try {
      const decoded = decodeChatText(content);
      if (decoded.format === 'v2') {
        const legacy = exportChatV2ToLegacy({ header: decoded.header, messages: decoded.messages });
        content = [JSON.stringify(legacy.header), ...legacy.messages.map(message => JSON.stringify(message))].join('\n');
      }
    } catch (error) {
      console.error('Failed to export chat as legacy JSONL', error);
    }
    let data = {};
    try {
      data = await loadChatData(user, characterId, chatName);
    } catch (error) {
      console.error('Failed to load chat data for export', error);
    }
    content = chatContentWithData(content, data);
    const exportName = chatName;
    const body = Buffer.from(content, 'utf8');
    response.writeHead(200, {
      'Content-Type': 'application/jsonl; charset=utf-8',
      'Content-Length': body.length,
      'Content-Disposition': `attachment; filename="${exportName.replace(/["\\\r\n]/g, '_')}.jsonl"; filename*=UTF-8''${encodeURIComponent(exportName)}.jsonl`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  };

  router.get('/api/characters/:id/chats/:name/download', { auth: 'user' }, downloadRoute);
  router.head('/api/characters/:id/chats/:name/download', { auth: 'user' }, downloadRoute);

  router.get('/api/characters/:id/chats/:name/data', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    try {
      sendJson(response, 200, { data: await loadChatData(user, characterId, chatName) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.put('/api/characters/:id/chats/:name/data', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    try {
      sendJson(response, 200, { data: await saveChatData(user, characterId, chatName, parsed.body.data) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.patch('/api/characters/:id/chats/:name/data', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const key = typeof parsed.body?.key === 'string' ? parsed.body.key.trim() : '';
    if (!isExtensionId(key)) {
      sendJson(response, 400, { error: 'Invalid chat data key' });
      return;
    }
    if (!isPlainObject(parsed.body.value)) {
      sendJson(response, 400, { error: 'Chat data must be an object' });
      return;
    }
    await respondJson(response, async () => {
      return { data: await mergeChatData(user, characterId, chatName, key, parsed.body.value) };
    });
  });

  router.post('/api/characters/:id/chats/:name/group', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    const addedId = typeof body?.characterId === 'string' ? body.characterId : '';
    if (!addedId) {
      sendJson(response, 400, { error: 'Character id is required' });
      return;
    }
    await respondJson(response, async () => {
      return addGroupCharacter(user, characterId, chatName, addedId, {
        expectedRevision: body?.expectedRevision
      });
    });
  });

  router.post('/api/characters/:id/chats/:name/group/:memberId/remove', { auth: 'user' }, async ({ request, response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    const body = parsed.body;
    const removeId = decodePathPart(params.memberId, response, 'Invalid character id');
    if (removeId === null) return;
    await respondJson(response, async () => {
      return removeGroupCharacter(user, characterId, chatName, removeId, {
        expectedRevision: body?.expectedRevision
      });
    });
  });

  router.get('/api/characters/:id/chats/:name/diagnostics/:ref', { auth: 'user' }, async ({ response, user, params }) => {
    const characterId = characterIdOf(params, response);
    if (characterId === null) return;
    const chatName = chatNameOf(params, response);
    if (chatName === null) return;
    const ref = decodePathPart(params.ref, response, 'Invalid diagnostics reference');
    if (ref === null) return;
    await respondJson(response, async () => ({
      snapshot: await readDiagnosticsSnapshot(user, characterId, chatName, ref, { archived: false })
    }));
  });
}
