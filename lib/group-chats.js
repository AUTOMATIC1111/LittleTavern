import { imageIdsInChatText, pruneCharacterImages } from './character-images.js';
import { getCharacterMeta } from './characters.js';
import { httpError } from './errors.js';
import { GROUP_METADATA_KEY, groupFromHeader } from '../public/group-header.js';
import { sanitizeSegment } from './paths.js';
import {
  archiveChat,
  chatNameWithSuffix,
  createChatHeader,
  deleteArchivedChat,
  listChats,
  loadArchivedChatHeader,
  loadChat,
  loadChatHeader,
  readArchivedChatFile,
  renameChat,
  restoreChat,
  RevisionConflictError,
  saveChat
} from './storage.js';
import {
  ensureGroupIndex,
  mutateGroupIndex,
  rebuildGroupIndex,
  removeGroupEntry,
  renameGroupEntry,
  syncOwnerGroupEntries,
  updateGroupEntry
} from './group-index.js';

// Host header is membership truth; groups.json is a disposable derived index that can always be rebuilt from headers.
const GROUP_KEY = GROUP_METADATA_KEY;

export { GROUP_KEY };
export const groupMetadata = groupFromHeader;

function cleanName(value) {
  return String(value ?? '').trim();
}

function withChatMetadata(header) {
  const next = header && typeof header === 'object' && !Array.isArray(header)
    ? { ...header }
    : createChatHeader();
  next.chat_metadata = next.chat_metadata && typeof next.chat_metadata === 'object' && !Array.isArray(next.chat_metadata)
    ? { ...next.chat_metadata }
    : {};
  return next;
}

function setGroup(header, characters) {
  const next = withChatMetadata(header);
  if (characters.length > 1) {
    next.chat_metadata[GROUP_KEY] = { characters };
  } else {
    delete next.chat_metadata[GROUP_KEY];
  }
  return next;
}

function uniqueName(base, used) {
  if (!used.has(base)) return base;
  let suffix = 2;
  while (true) {
    const next = chatNameWithSuffix(base, suffix);
    if (!used.has(next)) return next;
    suffix += 1;
  }
}

async function characterMeta(user, characterId, cache = null) {
  if (cache?.has(characterId)) return cache.get(characterId);
  let meta = null;
  try {
    meta = await getCharacterMeta(user, characterId);
  } catch {}
  if (cache) cache.set(characterId, meta);
  return meta;
}

async function groupCharacterList(user, characters, cache = new Map()) {
  const entries = await Promise.all((Array.isArray(characters) ? characters : []).map(async participant => {
    const meta = await characterMeta(user, participant.id, cache);
    if (!meta) return null;
    return {
      id: participant.id,
      name: cleanName(meta.name) || participant.name || participant.id
    };
  }));
  return entries.filter(Boolean);
}

function sameParticipants(entry, ownerId, roster) {
  const expected = new Set(roster);
  expected.add(ownerId);
  if (entry.participants.length !== expected.size) return false;
  return entry.participants.every(id => expected.has(id));
}

function publicChat(chat) {
  if (!chat || chat.groupRoster === undefined) return chat;
  const next = { ...chat };
  delete next.groupRoster;
  return next;
}

function requiresIndexRebuild(characterId, list, index) {
  const entries = new Map();
  for (const entry of index.groups) {
    if (entry.ownerId === characterId) entries.set(entry.chatName, entry);
  }
  const rows = new Map();
  for (const chat of list) {
    if (chat.error) continue;
    rows.set(chat.name, chat);
    if (!Array.isArray(chat.groupRoster) || chat.groupRoster.length < 2) continue;
    const entry = entries.get(chat.name);
    if (!entry || !sameParticipants(entry, characterId, chat.groupRoster)) return true;
    entries.delete(chat.name);
  }
  for (const name of entries.keys()) {
    const row = rows.get(name);
    if (row && row.groupRoster === undefined) continue;
    return true;
  }
  return false;
}

export async function registerGroupChat(user, characterId, chatName, header) {
  const group = groupMetadata(header);
  if (!group) return removeGroupEntry(user, characterId, chatName);
  return updateGroupEntry(user, characterId, chatName, group.characters.map(participant => participant.id));
}

export async function syncCharacterGroups(user, characterId) {
  return syncOwnerGroupEntries(user, characterId);
}

