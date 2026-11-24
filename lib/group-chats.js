import { getCharacterCard } from './characters.js';
import { httpError } from './errors.js';
import {
  createChatHeader,
  deleteChat,
  listChats,
  loadChat,
  renameChat,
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
  return characters.length > 0 ? { characters } : null;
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

async function characterName(user, characterId, fallback) {
  try {
    const card = await getCharacterCard(user, characterId);
    return cleanName(card.name) || fallback || characterId;
  } catch {
    return fallback || characterId;
  }
}

async function namesForChats(user, characterId) {
  return new Set((await listChats(user, characterId)).map(chat => chat.name));
}

function uniqueName(base, names) {
  const safe = sanitizeSegment(base || 'Chat', 'Chat name');
  if (!names.has(safe)) return safe;
  let suffix = 2;
  while (true) {
    const next = `${safe} ${suffix}`;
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
      loaded = await loadChat(user, characterId, chat.name);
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
  const created = [];
  for (const participant of group.characters) {
    if (participant.id === characterId) continue;
    const existing = await findDummy(user, participant.id, characterId, chatName);
    if (existing) continue;
    try {
      await createDummy(user, participant.id, characterId, participant.name, chatName);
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

  const addedName = await characterName(user, id, id);
  const primaryName = await characterName(user, characterId, characterId);
  const current = groupMetadata(loaded.header)?.characters || [{ id: characterId, name: primaryName }];
  if (current.some(participant => participant.id === id)) {
    return { header: loaded.header, revision: loaded.revision, participant: current.find(item => item.id === id), dummyName: null };
  }

  const characters = [...current, { id, name: addedName }];
  const header = setGroup(loaded.header, characters);
  const dummyName = await createDummy(user, id, characterId, primaryName, chatName);
  let saved;
  try {
    saved = await saveChat(user, characterId, chatName, {
      header,
      messages: loaded.messages
    }, {
      expectedRevision: options.expectedRevision === undefined ? loaded.revision : options.expectedRevision
    });
  } catch (error) {
    await deleteChat(user, id, dummyName).catch(() => {});
    throw error;
  }
  return {
    header: saved.header,
    revision: saved.revision,
    participant: { id, name: addedName },
    dummyName
  };
}

export async function removeGroupCharacter(user, characterId, chatName, removeId) {
  const id = sanitizeSegment(removeId, 'Character id');
  if (id === characterId) throw httpError(400, 'The primary character cannot be removed from its own chat');
  const loaded = await loadChat(user, characterId, chatName);
  const group = groupMetadata(loaded.header);
  if (!group) throw httpError(400, 'This is not a group chat');
  const characters = group.characters.filter(participant => participant.id !== id);
  if (characters.length === group.characters.length) {
    return { header: loaded.header, revision: loaded.revision, removed: false };
  }
  const saved = await saveChat(user, characterId, chatName, {
    header: setGroup(loaded.header, characters),
    messages: loaded.messages
  }, { expectedRevision: loaded.revision });
  await removeDummy(user, id, characterId, chatName);
  return { header: saved.header, revision: saved.revision, removed: true };
}

export async function resolveChatTarget(user, characterId, chatName) {
  const chat = await loadChat(user, characterId, chatName);
  const ref = groupRefMetadata(chat.header);
  if (!ref) {
    return { characterId, chatName, chat, ref: null, source: null };
  }
  const primary = await loadChat(user, ref.characterId, ref.chatName);
  if (groupRefMetadata(primary.header)) {
    throw httpError(500, 'Invalid group chat reference');
  }
  return {
    characterId: ref.characterId,
    chatName: ref.chatName,
    chat: primary,
    ref,
    source: { characterId, chatName, characterName: ref.characterName }
  };
}

export async function deleteChatAggregate(user, characterId, chatName) {
  const chat = await loadChat(user, characterId, chatName);
  const ref = groupRefMetadata(chat.header);
  const primaryId = ref ? ref.characterId : characterId;
  const primaryName = ref ? ref.chatName : chatName;
  let primary = ref ? null : chat;
  if (ref) {
    try {
      primary = await loadChat(user, primaryId, primaryName);
    } catch {
      primary = null;
    }
  }
  if (primary && groupRefMetadata(primary.header)) {
    throw httpError(500, 'Invalid group chat reference');
  }
  const group = primary ? groupMetadata(primary.header) : null;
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
  return { name: primaryName, deletedDummies, deletedPrimary: Boolean(primary) };
}

export async function renameGroupChat(user, characterId, oldName, newName) {
  const loaded = await loadChat(user, characterId, oldName);
  const ref = groupRefMetadata(loaded.header);
  if (ref) throw httpError(400, 'Rename the primary group chat instead');
  const group = groupMetadata(loaded.header);
  if (!group) return { dummies: [] };
  const targetChatName = sanitizeSegment(newName, 'Chat name');
  const dummies = [];
  for (const participant of group.characters) {
    if (participant.id === characterId) continue;
    const dummyName = await findDummy(user, participant.id, characterId, oldName);
    if (!dummyName) continue;
    const names = await namesForChats(user, participant.id);
    names.delete(dummyName);
    const target = uniqueName(newName, names);
    let finalName = dummyName;
    if (dummyName !== target) {
      const result = await renameChat(user, participant.id, dummyName, target);
      finalName = result.name;
    }
    await updateDummyRef(user, participant.id, finalName, {
      characterId,
      characterName: participant.name,
      chatName: targetChatName
    });
    dummies.push(finalName);
  }
  return { dummies };
}

async function groupCharacterList(user, characters) {
  return Promise.all((Array.isArray(characters) ? characters : []).map(async participant => ({
    id: participant.id,
    name: await characterName(user, participant.id, participant.name)
  })));
}

export async function decorateGroupChats(user, characterId, chats) {
  const result = [];
  for (const chat of Array.isArray(chats) ? chats : []) {
    if (chat.error) {
      result.push(chat);
      continue;
    }
    let loaded;
    try {
      loaded = await loadChat(user, characterId, chat.name);
    } catch {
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
    let primary = null;
    try {
      primary = await loadChat(user, ref.characterId, ref.chatName);
    } catch {}
    const group = primary ? groupMetadata(primary.header) : null;
    const last = primary?.messages?.[primary.messages.length - 1] || null;
    result.push({
      ...chat,
      groupRef: ref,
      group: true,
      groupCharacters: group
        ? await groupCharacterList(user, group.characters)
        : [{ id: ref.characterId, name: ref.characterName }],
      messageCount: primary?.messages?.length ?? 0,
      lastMessage: typeof last?.mes === 'string' ? last.mes.slice(0, 400) : '',
      lastDate: typeof last?.send_date === 'string' ? last.send_date : null,
      revision: primary?.revision ?? null
    });
  }
  return result;
}
