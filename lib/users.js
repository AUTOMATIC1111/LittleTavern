import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { isExtensionId, newUserExtensionDefaults } from './extensions.js';
import { isPlainObject } from './objects.js';
import { STORAGE_ROOT, USERS_ROOT, USER_HANDLE, userRoot } from './paths.js';
import { serializeByKey } from './serialize.js';

const USERS_FILE = path.join(STORAGE_ROOT, 'users.json');
const TOMBSTONE_FILE = '.tombstone.json';
const USER_DIRECTORIES = ['characters', 'backups', 'instruct'];
const NEW_USER_SETTINGS = {
  extensionData: {
    backgrounds: {
      background: { source: 'bundled', file: 'forest treehouse.jpg' }
    }
  }
};
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;
const SCRYPT_DEFAULTS = Object.freeze({ N: 16384, r: 8, p: 1 });
const PASSWORD_MAX_LENGTH = 256;
const scrypt = promisify(scryptCallback);
const DUMMY_PASSWORD_RECORD = Object.freeze({
  algorithm: 'scrypt',
  params: Object.freeze({ ...SCRYPT_DEFAULTS }),
  salt: Buffer.alloc(SCRYPT_SALT_BYTES).toString('base64'),
  hash: Buffer.alloc(SCRYPT_KEY_BYTES).toString('base64'),
  updatedAt: '2000-01-01T00:00:00.000Z'
});

export function toPublicUser(user) {
  return {
    id: user.id,
    handle: user.handle,
    name: user.name,
    role: user.role === 'admin' ? 'admin' : 'user',
    createdAt: user.createdAt,
    hasPassword: Boolean(user.password),
    hiddenFromLogin: user.hiddenFromLogin === true,
    lastLoginAt: typeof user.lastLoginAt === 'string' ? user.lastLoginAt : null
  };
}

function validUserRole(value) {
  return value === 'admin' || value === 'user';
}

function validScryptParams(value) {
  if (!isPlainObject(value)) return false;
  const { N, r, p } = value;
  if (!Number.isInteger(N) || N < 1024 || N > 65536 || (N & (N - 1)) !== 0) return false;
  if (!Number.isInteger(r) || r < 1 || r > 16) return false;
  if (!Number.isInteger(p) || p < 1 || p > 8) return false;
  return N * r * 128 <= SCRYPT_MAX_MEMORY;
}

function validBase64Bytes(value, minimum, maximum) {
  if (typeof value !== 'string' || !value || value.length > 512) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= minimum && bytes.length <= maximum;
}

function validPasswordRecord(value) {
  if (!isPlainObject(value)) return false;
  if (value.algorithm !== 'scrypt' || !validScryptParams(value.params)) return false;
  if (!validBase64Bytes(value.salt, 8, 64)) return false;
  if (!validBase64Bytes(value.hash, 32, 128)) return false;
  return typeof value.updatedAt === 'string' && value.updatedAt.length > 0;
}

function tombstonePath(handle) {
  return path.join(USERS_ROOT, handle, TOMBSTONE_FILE);
}

function validTombstone(record, handle) {
  if (!isPlainObject(record)) return null;
  if (typeof record.id !== 'string' || !record.id) return null;
  if (record.handle !== handle) return null;
  if (typeof record.name !== 'string' || !record.name.trim()) return null;
  if (record.role !== undefined && !validUserRole(record.role)) return null;
  if (record.password !== undefined && !validPasswordRecord(record.password)) return null;
  if (record.sessionVersion !== undefined && (!Number.isInteger(record.sessionVersion) || record.sessionVersion < 0)) return null;
  if (record.hiddenFromLogin !== undefined && typeof record.hiddenFromLogin !== 'boolean') return null;
  if (record.lastLoginAt !== undefined && (typeof record.lastLoginAt !== 'string' || !record.lastLoginAt)) return null;
  if (typeof record.createdAt !== 'string' || !record.createdAt) return null;
  return {
    id: record.id,
    name: record.name,
    role: record.role === 'admin' ? 'admin' : 'user',
    createdAt: record.createdAt,
    ...(typeof record.lastLoginAt === 'string' ? { lastLoginAt: record.lastLoginAt } : {}),
    ...(record.password ? { password: record.password } : {}),
    ...(record.hiddenFromLogin === true ? { hiddenFromLogin: true } : {}),
    ...(Number.isInteger(record.sessionVersion) ? { sessionVersion: record.sessionVersion } : {})
  };
}

