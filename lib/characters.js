import fs from 'node:fs/promises';
import path from 'node:path';
import { assetEtag, assetRevision, removeFile } from './assets.js';
import { writeAtomicBuffer, writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { extractCharacterCard, isPng, normalizeCharacterCard, parseJsonCharacterCard } from './card-import.js';
import { createGreetingMessage, normalizeGreetings } from '../public/greetings.js';
import { normalizeAvatarCrop } from '../public/avatar-crop.js';
import { authorNoteFromCard, depthPromptFromAuthorNote } from '../public/author-note.js';
import { detectImageType } from './image-utils.js';
import { resizeAvatar } from './avatar-resize.js';
import { isPlainObject } from './objects.js';
import { plainText } from './plain-text.js';
import { charactersRoot, userRoot } from './paths.js';
import { serializeByKey } from './serialize.js';
import { createChatHeader, chatNameWithSuffix, forgetCharacterChatState, listChats, loadChat, sanitizeSegment, saveChat } from './storage.js';

const MAX_LOREBOOK_ENTRIES = 500;
const MAX_LOREBOOK_NAME = 200;
const MAX_LOREBOOK_DESCRIPTION = 2000;
const MAX_LOREBOOK_CONTENT = 200000;
const AVATAR_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
const AVATAR_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

function characterDirectory(user, id) {
  return path.join(charactersRoot(user), sanitizeSegment(id, 'Character id'));
}

function characterCardPath(user, id) {
  return path.join(characterDirectory(user, id), 'card.json');
}

function avatarPath(user, id, extension) {
  return path.join(characterDirectory(user, id), `avatar${extension}`);
}

function deletedRoot(user) {
  return path.join(userRoot(user), 'deleted');
}

const DELETED_RECORD = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-[^/\\\u0000-\u001f\u007f]+$/;

function deletedDirectory(user, record) {
  const value = String(record ?? '').trim();
  if (!DELETED_RECORD.test(value)) throw httpError(400, 'Invalid deleted character id');
  const root = deletedRoot(user);
  const target = path.join(root, value);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep) || relative.includes('/') || relative.includes('\\')) {
    throw httpError(400, 'Invalid deleted character id');
  }
  return target;
}

function deletedTimestamp(record) {
  const match = record.match(/^(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-/);
  if (!match) return 0;
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  ).getTime();
}

function deletedOriginalId(record) {
  return record.length > 20 ? record.slice(20) : record;
}

function deletionStamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function lorebookEntries(book) {
  const entries = book?.entries;
  if (Array.isArray(entries)) return entries;
  if (entries && typeof entries === 'object') return Object.values(entries);
  return [];
}

function lorebookEntryCount(card) {
  const book = card?.character_book;
  return book && typeof book === 'object' && !Array.isArray(book) ? lorebookEntries(book).length : 0;
}

function stringList(value) {
  const source = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return source.map(item => String(item ?? '').trim()).filter(Boolean);
}

