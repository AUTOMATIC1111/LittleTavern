import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { writeAtomicFile } from './atomic.js';

const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));

const DEFAULT_BACKUP_THROTTLE_MS = 10_000;
const DEFAULT_MAX_BACKUPS = 25;
const MAX_FIRST_LINE_LENGTH = 1024 * 1024;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const backupTimes = new Map();
const chatQueues = new Map();

export class ChatNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChatNotFoundError';
  }
}

export class RevisionConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RevisionConflictError';
  }
}

export class RevisionRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RevisionRequiredError';
  }
}

export class CorruptChatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CorruptChatError';
  }
}

export class InvalidChatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidChatError';
  }
}

export function sanitizeSegment(value, label) {
  const raw = String(value ?? '')
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .trim()
    .replace(/^\.+/, '');
  const bounded = raw.slice(0, 100).replace(/[. ]+$/g, '');
  if (!bounded) throw new Error(`${label} is required`);
  return RESERVED_NAMES.test(bounded) ? `${bounded}-file` : bounded;
}

function normalizeChatName(value) {
  const raw = String(value ?? '').trim().replace(/\.jsonl$/i, '');
  return sanitizeSegment(raw, 'Chat name');
}

function assertUserHandle(user) {
  if (!user || typeof user.handle !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
}

export function chatFilePath(user, character, chatName) {
  assertUserHandle(user);
  const chatsRoot = path.join(STORAGE_ROOT, user.handle, 'chats');
  const target = path.join(chatsRoot, sanitizeSegment(character, 'Character name'), `${normalizeChatName(chatName)}.jsonl`);
  const relative = path.relative(chatsRoot, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Invalid chat path');
  }
  return target;
}

function backupDirectory(user) {
  assertUserHandle(user);
  return path.join(STORAGE_ROOT, user.handle, 'backups');
}

function backupKey(character, chatName) {
  const raw = `${character} - ${chatName}`;
  const sanitized = (raw.replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(0, 80) || 'chat');
  if (/[^\x20-\x7E]/.test(raw)) {
    return `${sanitized}_${createHash('sha256').update(raw).digest('hex').slice(0, 8)}`;
  }
  return sanitized;
}

export function createChatHeader(metadata = {}) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new InvalidChatError('chat_metadata must be an object');
  }
  return {
    chat_metadata: { ...metadata },
    user_name: 'unused',
    character_name: 'unused'
  };
}

function revisionOf(header) {
  const value = header?.chat_metadata?.integrity;
  return typeof value === 'string' ? value : null;
}

function parseHeaderLine(line) {
  const clean = line.charCodeAt(0) === 0xFEFF ? line.slice(1) : line;
  if (!clean.trim()) return null;
  try {
    const parsed = JSON.parse(clean);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseChatText(text) {
  const normalized = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const lines = normalized.split('\n');
  const entries = [];
  const warnings = [];

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].replace(/\r$/, '');
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error('Not a JSON object');
      }
      entries.push({ record, lineNumber: index + 1 });
    } catch {
      entries.push({ error: true, lineNumber: index + 1 });
    }
  }

  if (entries.length === 0) {
    return { header: createChatHeader(), messages: [], revision: null, warnings };
  }

  let lastValid = -1;
  entries.forEach((entry, index) => {
    if (entry.record) lastValid = index;
  });

  if (lastValid === -1) {
    throw new CorruptChatError('Chat has no readable header');
  }

  for (let index = 0; index < lastValid; index++) {
    if (entries[index].error) {
      throw new CorruptChatError(`Invalid JSON before the end of the chat at line ${entries[index].lineNumber}`);
    }
  }

  for (let index = lastValid + 1; index < entries.length; index++) {
    if (entries[index].error) {
      warnings.push(`Ignored truncated final line ${entries[index].lineNumber}`);
    }
  }

  const header = entries[0].record;
  const messages = entries.slice(1, lastValid + 1).map(entry => entry.record);
  return { header, messages, revision: revisionOf(header), warnings };
}