async function readTombstone(handle) {
  let raw;
  try {
    raw = await fs.readFile(tombstonePath(handle), 'utf8');
  } catch {
    return null;
  }
  try {
    return validTombstone(JSON.parse(raw), handle);
  } catch {
    return null;
  }
}

async function userDirectoryExists(handle) {
  try {
    return (await fs.stat(path.join(USERS_ROOT, handle))).isDirectory();
  } catch {
    return false;
  }
}

async function deletedDirectoryUsers(registry) {
  const activeHandles = new Set(registry.users.map(user => user.handle));
  let entries;
  try {
    entries = await fs.readdir(USERS_ROOT, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const handles = entries
    .filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && USER_HANDLE.test(entry.name) && !activeHandles.has(entry.name))
    .map(entry => entry.name);
  const deleted = (await Promise.all(handles.map(async handle => {
    if (!(await userDirectoryExists(handle))) return null;
    const tombstone = await readTombstone(handle);
    return { handle, name: tombstone ? tombstone.name : handle };
  }))).filter(Boolean);
  return deleted.sort((left, right) => left.name.localeCompare(right.name));
}

export function validatePassword(value, label = 'Password') {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  if (!value.trim()) throw new Error(`${label} is required`);
  if (value.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`${label} must be at most ${PASSWORD_MAX_LENGTH} characters`);
  }
  return value;
}

export async function createPasswordRecord(password) {
  const value = validatePassword(password);
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const hash = await scrypt(value, salt, SCRYPT_KEY_BYTES, {
    ...SCRYPT_DEFAULTS,
    maxmem: SCRYPT_MAX_MEMORY
  });
  return {
    algorithm: 'scrypt',
    params: { ...SCRYPT_DEFAULTS },
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
    updatedAt: new Date().toISOString()
  };
}