export async function addGroupCharacter(user, characterId, chatName, addedId, options = {}) {
  const id = sanitizeSegment(addedId, 'Character id');
  const loaded = await loadChat(user, characterId, chatName);

  const addedMeta = await getCharacterMeta(user, id);
  if (!addedMeta) throw httpError(404, 'Character not found');
  const addedName = cleanName(addedMeta.name) || id;
  const primaryMeta = await getCharacterMeta(user, characterId);
  const primaryName = cleanName(primaryMeta?.name) || characterId;
  const current = groupMetadata(loaded.header)?.characters || [{ id: characterId, name: primaryName }];
  if (current.some(participant => participant.id === id)) {
    if (options.expectedRevision !== undefined && options.expectedRevision !== loaded.revision) {
      throw new RevisionConflictError('Chat was modified by another session');
    }
    return {
      header: loaded.header,
      revision: loaded.revision,
      participant: current.find(item => item.id === id)
    };
  }

  const characters = [...current, { id, name: addedName }];
  const header = setGroup(loaded.header, characters);
  // Index first: a failed host save leaves a harmless extra participant that list verification drops.
  await updateGroupEntry(user, characterId, chatName, characters.map(participant => participant.id));
  const saved = await saveChat(user, characterId, chatName, {
    header,
    messages: loaded.messages
  }, {
    expectedRevision: options.expectedRevision === undefined ? loaded.revision : options.expectedRevision
  });
  return {
    header: saved.header,
    revision: saved.revision,
    participant: { id, name: addedName }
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
  // Save host first: a failed index write leaves a harmless extra participant that verification repairs.
  const saved = await saveChat(user, characterId, chatName, {
    header: setGroup(loaded.header, characters),
    messages: loaded.messages
  }, {
    expectedRevision: options.expectedRevision === undefined ? loaded.revision : options.expectedRevision
  });
  try {
    await updateGroupEntry(user, characterId, chatName, characters.map(participant => participant.id));
  } catch (error) {
    console.error('Failed to update group index after removing a participant', error);
  }
  return { header: saved.header, revision: saved.revision, removed: true };
}

export async function renameGroupChat(user, characterId, oldName, newName) {
  const loaded = await loadChatHeader(user, characterId, oldName);
  const group = groupMetadata(loaded.header);
  const targetChatName = sanitizeSegment(newName, 'Chat name');
  let chat;
  try {
    chat = await renameChat(user, characterId, oldName, targetChatName);
  } catch (error) {
    if (group) {
      try {
        await syncOwnerGroupEntries(user, characterId);
      } catch (syncError) {
        console.error('Failed to repair group index after a failed rename', syncError);
      }
    }
    throw error;
  }
  if (group) {
    try {
      await renameGroupEntry(user, characterId, oldName, chat.name);
    } catch (error) {
      console.error('Failed to update group index after rename', error);
      try {
        await syncOwnerGroupEntries(user, characterId);
      } catch (syncError) {
        console.error('Failed to repair group index after rename', syncError);
      }
    }
  }
  return { chat };
}

export async function archiveChatAggregate(user, characterId, chatName) {
  const loaded = await loadChatHeader(user, characterId, chatName);
  const group = groupMetadata(loaded.header);
  const archived = await archiveChat(user, characterId, chatName);
  if (group) {
    try {
      await removeGroupEntry(user, characterId, chatName);
    } catch (error) {
      console.error('Failed to remove archived group from the index', error);
    }
  }
  return { name: chatName, characterId, archivedName: archived.name };
}

export async function restoreArchivedChatAggregate(user, characterId, archivedName) {
  const archived = await loadArchivedChatHeader(user, characterId, archivedName);
  const group = groupMetadata(archived.header);
  const restored = await restoreChat(user, characterId, archivedName);
  if (group) {
    try {
      await updateGroupEntry(user, characterId, restored.name, group.characters.map(participant => participant.id));
    } catch (error) {
      console.error('Failed to restore group into the index', error);
      try {
        await syncOwnerGroupEntries(user, characterId);
      } catch (syncError) {
        console.error('Failed to repair group index after restore', syncError);
      }
    }
  }
  return { name: restored.name, archivedName };
}

export async function deleteArchivedChatAggregate(user, characterId, archivedName) {
  const archived = await loadArchivedChatHeader(user, characterId, archivedName);
  const group = groupMetadata(archived.header);
  let imageIds = new Set();
  try {
    imageIds = imageIdsInChatText(await readArchivedChatFile(user, characterId, archivedName));
  } catch {
    imageIds = new Set();
  }
  const removal = await deleteArchivedChat(user, characterId, archivedName);
  if (group) {
    try {
      await removeGroupEntry(user, characterId, archivedName);
    } catch (error) {
      console.error('Failed to remove deleted archived group from the index', error);
    }
  }
  let deletedImages = [];
  try {
    deletedImages = (await pruneCharacterImages(user, characterId, imageIds)).deleted;
  } catch (error) {
    console.error('Failed to prune chat images', error);
  }
  return {
    name: removal.name,
    deletedImages
  };
}

export async function removeCharacterFromGroups(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  let updated = 0;
  let removed = 0;
  await mutateGroupIndex(user, async index => {
    const groups = [];
    for (const entry of index.groups) {
      if (entry.ownerId === id) {
        removed += 1;
        continue;
      }
      if (!entry.participants.includes(id)) {
        groups.push(entry);
        continue;
      }
      let loaded;
      try {
        loaded = await loadChat(user, entry.ownerId, entry.chatName);
      } catch {
        removed += 1;
        continue;
      }
      const group = groupMetadata(loaded.header);
      if (!group) {
        removed += 1;
        continue;
      }
      const characters = group.characters.filter(participant => participant.id !== id);
      if (characters.length === group.characters.length) {
        groups.push(entry);
        continue;
      }
      try {
        await saveChat(user, entry.ownerId, entry.chatName, {
          header: setGroup(loaded.header, characters),
          messages: loaded.messages
        }, { expectedRevision: loaded.revision });
        updated += 1;
        if (characters.length > 1) {
          groups.push({
            ...entry,
            participants: characters.map(participant => participant.id)
          });
        } else {
          removed += 1;
        }
      } catch {
        groups.push(entry);
      }
    }
    return { groups };
  });
  return { updated, removed };
}

export async function mergeGroupChats(user, characterId, chats) {
  const list = Array.isArray(chats) ? chats : [];
  let index = await ensureGroupIndex(user);
  if (requiresIndexRebuild(characterId, list, index)) {
    try {
      index = await rebuildGroupIndex(user);
    } catch (error) {
      console.error('Failed to rebuild the group index', error);
    }
  }
  const metaCache = new Map();
  const used = new Set(list.map(chat => chat.name));
  const ownEntries = new Map();
  for (const entry of index.groups) {
    if (entry.ownerId === characterId) ownEntries.set(entry.chatName, entry);
  }

  const result = [];
  for (const chat of list) {
    if (chat.error) {
      result.push(publicChat(chat));
      continue;
    }
    if (!ownEntries.has(chat.name)) {
      result.push(publicChat(chat));
      continue;
    }
    let loaded;
    try {
      loaded = await loadChatHeader(user, characterId, chat.name);
    } catch {
      result.push(publicChat(chat));
      continue;
    }
    const group = groupMetadata(loaded.header);
    if (!group) {
      result.push(publicChat(chat));
      continue;
    }
    result.push({
      ...publicChat(chat),
      group: true,
      groupCharacters: await groupCharacterList(user, group.characters, metaCache)
    });
  }

  const ownerSummaries = new Map();
  const ownerHeaders = new Map();
  const summariesFor = async ownerId => {
    if (!ownerSummaries.has(ownerId)) {
      let ownerChats = [];
      try {
        ownerChats = await listChats(user, ownerId);
      } catch {}
      ownerSummaries.set(ownerId, ownerChats);
    }
    return ownerSummaries.get(ownerId);
  };
  const headerFor = async (ownerId, chatName) => {
    const key = `${ownerId}\n${chatName}`;
    if (!ownerHeaders.has(key)) {
      let loaded = null;
      try {
        loaded = await loadChatHeader(user, ownerId, chatName);
      } catch {}
      ownerHeaders.set(key, loaded);
    }
    return ownerHeaders.get(key);
  };

  const entries = index.groups
    .filter(entry => entry.ownerId !== characterId && entry.participants.includes(characterId))
    .sort((left, right) => left.ownerId.localeCompare(right.ownerId) || left.chatName.localeCompare(right.chatName));
  for (const entry of entries) {
    const summary = (await summariesFor(entry.ownerId))
      .find(item => item.name === entry.chatName && !item.error);
    if (!summary) continue;
    const loaded = await headerFor(entry.ownerId, entry.chatName);
    if (!loaded) continue;
    const group = groupMetadata(loaded.header);
    if (!group || !group.characters.some(participant => participant.id === characterId)) continue;
    const characters = await groupCharacterList(user, group.characters, metaCache);
    const ownerName = characters.find(item => item.id === entry.ownerId)?.name || entry.ownerId;
    const name = uniqueName(entry.chatName, used);
    used.add(name);
    result.push({
      ...publicChat(summary),
      name,
      group: true,
      groupCharacters: characters,
      groupRef: {
        characterId: entry.ownerId,
        chatName: entry.chatName,
        characterName: ownerName
      }
    });
  }

  result.sort((left, right) => (
    String(right.modifiedAt || '').localeCompare(String(left.modifiedAt || ''))
    || left.name.localeCompare(right.name)
  ));
  return result;
}
