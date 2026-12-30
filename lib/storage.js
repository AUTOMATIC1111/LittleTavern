import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { groupFromHeader } from '../public/group-header.js';
import { decodeChatText, encodeChatV2, isV2Header } from '../public/chat-codec.js';
import { messageDisplayText } from '../public/round-text.js';
import { deleteChatDiagnostics, pruneStaleDiagnostics, referencedDiagnosticsRefs, renameChatDiagnostics, writeDiagnosticsSnapshot } from './diagnostics.js';
import { writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { assertUserHandle, MAX_CHAT_NAME_LENGTH, normalizeChatName, sanitizeSegment, userRoot } from './paths.js';
import { serializeByKey } from './serialize.js';

const DEFAULT_BACKUP_THROTTLE_MS = 10_000;
const DEFAULT_MAX_BACKUPS = 25;
const MAX_FIRST_LINE_LENGTH = 1024 * 1024;
const backupTimes = new Map();
const chatSummaryCache = new Map();
const chatSearchCache = new Map();
const chatDirectoryVersions = new Map();
let chatSearchCacheBytes = 0;
const MAX_BACKUP_TIME_ENTRIES = 2000;
const MAX_CHAT_SUMMARY_DIRECTORIES = 256;
const MAX_CHAT_SEARCH_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CHAT_EXTENSION_DATA_BYTES = 256 * 1024;
const MAX_CHAT_DATA_BYTES = 1024 * 1024;

export function chatNameWithSuffix(base, suffix) {
  if (suffix <= 1) return base;
  const suffixText = ` ${suffix}`;
  const room = Math.max(1, MAX_CHAT_NAME_LENGTH - suffixText.length);
  const trimmed = String(base ?? '').slice(0, room).replace(/[. ]+$/g, '');
  return `${trimmed || 'Chat'}${suffixText}`;
}

export class ChatNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChatNotFoundError';
    this.status = 404;
  }
}

export class RevisionConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RevisionConflictError';
    this.status = 409;
  }
}

export class RevisionRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RevisionRequiredError';
    this.status = 409;
  }
}

export class CorruptChatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CorruptChatError';
    this.status = 422;
  }
}

export class InvalidChatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidChatError';
    this.status = 400;
  }
}

function chatsDirectory(user, character) {
  assertUserHandle(user);
  return path.join(userRoot(user), 'characters', sanitizeSegment(character, 'Character name'), 'chats');
}

export function chatFilePath(user, character, chatName) {
  const chatsRoot = chatsDirectory(user, character);
  const target = path.join(chatsRoot, `${normalizeChatName(chatName)}.jsonl`);
  const relative = path.relative(chatsRoot, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw httpError(400, 'Invalid chat path');
  }
  return target;
}

function chatDataDirectory(user, character) {
  assertUserHandle(user);
  return path.join(userRoot(user), 'characters', sanitizeSegment(character, 'Character name'), 'chat-data');
}

export function chatDataFilePath(user, character, chatName) {
  const dataRoot = chatDataDirectory(user, character);
  const target = path.join(dataRoot, `${normalizeChatName(chatName)}.json`);
  const relative = path.relative(dataRoot, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw httpError(400, 'Invalid chat data path');
  }
  return target;
}

function archivedChatsDirectory(user, character) {
  assertUserHandle(user);
  return path.join(userRoot(user), 'characters', sanitizeSegment(character, 'Character name'), 'archived-chats');
}

function archivedChatFilePath(user, character, chatName) {
  const archiveRoot = archivedChatsDirectory(user, character);
  const target = path.join(archiveRoot, `${normalizeChatName(chatName)}.jsonl`);
  const relative = path.relative(archiveRoot, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw httpError(400, 'Invalid archived chat path');
  }
  return target;
}

function archivedChatDataFilePath(user, character, chatName) {
  return archivedChatFilePath(user, character, chatName).replace(/\.jsonl$/, '.json');
}

