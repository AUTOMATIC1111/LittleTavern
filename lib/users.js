import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomicFile } from './atomic.js';

const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));
const USERS_FILE = path.join(STORAGE_ROOT, 'users.json');
const USER_DIRECTORIES = ['characters', 'chats', 'group chats', 'backups'];
const USER_HANDLE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function toPublicUser(user) {
  return {
    id: user.id,
    handle: user.handle,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt
  };
}

function slugify(name) {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || 'user';
}

function uniqueHandle(users, desired) {
  const handles = new Set(users.map(user => user.handle));
  let handle = desired;
  let suffix = 2;
  while (handles.has(handle)) {
    handle = `${desired}-${suffix}`;
    suffix += 1;
  }
  return handle;
}

function invalidRegistry(message) {
  return new Error(`Invalid storage/users.json: ${message}`);
}

export function validateUserRegistry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.users)) {
    throw invalidRegistry('expected an object with a users array');
  }
  const ids = new Set();
  const handles = new Set();
  for (let index = 0; index < value.users.length; index += 1) {
    const user = value.users[index];
    const label = `users[${index}]`;
    if (!user || typeof user !== 'object' || Array.isArray(user)) {
      throw invalidRegistry(`${label} must be an object`);
    }
    if (typeof user.id !== 'string' || !user.id) {
      throw invalidRegistry(`${label} is missing an id`);
    }
    if (typeof user.handle !== 'string' || !USER_HANDLE.test(user.handle)) {
      throw invalidRegistry(`${label} has an invalid handle`);
    }
    if (typeof user.name !== 'string' || !user.name.trim()) {
      throw invalidRegistry(`${label} is missing a name`);
    }
    if (ids.has(user.id)) throw invalidRegistry(`duplicate user id: ${user.id}`);
    if (handles.has(user.handle)) throw invalidRegistry(`duplicate user handle: ${user.handle}`);
    ids.add(user.id);
    handles.add(user.handle);
  }
  return value;
}

async function readRegistry() {
  await fs.mkdir(STORAGE_ROOT, { recursive: true });
  let raw;
  try {
    raw = await fs.readFile(USERS_FILE, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { users: [] };
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw invalidRegistry(`invalid JSON: ${error.message}`);
  }
  return validateUserRegistry(parsed);
}

async function writeRegistry(registry) {
  validateUserRegistry(registry);
  await writeAtomicFile(USERS_FILE, `${JSON.stringify(registry, null, 2)}\n`);
}

export async function ensureUserDirectories(user) {
  const userRoot = path.join(STORAGE_ROOT, user.handle);
  for (const directory of USER_DIRECTORIES) {
    await fs.mkdir(path.join(userRoot, directory), { recursive: true });
  }
  try {
    await fs.writeFile(path.join(userRoot, 'settings.json'), '{}\n', { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return userRoot;
}

export function userExtensionDirectory(user, id) {
  if (!user || typeof user.handle !== 'string' || !USER_HANDLE.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
    throw new Error('Invalid extension id');
  }
  return path.join(STORAGE_ROOT, user.handle, 'extensions', id);
}

export async function listUsers() {
  const registry = await readRegistry();
  return registry.users.map(toPublicUser);
}

export async function findUser(id) {
  if (typeof id !== 'string' || id.length === 0) return null;
  const registry = await readRegistry();
  return registry.users.find(user => user.id === id) || null;
}

export async function createUser(name) {
  const displayName = String(name ?? '').trim();
  if (displayName.length === 0) throw new Error('Name is required');
  if (displayName.length > 64) throw new Error('Name is too long');

  const registry = await readRegistry();
  const user = {
    id: randomUUID(),
    handle: uniqueHandle(registry.users, slugify(displayName)),
    name: displayName,
    role: registry.users.length === 0 ? 'admin' : 'user',
    createdAt: new Date().toISOString()
  };

  registry.users.push(user);
  await writeRegistry(registry);
  await ensureUserDirectories(user);
  return toPublicUser(user);
}

export async function ensureDefaultUser() {
  const registry = await readRegistry();
  if (registry.users.length === 0) {
    await createUser('User');
    return;
  }
  for (const user of registry.users) {
    await ensureUserDirectories(user);
  }
}
