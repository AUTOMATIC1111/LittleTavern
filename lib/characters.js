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

function lorebookEntryCount(card) {
  const book = card?.character_book;
  return book && Array.isArray(book.entries) ? book.entries.length : 0;
}

const PERSONA_FIELD_KEYS = ['description', 'personality', 'scenario', 'mes_example', 'system_prompt', 'post_history_instructions'];

function normalizePersonaFields(value) {
  if (!Array.isArray(value)) return ['description'];
  return [...new Set(value.map(field => String(field)).filter(field => PERSONA_FIELD_KEYS.includes(field)))];
}

function readPersonaSettings(card) {
  const tavern = card?.extensions?.little_tavern;
  return {
    persona: Boolean(tavern?.persona),
    personaFields: normalizePersonaFields(tavern?.persona_fields)
  };
}

function writePersonaSettings(data, persona, personaFields) {
  const extensions = data.extensions && typeof data.extensions === 'object' && !Array.isArray(data.extensions) ? data.extensions : {};
  const tavern = extensions.little_tavern && typeof extensions.little_tavern === 'object' && !Array.isArray(extensions.little_tavern)
    ? extensions.little_tavern
    : {};
  if (persona !== undefined) tavern.persona = Boolean(persona);
  if (personaFields !== undefined) tavern.persona_fields = normalizePersonaFields(personaFields);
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
    return { name: fallback, lorebookEntries: 0, creatorNotes: '', persona: false, personaFields: ['description'] };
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

export async function listCharacters(user) {
  const chatsRoot = path.join(STORAGE_ROOT, user.handle, 'chats');
  const characters = new Map();

  let cardEntries = [];
  try {
    cardEntries = await fs.readdir(charactersRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  for (const entry of cardEntries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    if (!id) continue;
    const info = await readCardInfo(path.join(charactersRoot(user), entry.name), id);
    const avatar = await avatarInfo(user, id);
    characters.set(id, {
      id,
      name: info.name,
      hasCard: true,
      lorebookEntries: info.lorebookEntries,
      creatorNotes: info.creatorNotes,
      persona: info.persona,
      personaFields: info.personaFields,
      ...avatar
    });
  }

  let chatEntries = [];
  try {
    chatEntries = await fs.readdir(chatsRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  for (const entry of chatEntries) {
    if (!entry.isDirectory() || characters.has(entry.name)) continue;
    const avatar = await avatarInfo(user, entry.name);
    characters.set(entry.name, {
      id: entry.name,
      name: entry.name,
      hasCard: false,
      lorebookEntries: 0,
      creatorNotes: '',
      persona: false,
      personaFields: ['description'],
      ...avatar
    });
  }

  return [...characters.values()].sort((a, b) => a.name.localeCompare(b.name));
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

  if (input.persona !== undefined || input.persona_fields !== undefined) {
    writePersonaSettings(card.data, input.persona, input.persona_fields);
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
  if (input.persona !== undefined || input.persona_fields !== undefined) {
    writePersonaSettings(data, input.persona, input.persona_fields);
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
    hasAvatar: false,
    avatarUrl: null,
    lorebookEntries: 0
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