function backupDirectory(user) {
  assertUserHandle(user);
  return path.join(userRoot(user), 'backups');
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
  return { chat_metadata: { ...metadata } };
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

async function readDiskState(filePath) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { exists: false, revision: null, valid: true, header: null, headerLine: null, body: '', text: '', bomBytes: 0 };
    }
    throw error;
  }
  return diskStateFromText(text);
}

function diskStateFromText(text) {
  const bomBytes = text.charCodeAt(0) === 0xFEFF ? Buffer.byteLength(text[0]) : 0;
  const normalized = bomBytes > 0 ? text.slice(1) : text;
  if (!normalized.trim()) {
    return { exists: false, revision: null, valid: true, header: null, headerLine: null, body: '', text: normalized, bomBytes };
  }
  const newline = normalized.indexOf('\n');
  if (newline === -1 && normalized.length > MAX_FIRST_LINE_LENGTH) {
    return { exists: true, revision: null, valid: false, header: null, headerLine: null, body: '', text: normalized, bomBytes };
  }
  const headerLine = (newline === -1 ? normalized : normalized.slice(0, newline)).replace(/\r$/, '');
  const header = parseHeaderLine(headerLine);
  if (!header) {
    return { exists: true, revision: null, valid: false, header: null, headerLine, body: '', text: normalized, bomBytes };
  }
  return {
    exists: true,
    revision: revisionOf(header),
    valid: true,
    header,
    headerLine,
    body: newline === -1 ? '' : normalized.slice(newline + 1),
    text: normalized,
    bomBytes
  };
}

function serializeChatParts(header, messages) {
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    throw new InvalidChatError('Chat header must be an object');
  }
  try {
    return encodeChatV2({ header, messages });
  } catch (error) {
    throw new InvalidChatError(error.message);
  }
}

function decodeV2Messages(text) {
  const decoded = decodeChatText(text);
  if (decoded.format !== 'v2') throw new CorruptChatError('Chat uses an unsupported legacy format');
  return decoded.messages;
}

function normalizeChatOps(ops, baseCount) {
  // Ops are written against the client's baseline; baseCount must equal the parsed disk count inside the chat lock.
  if (!Number.isInteger(baseCount) || baseCount < 0) {
    throw new InvalidChatError('Chat operation base count is invalid');
  }
  const normalized = [];
  let cursor = 0;
  for (let position = 0; position < ops.length; position += 1) {
    const op = ops[position];
    if (!op || typeof op !== 'object' || Array.isArray(op)) {
      throw new InvalidChatError(`Chat operation ${position + 1} must be an object`);
    }
    const index = op.index;
    const removed = op.delete === undefined ? 0 : op.delete;
    const inserted = op.insert === undefined ? [] : op.insert;
    if (!Number.isInteger(index) || index < cursor || index > baseCount) {
      throw new InvalidChatError(`Chat operation ${position + 1} has an invalid index`);
    }
    if (!Number.isInteger(removed) || removed < 0 || index + removed > baseCount) {
      throw new InvalidChatError(`Chat operation ${position + 1} has an invalid delete count`);
    }
    if (!Array.isArray(inserted)) {
      throw new InvalidChatError(`Chat operation ${position + 1} inserts must be an array`);
    }
    normalized.push({ index, delete: removed, insert: inserted });
    cursor = index + removed;
  }
  return normalized;
}

function applyChatOps(disk, options) {
  const ops = normalizeChatOps(options.ops, options.baseCount);
  const base = decodeV2Messages(disk.text);
  if (base.length !== options.baseCount) {
    throw new RevisionConflictError('Chat messages do not match the saved baseline');
  }
  const messages = [];
  let cursor = 0;
  for (const op of ops) {
    for (let index = cursor; index < op.index; index += 1) messages.push(base[index]);
    for (const message of op.insert) messages.push(message);
    cursor = op.index + op.delete;
  }
  for (let index = cursor; index < base.length; index += 1) messages.push(base[index]);
  return messages;
}

