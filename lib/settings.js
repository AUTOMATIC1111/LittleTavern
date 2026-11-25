import fs from 'node:fs/promises';
import path from 'node:path';
import { isPlainObject } from './objects.js';
import { writeAtomicFile } from './atomic.js';
import { assertUserHandle, userRoot } from './paths.js';
import { serializeByKey } from './serialize.js';

export function settingsPath(user) {
  assertUserHandle(user);
  return path.join(userRoot(user), 'settings.json');
}

const SETTINGS_CACHE_LIMIT = 32;
const settingsCache = new Map();

function cacheSettings(target, signature, settings) {
  if (settingsCache.size >= SETTINGS_CACHE_LIMIT && !settingsCache.has(target)) {
    settingsCache.delete(settingsCache.keys().next().value);
  }
  settingsCache.set(target, { signature, settings });
}

async function readSettingsFile(target) {
  const raw = await fs.readFile(target, 'utf8');
  const parsed = JSON.parse(raw);
  return isPlainObject(parsed) ? parsed : {};
}

async function readSettings(user, options = {}) {
  const target = settingsPath(user);
  if (options.fresh) {
    try {
      return await readSettingsFile(target);
    } catch (error) {
      if (error.code === 'ENOENT') {
        settingsCache.delete(target);
        return {};
      }
      throw error;
    }
  }
  let stats;
  try {
    stats = await fs.stat(target);
  } catch (error) {
    if (error.code === 'ENOENT') {
      settingsCache.delete(target);
      return {};
    }
    throw error;
  }
  const signature = `${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`;
  const cached = settingsCache.get(target);
  if (cached?.signature === signature) return cached.settings;
  const settings = await readSettingsFile(target);
  cacheSettings(target, signature, settings);
  return settings;
}

async function writeSettings(user, settings) {
  if (!isPlainObject(settings)) {
    throw new Error('Settings must be an object');
  }
  const target = settingsPath(user);
  await writeAtomicFile(target, `${JSON.stringify(settings, null, 2)}\n`);
  settingsCache.delete(target);
  return settings;
}

export async function loadSettings(user) {
  return readSettings(user);
}

export async function saveSettings(user, settings) {
  const key = settingsPath(user);
  return serializeByKey(key, () => writeSettings(user, settings));
}

export async function updateSettings(user, mutate) {
  const key = settingsPath(user);
  return serializeByKey(key, async () => {
    const settings = await readSettings(user, { fresh: true });
    await mutate(settings);
    return writeSettings(user, settings);
  });
}
