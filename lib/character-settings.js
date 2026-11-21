import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { isPlainObject } from './objects.js';
import { charactersRoot } from './paths.js';
import { sanitizeSegment } from './storage.js';
import { serializeByKey } from './serialize.js';

function characterDirectory(user, characterId) {
  return path.join(charactersRoot(user), sanitizeSegment(characterId, 'Character id'));
}

function settingsPath(user, characterId) {
  return path.join(characterDirectory(user, characterId), 'settings.json');
}

async function assertCharacterDirectory(user, characterId) {
  const directory = characterDirectory(user, characterId);
  try {
    const stats = await fs.stat(directory);
    if (!stats.isDirectory()) throw httpError(404, 'Character not found');
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Character not found');
    throw error;
  }
  return directory;
}

async function readSettingsFile(file) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export async function loadCharacterSettings(user, characterId) {
  await assertCharacterDirectory(user, characterId);
  return readSettingsFile(settingsPath(user, characterId));
}

export async function saveCharacterSettings(user, characterId, input) {
  if (!isPlainObject(input)) throw httpError(400, 'Character settings must be an object');
  await assertCharacterDirectory(user, characterId);
  const file = settingsPath(user, characterId);
  await serializeByKey(file, () => writeAtomicFile(file, `${JSON.stringify(input, null, 2)}\n`));
  return input;
}

export async function updateCharacterSettings(user, characterId, mutate) {
  await assertCharacterDirectory(user, characterId);
  const file = settingsPath(user, characterId);
  return serializeByKey(file, async () => {
    const settings = await readSettingsFile(file);
    await mutate(settings);
    if (!isPlainObject(settings)) throw httpError(400, 'Character settings must be an object');
    await writeAtomicFile(file, `${JSON.stringify(settings, null, 2)}\n`);
    return settings;
  });
}