function headerSignature(header) {
  const metadata = header?.chat_metadata;
  const clean = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...metadata } : {};
  delete clean.integrity;
  return JSON.stringify({ ...header, chat_metadata: clean });
}

function findIntegrityValueOffset(headerLine, revision) {
  if (typeof revision !== 'string' || !revision) return null;
  const token = '"integrity"';
  const start = headerLine.indexOf(token);
  if (start === -1 || headerLine.indexOf(token, start + token.length) !== -1) return null;
  let index = start + token.length;
  while (index < headerLine.length && /\s/.test(headerLine[index])) index++;
  if (headerLine[index] !== ':') return null;
  index++;
  while (index < headerLine.length && /\s/.test(headerLine[index])) index++;
  if (headerLine[index] !== '"') return null;
  index++;
  if (headerLine.slice(index, index + revision.length) !== revision) return null;
  if (headerLine[index + revision.length] !== '"') return null;
  return { charIndex: index, length: revision.length };
}

function integrityWritePlan(disk, revision) {
  if (!disk.headerLine || typeof disk.revision !== 'string') return null;
  const revisionBytes = Buffer.from(revision, 'utf8');
  if (disk.revision.length !== revisionBytes.length) return null;
  if (Buffer.byteLength(disk.revision, 'utf8') !== revisionBytes.length) return null;
  const position = findIntegrityValueOffset(disk.headerLine, disk.revision);
  if (!position) return null;
  const offset = disk.bomBytes + Buffer.byteLength(disk.headerLine.slice(0, position.charIndex), 'utf8');
  return { offset, revisionBytes };
}

function appendSuffix(disk, body) {
  const oldBody = disk.body;
  if (body === oldBody) return '';
  if (!body.startsWith(oldBody)) return null;
  if (oldBody.length === 0) return disk.text.endsWith('\n') ? body : `\n${body}`;
  if (body.charAt(oldBody.length) !== '\n') return null;
  return body.slice(oldBody.length);
}

async function writeAll(handle, buffer, position) {
  let written = 0;
  while (written < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, written, buffer.length - written, position + written);
    if (bytesWritten === 0) throw new Error('Failed to write chat file');
    written += bytesWritten;
  }
}

