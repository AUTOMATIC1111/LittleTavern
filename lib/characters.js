import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomicBuffer, writeAtomicFile } from './atomic.js';
import { extractCharacterCard, isPng, normalizeCharacterCard, parseJsonCharacterCard } from './card-import.js';
import { createChatHeader, listChats, loadChat, sanitizeSegment, saveChat } from './storage.js';

const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));
const AVATAR_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
const AVATAR_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

function assertUserHandle(user) {
  if (!user || typeof user.handle !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
}

function charactersRoot(user) {
  assertUserHandle(user);
  return path.join(STORAGE_ROOT, user.handle, 'characters');
}

function avatarsRoot(user) {
  return path.join(charactersRoot(user), 'avatars');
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

function normalizeLorebookEntry(entry, index) {
  const source = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
  const keys = source.keys !== undefined ? source.keys : source.key;
  const secondaryKeys = source.secondary_keys !== undefined ? source.secondary_keys : source.keysecondary;
  const insertionOrder = source.insertion_order == null ? NaN : Number(source.insertion_order);
  const priority = source.priority == null ? NaN : Number(source.priority);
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
    insertionOrder: Number.isFinite(insertionOrder) ? insertionOrder : null,
    priority: Number.isFinite(priority) ? priority : null,
    position: source.position ?? null
  };
}

function normalizeLorebook(card) {
  const book = card?.character_book;
  if (!book || typeof book !== 'object' || Array.isArray(book)) return null;
  const scanDepth = book.scan_depth == null ? NaN : Number(book.scan_depth);
  const tokenBudget = book.token_budget == null ? NaN : Number(book.token_budget);
  return {
    name: String(book.name ?? '').trim(),
    description: String(book.description ?? '').trim(),
    scanDepth: Number.isFinite(scanDepth) ? scanDepth : null,
    tokenBudget: Number.isFinite(tokenBudget) ? tokenBudget : null,
    recursiveScanning: Boolean(book.recursive_scanning),
    entries: lorebookEntries(book).map(normalizeLorebookEntry)
  };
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

async function readAvatarInfoMap(user) {
  const info = new Map();
  let entries = [];
  try {
    entries = await fs.readdir(avatarsRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return info;
  }

  const byId = new Map();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase();
    if (!AVATAR_EXTENSIONS.includes(extension)) continue;
    const id = entry.name.slice(0, -extension.length);
    if (!id) continue;
    const current = byId.get(id);
    if (!current || AVATAR_EXTENSIONS.indexOf(extension) < AVATAR_EXTENSIONS.indexOf(current.extension)) {
      byId.set(id, { name: entry.name, extension });
    }
  }

  await mapWithConcurrency([...byId.entries()], 16, async ([id, item]) => {
    try {
      const stats = await fs.stat(path.join(avatarsRoot(user), item.name));
      if (!stats.isFile()) return;
      const revision = `${Math.floor(stats.mtimeMs).toString(36)}-${stats.size.toString(36)}`;
      info.set(id, { hasAvatar: true, avatarUrl: `/api/characters/${encodeURIComponent(id)}/avatar?v=${revision}` });
    } catch {}
  });

  return info;
}

async function readChatDirectoryInfo(chatsRoot, previous) {
  const info = new Map();
  let entries = [];
  try {
    entries = await fs.readdir(chatsRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return info;
  }

  await mapWithConcurrency(entries.filter(entry => entry.isDirectory()), 16, async entry => {
    const directory = path.join(chatsRoot, entry.name);
    const stats = await fileStats(directory);
    if (!stats) return;

    const signature = `${stats.mtimeMs}:${stats.ctimeMs}`;
    const previousInfo = previous.get(entry.name);
    const previousFiles = previousInfo?.files instanceof Map ? previousInfo.files : new Map();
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

    info.set(entry.name, { chatCount: chatFiles.length, lastMessageAt, signature, files: fileInfo, ...characterTimes(stats) });
  });

  return info;
}

async function buildCharacterIndex(user) {
  const chatsRoot = path.join(STORAGE_ROOT, user.handle, 'chats');
  const previousCards = cardInfoCache.get(user.handle) ?? new Map();
  const previousChats = chatInfoCache.get(user.handle) ?? new Map();
  const nextCards = new Map();
  const characters = new Map();

  let cardEntries = [];
  try {
    cardEntries = await fs.readdir(charactersRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const chatInfo = await readChatDirectoryInfo(chatsRoot, previousChats);
  const avatars = await readAvatarInfoMap(user);
  const cards = cardEntries.filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json'));

  await mapWithConcurrency(cards, 16, async entry => {
    const id = entry.name.slice(0, -5);
    if (!id) return;
    const filePath = path.join(charactersRoot(user), entry.name);
    const stats = await fileStats(filePath);
    if (!stats) return;

    const signature = `${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`;
    const cached = previousCards.get(id);
    const info = cached?.signature === signature ? cached.info : await readCardInfo(filePath, id);
    nextCards.set(id, { signature, info });

    characters.set(id, {
      id,
      name: info.name,
      hasCard: true,
      lorebookEntries: info.lorebookEntries,
      creatorNotes: info.creatorNotes,
      persona: info.persona,
      personaFields: info.personaFields,
      personaOverride: info.personaOverride,
      chatCount: chatInfo.get(id)?.chatCount ?? 0,
      lastMessageAt: chatInfo.get(id)?.lastMessageAt ?? null,
      ...characterTimes(stats),
      ...(avatars.get(id) ?? { hasAvatar: false, avatarUrl: null })
    });
  });

  await mapWithConcurrency([...chatInfo.entries()], 16, async ([id, info]) => {
    if (characters.has(id)) return;
    characters.set(id, {
      id,
      name: id,
      hasCard: false,
      lorebookEntries: 0,
      creatorNotes: '',
      persona: false,
      personaFields: ['description'],
      personaOverride: '',
      chatCount: info.chatCount,
      lastMessageAt: info.lastMessageAt ?? null,
      createdAt: info.createdAt,
      updatedAt: info.updatedAt,
      ...(avatars.get(id) ?? { hasAvatar: false, avatarUrl: null })
    });
  });

  cardInfoCache.set(user.handle, nextCards);
  chatInfoCache.set(user.handle, new Map([...chatInfo.entries()].map(([id, info]) => [id, {
    signature: info.signature,
    chatCount: info.chatCount,
    lastMessageAt: info.lastMessageAt,
    files: info.files
  }])));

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

export async function queryCharacters(user, options = {}) {
  const all = await refreshCharacterIndex(user);
  const query = String(options.query ?? '').trim().toLowerCase();
  const matches = query
    ? all.filter(character => [character.name, character.id, character.creatorNotes]
      .some(value => String(value ?? '').toLowerCase().includes(query)))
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
    characters: matches.slice(start, start + pageSize),
    total,
    allTotal: all.length,
    page,
    pageCount,
    pageSize,
    sort,
    seed,
    personas: all.filter(character => character.persona).map(character => ({
      id: character.id,
      name: character.name,
      hasAvatar: character.hasAvatar,
      avatarUrl: character.avatarUrl
    }))
  };
}

export async function getCharacterMeta(user, id) {
  const all = await refreshCharacterIndex(user);
  return all.find(character => character.id === id) ?? null;
}

export async function deleteCharacter(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  const chatsPath = path.join(STORAGE_ROOT, user.handle, 'chats', characterId);
  let removed = false;

  try {
    await fs.unlink(path.join(charactersRoot(user), `${characterId}.json`));
    removed = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const chatsStats = await fileStats(chatsPath);
  if (chatsStats) {
    await fs.rm(chatsPath, { recursive: true, force: true });
    removed = true;
  }

  const imagegenAssetsPath = path.join(charactersRoot(user), 'imagegen', 'chats', characterId);
  const imagegenAssetsStats = await fileStats(imagegenAssetsPath);
  if (imagegenAssetsStats) {
    await fs.rm(imagegenAssetsPath, { recursive: true, force: true });
    removed = true;
  }

  for (const extension of AVATAR_EXTENSIONS) {
    try {
      await fs.unlink(path.join(avatarsRoot(user), `${characterId}${extension}`));
      removed = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  if (!removed) throw new Error('Character not found');

  cardInfoCache.get(user.handle)?.delete(characterId);
  chatInfoCache.get(user.handle)?.delete(characterId);
  return { id: characterId };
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

async function findAvatarFile(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  for (const extension of AVATAR_EXTENSIONS) {
    const target = path.join(avatarsRoot(user), `${characterId}${extension}`);
    try {
      const stats = await fs.stat(target);
      if (stats.isFile()) return { path: target, extension, stats };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

export async function avatarInfo(user, id) {
  const found = await findAvatarFile(user, id);
  if (!found) return { hasAvatar: false, avatarUrl: null };

  const characterId = sanitizeSegment(id, 'Character id');
  const revision = `${Math.floor(found.stats.mtimeMs).toString(36)}-${found.stats.size.toString(36)}`;
  return {
    hasAvatar: true,
    avatarUrl: `/api/characters/${encodeURIComponent(characterId)}/avatar?v=${revision}`
  };
}

export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (isPng(buffer)) return { extension: '.png', contentType: 'image/png' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { extension: '.jpg', contentType: 'image/jpeg' };
  }
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    return { extension: '.webp', contentType: 'image/webp' };
  }
  return null;
}

export async function readAvatar(user, id) {
  const found = await findAvatarFile(user, id);
  if (!found) return null;

  return {
    data: await fs.readFile(found.path),
    contentType: AVATAR_TYPES.get(found.extension) || 'application/octet-stream',
    etag: `"${Math.floor(found.stats.mtimeMs).toString(36)}-${found.stats.size.toString(36)}"`
  };
}

export async function saveAvatar(user, id, buffer) {
  const type = detectImageType(buffer);
  if (!type) throw new Error('Avatar must be a PNG, JPEG, or WebP image');

  const characterId = sanitizeSegment(id, 'Character id');
  const directory = avatarsRoot(user);
  await writeAtomicBuffer(path.join(directory, `${characterId}${type.extension}`), buffer);

  for (const extension of AVATAR_EXTENSIONS) {
    if (extension === type.extension) continue;
    try {
      await fs.unlink(path.join(directory, `${characterId}${extension}`));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  return avatarInfo(user, characterId);
}

export async function removeAvatar(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  const directory = avatarsRoot(user);

  for (const extension of AVATAR_EXTENSIONS) {
    try {
      await fs.unlink(path.join(directory, `${characterId}${extension}`));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  return { hasAvatar: false, avatarUrl: null };
}

async function readCardInfo(filePath, fallback) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const card = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const name = card && typeof card.name === 'string' && card.name.trim() ? card.name.trim() : fallback;
    const creatorNotes = card && typeof card.creator_notes === 'string' ? card.creator_notes.trim() : '';
    return { name, lorebookEntries: lorebookEntryCount(card), creatorNotes, ...readPersonaSettings(card) };
  } catch {
    return { name: fallback, lorebookEntries: 0, creatorNotes: '', persona: false, personaFields: ['description'], personaOverride: '' };
  }
}

async function allocateCharacterId(user, name) {
  const baseId = sanitizeSegment(name, 'Character name');
  let id = baseId;
  let suffix = 2;

  while (true) {
    try {
      await fs.access(path.join(charactersRoot(user), `${id}.json`));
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
    throw new Error('Character must be an object');
  }

  const name = String(input.name ?? '').trim();
  if (!name) throw new Error('Name is required');
  if (name.length > 100) throw new Error('Name is too long');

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

  if (input.persona !== undefined || input.persona_fields !== undefined || input.persona_override !== undefined) {
    writePersonaSettings(card.data, input.persona, input.persona_fields, input.persona_override);
  }

  await writeAtomicFile(path.join(charactersRoot(user), `${id}.json`), `${JSON.stringify(card, null, 2)}\n`);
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
  if (buffer.length === 0) throw new Error('Card file is empty');

  const raw = isPng(buffer)
    ? extractCharacterCard(buffer)
    : parseJsonCharacterCard(buffer.toString('utf8'));
  const card = normalizeCharacterCard(raw, filenameToName(input?.filename));
  const name = card.data.name;
  const id = await allocateCharacterId(user, name);

  await writeAtomicFile(path.join(charactersRoot(user), `${id}.json`), `${JSON.stringify(card, null, 2)}\n`);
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

export async function updateCharacter(user, id, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Character must be an object');
  }

  const name = String(input.name ?? '').trim();
  if (!name) throw new Error('Name is required');
  if (name.length > 100) throw new Error('Name is too long');

  const characterId = sanitizeSegment(id, 'Character id');
  const target = path.join(charactersRoot(user), `${characterId}.json`);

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
  if (input.persona !== undefined || input.persona_fields !== undefined || input.persona_override !== undefined) {
    writePersonaSettings(data, input.persona, input.persona_fields, input.persona_override);
  }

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
    persona: false,
    personaFields: ['description'],
    personaOverride: '',
    hasAvatar: false,
    avatarUrl: null,
    lorebookEntries: 0,
    lorebook: null
  };
}

export async function getCharacterCard(user, id) {
  const characterId = sanitizeSegment(id, 'Character id');
  const avatar = await avatarInfo(user, characterId);

  try {
    const raw = await fs.readFile(path.join(charactersRoot(user), `${characterId}.json`), 'utf8');
    const parsed = JSON.parse(raw);
    const card = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const value = key => (card && typeof card[key] === 'string' ? card[key] : '');
    return {
      id: characterId,
      name: card && typeof card.name === 'string' && card.name.trim() ? card.name.trim() : characterId,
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
      ...readPersonaSettings(card),
      lorebookEntries: lorebookEntryCount(card),
      lorebook: normalizeLorebook(card),
      ...avatar
    };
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

function normalizeGreetings(firstMes, alternateGreetings) {
  const greetings = [String(firstMes ?? '')];
  if (Array.isArray(alternateGreetings)) {
    greetings.push(...alternateGreetings.map(greeting => String(greeting ?? '')));
  }
  return greetings.filter(greeting => greeting.trim());
}

function createGreetingMessage(characterName, greetings) {
  const sendDate = new Date().toISOString();
  return {
    name: characterName,
    is_user: false,
    is_system: false,
    send_date: sendDate,
    mes: greetings[0],
    extra: {},
    swipes: [...greetings],
    swipe_id: 0,
    swipe_info: greetings.map(() => ({ send_date: sendDate, extra: {} }))
  };
}

function updateGreetingMessage(message, characterName, previousGreetings, nextGreetings) {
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

  return {
    ...message,
    name: characterName,
    mes: finalSwipes[swipeId],
    swipes: finalSwipes,
    swipe_id: swipeId,
    swipe_info: finalInfo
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

    const messages = chat.messages;
    if (messages.length === 0) {
      if (nextGreetings.length === 0) continue;
      try {
        await saveChat(user, characterId, summary.name, {
          header: chat.header,
          messages: [createGreetingMessage(nextName, nextGreetings)]
        }, { expectedRevision: chat.revision });
      } catch {}
      continue;
    }

    if (messages.length !== 1 || !isGreetingMessage(messages[0])) continue;

    const greeting = updateGreetingMessage(messages[0], nextName, previousGreetings, nextGreetings);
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
  const base = String(options.name ?? '').trim() || defaultChatName();
  let name = base;
  let suffix = 2;

  while (existing.has(name)) {
    name = `${base} ${suffix}`;
    suffix += 1;
  }

  const greetings = normalizeGreetings(character.first_mes, character.alternate_greetings);
  let messages;
  if (Array.isArray(options.messages)) {
    messages = options.messages;
  } else {
    messages = [];
    if (greetings.length > 0) {
      messages.push(createGreetingMessage(character.name, greetings));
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
    name,
    revision: saved.revision,
    messageCount: messages.length,
    header: saved.header,
    warnings: saved.warnings
  };
}
