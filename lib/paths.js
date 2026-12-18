import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));
export const USERS_ROOT = path.join(STORAGE_ROOT, 'users');

export const USER_HANDLE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function assertUserHandle(user) {
  if (!user || typeof user.handle !== 'string' || !USER_HANDLE.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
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
