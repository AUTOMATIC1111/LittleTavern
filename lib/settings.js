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

async function readSettings(user) {
  const target = settingsPath(user);
  try {
    const raw = await fs.readFile(target, 'utf8');
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function writeSettings(user, settings) {
  if (!isPlainObject(settings)) {
    throw new Error('Settings must be an object');
  }
  await writeAtomicFile(settingsPath(user), `${JSON.stringify(settings, null, 2)}\n`);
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
    const settings = await readSettings(user);
    await mutate(settings);
    return writeSettings(user, settings);
  });
}
