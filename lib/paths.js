import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { httpError } from './errors.js';

export const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));
export const USERS_ROOT = path.join(STORAGE_ROOT, 'users');

export const USER_HANDLE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_CHAT_NAME_LENGTH = 100;

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function assertUserHandle(user) {
  if (!user || typeof user.handle !== 'string' || !USER_HANDLE.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
}

export function sanitizeSegment(value, label) {
  const raw = String(value ?? '')
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .trim()
    .replace(/^\.+/, '');
  const bounded = raw.slice(0, MAX_CHAT_NAME_LENGTH).replace(/[. ]+$/g, '');
  if (!bounded) throw httpError(400, `${label} is required`);
  return RESERVED_NAMES.test(bounded) ? `${bounded}-file` : bounded;
}

export function normalizeChatName(value) {
  const raw = String(value ?? '').trim().replace(/\.jsonl$/i, '');
  return sanitizeSegment(raw, 'Chat name');
}

export function userRoot(user) {
  assertUserHandle(user);
  return path.join(USERS_ROOT, user.handle);
}

export function charactersRoot(user) {
  return path.join(userRoot(user), 'characters');
}

export function instructRoot(user) {
  return path.join(userRoot(user), 'instruct');
}