function textLimit(value, limit) {
  if (value === null || value === undefined) return '';
  return String(value).slice(0, limit);
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positionId(value) {
  if (value === 'before_char' || value === 0 || value === '0') return 'before_char';
  if (value === 'after_char' || value === 1 || value === '1') return 'after_char';
  const number = Number(value);
  if (Number.isInteger(number) && number >= 2 && number <= 7) return String(number);
  return '';
}

function positionNumber(value) {
  if (value === 'after_char') return 1;
  const number = Number(value);
  if (Number.isInteger(number) && number >= 0 && number <= 7) return number;
  return 0;
}

function positionParts(value) {
  if (typeof value === 'string' && value.startsWith('depth:')) {
    const role = value.slice(6);
    return { position: 4, role: role === 'user' ? 1 : role === 'assistant' ? 2 : 0 };
  }
  return { position: positionNumber(value), role: null };
}

const LOREBOOK_LOGIC_BY_VALUE = new Map([[0, 'and-any'], [3, 'and-all'], [1, 'not-all'], [2, 'not-any']]);
const LOREBOOK_LOGIC_VALUES = new Map([['and-any', 0], ['and-all', 3], ['not-all', 1], ['not-any', 2]]);

function logicId(value) {
  const number = Number(value);
  return LOREBOOK_LOGIC_BY_VALUE.get(number) ?? 'and-any';
}

function roleId(value) {
  const number = Number(value);
  return number === 1 || number === 2 ? number : 0;
}

function roleName(value) {
  if (value === 1) return 'user';
  if (value === 2) return 'assistant';
  return 'system';
}

function depthValue(value) {
  const number = numberOrNull(value);
  return number === null ? 4 : number;
}

function normalizeLorebookEntry(entry, index) {
  const source = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
  const keys = source.keys !== undefined ? source.keys : source.key;
  const secondaryKeys = source.secondary_keys !== undefined ? source.secondary_keys : source.keysecondary;
  const insertionOrder = numberOrNull(source.insertion_order);
  const extensions = isPlainObject(source.extensions) ? source.extensions : {};
  const caseSensitive = typeof source.case_sensitive === 'boolean'
    ? source.case_sensitive
    : typeof extensions.case_sensitive === 'boolean' ? extensions.case_sensitive : null;
  const position = positionId(extensions.position) || positionId(source.position);
  const role = roleId(extensions.role ?? source.role);
  return {
    id: Number.isFinite(source.id) || typeof source.id === 'string' ? source.id : index + 1,
    name: String(source.name ?? '').trim(),
    comment: String(source.comment ?? '').trim(),
    keys: stringList(keys),
    secondaryKeys: stringList(secondaryKeys),
    content: String(source.content ?? ''),
    enabled: source.enabled !== false,
    constant: Boolean(source.constant),
    selective: source.selective !== false,
    insertionOrder,
    position: position === '4' ? `depth:${roleName(role)}` : position,
    depth: depthValue(extensions.depth ?? source.depth),
    logic: logicId(extensions.selectiveLogic ?? source.selectiveLogic),
    caseSensitive
  };
}

function normalizeLorebook(card) {
  const book = card?.character_book;
  if (!book || typeof book !== 'object' || Array.isArray(book)) return null;
  const scanDepth = book.scan_depth == null ? NaN : Number(book.scan_depth);
  const wordBudget = book.word_budget == null ? NaN : Number(book.word_budget);
  return {
    name: String(book.name ?? '').trim(),
    description: String(book.description ?? '').trim(),
    scanDepth: Number.isFinite(scanDepth) ? scanDepth : null,
    wordBudget: Number.isFinite(wordBudget) ? wordBudget : null,
    recursiveScanning: Boolean(book.recursive_scanning),
    enabled: book.enabled !== false,
    entries: lorebookEntries(book).map(normalizeLorebookEntry)
  };
}

function lorebookEntryId(value) {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

function buildLorebookEntry(item, previous, fallbackId, usedIds, index) {
  const entry = isPlainObject(previous) ? { ...previous } : {};
  let id = lorebookEntryId(item.id);
  if (id === null) id = lorebookEntryId(previous?.id);
  if (id === null) id = fallbackId;
  while (usedIds.has(id)) id = typeof id === 'number' ? id + 1 : `${id}-${usedIds.size}`;
  usedIds.add(id);

  const extensions = isPlainObject(entry.extensions) ? { ...entry.extensions } : {};
  const { position, role } = positionParts(item.position);
  const depth = numberOrNull(item.depth) ?? 4;
  const logic = LOREBOOK_LOGIC_VALUES.get(item.logic) ?? 0;

  entry.id = id;
  entry.name = textLimit(item.name, MAX_LOREBOOK_NAME).trim();
  entry.comment = textLimit(item.comment, MAX_LOREBOOK_NAME).trim();
  entry.keys = stringList(item.keys);
  entry.secondary_keys = stringList(item.secondaryKeys);
  entry.content = textLimit(item.content, MAX_LOREBOOK_CONTENT);
  entry.enabled = item.enabled !== false;
  entry.constant = item.constant === true;
  entry.selective = entry.secondary_keys.length > 0;
  entry.insertion_order = index * 10;
  delete entry.priority;

  if (item.caseSensitive === true || item.caseSensitive === false) {
    entry.case_sensitive = item.caseSensitive;
    extensions.case_sensitive = item.caseSensitive;
  } else {
    delete entry.case_sensitive;
    delete extensions.case_sensitive;
  }

  entry.position = position === 0 ? 'before_char' : 'after_char';
  extensions.position = position;
  extensions.depth = depth;
  extensions.selectiveLogic = logic;
  if (role !== null) extensions.role = role;
  extensions.display_index = index;
  if (Object.keys(extensions).length) entry.extensions = extensions;
  else delete entry.extensions;

  return entry;
}

function buildLorebook(input, previousBook) {
  if (!isPlainObject(input)) return null;

  const byId = new Map();
  lorebookEntries(previousBook).forEach((entry, index) => {
    if (!isPlainObject(entry)) return;
    if (entry.id !== undefined) byId.set(`id:${String(entry.id)}`, entry);
    byId.set(`index:${index}`, entry);
  });

  const usedIds = new Set();
  const entries = [];
  const sourceEntries = Array.isArray(input.entries) ? input.entries.slice(0, MAX_LOREBOOK_ENTRIES) : [];
  sourceEntries.forEach((item, index) => {
    if (!isPlainObject(item)) return;
    const previous = (item.id !== undefined ? byId.get(`id:${String(item.id)}`) : null) || byId.get(`index:${index}`);
    entries.push(buildLorebookEntry(item, previous, index + 1, usedIds, entries.length));
  });

  const book = isPlainObject(previousBook) ? { ...previousBook } : {};
  book.name = textLimit(input.name, MAX_LOREBOOK_NAME).trim();
  book.description = textLimit(input.description, MAX_LOREBOOK_DESCRIPTION).trim();

  const scanDepth = numberOrNull(input.scanDepth);
  if (scanDepth === null) delete book.scan_depth;
  else book.scan_depth = scanDepth;

  const wordBudget = numberOrNull(input.wordBudget);
  delete book.token_budget;
  if (wordBudget === null) delete book.word_budget;
  else book.word_budget = wordBudget;

  book.enabled = input.enabled !== false;

  if (input.recursiveScanning === true) book.recursive_scanning = true;
  else delete book.recursive_scanning;

  book.entries = entries;
  if (!isPlainObject(book.extensions)) book.extensions = {};
  return book;
}

const PERSONA_FIELD_KEYS = ['description', 'personality', 'scenario', 'mes_example', 'system_prompt', 'post_history_instructions'];
const cardInfoCache = new Map();
const chatInfoCache = new Map();
const refreshPromises = new Map();

async function fileStats(filePath) {
  try {
    return await fs.stat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function characterTimes(stats) {
  if (!stats) return { createdAt: 0, updatedAt: 0 };
  const updatedAt = Math.floor(stats.mtimeMs);
  const birthtime = Number.isFinite(stats.birthtimeMs) && stats.birthtimeMs > 0 ? Math.floor(stats.birthtimeMs) : updatedAt;
  return { createdAt: Math.min(birthtime, updatedAt), updatedAt };
}

function parseChatLine(line) {
  try {
    const record = JSON.parse(line);
    return record && typeof record === 'object' && !Array.isArray(record) ? record : null;
  } catch {
    return null;
  }
}

function messageTimestamp(record) {
  const value = record?.send_date;
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

async function readLastMessageTimestamp(filePath, size) {
  if (!size) return null;
  const chunkSize = 32 * 1024;
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
    let position = size;
    let buffer = Buffer.alloc(0);
    while (position > 0) {
      const readSize = Math.min(chunkSize, position);
      position -= readSize;
      const chunk = Buffer.allocUnsafe(readSize);
      await handle.read(chunk, 0, readSize, position);
      buffer = Buffer.concat([chunk, buffer]);

      let end = buffer.length;
      while (end > 0 && (buffer[end - 1] === 0x0a || buffer[end - 1] === 0x0d || buffer[end - 1] === 0x20 || buffer[end - 1] === 0x09)) end -= 1;
      if (end === 0) {
        if (position === 0) return null;
        continue;
      }

      const newline = buffer.lastIndexOf(0x0a, end - 1);
      if (newline !== -1) {
        return messageTimestamp(parseChatLine(buffer.subarray(newline + 1, end).toString('utf8')));
      }
      if (position === 0) {
        return messageTimestamp(parseChatLine(buffer.subarray(0, end).toString('utf8')));
      }
    }
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  return null;
}

async function mapWithConcurrency(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function avatarFileIn(directory) {
  for (const extension of AVATAR_EXTENSIONS) {
    const target = path.join(directory, `avatar${extension}`);
    try {
      const stats = await fs.stat(target);
      if (stats.isFile()) return { path: target, extension, stats };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

function avatarInfoFrom(found, baseUrl) {
  if (!found) return { hasAvatar: false, avatarUrl: null };
  return {
    hasAvatar: true,
    avatarUrl: `${baseUrl}?v=${assetRevision(found.stats)}`
  };
}

function avatarInfoFor(id, found) {
  return avatarInfoFrom(found, `/api/characters/${encodeURIComponent(id)}/avatar`);
}

async function readChatInfo(directory, previous) {
  const stats = await fileStats(directory);
  if (!stats) return null;

  const signature = `${stats.mtimeMs}:${stats.ctimeMs}`;
  if (previous?.signature === signature && previous.files instanceof Map) {
    return { ...previous, ...characterTimes(stats) };
  }
  const previousFiles = previous?.files instanceof Map ? previous.files : new Map();
  let files = [];
  try {
    files = await fs.readdir(directory, { withFileTypes: true });
  } catch {}

  const chatFiles = files.filter(file => file.isFile() && file.name.toLowerCase().endsWith('.jsonl') && file.name.length > 6);
  const fileInfo = new Map();
  let lastMessageAt = null;

  for (const file of chatFiles) {
    const filePath = path.join(directory, file.name);
    const chatStats = await fileStats(filePath);
    if (!chatStats) continue;
    const fileSignature = `${chatStats.mtimeMs}:${chatStats.size}`;
    const cached = previousFiles.get(file.name);
    const lastMessage = cached?.signature === fileSignature ? cached.lastMessageAt : await readLastMessageTimestamp(filePath, chatStats.size);
    fileInfo.set(file.name, { signature: fileSignature, lastMessageAt: lastMessage });
    if (Number.isFinite(lastMessage) && (lastMessageAt === null || lastMessage > lastMessageAt)) lastMessageAt = lastMessage;
  }

  return {
    chatCount: chatFiles.length,
    lastMessageAt,
    signature,
    files: fileInfo,
    ...characterTimes(stats)
  };
}

async function buildCharacterIndex(user) {
  const previousCards = cardInfoCache.get(user.handle) ?? new Map();
  const previousChats = chatInfoCache.get(user.handle) ?? new Map();
  const nextCards = new Map();
  const nextChats = new Map();
  const characters = new Map();

  let entries = [];
  try {
    entries = await fs.readdir(charactersRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const directories = entries.filter(entry => entry.isDirectory());

  await mapWithConcurrency(directories, 16, async entry => {
    const id = entry.name;
    const directory = path.join(charactersRoot(user), id);
    const cardStat = await fileStats(path.join(directory, 'card.json'));
    const chatInfo = await readChatInfo(path.join(directory, 'chats'), previousChats.get(id));
    const avatar = await avatarFileIn(directory);
    if (!cardStat && !chatInfo) return;

    let info;
    if (cardStat) {
      const signature = `${cardStat.mtimeMs}:${cardStat.ctimeMs}:${cardStat.size}`;
      const cached = previousCards.get(id);
      info = cached?.signature === signature ? cached.info : await readCardInfo(path.join(directory, 'card.json'), id);
      nextCards.set(id, { signature, info });
    } else {
      info = { name: id, lorebookEntries: 0, creatorNotes: '', persona: false, personaFields: ['description'], personaOverride: '', contextOverride: '', avatarCrop: null };
    }

    if (chatInfo) {
      nextChats.set(id, {
        signature: chatInfo.signature,
        chatCount: chatInfo.chatCount,
        lastMessageAt: chatInfo.lastMessageAt,
        files: chatInfo.files
      });
    }

    const times = cardStat ? characterTimes(cardStat) : { createdAt: chatInfo.createdAt, updatedAt: chatInfo.updatedAt };

    characters.set(id, {
      id,
      name: info.name,
      hasCard: Boolean(cardStat),
      lorebookEntries: info.lorebookEntries,
      creatorNotes: info.creatorNotes,
      persona: info.persona,
      personaFields: info.personaFields,
      personaOverride: info.personaOverride,
      contextOverride: info.contextOverride,
      avatarCrop: info.avatarCrop,
      chatCount: chatInfo?.chatCount ?? 0,
      lastMessageAt: chatInfo?.lastMessageAt ?? null,
      ...times,
      ...avatarInfoFor(id, avatar)
    });
  });

  cardInfoCache.set(user.handle, nextCards);
  chatInfoCache.set(user.handle, nextChats);

  return [...characters.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function refreshCharacterIndex(user) {
  const pending = refreshPromises.get(user.handle);
  if (pending) return pending;

  const promise = buildCharacterIndex(user).finally(() => {
    refreshPromises.delete(user.handle);
  });
  refreshPromises.set(user.handle, promise);
  return promise;
}

export async function warmCharacterIndexes(users) {
  await Promise.all(users.map(user => refreshCharacterIndex(user)));
}

export async function listCharacters(user) {
  return refreshCharacterIndex(user);
}

const CHARACTER_SORTS = new Set(['name-asc', 'name-desc', 'created-desc', 'created-asc', 'updated-desc', 'updated-asc', 'last-message-desc', 'last-message-asc', 'chats-desc', 'chats-asc', 'random']);

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function sortCharacters(characters, sort, seed) {
  const compareName = (a, b) => a.name.localeCompare(b.name);

  switch (sort) {
    case 'name-desc':
      characters.sort((a, b) => compareName(b, a));
      break;
    case 'created-desc':
      characters.sort((a, b) => b.createdAt - a.createdAt || compareName(a, b));
      break;
    case 'created-asc':
      characters.sort((a, b) => a.createdAt - b.createdAt || compareName(a, b));
      break;
    case 'updated-desc':
      characters.sort((a, b) => b.updatedAt - a.updatedAt || compareName(a, b));
      break;
    case 'updated-asc':
      characters.sort((a, b) => a.updatedAt - b.updatedAt || compareName(a, b));
      break;
    case 'last-message-desc':
      characters.sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0) || compareName(a, b));
      break;
    case 'last-message-asc':
      characters.sort((a, b) => (a.lastMessageAt || 0) - (b.lastMessageAt || 0) || compareName(a, b));
      break;
    case 'chats-desc':
      characters.sort((a, b) => (b.chatCount || 0) - (a.chatCount || 0) || compareName(a, b));
      break;
    case 'chats-asc':
      characters.sort((a, b) => (a.chatCount || 0) - (b.chatCount || 0) || compareName(a, b));
      break;
    case 'random': {
      const ranks = new Map(characters.map(character => [character.id, hashString(`${seed}:${character.id}`)]));
      characters.sort((a, b) => ranks.get(a.id) - ranks.get(b.id) || compareName(a, b));
      break;
    }
    default:
      characters.sort(compareName);
  }
}

async function countDeletedCharacters(user) {
  try {
    const entries = await fs.readdir(deletedRoot(user), { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory() && DELETED_RECORD.test(entry.name)).length;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

function deletedAvatarInfo(record, found) {
  return avatarInfoFrom(found, `/api/trash/characters/${encodeURIComponent(record)}/avatar`);
}

async function readDeletedInfo(user, record) {
  const directory = deletedDirectory(user, record);
  const stats = await fileStats(directory);
  if (!stats) return null;

  const cardFile = path.join(directory, 'card.json');
  const cardStat = await fileStats(cardFile);
  const chatInfo = await readChatInfo(path.join(directory, 'chats'), null);
  const avatar = await avatarFileIn(directory);
  const originalId = deletedOriginalId(record);
  const info = cardStat
    ? await readCardInfo(cardFile, originalId)
    : { name: originalId, lorebookEntries: 0, creatorNotes: '', persona: false, personaFields: ['description'], personaOverride: '', contextOverride: '', avatarCrop: null };
  const times = cardStat ? characterTimes(cardStat) : chatInfo ? { createdAt: chatInfo.createdAt, updatedAt: chatInfo.updatedAt } : characterTimes(stats);

  return {
    id: record,
    deleted: true,
    originalId,
    deletedAt: deletedTimestamp(record),
    name: info.name,
    hasCard: Boolean(cardStat),
    lorebookEntries: info.lorebookEntries,
    creatorNotes: info.creatorNotes,
    persona: info.persona,
    personaFields: info.personaFields,
    personaOverride: info.personaOverride,
    contextOverride: info.contextOverride,
    avatarCrop: info.avatarCrop,
    chatCount: chatInfo?.chatCount ?? 0,
    lastMessageAt: chatInfo?.lastMessageAt ?? null,
    ...times,
    ...deletedAvatarInfo(record, avatar)
  };
}

export async function listDeletedCharacters(user) {
  let entries = [];
  try {
    entries = await fs.readdir(deletedRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const records = entries.filter(entry => entry.isDirectory() && DELETED_RECORD.test(entry.name));
  const characters = [];
  await mapWithConcurrency(records, 16, async entry => {
    const info = await readDeletedInfo(user, entry.name);
    if (info) characters.push(info);
  });
  return characters.sort((a, b) => a.name.localeCompare(b.name));
}

export const CREATOR_NOTES_PREVIEW_LIMIT = 400;

function previewCreatorNotes(value) {
  const text = typeof value === 'string' ? value : '';
  if (text.length <= CREATOR_NOTES_PREVIEW_LIMIT) return text;
  let end = CREATOR_NOTES_PREVIEW_LIMIT;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function queryCharacterPage(all, options, searchFields = ['name', 'id', 'creatorNotes']) {
  const query = String(options.query ?? '').trim().toLowerCase();
  const matches = query
    ? all.filter(character => searchFields.some(field => (
      String(character[field] ?? '').toLowerCase().includes(query)
    )))
    : [...all];

  const sort = CHARACTER_SORTS.has(options.sort) ? options.sort : 'name-asc';
  let seed = Number(options.seed);
  if (!Number.isFinite(seed) || seed < 1) seed = Math.floor(Math.random() * 2147483646) + 1;
  sortCharacters(matches, sort, seed);

  const pageSizeValue = Number(options.pageSize);
  const pageSize = Number.isFinite(pageSizeValue) ? Math.min(200, Math.max(1, Math.floor(pageSizeValue))) : 20;
  const total = matches.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const pageValue = Number(options.page);
  const page = Number.isFinite(pageValue) ? Math.min(pageCount, Math.max(1, Math.floor(pageValue))) : 1;
  const start = (page - 1) * pageSize;

  return {
    characters: matches.slice(start, start + pageSize).map(character => (
      typeof character.creatorNotes === 'string'
        ? { ...character, creatorNotes: previewCreatorNotes(character.creatorNotes) }
        : character
    )),
    total,
    allTotal: all.length,
    page,
    pageCount,
    pageSize,
    sort,
    seed
  };
}

export async function queryDeletedCharacters(user, options = {}) {
  const all = await listDeletedCharacters(user);
  return {
    ...queryCharacterPage(all, options, ['name', 'id', 'originalId', 'creatorNotes']),
    deletedCount: all.length
  };
}

export async function queryCharacters(user, options = {}) {
  const all = await refreshCharacterIndex(user);
  return {
    ...queryCharacterPage(all, options),
    deletedCount: await countDeletedCharacters(user),
    personas: all.filter(character => character.persona).map(character => ({
      id: character.id,
      name: character.name,
      hasAvatar: character.hasAvatar,
      avatarUrl: character.avatarUrl,
      avatarCrop: character.avatarCrop
    }))
  };
}

export async function getCharacterMeta(user, id) {
  const all = await refreshCharacterIndex(user);
  return all.find(character => character.id === id) ?? null;
}

export async function deleteCharacter(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  const directory = characterDirectory(user, characterId);
  const stats = await fileStats(directory);
  if (!stats) throw httpError(404, 'Character not found');

  await fs.mkdir(deletedRoot(user), { recursive: true });
  const stampDate = new Date();
  let offset = 0;
  let record = `${deletionStamp(stampDate)}-${characterId}`;
  let target = path.join(deletedRoot(user), record);
  while (await fileStats(target)) {
    offset += 1;
    record = `${deletionStamp(new Date(stampDate.getTime() + offset * 1000))}-${characterId}`;
    target = path.join(deletedRoot(user), record);
  }

  await fs.rename(directory, target);

  cardInfoCache.get(user.handle)?.delete(characterId);
  chatInfoCache.get(user.handle)?.delete(characterId);
  forgetCharacterChatState(user, characterId);
  return { id: characterId, deleted: record };
}

function cardPayload(parsed) {
  return parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
}

function cloneCardExtensions(value) {
  return isPlainObject(value) ? JSON.parse(JSON.stringify(value)) : {};
}

function readCardFields(card, fallbackName) {
  const value = key => (card && typeof card[key] === 'string' ? card[key] : '');
  return {
    name: card && typeof card.name === 'string' && card.name.trim() ? card.name.trim() : fallbackName,
    description: value('description'),
    personality: value('personality'),
    scenario: value('scenario'),
    first_mes: value('first_mes'),
    mes_example: value('mes_example'),
    alternate_greetings: card && Array.isArray(card.alternate_greetings) ? card.alternate_greetings.map(greeting => String(greeting)) : [],
    system_prompt: value('system_prompt'),
    post_history_instructions: value('post_history_instructions'),
    creator_notes: value('creator_notes'),
    creator: value('creator'),
    character_version: value('character_version'),
    tags: card && Array.isArray(card.tags) ? card.tags.map(tag => String(tag)).filter(Boolean) : [],
    extensions: cloneCardExtensions(card?.extensions),
    ...readPersonaSettings(card),
    contextOverride: readContextOverride(card),
    avatarCrop: readAvatarCrop(card),
    authorNote: authorNoteFromCard(card),
    lorebookEntries: lorebookEntryCount(card),
    lorebook: normalizeLorebook(card)
  };
}

export async function getDeletedCharacterCard(user, record) {
  const directory = deletedDirectory(user, record);
  const stats = await fileStats(directory);
  if (!stats) throw httpError(404, 'Deleted character not found');

  const originalId = deletedOriginalId(record);
  const avatar = deletedAvatarInfo(record, await avatarFileIn(directory));
  const base = {
    id: record,
    originalId,
    deleted: true,
    deletedAt: deletedTimestamp(record)
  };
  const cardFile = path.join(directory, 'card.json');
  try {
    const parsed = JSON.parse(await fs.readFile(cardFile, 'utf8'));
    return { ...base, ...readCardFields(cardPayload(parsed), originalId), ...avatar };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return { ...emptyCard(record), ...base, name: originalId, ...avatar };
  }
}

export async function readDeletedAvatar(user, record) {
  const directory = deletedDirectory(user, record);
  const stats = await fileStats(directory);
  if (!stats) return null;
  const found = await avatarFileIn(directory);
  if (!found) return null;

  return {
    data: await fs.readFile(found.path),
    contentType: AVATAR_TYPES.get(found.extension) || 'application/octet-stream',
    etag: assetEtag(found.stats)
  };
}

export async function restoreDeletedCharacter(user, record) {
  const directory = deletedDirectory(user, record);
  const stats = await fileStats(directory);
  if (!stats) throw httpError(404, 'Deleted character not found');

  const originalId = deletedOriginalId(record);
  const info = await readCardInfo(path.join(directory, 'card.json'), originalId);
  const id = await allocateCharacterId(user, info.name);
  const target = characterDirectory(user, id);

  await fs.mkdir(charactersRoot(user), { recursive: true });
  await fs.rename(directory, target);

  cardInfoCache.get(user.handle)?.delete(id);
  chatInfoCache.get(user.handle)?.delete(id);
  return {
    character: await getCharacterCard(user, id),
    previousId: originalId,
    renamed: id !== originalId
  };
}

export async function purgeDeletedCharacter(user, record) {
  const directory = deletedDirectory(user, record);
  const stats = await fileStats(directory);
  if (!stats) throw httpError(404, 'Deleted character not found');

  await fs.rm(directory, { recursive: true, force: true });
  return { deleted: record, found: true };
}

function normalizePersonaFields(value) {
  if (!Array.isArray(value)) return ['description'];
  return [...new Set(value.map(field => String(field)).filter(field => PERSONA_FIELD_KEYS.includes(field)))];
}

function readPersonaSettings(card) {
  const tavern = card?.extensions?.little_tavern;
  return {
    persona: Boolean(tavern?.persona),
    personaFields: normalizePersonaFields(tavern?.persona_fields),
    personaOverride: typeof tavern?.persona_override === 'string' ? tavern.persona_override.trim().slice(0, 100) : ''
  };
}

function readContextOverride(card) {
  const tavern = card?.extensions?.little_tavern;
  return typeof tavern?.context_override === 'string' ? tavern.context_override.trim().slice(0, 64) : '';
}

function readAvatarCrop(card) {
  const crop = card?.extensions?.little_tavern?.avatar_crop;
  if (!isPlainObject(crop)) return null;
  return normalizeAvatarCrop(crop);
}

function writeAvatarCrop(data, value) {
  const extensions = isPlainObject(data.extensions) ? { ...data.extensions } : {};
  const tavern = isPlainObject(extensions.little_tavern) ? { ...extensions.little_tavern } : {};
  const crop = normalizeAvatarCrop(value);
  if (crop) tavern.avatar_crop = crop;
  else delete tavern.avatar_crop;
  if (Object.keys(tavern).length) extensions.little_tavern = tavern;
  else delete extensions.little_tavern;
  if (Object.keys(extensions).length) data.extensions = extensions;
  else delete data.extensions;
}

function readCreatorNotesPlain(card) {
  const tavern = card?.extensions?.little_tavern;
  if (tavern && typeof tavern.creator_notes_plain === 'string') return tavern.creator_notes_plain.trim();
  return plainText(card?.creator_notes);
}

function writeCreatorNotesPlain(data, notes) {
  const extensions = isPlainObject(data.extensions) ? data.extensions : {};
  const tavern = isPlainObject(extensions.little_tavern) ? extensions.little_tavern : {};
  tavern.creator_notes_plain = plainText(notes);
  extensions.little_tavern = tavern;
  data.extensions = extensions;
}

function writePersonaSettings(data, persona, personaFields, personaOverride) {
  const extensions = data.extensions && typeof data.extensions === 'object' && !Array.isArray(data.extensions) ? data.extensions : {};
  const tavern = extensions.little_tavern && typeof extensions.little_tavern === 'object' && !Array.isArray(extensions.little_tavern)
    ? extensions.little_tavern
    : {};
  if (persona !== undefined) tavern.persona = Boolean(persona);
  if (personaFields !== undefined) tavern.persona_fields = normalizePersonaFields(personaFields);
  if (personaOverride !== undefined) tavern.persona_override = String(personaOverride ?? '').trim().slice(0, 100);
  extensions.little_tavern = tavern;
  data.extensions = extensions;
}

function writeContextOverride(data, value) {
  const extensions = isPlainObject(data.extensions) ? { ...data.extensions } : {};
  const tavern = isPlainObject(extensions.little_tavern) ? { ...extensions.little_tavern } : {};
  const override = String(value ?? '').trim().slice(0, 64);
  if (override) tavern.context_override = override;
  else delete tavern.context_override;
  if (Object.keys(tavern).length) extensions.little_tavern = tavern;
  else delete extensions.little_tavern;
  if (Object.keys(extensions).length) data.extensions = extensions;
  else delete data.extensions;
}

function writeAuthorNote(data, note) {
  const extensions = isPlainObject(data.extensions) ? { ...data.extensions } : {};
  const prompt = String(note?.text ?? '');
  if (prompt.trim()) {
    extensions.depth_prompt = depthPromptFromAuthorNote(note);
  } else {
    delete extensions.depth_prompt;
  }
  if (Object.keys(extensions).length) data.extensions = extensions;
  else delete data.extensions;
}

async function findAvatarFile(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  return avatarFileIn(characterDirectory(user, characterId));
}

export async function avatarInfo(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  return avatarInfoFor(characterId, await findAvatarFile(user, characterId));
}

export async function readAvatar(user, id) {
  const found = await findAvatarFile(user, id);
  if (!found) return null;

  return {
    data: await fs.readFile(found.path),
    contentType: AVATAR_TYPES.get(found.extension) || 'application/octet-stream',
    etag: assetEtag(found.stats)
  };
}

async function removeAvatarFiles(user, characterId, keepExtension = null) {
  for (const extension of AVATAR_EXTENSIONS) {
    if (extension === keepExtension) continue;
    await removeFile(avatarPath(user, characterId, extension));
  }
}

export async function saveAvatar(user, id, buffer) {
  const originalType = detectImageType(buffer);
  if (!originalType) throw httpError(400, 'Avatar must be a PNG, JPEG, or WebP image');

  const characterId = sanitizeSegment(id, 'Character id');
  const directory = characterDirectory(user, characterId);
  await fs.mkdir(directory, { recursive: true });
  const resized = await resizeAvatar(buffer);
  const type = resized === buffer ? originalType : detectImageType(resized) || originalType;
  await writeAtomicBuffer(avatarPath(user, characterId, type.extension), resized);
  await removeAvatarFiles(user, characterId, type.extension);

  return avatarInfo(user, characterId);
}

export async function removeAvatar(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  await removeAvatarFiles(user, characterId);
  return { hasAvatar: false, avatarUrl: null };
}

async function readCardInfo(filePath, fallback) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const card = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const name = card && typeof card.name === 'string' && card.name.trim() ? card.name.trim() : fallback;
    const creatorNotes = readCreatorNotesPlain(card);
    return { name, lorebookEntries: lorebookEntryCount(card), creatorNotes, ...readPersonaSettings(card), contextOverride: readContextOverride(card), avatarCrop: readAvatarCrop(card) };
  } catch {
    return { name: fallback, lorebookEntries: 0, creatorNotes: '', persona: false, personaFields: ['description'], personaOverride: '', contextOverride: '', avatarCrop: null };
  }
}

async function allocateCharacterId(user, name) {
  const baseId = sanitizeSegment(name, 'Character name');
  let id = baseId;
  let suffix = 2;

  while (true) {
    try {
      await fs.access(characterDirectory(user, id));
      id = `${baseId}-${suffix}`;
      suffix += 1;
    } catch (error) {
      if (error.code === 'ENOENT') return id;
      throw error;
    }
  }
}

export async function createCharacter(user, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Character must be an object');
  }

  const name = String(input.name ?? '').trim();
  if (!name) throw httpError(400, 'Name is required');
  if (name.length > 100) throw httpError(400, 'Name is too long');

  const id = await allocateCharacterId(user, name);
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name,
      description: String(input.description ?? ''),
      personality: String(input.personality ?? ''),
      scenario: String(input.scenario ?? ''),
      first_mes: String(input.first_mes ?? ''),
      mes_example: String(input.mes_example ?? ''),
      creator_notes: String(input.creator_notes ?? ''),
      system_prompt: String(input.system_prompt ?? ''),
      post_history_instructions: String(input.post_history_instructions ?? ''),
      alternate_greetings: Array.isArray(input.alternate_greetings) ? input.alternate_greetings.map(greeting => String(greeting)) : [],
      character_book: null,
      tags: (Array.isArray(input.tags) ? input.tags : String(input.tags ?? '').split(',')).map(tag => String(tag).trim()).filter(Boolean),
      creator: String(input.creator ?? ''),
      character_version: String(input.character_version ?? ''),
      extensions: {}
    }
  };

  if (isPlainObject(input.extensions)) {
    card.data.extensions = cloneCardExtensions(input.extensions);
  }
  if (input.persona !== undefined || input.persona_fields !== undefined || input.persona_override !== undefined) {
    writePersonaSettings(card.data, input.persona, input.persona_fields, input.persona_override);
  }
  if (input.context_override !== undefined) {
    writeContextOverride(card.data, input.context_override);
  }
  if (input.author_note !== undefined || input.author_note_depth !== undefined || input.author_note_role !== undefined) {
    writeAuthorNote(card.data, {
      text: input.author_note,
      depth: input.author_note_depth,
      role: input.author_note_role
    });
  }
  writeCreatorNotesPlain(card.data, card.data.creator_notes);

  await fs.mkdir(characterDirectory(user, id), { recursive: true });
  await writeAtomicFile(characterCardPath(user, id), `${JSON.stringify(card, null, 2)}\n`);
  return {
    id,
    name,
    hasCard: true,
    lorebookEntries: 0,
    hasAvatar: false,
    avatarUrl: null
  };
}

function filenameToName(filename) {
  const base = String(filename ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, '')
    .replace(/^main[-_]/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return base.slice(0, 100) || 'Imported character';
}

export async function importCharacterCard(user, input) {
  const buffer = Buffer.isBuffer(input?.data) ? input.data : Buffer.from(input?.data ?? []);
  if (buffer.length === 0) throw httpError(400, 'Card file is empty');

  const raw = isPng(buffer)
    ? extractCharacterCard(buffer)
    : parseJsonCharacterCard(buffer.toString('utf8'));
  const card = normalizeCharacterCard(raw, filenameToName(input?.filename));
  const name = card.data.name;
  const id = await allocateCharacterId(user, name);
  writeCreatorNotesPlain(card.data, card.data.creator_notes);

  await fs.mkdir(characterDirectory(user, id), { recursive: true });
  await writeAtomicFile(characterCardPath(user, id), `${JSON.stringify(card, null, 2)}\n`);
  if (isPng(buffer)) await saveAvatar(user, id, buffer);

  const avatar = await avatarInfo(user, id);
  return {
    id,
    name,
    hasCard: true,
    lorebookEntries: lorebookEntryCount(card.data),
    ...avatar
  };
}

export function updateCharacter(user, id, input) {
  const characterId = sanitizeSegment(id, 'Character id');
  return serializeByKey(characterCardPath(user, characterId), () => updateCharacterCard(user, characterId, input));
}

async function updateCharacterCard(user, characterId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Character must be an object');
  }

  const name = String(input.name ?? '').trim();
  if (!name) throw httpError(400, 'Name is required');
  if (name.length > 100) throw httpError(400, 'Name is too long');

  const target = characterCardPath(user, characterId);

  let existing = null;
  try {
    existing = JSON.parse(await fs.readFile(target, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  let card;
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    card = existing.data && typeof existing.data === 'object'
      ? { ...existing, data: { ...existing.data } }
      : { ...existing };
  } else {
    card = { spec: 'chara_card_v2', spec_version: '2.0', data: {} };
  }

  const data = card.data && typeof card.data === 'object' ? card.data : card;
  const previousName = String(data.name ?? '');
  const previousGreetings = normalizeGreetings(data.first_mes, data.alternate_greetings);
  data.name = name;
  for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions', 'creator_notes', 'creator', 'character_version']) {
    data[key] = String(input[key] ?? '');
  }
  if (input.tags !== undefined) {
    const tags = Array.isArray(input.tags) ? input.tags : String(input.tags).split(',');
    data.tags = tags.map(tag => String(tag).trim()).filter(Boolean);
  }
  if (input.alternate_greetings !== undefined) {
    const greetings = Array.isArray(input.alternate_greetings) ? input.alternate_greetings : [];
    data.alternate_greetings = greetings.map(greeting => String(greeting));
  }
  if (isPlainObject(input.extensions)) {
    data.extensions = cloneCardExtensions(input.extensions);
  }
  if (input.persona !== undefined || input.persona_fields !== undefined || input.persona_override !== undefined) {
    writePersonaSettings(data, input.persona, input.persona_fields, input.persona_override);
  }
  if (input.context_override !== undefined) {
    writeContextOverride(data, input.context_override);
  }
  if (input.avatar_crop !== undefined) {
    writeAvatarCrop(data, input.avatar_crop);
  }
  if (input.author_note !== undefined || input.author_note_depth !== undefined || input.author_note_role !== undefined) {
    writeAuthorNote(data, {
      text: input.author_note,
      depth: input.author_note_depth,
      role: input.author_note_role
    });
  }
  if (input.lorebook !== undefined) {
    data.character_book = buildLorebook(input.lorebook, data.character_book);
  }
  writeCreatorNotesPlain(data, data.creator_notes);

  await writeAtomicFile(target, `${JSON.stringify(card, null, 2)}\n`);
  await syncGreetingChats(user, characterId, previousName, previousGreetings, name, normalizeGreetings(data.first_mes, data.alternate_greetings));
  return getCharacterCard(user, characterId);
}

function emptyCard(id) {
  return {
    id,
    name: id,
    description: '',
    personality: '',
    scenario: '',
    first_mes: '',
    mes_example: '',
    alternate_greetings: [],
    system_prompt: '',
    post_history_instructions: '',
    creator_notes: '',
    creator: '',
    character_version: '',
    tags: [],
    extensions: {},
    persona: false,
    personaFields: ['description'],
    personaOverride: '',
    contextOverride: '',
    avatarCrop: null,
    authorNote: null,
    hasAvatar: false,
    avatarUrl: null,
    lorebookEntries: 0,
    lorebook: null
  };
}

function stripLocalCharacterExtensions(card) {
  const data = card?.data && typeof card.data === 'object' ? card.data : card;
  if (!data || !isPlainObject(data.extensions)) return;
  const extensions = { ...data.extensions };

  if (isPlainObject(extensions.little_tavern)) {
    const tavern = { ...extensions.little_tavern };
    delete tavern.persona;
    delete tavern.persona_fields;
    delete tavern.persona_override;
    delete tavern.context_override;
    delete tavern.creator_notes_plain;
    if (Object.keys(tavern).length) extensions.little_tavern = tavern;
    else delete extensions.little_tavern;
  }

  if (isPlainObject(extensions.strudel)) {
    extensions.little_tavern_strudel = {
      ...extensions.strudel,
      ...(isPlainObject(extensions.little_tavern_strudel) ? extensions.little_tavern_strudel : {})
    };
    delete extensions.strudel;
  }

  if (Object.keys(extensions).length) data.extensions = extensions;
  else delete data.extensions;
}

export async function exportCharacterCard(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  try {
    const raw = await fs.readFile(characterCardPath(user, characterId), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const card = JSON.parse(JSON.stringify(parsed));
      stripLocalCharacterExtensions(card);
      return card;
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  throw httpError(404, 'Character not found');
}

export async function getCharacterCard(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  const avatar = await avatarInfo(user, characterId);

  try {
    const parsed = JSON.parse(await fs.readFile(characterCardPath(user, characterId), 'utf8'));
    return { id: characterId, ...readCardFields(cardPayload(parsed), characterId), ...avatar };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) {
      return { ...emptyCard(characterId), ...avatar };
    }
    throw error;
  }
}

function defaultChatName() {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `Chat ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
}

function renameGreetingSpeaker(info, characterId, characterName) {
  if (!characterId || !info || typeof info !== 'object') return info;
  const extra = info.extra && typeof info.extra === 'object' && !Array.isArray(info.extra) ? info.extra : null;
  const speaker = extra?.speaker;
  if (!speaker || typeof speaker !== 'object' || String(speaker.id ?? '') !== characterId) return info;
  return { ...info, extra: { ...extra, speaker: { ...speaker, name: characterName } } };
}

function updateGreetingMessage(message, characterId, characterName, previousGreetings, nextGreetings) {
  const swipes = Array.isArray(message.swipes) && message.swipes.length > 0
    ? [...message.swipes]
    : [typeof message.mes === 'string' ? message.mes : ''];
  const info = Array.isArray(message.swipe_info) ? [...message.swipe_info] : [];
  const removed = new Set();

  for (let index = 0; index < swipes.length; index += 1) {
    const greetingIndex = previousGreetings.indexOf(swipes[index]);
    if (greetingIndex === -1) continue;
    if (nextGreetings[greetingIndex] === undefined) {
      removed.add(index);
    } else {
      swipes[index] = nextGreetings[greetingIndex];
    }
  }

  const represented = new Set(swipes.filter((swipe, index) => !removed.has(index)));
  for (const greeting of nextGreetings) {
    if (represented.has(greeting)) continue;
    swipes.push(greeting);
    represented.add(greeting);
  }

  const finalSwipes = [];
  const finalInfo = [];
  const mapping = [];
  for (let index = 0; index < swipes.length; index += 1) {
    if (removed.has(index)) {
      mapping[index] = null;
      continue;
    }
    mapping[index] = finalSwipes.length;
    finalSwipes.push(swipes[index]);
    finalInfo.push(info[index] && typeof info[index] === 'object' ? info[index] : { extra: {} });
  }

  if (finalSwipes.length === 0) return null;

  const current = typeof message.swipe_id === 'number' && Number.isInteger(message.swipe_id) && message.swipe_id >= 0 ? message.swipe_id : 0;
  const mapped = mapping[current];
  const swipeId = mapped === null || mapped === undefined ? Math.min(current, finalSwipes.length - 1) : mapped;

  const renamedInfo = finalInfo.map(info => renameGreetingSpeaker(info, characterId, characterName));
  const speaker = renamedInfo[swipeId]?.extra?.speaker;
  return {
    ...message,
    name: typeof speaker?.name === 'string' && speaker.name ? speaker.name : characterName,
    mes: finalSwipes[swipeId],
    swipes: finalSwipes,
    swipe_id: swipeId,
    swipe_info: renamedInfo
  };
}

function isGreetingMessage(message) {
  return Boolean(message) && !message.is_user && !message.is_system && !message.gen_started;
}

function greetingsEqual(left, right) {
  return left.length === right.length && left.every((greeting, index) => greeting === right[index]);
}

async function syncGreetingChats(user, characterId, previousName, previousGreetings, nextName, nextGreetings) {
  if (previousName === nextName && greetingsEqual(previousGreetings, nextGreetings)) return;

  let chats;
  try {
    chats = await listChats(user, characterId);
  } catch {
    return;
  }

  for (const summary of chats) {
    if (summary.error) continue;
    let chat;
    try {
      chat = await loadChat(user, characterId, summary.name);
    } catch {
      continue;
    }
    if (chat.header?.chat_metadata?.group_ref) continue;

    const messages = chat.messages;
    if (messages.length === 0) {
      if (nextGreetings.length === 0) continue;
      try {
        await saveChat(user, characterId, summary.name, {
          header: chat.header,
          messages: [createGreetingMessage(nextName, nextGreetings, { id: characterId, name: nextName })]
        }, { expectedRevision: chat.revision });
      } catch {}
      continue;
    }

    if (messages.length !== 1 || !isGreetingMessage(messages[0])) continue;

    const greeting = updateGreetingMessage(messages[0], characterId, nextName, previousGreetings, nextGreetings);
    try {
      await saveChat(user, characterId, summary.name, {
        header: chat.header,
        messages: greeting ? [greeting] : []
      }, { expectedRevision: chat.revision });
    } catch {}
  }
}

export async function createChat(user, characterId, options = {}) {
  const character = await getCharacterCard(user, characterId);
  const existing = new Set((await listChats(user, character.id)).map(chat => chat.name));
  const base = sanitizeSegment(String(options.name ?? '').trim() || defaultChatName(), 'Chat name');
  let name = base;
  let suffix = 2;

  while (existing.has(name)) {
    name = chatNameWithSuffix(base, suffix);
    suffix += 1;
  }

  const greetings = normalizeGreetings(character.first_mes, character.alternate_greetings);
  let messages;
  if (Array.isArray(options.messages)) {
    messages = options.messages;
  } else {
    messages = [];
    if (greetings.length > 0) {
      messages.push(createGreetingMessage(character.name, greetings, { id: character.id, name: character.name }));
    }
  }

  const header = options.header && typeof options.header === 'object' && !Array.isArray(options.header)
    ? options.header
    : createChatHeader();

  const saved = await saveChat(user, character.id, name, {
    header,
    messages
  }, { expectedRevision: null });

  return {
    name: path.basename(saved.path, '.jsonl'),
    revision: saved.revision,
    messageCount: messages.length,
    header: saved.header,
    warnings: saved.warnings
  };
}