async function writeAppend(filePath, disk, revision, suffix) {
  const plan = integrityWritePlan(disk, revision);
  if (!plan) return false;
  const handle = await fs.open(filePath, 'r+');
  try {
    const { size } = await handle.stat();
    if (plan.offset + plan.revisionBytes.length > size) return false;
    // Append before rewriting the revision so a crash leaves extra messages under the old revision, never a new revision with missing messages.
    if (suffix) await writeAll(handle, Buffer.from(suffix, 'utf8'), size);
    await writeAll(handle, plan.revisionBytes, plan.offset);
    await handle.sync();
    return true;
  } finally {
    await handle.close();
  }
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
  const rest = { ...base };
  delete rest.user_name;
  delete rest.character_name;
  return {
    ...rest,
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

function rememberBackupTime(key, time) {
  backupTimes.delete(key);
  backupTimes.set(key, time);
  while (backupTimes.size > MAX_BACKUP_TIME_ENTRIES) {
    backupTimes.delete(backupTimes.keys().next().value);
  }
}

function touchChatSummaryDirectory(directory) {
  const summary = chatSummaryCache.get(directory);
  if (!summary) return null;
  chatSummaryCache.delete(directory);
  chatSummaryCache.set(directory, summary);
  return summary;
}

function rememberChatSummaryDirectory(directory, summary) {
  chatSummaryCache.delete(directory);
  chatSummaryCache.set(directory, summary);
  while (chatSummaryCache.size > MAX_CHAT_SUMMARY_DIRECTORIES) {
    chatSummaryCache.delete(chatSummaryCache.keys().next().value);
  }
}

function forgetChatSummary(directory, fileName) {
  const summary = chatSummaryCache.get(directory);
  if (!summary) return;
  summary.delete(fileName);
  if (summary.size === 0) chatSummaryCache.delete(directory);
}

async function rememberSavedChatSummary(filePath, revision, messages, header) {
  const directory = path.dirname(filePath);
  const fileName = path.basename(filePath);
  let stats;
  try {
    stats = await fs.stat(filePath);
  } catch {
    forgetChatSummary(directory, fileName);
    return;
  }
  const last = messages.length > 0 ? messages[messages.length - 1] : null;
  const summary = {
    revision,
    messageCount: messages.length,
    lastMessage: messageDisplayText(last).slice(0, 400),
    lastDate: typeof last?.createdAt === 'string' ? last.createdAt : null,
    groupRoster: groupFromHeader(header)?.characters.map(character => character.id) || null
  };
  const current = chatSummaryCache.get(directory) || new Map();
  current.set(fileName, { signature: `${stats.mtimeMs}:${stats.size}`, summary });
  rememberChatSummaryDirectory(directory, current);
}

export function chatDirectoryVersion(directory) {
  return chatDirectoryVersions.get(path.resolve(directory)) || 0;
}

function markChatDirectoryChanged(directory) {
  const key = path.resolve(directory);
  chatDirectoryVersions.set(key, (chatDirectoryVersions.get(key) || 0) + 1);
}

export function forgetCharacterChatState(user, character) {
  chatSummaryCache.delete(chatsDirectory(user, character));
  chatSummaryCache.delete(archivedChatsDirectory(user, character));
}

async function copyFileAtomic(sourcePath, targetPath) {
  const directory = path.dirname(targetPath);
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.tmp-${randomUUID()}`);
  try {
    await fs.copyFile(sourcePath, temporary);
    await fs.rename(temporary, targetPath);
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

async function maybeBackup(user, character, chatName, sourcePath, options, warnings) {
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
  rememberBackupTime(throttleKey, now);

  const directory = backupDirectory(user);
  const prefix = `chat_${key}_`;
  const timestamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const target = path.join(directory, `${prefix}${timestamp}_${randomUUID().slice(0, 8)}.jsonl`);

  try {
    await copyFileAtomic(sourcePath, target);
    await pruneBackups(directory, prefix, maxBackups);
    return target;
  } catch (error) {
    warnings.push(`Backup failed: ${error.message}`);
    return null;
  }
}

export async function loadChatHeader(user, character, chatName) {
  const filePath = chatFilePath(user, character, chatName);
  const line = await readFirstLine(filePath);
  if (line === null) throw new ChatNotFoundError(`Chat not found: ${chatName}`);
  if (!line.trim()) return { header: createChatHeader(), revision: null };
  const header = parseHeaderLine(line);
  if (!header) throw new CorruptChatError('Chat has no readable header');
  return { header, revision: revisionOf(header) };
}

export async function loadChat(user, character, chatName) {
  return loadChatFile(chatFilePath(user, character, chatName), chatName);
}

async function loadChatFile(filePath, chatName) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    throw error;
  }
  if (!text.trim()) {
    return { header: createChatHeader(), messages: [], revision: null, warnings: [] };
  }
  let decoded;
  try {
    decoded = decodeChatText(text);
  } catch (error) {
    throw new CorruptChatError(error.message);
  }
  if (decoded.format !== 'v2') {
    throw new CorruptChatError('Chat uses an unsupported legacy format');
  }
  return { header: decoded.header, messages: decoded.messages, revision: decoded.revision, warnings: decoded.warnings };
}

export async function loadArchivedChat(user, character, chatName) {
  return loadChatFile(archivedChatFilePath(user, character, chatName), chatName);
}

export async function loadArchivedChatHeader(user, character, chatName) {
  const line = await readFirstLine(archivedChatFilePath(user, character, chatName));
  if (line === null) throw new ChatNotFoundError(`Archived chat not found: ${chatName}`);
  if (!line.trim()) return { header: createChatHeader(), revision: null };
  const header = parseHeaderLine(line);
  if (!header) throw new CorruptChatError('Chat has no readable header');
  return { header, revision: revisionOf(header) };
}

function trimChatSearchCache() {
  while (chatSearchCacheBytes > MAX_CHAT_SEARCH_CACHE_BYTES && chatSearchCache.size > 1) {
    const oldestKey = chatSearchCache.keys().next().value;
    const oldest = chatSearchCache.get(oldestKey);
    chatSearchCache.delete(oldestKey);
    chatSearchCacheBytes -= oldest.size;
  }
}

export async function loadChatSearchEntry(user, character, chatName, { archived = false } = {}) {
  const filePath = archived
    ? archivedChatFilePath(user, character, chatName)
    : chatFilePath(user, character, chatName);
  let stats;
  try {
    stats = await fs.stat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    throw error;
  }
  const signature = `${stats.mtimeMs}:${stats.size}`;
  const cached = chatSearchCache.get(filePath);
  if (cached?.signature === signature) {
    chatSearchCache.delete(filePath);
    chatSearchCache.set(filePath, cached);
    return cached;
  }
  const chat = archived ? await loadArchivedChat(user, character, chatName) : await loadChat(user, character, chatName);
  const texts = chat.messages.map(message => messageDisplayText(message));
  const size = texts.reduce((total, text) => total + text.length, 0);
  if (cached) chatSearchCacheBytes -= cached.size;
  const entry = { signature, header: chat.header, texts, size };
  chatSearchCache.set(filePath, entry);
  chatSearchCacheBytes += size;
  trimChatSearchCache();
  return entry;
}

export async function loadChatData(user, character, chatName) {
  const filePath = chatDataFilePath(user, character, chatName);
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InvalidChatError('Chat data is invalid');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidChatError('Chat data is invalid');
  }
  return parsed;
}

function chatDataBytes(data) {
  return Buffer.byteLength(JSON.stringify(data), 'utf8');
}

export async function saveChatData(user, character, chatName, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new InvalidChatError('Chat data must be an object');
  }
  if (chatDataBytes(data) > MAX_CHAT_DATA_BYTES) {
    throw httpError(413, 'Chat data is too large');
  }
  const filePath = chatDataFilePath(user, character, chatName);
  return serializeByKey(filePath, async () => {
    if (!(await fileExists(chatFilePath(user, character, chatName)))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    await writeAtomicFile(filePath, JSON.stringify(data));
    return data;
  });
}

export async function mergeChatData(user, character, chatName, key, value) {
  if (typeof key !== 'string' || !key) throw httpError(400, 'Chat data key is required');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidChatError('Chat data must be an object');
  }
  if (chatDataBytes(value) > MAX_CHAT_EXTENSION_DATA_BYTES) {
    throw httpError(413, 'Chat extension data is too large');
  }
  const filePath = chatDataFilePath(user, character, chatName);
  return serializeByKey(filePath, async () => {
    if (!(await fileExists(chatFilePath(user, character, chatName)))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    const data = await loadChatData(user, character, chatName);
    const next = { ...data, [key]: value };
    if (chatDataBytes(next) > MAX_CHAT_DATA_BYTES) {
      throw httpError(413, 'Chat data is too large');
    }
    await writeAtomicFile(filePath, JSON.stringify(next));
    return value;
  });
}

async function fileNamesIn(directory, extensions) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter(entry => entry.isFile() && extensions.some(extension => entry.name.toLowerCase().endsWith(extension)))
    .map(entry => entry.name.slice(0, -path.extname(entry.name).length))
    .filter(name => name.length > 0);
}

export async function listChatNames(user, character) {
  return (await fileNamesIn(chatsDirectory(user, character), ['.jsonl'])).sort((left, right) => left.localeCompare(right));
}

async function listChatsInDirectory(directory, loadOne) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      chatSummaryCache.delete(directory);
      return [];
    }
    throw error;
  }

  const previous = touchChatSummaryDirectory(directory) || new Map();
  const next = new Map();
  const chats = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl') || entry.name.length <= 6) continue;
    const name = entry.name.slice(0, -6);
    const target = path.join(directory, entry.name);
    let modifiedAt = null;
    let signature = '';

    try {
      const stats = await fs.stat(target);
      modifiedAt = stats.mtime.toISOString();
      signature = `${stats.mtimeMs}:${stats.size}`;
    } catch {
      modifiedAt = null;
    }

    const cached = signature ? previous.get(entry.name) : null;
    let summary;
    if (cached?.signature === signature) {
      summary = cached.summary;
    } else {
      try {
        const chat = await loadOne(name);
        const lastMessage = chat.messages.length > 0 ? chat.messages[chat.messages.length - 1] : null;
        summary = {
          revision: chat.revision,
          messageCount: chat.messages.length,
          lastMessage: messageDisplayText(lastMessage).slice(0, 400),
          lastDate: typeof lastMessage?.createdAt === 'string' ? lastMessage.createdAt : null,
          groupRoster: groupFromHeader(chat.header)?.characters.map(character => character.id) || null
        };
      } catch (error) {
        summary = {
          revision: null,
          messageCount: 0,
          lastMessage: '',
          lastDate: null,
          error: error.message
        };
      }
    }

    if (signature) next.set(entry.name, { signature, summary });
    chats.push({ name, ...summary, modifiedAt });
  }

  if (next.size > 0) rememberChatSummaryDirectory(directory, next);
  else chatSummaryCache.delete(directory);

  chats.sort((a, b) => String(b.modifiedAt || '').localeCompare(String(a.modifiedAt || '')) || a.name.localeCompare(b.name));
  return chats;
}

export async function listChats(user, character) {
  return listChatsInDirectory(chatsDirectory(user, character), name => loadChat(user, character, name));
}

export async function listArchivedChats(user, character) {
  const directory = archivedChatsDirectory(user, character);
  const chats = await listChatsInDirectory(directory, name => loadArchivedChat(user, character, name));
  return chats.map(chat => {
    const visible = { ...chat };
    delete visible.groupRoster;
    return { ...visible, archivedAt: chat.modifiedAt };
  });
}

export async function listArchivedChatFiles(user, character) {
  const directory = archivedChatsDirectory(user, character);
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl') || entry.name.length <= 6) continue;
    try {
      const stats = await fs.stat(path.join(directory, entry.name));
      files.push({ name: entry.name.slice(0, -6), archivedAt: stats.mtime.toISOString() });
    } catch {}
  }
  files.sort((left, right) => String(right.archivedAt || '').localeCompare(String(left.archivedAt || '')) || left.name.localeCompare(right.name));
  return files;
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
  const dataPath = chatDataFilePath(user, character, chatName);

  return withChatLocks([filePath, dataPath], async () => {
    if (!(await fileExists(filePath))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    await fs.unlink(filePath);
    await fs.rm(dataPath, { force: true });
    await deleteChatDiagnostics(user, character, chatName);
    forgetChatSummary(path.dirname(filePath), path.basename(filePath));
    backupTimes.delete(`${user.handle}/${backupKey(character, chatName)}`);
    return { name: path.basename(filePath, '.jsonl') };
  });
}

function uniqueChatName(base, names) {
  const safe = sanitizeSegment(base || 'Chat', 'Chat name');
  if (!names.has(safe)) return safe;
  let suffix = 2;
  while (true) {
    const next = chatNameWithSuffix(safe, suffix);
    if (!names.has(next)) return next;
    suffix += 1;
  }
}

export async function archiveChat(user, character, chatName) {
  const sourcePath = chatFilePath(user, character, chatName);
  const sourceDataPath = chatDataFilePath(user, character, chatName);
  const directory = archivedChatsDirectory(user, character);

  return withChatLocks([sourcePath, sourceDataPath, directory], async () => {
    if (!(await fileExists(sourcePath))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    const names = new Set(await fileNamesIn(directory, ['.jsonl', '.json']));
    const name = uniqueChatName(path.basename(sourcePath, '.jsonl'), names);
    const targetPath = archivedChatFilePath(user, character, name);
    await fs.mkdir(directory, { recursive: true });
    await moveChatFiles(
      sourcePath,
      targetPath,
      sourceDataPath,
      archivedChatDataFilePath(user, character, name),
      () => renameChatDiagnostics(user, character, chatName, name, { toArchived: true })
    );
    const now = new Date();
    await fs.utimes(targetPath, now, now);
    forgetChatSummary(path.dirname(sourcePath), path.basename(sourcePath));
    forgetChatSummary(directory, path.basename(targetPath));
    backupTimes.delete(`${user.handle}/${backupKey(character, chatName)}`);
    return { name };
  });
}

export async function restoreChat(user, character, chatName) {
  const sourcePath = archivedChatFilePath(user, character, chatName);
  const sourceDataPath = archivedChatDataFilePath(user, character, chatName);
  const directory = chatsDirectory(user, character);

  return withChatLocks([sourcePath, sourceDataPath, directory], async () => {
    if (!(await fileExists(sourcePath))) {
      throw new ChatNotFoundError(`Archived chat not found: ${chatName}`);
    }
    const names = new Set(await fileNamesIn(directory, ['.jsonl', '.json']));
    const name = uniqueChatName(path.basename(sourcePath, '.jsonl'), names);
    const targetPath = chatFilePath(user, character, name);
    await fs.mkdir(directory, { recursive: true });
    await moveChatFiles(
      sourcePath,
      targetPath,
      sourceDataPath,
      chatDataFilePath(user, character, name),
      () => renameChatDiagnostics(user, character, chatName, name, { fromArchived: true })
    );
    const now = new Date();
    await fs.utimes(targetPath, now, now);
    forgetChatSummary(path.dirname(sourcePath), path.basename(sourcePath));
    forgetChatSummary(path.dirname(targetPath), path.basename(targetPath));
    return { name };
  });
}

export async function deleteArchivedChat(user, character, chatName) {
  const filePath = archivedChatFilePath(user, character, chatName);
  const dataPath = archivedChatDataFilePath(user, character, chatName);

  return withChatLocks([filePath, dataPath], async () => {
    if (!(await fileExists(filePath))) {
      throw new ChatNotFoundError(`Archived chat not found: ${chatName}`);
    }
    await fs.unlink(filePath);
    await fs.rm(dataPath, { force: true });
    await deleteChatDiagnostics(user, character, chatName, { archived: true });
    forgetChatSummary(path.dirname(filePath), path.basename(filePath));
    backupTimes.delete(`${user.handle}/${backupKey(character, chatName)}`);
    return { name: path.basename(filePath, '.jsonl') };
  });
}

export async function readArchivedChatFile(user, character, chatName) {
  const filePath = archivedChatFilePath(user, character, chatName);
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ChatNotFoundError(`Archived chat not found: ${chatName}`);
    }
    throw error;
  }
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
    return serializeByKey(unique[index], () => next(index + 1));
  };
  return next(0);
}

async function moveChatFiles(sourcePath, targetPath, sourceDataPath, targetDataPath, moveExtra) {
  // Move the JSONL first and roll it back on any later failure, so a failed move leaves the chat at its old path.
  const hasSidecar = await fileExists(sourceDataPath);
  await fs.rename(sourcePath, targetPath);
  let sidecarMoved = false;
  try {
    if (hasSidecar) {
      await fs.rm(targetDataPath, { force: true });
      await fs.rename(sourceDataPath, targetDataPath);
      sidecarMoved = true;
    }
    if (typeof moveExtra === 'function') await moveExtra();
  } catch (error) {
    if (sidecarMoved) await fs.rename(targetDataPath, sourceDataPath).catch(() => {});
    await fs.rename(targetPath, sourcePath).catch(() => {});
    throw error;
  }
}

export async function renameChat(user, character, chatName, newName) {
  const sourcePath = chatFilePath(user, character, chatName);
  const targetPath = chatFilePath(user, character, newName);
  const sourceDataPath = chatDataFilePath(user, character, chatName);
  const targetDataPath = chatDataFilePath(user, character, newName);
  const renamed = path.basename(targetPath, '.jsonl');
  if (sourcePath === targetPath) return { name: renamed };

  return withChatLocks([sourcePath, targetPath, sourceDataPath, targetDataPath], async () => {
    if (!(await fileExists(sourcePath))) {
      throw new ChatNotFoundError(`Chat not found: ${chatName}`);
    }
    if (await fileExists(targetPath)) {
      throw new InvalidChatError('A chat with that name already exists');
    }
    await moveChatFiles(
      sourcePath,
      targetPath,
      sourceDataPath,
      targetDataPath,
      () => renameChatDiagnostics(user, character, chatName, renamed)
    );
    forgetChatSummary(path.dirname(sourcePath), path.basename(sourcePath));
    forgetChatSummary(path.dirname(targetPath), path.basename(targetPath));
    backupTimes.delete(`${user.handle}/${backupKey(character, chatName)}`);
    backupTimes.delete(`${user.handle}/${backupKey(character, newName)}`);
    return { name: renamed };
  });
}

export async function saveChat(user, character, chatName, chat, options = {}) {
  const filePath = chatFilePath(user, character, chatName);

  return serializeByKey(filePath, async () => {
    const disk = await readDiskState(filePath);
    if (disk.exists && disk.valid && !isV2Header(disk.header)) {
      throw new CorruptChatError('Chat uses an unsupported legacy format');
    }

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

    let messages;
    if (Array.isArray(options.ops)) {
      if (!disk.exists) {
        throw new InvalidChatError('Cannot apply chat operations to a missing chat');
      }
      messages = applyChatOps(disk, options);
    } else {
      messages = chat?.messages ?? [];
    }

    const revision = randomUUID();
    const header = applyRevision(chat?.header, revision);
    const serialized = serializeChatParts(header, messages);
    const { headerLine, body } = serialized;
    messages = serialized.messages;
    const savedHeader = JSON.parse(headerLine);
    let appended = false;

    if (
      disk.exists
      && disk.valid
      && disk.revision
      && isV2Header(disk.header)
      && disk.bomBytes === 0
      && !disk.text.includes('\r')
      && headerSignature(disk.header) === headerSignature(savedHeader)
    ) {
      const suffix = appendSuffix(disk, body);
      if (suffix !== null) appended = await writeAppend(filePath, disk, revision, suffix);
    }

    if (!appended) {
      await writeAtomicFile(filePath, body ? `${headerLine}\n${body}` : headerLine);
    }
    markChatDirectoryChanged(path.dirname(filePath));

    const warnings = [];
    const allDiagnostics = Array.isArray(options.diagnostics)
      ? options.diagnostics
      : (Array.isArray(chat?.diagnostics) ? chat.diagnostics : []);
    for (const diagnostic of allDiagnostics) {
      try {
        if (!diagnostic || typeof diagnostic !== 'object' || Array.isArray(diagnostic)) continue;
        await writeDiagnosticsSnapshot(user, character, chatName, diagnostic, { prune: false });
      } catch (error) {
        warnings.push(`Diagnostics snapshot failed: ${error.message}`);
      }
    }
    try {
      await pruneStaleDiagnostics(user, character, chatName, referencedDiagnosticsRefs(messages));
    } catch (error) {
      warnings.push(`Diagnostics cleanup failed: ${error.message}`);
    }

    const backupPath = await maybeBackup(user, character, chatName, filePath, options, warnings);
    await rememberSavedChatSummary(filePath, revision, messages, savedHeader);

    return { revision, path: filePath, backupPath, warnings, header: savedHeader, appended };
  });
}
