import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomicFile } from './atomic.js';
import { createChatHeader, listChats, sanitizeSegment, saveChat } from './storage.js';

const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));

function assertUserHandle(user) {
  if (!user || typeof user.handle !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
}

async function readCardName(filePath, fallback) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const card = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    if (card && typeof card.name === 'string' && card.name.trim()) return card.name.trim();
  } catch {
    return fallback;
  }
  return fallback;
}

export async function listCharacters(user) {
  assertUserHandle(user);

  const charactersRoot = path.join(STORAGE_ROOT, user.handle, 'characters');
  const chatsRoot = path.join(STORAGE_ROOT, user.handle, 'chats');
  const characters = new Map();

  let cardEntries = [];
  try {
    cardEntries = await fs.readdir(charactersRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  for (const entry of cardEntries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    if (!id) continue;
    const name = await readCardName(path.join(charactersRoot, entry.name), id);
    characters.set(id, { id, name, hasCard: true });
  }

  let chatEntries = [];
  try {
    chatEntries = await fs.readdir(chatsRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  for (const entry of chatEntries) {
    if (!entry.isDirectory() || characters.has(entry.name)) continue;
    characters.set(entry.name, { id: entry.name, name: entry.name, hasCard: false });
  }

  return [...characters.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function createCharacter(user, input) {
  assertUserHandle(user);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Character must be an object');
  }

  const name = String(input.name ?? '').trim();
  if (!name) throw new Error('Name is required');
  if (name.length > 100) throw new Error('Name is too long');

  const charactersRoot = path.join(STORAGE_ROOT, user.handle, 'characters');
  const baseId = sanitizeSegment(name, 'Character name');
  let id = baseId;
  let suffix = 2;

  while (true) {
    try {
      await fs.access(path.join(charactersRoot, `${id}.json`));
      id = `${baseId}-${suffix}`;
      suffix += 1;
    } catch (error) {
      if (error.code === 'ENOENT') break;
      throw error;
    }
  }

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
      creator_notes: '',
      system_prompt: String(input.system_prompt ?? ''),
      post_history_instructions: String(input.post_history_instructions ?? ''),
      alternate_greetings: [],
      character_book: null,
      tags: [],
      creator: '',
      character_version: '',
      extensions: {}
    }
  };

  await writeAtomicFile(path.join(charactersRoot, `${id}.json`), `${JSON.stringify(card, null, 2)}\n`);
  return { id, name, hasCard: true };
}

export async function updateCharacter(user, id, input) {
  assertUserHandle(user);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Character must be an object');
  }

  const name = String(input.name ?? '').trim();
  if (!name) throw new Error('Name is required');
  if (name.length > 100) throw new Error('Name is too long');

  const characterId = sanitizeSegment(id, 'Character id');
  const target = path.join(STORAGE_ROOT, user.handle, 'characters', `${characterId}.json`);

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
  data.name = name;
  for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions']) {
    data[key] = String(input[key] ?? '');
  }

  await writeAtomicFile(target, `${JSON.stringify(card, null, 2)}\n`);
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
    system_prompt: '',
    post_history_instructions: ''
  };
}

export async function getCharacterCard(user, id) {
  assertUserHandle(user);
  const characterId = sanitizeSegment(id, 'Character id');

  try {
    const raw = await fs.readFile(path.join(STORAGE_ROOT, user.handle, 'characters', `${characterId}.json`), 'utf8');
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
      system_prompt: value('system_prompt'),
      post_history_instructions: value('post_history_instructions')
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) {
      return emptyCard(characterId);
    }
    throw error;
  }
}

function defaultChatName() {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `Chat ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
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

  const messages = [];
  if (character.first_mes.trim()) {
    messages.push({
      name: character.name,
      is_user: false,
      is_system: false,
      send_date: new Date().toISOString(),
      mes: character.first_mes,
      extra: {}
    });
  }

  const saved = await saveChat(user, character.id, name, {
    header: createChatHeader(),
    messages
  }, { expectedRevision: null });

  return { name, revision: saved.revision, messageCount: messages.length };
}
