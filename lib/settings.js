import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { assertUserHandle, userRoot } from './paths.js';

export function settingsPath(user) {
  assertUserHandle(user);
  return path.join(userRoot(user), 'settings.json');
}

export async function loadSettings(user) {
  const target = settingsPath(user);
  try {
    const raw = await fs.readFile(target, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export async function saveSettings(user, settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Settings must be an object');
  }
  await writeAtomicFile(settingsPath(user), `${JSON.stringify(settings, null, 2)}\n`);
  return settings;
}
