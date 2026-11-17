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

async function readRegistry() {
  await fs.mkdir(STORAGE_ROOT, { recursive: true });
  try {
    const raw = await fs.readFile(USERS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.users) ? parsed : { users: [] };
  } catch (error) {
    if (error.code === 'ENOENT') return { users: [] };
    throw error;
  }
}

async function writeRegistry(registry) {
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
  if (!user || typeof user.handle !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(user.handle)) {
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