export async function verifyUserPassword(user, password) {
  const record = user?.password;
  if (!validPasswordRecord(record) || typeof password !== 'string') return false;
  try {
    const salt = Buffer.from(record.salt, 'base64');
    const expected = Buffer.from(record.hash, 'base64');
    const derived = await scrypt(password, salt, expected.length, {
      N: record.params.N,
      r: record.params.r,
      p: record.params.p,
      maxmem: Math.max(SCRYPT_MAX_MEMORY, record.params.N * record.params.r * 256)
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function profileCreationAllowed(registry) {
  return registry.users.length === 0 || registry.allowNewProfiles === true;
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
  if (value.allowNewProfiles !== undefined && typeof value.allowNewProfiles !== 'boolean') {
    throw invalidRegistry('allowNewProfiles must be a boolean');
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
    if (user.role !== undefined && !validUserRole(user.role)) {
      throw invalidRegistry(`${label} has an invalid role`);
    }
    if (user.password !== undefined && !validPasswordRecord(user.password)) {
      throw invalidRegistry(`${label} has an invalid password record`);
    }
    if (user.sessionVersion !== undefined && (!Number.isInteger(user.sessionVersion) || user.sessionVersion < 0)) {
      throw invalidRegistry(`${label} has an invalid session version`);
    }
    if (user.hiddenFromLogin !== undefined && typeof user.hiddenFromLogin !== 'boolean') {
      throw invalidRegistry(`${label} has an invalid login visibility`);
    }
    if (user.lastLoginAt !== undefined && (typeof user.lastLoginAt !== 'string' || !user.lastLoginAt)) {
      throw invalidRegistry(`${label} has an invalid last login timestamp`);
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

export async function ensureUserDirectories(user, initialSettings = {}) {
  const root = userRoot(user);
  for (const directory of USER_DIRECTORIES) {
    await fs.mkdir(path.join(root, directory), { recursive: true });
  }
  try {
    await fs.writeFile(path.join(root, 'settings.json'), `${JSON.stringify(initialSettings, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return root;
}

export function userExtensionDirectory(user, id) {
  if (!user || typeof user.handle !== 'string' || !USER_HANDLE.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
  if (typeof id !== 'string' || !isExtensionId(id)) {
    throw new Error('Invalid extension id');
  }
  return path.join(userRoot(user), 'extensions', id);
}

export async function listUsers() {
  const registry = await readRegistry();
  return registry.users.map(toPublicUser);
}

export async function getAllowNewProfiles() {
  return profileCreationAllowed(await readRegistry());
}

export async function listAdminData() {
  const registry = await readRegistry();
  return {
    users: registry.users.map(toPublicUser),
    deletedUsers: await deletedDirectoryUsers(registry),
    allowNewProfiles: profileCreationAllowed(registry)
  };
}

export async function getUserRecord(id) {
  if (typeof id !== 'string' || id.length === 0) return null;
  const registry = await readRegistry();
  return registry.users.find(user => user.id === id) || null;
}

export async function findUser(id) {
  const user = await getUserRecord(id);
  return user ? toPublicUser(user) : null;
}

export async function findUserRecordForLogin(identifier) {
  const value = String(identifier ?? '').trim();
  if (!value) return null;
  const registry = await readRegistry();
  const needle = value.toLowerCase();
  const byHandle = registry.users.find(user => user.handle.toLowerCase() === needle);
  if (byHandle) return byHandle;
  const byName = registry.users.filter(user => user.name.toLowerCase() === needle);
  return byName.length === 1 ? byName[0] : null;
}

export async function verifyDummyPassword(password) {
  if (typeof password !== 'string') return false;
  return verifyUserPassword({ password: DUMMY_PASSWORD_RECORD }, password);
}

export async function recordUserLogin(userId) {
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const user = registry.users.find(item => item.id === userId);
    if (!user) return null;
    user.lastLoginAt = new Date().toISOString();
    await writeRegistry(registry);
    return user;
  });
}

export async function updateUserLoginVisibility(userId, hiddenFromLogin) {
  if (typeof hiddenFromLogin !== 'boolean') throw httpError(400, 'hiddenFromLogin must be a boolean');
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const user = registry.users.find(item => item.id === userId);
    if (!user) throw httpError(404, 'User not found');
    if (hiddenFromLogin) user.hiddenFromLogin = true;
    else delete user.hiddenFromLogin;
    await writeRegistry(registry);
    return user;
  });
}

export async function updateUserRole(actorId, userId, role) {
  if (!validUserRole(role)) throw httpError(400, 'Role must be admin or user');
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const actor = registry.users.find(item => item.id === actorId);
    if (!actor || actor.role !== 'admin') throw httpError(403, 'Admin access required');
    const user = registry.users.find(item => item.id === userId);
    if (!user) throw httpError(404, 'User not found');
    // Rejecting self changes guarantees at least one admin remains.
    if (user.id === actor.id) throw httpError(400, 'You cannot change your own role');
    if (user.role !== role) {
      user.role = role;
      await writeRegistry(registry);
    }
    return user;
  });
}

export async function updateAllowNewProfiles(actorId, allowNewProfiles) {
  if (typeof allowNewProfiles !== 'boolean') throw httpError(400, 'allowNewProfiles must be a boolean');
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const actor = registry.users.find(item => item.id === actorId);
    if (!actor || actor.role !== 'admin') throw httpError(403, 'Admin access required');
    registry.allowNewProfiles = allowNewProfiles;
    await writeRegistry(registry);
    return allowNewProfiles;
  });
}

export async function deleteUser(actorId, userId) {
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const actor = registry.users.find(item => item.id === actorId);
    if (!actor || actor.role !== 'admin') throw httpError(403, 'Admin access required');
    if (actor.id === userId) throw httpError(400, 'You cannot delete your own user');
    const index = registry.users.findIndex(item => item.id === userId);
    if (index === -1) throw httpError(404, 'User not found');
    const [removed] = registry.users.splice(index, 1);
    const keptDirectory = await userDirectoryExists(removed.handle);
    let wroteTombstone = false;
    if (keptDirectory) {
      const tombstone = { ...removed, deletedAt: new Date().toISOString() };
      await writeAtomicFile(tombstonePath(removed.handle), `${JSON.stringify(tombstone, null, 2)}\n`);
      wroteTombstone = true;
    }
    try {
      await writeRegistry(registry);
    } catch (error) {
      if (wroteTombstone) await fs.rm(tombstonePath(removed.handle), { force: true }).catch(() => {});
      throw error;
    }
    return { removed, keptDirectory };
  });
}

export async function restoreDeletedUser(actorId, handle) {
  if (typeof handle !== 'string' || !USER_HANDLE.test(handle)) throw httpError(400, 'Invalid profile');
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const actor = registry.users.find(item => item.id === actorId);
    if (!actor || actor.role !== 'admin') throw httpError(403, 'Admin access required');
    if (!(await userDirectoryExists(handle))) throw httpError(404, 'Deleted profile not found');
    if (registry.users.some(user => user.handle === handle)) throw httpError(409, 'Profile already exists');
    const tombstone = await readTombstone(handle);
    const now = new Date().toISOString();
    let user;
    if (tombstone) {
      const ids = new Set(registry.users.map(item => item.id));
      const version = Number.isInteger(tombstone.sessionVersion) ? tombstone.sessionVersion : 0;
      user = {
        id: ids.has(tombstone.id) ? randomUUID() : tombstone.id,
        handle,
        name: tombstone.name,
        role: tombstone.role,
        createdAt: tombstone.createdAt,
        ...(tombstone.lastLoginAt ? { lastLoginAt: tombstone.lastLoginAt } : {}),
        ...(tombstone.password ? { password: tombstone.password } : {}),
        ...(tombstone.hiddenFromLogin ? { hiddenFromLogin: true } : {}),
        sessionVersion: version + 1
      };
    } else {
      user = {
        id: randomUUID(),
        handle,
        name: handle,
        role: 'user',
        createdAt: now
      };
    }
    await ensureUserDirectories(user);
    registry.users.push(user);
    await writeRegistry(registry);
    await fs.rm(tombstonePath(handle), { force: true }).catch(() => {});
    return user;
  });
}

export async function deleteDeletedUser(actorId, handle) {
  if (typeof handle !== 'string' || !USER_HANDLE.test(handle)) throw httpError(400, 'Invalid profile');
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const actor = registry.users.find(item => item.id === actorId);
    if (!actor || actor.role !== 'admin') throw httpError(403, 'Admin access required');
    if (registry.users.some(user => user.handle === handle)) {
      throw httpError(409, 'Delete the user before permanently deleting its files');
    }
    const root = path.join(USERS_ROOT, handle);
    if (!(await userDirectoryExists(handle))) throw httpError(404, 'Deleted profile not found');
    await fs.rm(root, { recursive: true, force: true });
    return { handle };
  });
}

export async function createUser(name, options = {}) {
  const displayName = String(name ?? '').trim();
  if (displayName.length === 0) throw new Error('Name is required');
  if (displayName.length > 64) throw new Error('Name is too long');
  const requestedPassword = options?.password;
  const passwordRecord = requestedPassword === undefined || requestedPassword === null
    ? null
    : await createPasswordRecord(requestedPassword);
  const extensionDefaults = await newUserExtensionDefaults();
  const initialSettings = Object.keys(extensionDefaults).length > 0
    ? { ...NEW_USER_SETTINGS, extensions: extensionDefaults }
    : NEW_USER_SETTINGS;

  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    if (!profileCreationAllowed(registry)) throw httpError(403, 'Creating new profiles is disabled');
    const now = new Date().toISOString();
    const handle = uniqueHandle(registry.users, slugify(displayName));
    if (await userDirectoryExists(handle)) {
      throw httpError(409, 'That profile name is not available');
    }
    const user = {
      id: randomUUID(),
      handle,
      name: displayName,
      role: registry.users.length === 0 ? 'admin' : 'user',
      createdAt: now,
      lastLoginAt: now,
      ...(passwordRecord ? { password: passwordRecord } : {})
    };

    registry.users.push(user);
    await writeRegistry(registry);
    await ensureUserDirectories(user, initialSettings);
    return toPublicUser(user);
  });
}

export async function updateUserPassword(userId, currentPassword, password) {
  // Hash before the lock; verify currentPassword and write inside the same serialized update so concurrent changes cannot both succeed.
  const passwordRecord = password === null ? null : await createPasswordRecord(password);
  return serializeByKey(USERS_FILE, async () => {
    const registry = await readRegistry();
    const user = registry.users.find(item => item.id === userId);
    if (!user) throw httpError(404, 'User not found');
    if (password === null && !user.password) throw httpError(400, 'No password is set');
    if (user.password) {
      if (typeof currentPassword !== 'string' || !currentPassword) {
        throw httpError(400, 'Current password is required');
      }
      if (!(await verifyUserPassword(user, currentPassword))) {
        throw httpError(401, 'Current password is incorrect');
      }
    }
    if (passwordRecord) user.password = passwordRecord;
    else delete user.password;
    const version = Number.isInteger(user.sessionVersion) ? user.sessionVersion : 0;
    user.sessionVersion = version + 1;
    await writeRegistry(registry);
    return user;
  });
}

export async function ensureExistingUsers() {
  const registry = await readRegistry();
  for (const user of registry.users) {
    await ensureUserDirectories(user);
  }
}
