import fs from 'node:fs/promises';
import { imageIdsInText, pruneCharacterImages } from './character-images.js';
import { getCharacterCard, getCharacterMeta } from './characters.js';
import { httpError } from './errors.js';
import { charactersRoot } from './paths.js';
import {
  archiveChat,
  createChatHeader,
  chatNameWithSuffix,
  deleteArchivedChat,
  deleteChat,
  listChatNames,
  listChats,
  loadArchivedChatHeader,
  loadChat,
  loadChatHeader,
  readArchivedChatFile,
  readChatFile,
  renameChat,
  restoreChat,
  RevisionConflictError,
  sanitizeSegment,
  saveChat
} from './storage.js';

export const GROUP_KEY = 'group';
export const GROUP_REF_KEY = 'group_ref';

function cleanName(value) {
  return String(value ?? '').trim();
}

export function normalizeGroupCharacters(value) {
  const list = Array.isArray(value?.characters) ? value.characters : [];
  const seen = new Set();
  const characters = [];
  for (const item of list) {
    const id = cleanName(item?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    characters.push({ id, name: cleanName(item?.name) || id });
  }
  return characters;
}

export function groupMetadata(header) {
  const value = header?.chat_metadata?.[GROUP_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const characters = normalizeGroupCharacters(value);
  return characters.length > 1 ? { characters } : null;
}

export function groupRefMetadata(header) {
  const value = header?.chat_metadata?.[GROUP_REF_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const characterId = cleanName(value.characterId);
  const chatName = cleanName(value.chatName);
  if (!characterId || !chatName) return null;
  return {
    characterId,
    chatName,
    characterName: cleanName(value.characterName) || characterId
  };
}

function setGroup(header, characters) {
  const next = header && typeof header === 'object' && !Array.isArray(header)
    ? { ...header }
    : createChatHeader();
  next.chat_metadata = next.chat_metadata && typeof next.chat_metadata === 'object' && !Array.isArray(next.chat_metadata)
    ? { ...next.chat_metadata }
    : {};
  if (characters.length > 1) {
    next.chat_metadata[GROUP_KEY] = { characters };
  } else {
    delete next.chat_metadata[GROUP_KEY];
  }
  return next;
}

function setGroupRef(header, ref) {
  const next = header && typeof header === 'object' && !Array.isArray(header)
    ? { ...header }
    : createChatHeader();
  next.chat_metadata = next.chat_metadata && typeof next.chat_metadata === 'object' && !Array.isArray(next.chat_metadata)
    ? { ...next.chat_metadata }
    : {};
  next.chat_metadata[GROUP_REF_KEY] = { ...ref };
  return next;
}

async function characterName(user, characterId, fallback, cache = null) {
  if (cache?.has(characterId)) return cache.get(characterId) || fallback || characterId;
  let name = '';
  try {
    const card = await getCharacterCard(user, characterId);
    name = cleanName(card.name);
  } catch {}
  if (cache) cache.set(characterId, name);
  return name || fallback || characterId;
}

async function namesForChats(user, characterId) {
  return new Set((await listChats(user, characterId)).map(chat => chat.name));
}

function uniqueName(base, names) {
  const safe = sanitizeSegment(base || 'Chat', 'Chat name');
  if (!names.has(safe)) return safe;
  let suffix = 2;
  while (true) {
    const next = chatNameWithSuffix(safe, suffix);
    if (!names.has(next)) return next;
    suffix += 1;
  }
}

async function findDummy(user, characterId, primaryId, primaryChatName) {
  let chats;
  try {
    chats = await listChats(user, characterId);
  } catch {
    return null;
  }
  for (const chat of chats) {
    let loaded;
    try {
      loaded = await loadChatHeader(user, characterId, chat.name);
    } catch {
      continue;
    }
    const ref = groupRefMetadata(loaded.header);
    if (!ref) continue;
    if (ref.characterId === primaryId && ref.chatName === primaryChatName) return chat.name;
  }
  return null;
}

async function createDummy(user, characterId, primaryId, primaryName, primaryChatName) {
  const names = await namesForChats(user, characterId);
  const name = uniqueName(primaryChatName, names);
  const header = createChatHeader({
    [GROUP_REF_KEY]: {
      characterId: primaryId,
      characterName: primaryName,
      chatName: primaryChatName
    }
  });
  await saveChat(user, characterId, name, { header, messages: [] }, { expectedRevision: null });
  return name;
}

async function updateDummyRef(user, characterId, dummyName, ref) {
  const loaded = await loadChat(user, characterId, dummyName);
  const header = setGroupRef(loaded.header, ref);
  await saveChat(user, characterId, dummyName, { header, messages: loaded.messages }, {
    expectedRevision: loaded.revision
  });
}

async function removeDummy(user, characterId, primaryId, primaryChatName) {
  const name = await findDummy(user, characterId, primaryId, primaryChatName);
  if (!name) return null;
  await deleteChat(user, characterId, name).catch(() => {});
  return name;
}

export async function primaryGroupInfo(user, characterId, chatName) {
  const loaded = await loadChat(user, characterId, chatName);
  return {
    chat: loaded,
    group: groupMetadata(loaded.header),
    ref: groupRefMetadata(loaded.header)
  };
}

export async function ensureGroupDummies(user, characterId, chatName, header) {
  const group = groupMetadata(header);
  if (!group) return [];
  const primaryName = await characterName(user, characterId, characterId);
  const created = [];
  for (const participant of group.characters) {
    if (participant.id === characterId) continue;
    const meta = await getCharacterMeta(user, participant.id);
    if (!meta) continue;
    const existing = await findDummy(user, participant.id, characterId, chatName);
    if (existing) continue;
    try {
      await createDummy(user, participant.id, characterId, primaryName, chatName);
      created.push(participant.id);
    } catch {}
  }
  return created;
}

export async function addGroupCharacter(user, characterId, chatName, addedId, options = {}) {
  const id = sanitizeSegment(addedId, 'Character id');
  const loaded = await loadChat(user, characterId, chatName);
  if (groupRefMetadata(loaded.header)) {
    throw httpError(400, 'Open the primary group chat before changing participants');
  }

  const addedMeta = await getCharacterMeta(user, id);
  if (!addedMeta) throw httpError(404, 'Character not found');
  const addedName = cleanName(addedMeta.name) || id;
  const primaryName = await characterName(user, characterId, characterId);
  const current = groupMetadata(loaded.header)?.characters || [{ id: characterId, name: primaryName }];
  if (current.some(participant => participant.id === id)) {
    if (options.expectedRevision !== undefined && options.expectedRevision !== loaded.revision) {
      throw new RevisionConflictError('Chat was modified by another session');
    }
    return { header: loaded.header, revision: loaded.revision, participant: current.find(item => item.id === id), dummyName: null };
  }

  const characters = [...current, { id, name: addedName }];
  const header = setGroup(loaded.header, characters);
  let dummyName = await findDummy(user, id, characterId, chatName);
  const createdDummy = !dummyName;
  if (!dummyName) dummyName = await createDummy(user, id, characterId, primaryName, chatName);
  let saved;
  try {
    saved = await saveChat(user, characterId, chatName, {
      header,
      messages: loaded.messages
    }, {
      expectedRevision: options.expectedRevision === undefined ? loaded.revision : options.expectedRevision
    });
  } catch (error) {
    if (createdDummy) await deleteChat(user, id, dummyName).catch(() => {});
    throw error;
  }
  return {
    header: saved.header,
    revision: saved.revision,
    participant: { id, name: addedName },
    dummyName
  };
}

export async function removeGroupCharacter(user, characterId, chatName, removeId, options = {}) {
  const id = sanitizeSegment(removeId, 'Character id');
  if (id === characterId) throw httpError(400, 'The primary character cannot be removed from its own chat');
  const loaded = await loadChat(user, characterId, chatName);
  const group = groupMetadata(loaded.header);
  if (!group) throw httpError(400, 'This is not a group chat');
  const characters = group.characters.filter(participant => participant.id !== id);
  if (characters.length === group.characters.length) {
    if (options.expectedRevision !== undefined && options.expectedRevision !== loaded.revision) {
      throw new RevisionConflictError('Chat was modified by another session');
    }
    return { header: loaded.header, revision: loaded.revision, removed: false };
  }
  const saved = await saveChat(user, characterId, chatName, {
    header: setGroup(loaded.header, characters),
    messages: loaded.messages
  }, {
    expectedRevision: options.expectedRevision === undefined ? loaded.revision : options.expectedRevision
  });
  await removeDummy(user, id, characterId, chatName);
  return { header: saved.header, revision: saved.revision, removed: true };
}

export async function resolveChatSource(user, characterId, chatName) {
  const requested = await loadChatHeader(user, characterId, chatName);
  const ref = groupRefMetadata(requested.header);
  if (!ref) return { characterId, chatName, ref: null, revision: requested.revision };
  return {
    characterId: ref.characterId,
    chatName: ref.chatName,
    ref,
    revision: requested.revision
  };
}

export async function resolveChatOwner(user, characterId, chatName) {
  const requested = await loadChatHeader(user, characterId, chatName);
  const ref = groupRefMetadata(requested.header);
  if (!ref) return characterId;
  const primary = await loadChatHeader(user, ref.characterId, ref.chatName);
  if (groupRefMetadata(primary.header)) {
    throw httpError(500, 'Invalid group chat reference');
  }
  const group = groupMetadata(primary.header);
  if (!group || !group.characters.some(participant => participant.id === characterId)) {
    throw httpError(404, 'Group chat not found');
  }
  return ref.characterId;
}

export async function resolveChatTarget(user, characterId, chatName, options = {}) {
  const withChat = options.withChat === true;
  const source = await resolveChatSource(user, characterId, chatName);
  if (!source.ref) {
    const chat = withChat ? await loadChat(user, characterId, chatName) : null;
    return { characterId, chatName, chat, ref: null, source: null };
  }
  const primary = withChat
    ? await loadChat(user, source.characterId, source.chatName)
    : await loadChatHeader(user, source.characterId, source.chatName);
  if (groupRefMetadata(primary.header)) {
    throw httpError(500, 'Invalid group chat reference');
  }
  const group = groupMetadata(primary.header);
  if (!group || !group.characters.some(participant => participant.id === characterId)) {
    throw httpError(404, 'Group chat not found');
  }
  return {
    characterId: source.characterId,
    chatName: source.chatName,
    chat: withChat ? primary : null,
    ref: source.ref,
    source: { characterId, chatName, characterName: source.ref.characterName }
  };
}

export async function deleteChatAggregate(user, characterId, chatName) {
  const requested = await loadChatHeader(user, characterId, chatName);
  const ref = groupRefMetadata(requested.header);
  const primaryId = ref ? ref.characterId : characterId;
  const primaryName = ref ? ref.chatName : chatName;
  let primary = ref ? null : requested;
  if (ref) {
    try {
      primary = await loadChatHeader(user, primaryId, primaryName);
    } catch {
      primary = null;
    }
  }
  if (primary && groupRefMetadata(primary.header)) {
    throw httpError(500, 'Invalid group chat reference');
  }
  const group = primary ? groupMetadata(primary.header) : null;
  if (ref && (!group || !group.characters.some(participant => participant.id === characterId))) {
    const removal = await deleteChat(user, characterId, chatName).catch(() => null);
    return {
      name: removal?.name || chatName,
      deletedDummies: removal ? [removal.name] : [],
      deletedPrimary: false
    };
  }
  let imageIds = new Set();
  if (primary) {
    try {
      imageIds = imageIdsInText(await readChatFile(user, primaryId, primaryName));
    } catch {
      imageIds = new Set();
    }
  }
  const deletedDummies = [];
  if (group) {
    for (const participant of group.characters) {
      if (participant.id === primaryId) continue;
      const name = await removeDummy(user, participant.id, primaryId, primaryName);
      if (name) deletedDummies.push(name);
    }
  }
  if (ref) {
    const removal = await deleteChat(user, characterId, chatName).catch(() => null);
    if (removal && !deletedDummies.includes(removal.name)) deletedDummies.push(removal.name);
  }
  if (primary) await deleteChat(user, primaryId, primaryName);
  let deletedImages = [];
  if (primary) {
    try {
      deletedImages = (await pruneCharacterImages(user, primaryId, imageIds)).deleted;
    } catch (error) {
      console.error('Failed to prune chat images', error);
    }
  }
  return { name: primaryName, deletedDummies, deletedPrimary: Boolean(primary), deletedImages };
}

export async function archiveChatAggregate(user, characterId, chatName) {
  const requested = await loadChatHeader(user, characterId, chatName);
  const ref = groupRefMetadata(requested.header);
  if (!ref) {
    const archived = await archiveChat(user, characterId, chatName);
    return { name: archived.name, characterId, archivedName: archived.name };
  }
  let primary = null;
  try {
    primary = await loadChatHeader(user, ref.characterId, ref.chatName);
  } catch {
    primary = null;
  }
  const group = primary ? groupMetadata(primary.header) : null;
  if (!group || !group.characters.some(participant => participant.id === characterId)) {
    const archived = await archiveChat(user, characterId, chatName);
    return { name: archived.name, characterId, archivedName: archived.name };
  }
  const archived = await archiveChat(user, ref.characterId, ref.chatName);
  if (archived.name !== ref.chatName) {
    const primaryName = await characterName(user, ref.characterId, ref.characterName || ref.characterId);
    await renameGroupDummies(user, ref.characterId, group, ref.chatName, archived.name, primaryName);
  }
  return { name: ref.chatName, characterId: ref.characterId, archivedName: archived.name };
}

export async function restoreArchivedChatAggregate(user, characterId, archivedName) {
  const archived = await loadArchivedChatHeader(user, characterId, archivedName);
  const group = groupMetadata(archived.header);
  const restored = await restoreChat(user, characterId, archivedName);
  if (group && restored.name !== archivedName) {
    try {
      const primaryName = await characterName(user, characterId, characterId);
      await renameGroupDummies(user, characterId, group, archivedName, restored.name, primaryName);
    } catch (error) {
      console.error('Failed to restore group chat links', error);
    }
  }
  return { name: restored.name, archivedName };
}

export async function deleteArchivedChatAggregate(user, characterId, archivedName) {
  const archived = await loadArchivedChatHeader(user, characterId, archivedName);
  const group = groupMetadata(archived.header);
  let imageIds = new Set();
  try {
    imageIds = imageIdsInText(await readArchivedChatFile(user, characterId, archivedName));
  } catch {
    imageIds = new Set();
  }
  const deletedDummies = [];
  if (group) {
    for (const participant of group.characters) {
      if (participant.id === characterId) continue;
      const name = await removeDummy(user, participant.id, characterId, archivedName);
      if (name) deletedDummies.push(name);
    }
  }
  const removal = await deleteArchivedChat(user, characterId, archivedName);
  let deletedImages = [];
  try {
    deletedImages = (await pruneCharacterImages(user, characterId, imageIds)).deleted;
  } catch (error) {
    console.error('Failed to prune chat images', error);
  }
  return { name: removal.name, deletedDummies, deletedImages };
}

async function renameGroupDummies(user, characterId, group, sourceName, targetName, primaryName) {
  const dummies = [];
  for (const participant of group.characters) {
    if (participant.id === characterId) continue;
    const dummyName = await findDummy(user, participant.id, characterId, sourceName);
    if (!dummyName) continue;
    const names = await namesForChats(user, participant.id);
    names.delete(dummyName);
    const target = uniqueName(targetName, names);
    let finalName = dummyName;
    if (dummyName !== target) {
      const result = await renameChat(user, participant.id, dummyName, target);
      finalName = result.name;
    }
    try {
      await updateDummyRef(user, participant.id, finalName, {
        characterId,
        characterName: primaryName,
        chatName: targetName
      });
    } catch (error) {
      if (finalName !== dummyName) {
        await renameChat(user, participant.id, finalName, dummyName).catch(() => {});
      }
      throw error;
    }
    dummies.push(finalName);
  }
  return dummies;
}

export async function renameGroupChat(user, characterId, oldName, newName) {
  const loaded = await loadChatHeader(user, characterId, oldName);
  const ref = groupRefMetadata(loaded.header);
  if (ref) throw httpError(400, 'Rename the primary group chat instead');
  const group = groupMetadata(loaded.header);
  const targetChatName = sanitizeSegment(newName, 'Chat name');
  const chat = await renameChat(user, characterId, oldName, targetChatName);
  if (!group) return { chat, dummies: [] };
  const primaryName = await characterName(user, characterId, characterId);
  try {
    const dummies = await renameGroupDummies(user, characterId, group, oldName, targetChatName, primaryName);
    return { chat, dummies };
  } catch (error) {
    await renameChat(user, characterId, targetChatName, oldName).catch(() => {});
    await renameGroupDummies(user, characterId, group, targetChatName, oldName, primaryName).catch(() => {});
    throw error;
  }
}

export async function removeCharacterFromGroups(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  let entries;
  try {
    entries = await fs.readdir(charactersRoot(user), { withFileTypes: true });
  } catch {
    return { updated: 0, removed: 0 };
  }
  let updated = 0;
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === id) continue;
    let names;
    try {
      names = await listChatNames(user, entry.name);
    } catch {
      continue;
    }
    for (const name of names) {
      let header;
      try {
        header = await loadChatHeader(user, entry.name, name);
      } catch {
        continue;
      }
      const ref = groupRefMetadata(header.header);
      if (ref && ref.characterId === id) {
        await deleteChat(user, entry.name, name).catch(() => {});
        removed += 1;
        continue;
      }
      const group = groupMetadata(header.header);
      if (!group || !group.characters.some(participant => participant.id === id)) continue;
      let loaded;
      try {
        loaded = await loadChat(user, entry.name, name);
      } catch {
        continue;
      }
      const characters = group.characters.filter(participant => participant.id !== id);
      try {
        await saveChat(user, entry.name, name, {
          header: setGroup(loaded.header, characters),
          messages: loaded.messages
        }, { expectedRevision: loaded.revision });
        updated += 1;
      } catch {}
    }
  }
  return { updated, removed };
}

async function groupCharacterList(user, characters) {
  const entries = await Promise.all((Array.isArray(characters) ? characters : []).map(async participant => {
    const meta = await getCharacterMeta(user, participant.id);
    if (!meta) return null;
    return {
      id: participant.id,
      name: cleanName(meta.name) || participant.name
    };
  }));
  return entries.filter(Boolean);
}

export async function decorateGroupChats(user, characterId, chats) {
  const list = Array.isArray(chats) ? chats : [];
  const result = [];
  const ownHeaders = new Map();
  const ownerSummaries = new Map();
  const ownerHeaders = new Map();
  await Promise.all(list.map(async chat => {
    if (chat.error) return;
    try {
      ownHeaders.set(chat.name, await loadChatHeader(user, characterId, chat.name));
    } catch {}
  }));
  const summariesFor = async ownerId => {
    if (!ownerSummaries.has(ownerId)) {
      let list = [];
      try {
        list = await listChats(user, ownerId);
      } catch {}
      ownerSummaries.set(ownerId, list);
    }
    return ownerSummaries.get(ownerId);
  };
  const headerFor = async (ownerId, chatName) => {
    const key = JSON.stringify([ownerId, chatName]);
    if (!ownerHeaders.has(key)) {
      let header = null;
      try {
        header = await loadChatHeader(user, ownerId, chatName);
      } catch {}
      ownerHeaders.set(key, header);
    }
    return ownerHeaders.get(key);
  };
  for (const chat of list) {
    if (chat.error) {
      result.push(chat);
      continue;
    }
    const loaded = ownHeaders.get(chat.name);
    if (!loaded) {
      result.push(chat);
      continue;
    }
    const ref = groupRefMetadata(loaded.header);
    if (!ref) {
      const group = groupMetadata(loaded.header);
      if (!group) {
        result.push(chat);
        continue;
      }
      result.push({
        ...chat,
        group: true,
        groupCharacters: await groupCharacterList(user, group.characters)
      });
      continue;
    }
    const primary = await headerFor(ref.characterId, ref.chatName);
    if (!primary) continue;
    const group = groupMetadata(primary.header);
    if (!group || !group.characters.some(participant => participant.id === characterId)) continue;
    const summary = (await summariesFor(ref.characterId))
      .find(item => item.name === ref.chatName && !item.error) || null;
    result.push({
      ...chat,
      groupRef: ref,
      group: true,
      groupCharacters: await groupCharacterList(user, group.characters),
      messageCount: summary?.messageCount ?? 0,
      lastMessage: typeof summary?.lastMessage === 'string' ? summary.lastMessage : '',
      lastDate: typeof summary?.lastDate === 'string' ? summary.lastDate : null,
      modifiedAt: summary?.modifiedAt || chat.modifiedAt,
      revision: summary?.revision ?? null
    });
  }
  result.sort((left, right) => (
    String(right.modifiedAt || '').localeCompare(String(left.modifiedAt || ''))
    || left.name.localeCompare(right.name)
  ));
  return result;
}