async function readFirstLine(filePath) {
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  const decoder = new StringDecoder('utf8');
  const buffer = Buffer.alloc(64 * 1024);
  let position = 0;
  let text = '';

  try {
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) {
        text += decoder.end();
        break;
      }
      position += bytesRead;
      text += decoder.write(buffer.subarray(0, bytesRead));
      const newline = text.indexOf('\n');
      if (newline !== -1) return text.slice(0, newline).replace(/\r$/, '');
      if (text.length > MAX_FIRST_LINE_LENGTH) {
        throw new CorruptChatError('Chat header is too large');
      }
    }
    return text.replace(/\r$/, '');
  } finally {
    await handle.close();
  }
}

async function readDiskRevision(filePath) {
  let line;
  try {
    line = await readFirstLine(filePath);
  } catch (error) {
    if (error instanceof CorruptChatError) {
      return { exists: true, revision: null, valid: false };
    }
    throw error;
  }

  if (line === null || !line.trim()) {
    return { exists: false, revision: null, valid: true };
  }

  const header = parseHeaderLine(line);
  if (!header) {
    return { exists: true, revision: null, valid: false };
  }

  return { exists: true, revision: revisionOf(header), valid: true };
}

function serializeChat(header, messages) {
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    throw new InvalidChatError('Chat header must be an object');
  }
  if (!Array.isArray(messages)) {
    throw new InvalidChatError('Messages must be an array');
  }

  return [header, ...messages]
    .map((record, index) => {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new InvalidChatError(index === 0 ? 'Chat header must be an object' : `Message ${index} must be an object`);
      }
      return JSON.stringify(record);
    })
    .join('\n');
}

function applyRevision(header, revision) {
  const base = header === undefined ? createChatHeader() : header;
  if (!base || typeof base !== 'object' || Array.isArray(base)) {
    throw new InvalidChatError('Chat header must be an object');
  }
  const metadata = base.chat_metadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))) {
    throw new InvalidChatError('chat_metadata must be an object');
  }
  return {
    ...base,
    chat_metadata: { ...(metadata || {}), integrity: revision }
  };
}

async function pruneBackups(directory, prefix, maxBackups) {
  let entries;
  try {
    entries = await fs.readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }

  const files = entries.filter(name => name.startsWith(prefix) && name.endsWith('.jsonl')).sort();
  const excess = files.length - maxBackups;
  if (excess <= 0) return;

  await Promise.all(files.slice(0, excess).map(name => fs.unlink(path.join(directory, name)).catch(() => {})));
}

async function maybeBackup(user, character, chatName, content, options, warnings) {
  if (options.backup === false) return null;

  const throttleMs = Number.isFinite(options.backupThrottleMs)
    ? Math.max(0, options.backupThrottleMs)
    : DEFAULT_BACKUP_THROTTLE_MS;
  const maxBackups = Number.isFinite(options.maxBackups)
    ? Math.max(0, Math.floor(options.maxBackups))
    : DEFAULT_MAX_BACKUPS;
  const key = backupKey(character, chatName);
  const throttleKey = `${user.handle}/${key}`;
  const now = Date.now();
  const last = backupTimes.get(throttleKey) ?? 0;

  if (throttleMs > 0 && now - last < throttleMs) return null;
  backupTimes.set(throttleKey, now);

  const directory = backupDirectory(user);
  const prefix = `chat_${key}_`;
  const timestamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const target = path.join(directory, `${prefix}${timestamp}_${randomUUID().slice(0, 8)}.jsonl`);

  try {
    await writeAtomicFile(target, content);
    await pruneBackups(directory, prefix, maxBackups);
    return target;
  } catch (error) {
    warnings.push(`Backup failed: ${error.message}`);
    return null;
  }
}

function withChatLock(key, task) {
  const previous = chatQueues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tracked = run.then(() => undefined, () => undefined).finally(() => {
    if (chatQueues.get(key) === tracked) chatQueues.delete(key);
  });
  chatQueues.set(key, tracked);
  return run;
}

