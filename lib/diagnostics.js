import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { isPlainObject } from './objects.js';
import { charactersRoot, normalizeChatName, sanitizeSegment } from './paths.js';

const MAX_SNAPSHOTS = 32;
const MAX_BYTES = 4 * 1024 * 1024;
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function chatDiagnosticsDirectory(user, character, chatName, options = {}) {
  const scope = options && options.archived === true ? 'archived' : 'chats';
  return path.join(
    charactersRoot(user),
    sanitizeSegment(character, 'Character name'),
    'chat-diagnostics',
    scope,
    normalizeChatName(chatName)
  );
}

async function readJsonFile(filePath) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function snapshotFileNames(directory) {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .map(entry => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function removeSnapshot(directory, fileName, removed) {
  await fs.unlink(path.join(directory, fileName)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  removed.push(fileName.slice(0, -5));
}

async function pruneChatDiagnostics(user, character, chatName, options = {}) {
  const maxSnapshots = Number.isInteger(options.maxSnapshots) ? Math.max(0, options.maxSnapshots) : MAX_SNAPSHOTS;
  const maxBytes = Number.isFinite(options.maxBytes) ? Math.max(0, options.maxBytes) : MAX_BYTES;
  const referenced = options.referencedRefs instanceof Set ? options.referencedRefs : null;
  const directory = chatDiagnosticsDirectory(user, character, chatName, options);
  const removed = [];
  let remaining = [];
  for (const fileName of await snapshotFileNames(directory)) {
    const ref = fileName.slice(0, -5);
    if (referenced && !referenced.has(ref)) await removeSnapshot(directory, fileName, removed);
    else remaining.push({ fileName, ref });
  }
  if (remaining.length === 0) return { removed, kept: [], bytes: 0 };
  const sized = [];
  let totalBytes = 0;
  for (const item of remaining) {
    let stats;
    try {
      stats = await fs.stat(path.join(directory, item.fileName));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    sized.push({ ...item, size: stats.size });
    totalBytes += stats.size;
  }
  if (sized.length <= maxSnapshots && totalBytes <= maxBytes) {
    return { removed, kept: sized.map(item => item.ref), bytes: totalBytes };
  }
  const records = [];
  for (const item of sized) {
    const record = await readJsonFile(path.join(directory, item.fileName));
    records.push({
      ...item,
      createdAt: typeof record?.createdAt === 'string' ? record.createdAt : ''
    });
  }
  records.sort((left, right) => {
    if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1;
    return left.ref.localeCompare(right.ref);
  });
  while (records.length > maxSnapshots || (records.length > 0 && totalBytes > maxBytes)) {
    const oldest = records.shift();
    await removeSnapshot(directory, oldest.fileName, removed);
    totalBytes -= oldest.size;
  }
  return {
    removed,
    kept: records.map(item => item.ref),
    bytes: totalBytes
  };
}

export function referencedDiagnosticsRefs(messages) {
  const refs = new Set();
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const swipe of Array.isArray(message?.swipes) ? message.swipes : []) {
      if (typeof swipe?.diagnosticsRef === 'string' && swipe.diagnosticsRef) refs.add(swipe.diagnosticsRef);
    }
  }
  return refs;
}

export async function pruneStaleDiagnostics(user, character, chatName, referencedRefs, options = {}) {
  const referenced = referencedRefs instanceof Set ? referencedRefs : new Set(referencedRefs || []);
  const result = await pruneChatDiagnostics(user, character, chatName, { ...options, referencedRefs: referenced });
  return result.removed;
}

export async function writeDiagnosticsSnapshot(user, character, chatName, snapshot, options = {}) {
  if (!isPlainObject(snapshot)) throw httpError(400, 'Diagnostics snapshot must be an object');
  if (typeof snapshot.ref !== 'string' || !REF_PATTERN.test(snapshot.ref)) {
    throw httpError(400, 'Invalid diagnostics reference');
  }
  if (typeof snapshot.messageId !== 'string' || !snapshot.messageId) throw httpError(400, 'Diagnostics messageId is required');
  if (typeof snapshot.swipeId !== 'string' || !snapshot.swipeId) throw httpError(400, 'Diagnostics swipeId is required');
  if (!isPlainObject(snapshot.payload)) throw httpError(400, 'Diagnostics payload must be an object');
  const createdAt = typeof snapshot.createdAt === 'string' && snapshot.createdAt
    ? snapshot.createdAt
    : (typeof options.createdAt === 'string' && options.createdAt ? options.createdAt : new Date().toISOString());
  const record = {
    ref: snapshot.ref,
    messageId: snapshot.messageId,
    swipeId: snapshot.swipeId,
    createdAt,
    payload: snapshot.payload
  };
  const directory = chatDiagnosticsDirectory(user, character, chatName, options);
  await fs.mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${snapshot.ref}.json`);
  await writeAtomicFile(filePath, JSON.stringify(record));
  const pruned = options.prune === false
    ? { removed: [], kept: [], bytes: 0 }
    : await pruneChatDiagnostics(user, character, chatName, options);
  return {
    ref: snapshot.ref,
    path: filePath,
    pruned
  };
}

export async function readDiagnosticsSnapshot(user, character, chatName, ref, options = {}) {
  if (typeof ref !== 'string' || !REF_PATTERN.test(ref)) return null;
  const directory = chatDiagnosticsDirectory(user, character, chatName, options);
  const record = await readJsonFile(path.join(directory, `${ref}.json`));
  if (!record || record.ref !== ref) return null;
  return {
    ...record,
    chat: path.basename(directory),
    payload: isPlainObject(record.payload) ? { ...record.payload } : {}
  };
}

export async function deleteChatDiagnostics(user, character, chatName, options = {}) {
  const directory = chatDiagnosticsDirectory(user, character, chatName, options);
  await fs.rm(directory, { recursive: true, force: true });
}

export async function renameChatDiagnostics(user, character, oldName, newName, options = {}) {
  const source = chatDiagnosticsDirectory(user, character, oldName, { archived: options.fromArchived === true });
  const target = chatDiagnosticsDirectory(user, character, newName, { archived: options.toArchived === true });
  if (source === target) return false;
  let exists = true;
  try {
    await fs.access(source);
  } catch {
    exists = false;
  }
  if (!exists) return false;
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.rename(source, target);
  return true;
}
