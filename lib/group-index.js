import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { charactersRoot, userRoot } from './paths.js';
import { serializeByKey } from './serialize.js';
import { listChatNames, loadChatHeader } from './storage.js';
import { groupFromHeader, groupRefFromHeader } from '../public/group-header.js';

const INDEX_VERSION = 1;
const INDEX_FILE = 'groups.json';

function groupIndexPath(user) {
  return path.join(userRoot(user), INDEX_FILE);
}

function cleanId(value) {
  return String(value ?? '').trim();
}

function normalizeParticipants(ownerId, value) {
  const seen = new Set();
  const ids = [];
  for (const item of Array.isArray(value) ? value : []) {
    const id = cleanId(typeof item === 'string' ? item : item?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ownerId && !seen.has(ownerId)) ids.unshift(ownerId);
  return ids;
}

function normalizeEntry(value) {
  const ownerId = cleanId(value?.ownerId);
  const chatName = cleanId(value?.chatName);
  if (!ownerId || !chatName) return null;
  return {
    ownerId,
    chatName,
    participants: normalizeParticipants(ownerId, value.participants)
  };
}

function normalizeIndex(value) {
  const groups = [];
  const seen = new Set();
  for (const item of Array.isArray(value?.groups) ? value.groups : []) {
    const entry = normalizeEntry(item);
    if (!entry) continue;
    const key = `${entry.ownerId}\n${entry.chatName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push(entry);
  }
  return { version: INDEX_VERSION, groups };
}

export async function readGroupIndex(user) {
  try {
    const text = await fs.readFile(groupIndexPath(user), 'utf8');
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.version !== INDEX_VERSION || !Array.isArray(parsed.groups)) return null;
    return normalizeIndex(parsed);
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeIndexUnlocked(user, index) {
  await writeAtomicFile(groupIndexPath(user), JSON.stringify(normalizeIndex(index)));
}

async function scanCharacterEntries(user, characterId) {
  const entries = [];
  let names = [];
  try {
    names = await listChatNames(user, characterId);
  } catch {
    return entries;
  }
  for (const name of names) {
    let loaded;
    try {
      loaded = await loadChatHeader(user, characterId, name);
    } catch {
      continue;
    }
    if (groupRefFromHeader(loaded.header)) continue;
    const group = groupFromHeader(loaded.header);
    if (!group) continue;
    entries.push({
      ownerId: characterId,
      chatName: name,
      participants: group.characters.map(participant => participant.id)
    });
  }
  return entries;
}

async function rebuildUnlocked(user) {
  const groups = [];
  let entries = [];
  try {
    entries = await fs.readdir(charactersRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    groups.push(...await scanCharacterEntries(user, entry.name));
  }
  const index = normalizeIndex({ groups });
  await writeIndexUnlocked(user, index);
  return index;
}

async function loadIndexUnlocked(user) {
  const existing = await readGroupIndex(user);
  if (existing) return existing;
  return rebuildUnlocked(user);
}

export async function ensureGroupIndex(user) {
  const existing = await readGroupIndex(user);
  if (existing) return existing;
  return serializeByKey(groupIndexPath(user), async () => {
    const again = await readGroupIndex(user);
    if (again) return again;
    return rebuildUnlocked(user);
  });
}

export async function rebuildGroupIndex(user) {
  return serializeByKey(groupIndexPath(user), () => rebuildUnlocked(user));
}

async function mutateIndex(user, mutator) {
  return serializeByKey(groupIndexPath(user), async () => {
    const index = await loadIndexUnlocked(user);
    const next = normalizeIndex(await mutator(index) || index);
    await writeIndexUnlocked(user, next);
    return next;
  });
}

export async function mutateGroupIndex(user, mutator) {
  return mutateIndex(user, mutator);
}

export async function updateGroupEntry(user, ownerId, chatName, participants) {
  const owner = cleanId(ownerId);
  const name = cleanId(chatName);
  if (!owner || !name) return ensureGroupIndex(user);
  const ids = normalizeParticipants(owner, participants);
  return mutateIndex(user, index => {
    const groups = index.groups.filter(entry => entry.ownerId !== owner || entry.chatName !== name);
    if (ids.length > 1) groups.push({ ownerId: owner, chatName: name, participants: ids });
    return { version: INDEX_VERSION, groups };
  });
}

export async function removeGroupEntry(user, ownerId, chatName) {
  const owner = cleanId(ownerId);
  const name = cleanId(chatName);
  if (!owner || !name) return ensureGroupIndex(user);
  return mutateIndex(user, index => ({
    version: INDEX_VERSION,
    groups: index.groups.filter(entry => entry.ownerId !== owner || entry.chatName !== name)
  }));
}

export async function renameGroupEntry(user, ownerId, oldName, newName) {
  const owner = cleanId(ownerId);
  const from = cleanId(oldName);
  const to = cleanId(newName);
  if (!owner || !from || !to || from === to) return ensureGroupIndex(user);
  return mutateIndex(user, index => ({
    version: INDEX_VERSION,
    groups: index.groups.map(entry => (
      entry.ownerId === owner && entry.chatName === from
        ? { ...entry, chatName: to }
        : entry
    ))
  }));
}

export async function syncOwnerGroupEntries(user, ownerId) {
  const owner = cleanId(ownerId);
  if (!owner) return ensureGroupIndex(user);
  return mutateIndex(user, async index => {
    const found = await scanCharacterEntries(user, owner);
    return {
      version: INDEX_VERSION,
      groups: [
        ...index.groups.filter(entry => entry.ownerId !== owner),
        ...found
      ]
    };
  });
}