export async function loadChat(user, character, chatName) {
  const filePath = chatFilePath(user, character, chatName);
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    throw error;
  }
  return parseChatText(text);
}

export async function listChats(user, character) {
  assertUserHandle(user);
  const chatsRoot = path.join(STORAGE_ROOT, user.handle, 'chats');
  const directory = path.join(chatsRoot, sanitizeSegment(character, 'Character name'));

  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const chats = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl') || entry.name.length <= 6) continue;
    const name = entry.name.slice(0, -6);
    const target = path.join(directory, entry.name);
    let modifiedAt = null;

    try {
      const stats = await fs.stat(target);
      modifiedAt = stats.mtime.toISOString();
    } catch {
      modifiedAt = null;
    }

    try {
      const chat = await loadChat(user, character, name);
      const lastMessage = chat.messages.length > 0 ? chat.messages[chat.messages.length - 1] : null;
      chats.push({
        name,
        revision: chat.revision,
        messageCount: chat.messages.length,
        lastMessage: typeof lastMessage?.mes === 'string' ? lastMessage.mes.slice(0, 400) : '',
        lastDate: typeof lastMessage?.send_date === 'string' ? lastMessage.send_date : null,
        modifiedAt
      });
    } catch (error) {
      chats.push({
        name,
        revision: null,
        messageCount: 0,
        lastMessage: '',
        lastDate: null,
        modifiedAt,
        error: error.message
      });
    }
  }

  chats.sort((a, b) => String(b.modifiedAt || '').localeCompare(String(a.modifiedAt || '')) || a.name.localeCompare(b.name));
  return chats;
}

async function fileExists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function deleteChat(user, character, chatName) {
  const filePath = chatFilePath(user, character, chatName);

  return withChatLock(filePath, async () => {
    if (!(await fileExists(filePath))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    await fs.unlink(filePath);
    return { name: path.basename(filePath, '.jsonl') };
  });
}

export async function readChatFile(user, character, chatName) {
  const filePath = chatFilePath(user, character, chatName);
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    throw error;
  }
}

function withChatLocks(keys, task) {
  const unique = [...new Set(keys)].sort();
  const next = index => {
    if (index >= unique.length) return task();
    return withChatLock(unique[index], () => next(index + 1));
  };
  return next(0);
}

export async function renameChat(user, character, chatName, newName) {
  const sourcePath = chatFilePath(user, character, chatName);
  const targetPath = chatFilePath(user, character, newName);
  const renamed = path.basename(targetPath, '.jsonl');
  if (sourcePath === targetPath) return { name: renamed };

  return withChatLocks([sourcePath, targetPath], async () => {
    if (!(await fileExists(sourcePath))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    if (await fileExists(targetPath)) {
      throw new InvalidChatError('A chat with that name already exists');
    }
    await fs.rename(sourcePath, targetPath);
    return { name: renamed };
  });
}

export async function saveChat(user, character, chatName, chat, options = {}) {
  const filePath = chatFilePath(user, character, chatName);

  return withChatLock(filePath, async () => {
    const disk = await readDiskRevision(filePath);

    if (!options.force) {
      if (disk.exists) {
        if (!disk.valid) {
          throw new RevisionConflictError('Existing chat header is invalid; use force to overwrite');
        }
        if (!('expectedRevision' in options)) {
          throw new RevisionRequiredError('expectedRevision is required when overwriting an existing chat');
        }
        if ((options.expectedRevision ?? null) !== disk.revision) {
          throw new RevisionConflictError('Chat was modified by another session');
        }
      } else if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
        throw new RevisionConflictError('Chat no longer exists');
      }
    }

    const revision = randomUUID();
    const header = applyRevision(chat?.header, revision);
    const content = serializeChat(header, chat?.messages ?? []);
    await writeAtomicFile(filePath, content);

    const warnings = [];
    const backupPath = await maybeBackup(user, character, chatName, content, options, warnings);

    return { revision, path: filePath, backupPath, warnings, header };
  });
}
