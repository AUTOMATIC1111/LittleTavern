import fs from 'node:fs/promises';
import { deleteArchivedChatAggregate } from './group-chats.js';
import { charactersRoot } from './paths.js';
import { listArchivedChatFiles } from './storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_ARCHIVE_DAYS = 7;
export const MAX_ARCHIVE_DAYS = 30;

export function normalizeArchiveDays(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_ARCHIVE_DAYS;
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_ARCHIVE_DAYS;
  return Math.min(MAX_ARCHIVE_DAYS, Math.max(0, Math.floor(number)));
}

export async function listOldArchivedChats(user, days) {
  const olderThanDays = normalizeArchiveDays(days);
  const cutoff = Date.now() - olderThanDays * DAY_MS;
  let entries;
  try {
    entries = await fs.readdir(charactersRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const chats = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let files;
    try {
      files = await listArchivedChatFiles(user, entry.name);
    } catch {
      continue;
    }
    for (const file of files) {
      const time = Date.parse(file.archivedAt);
      if (!Number.isFinite(time) || time > cutoff) continue;
      chats.push({ characterId: entry.name, name: file.name, archivedAt: file.archivedAt });
    }
  }
  return chats;
}

export async function deleteOldArchivedChats(user, days) {
  const chats = await listOldArchivedChats(user, days);
  const deleted = [];
  for (const chat of chats) {
    try {
      await deleteArchivedChatAggregate(user, chat.characterId, chat.name);
      deleted.push(chat);
    } catch (error) {
      console.error(`Failed to delete archived chat ${chat.name}`, error);
    }
  }
  return { deleted: deleted.length, chats: deleted };
}
