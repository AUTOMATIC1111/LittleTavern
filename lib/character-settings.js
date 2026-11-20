import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { isPlainObject } from './objects.js';
import { charactersRoot } from './paths.js';
import { sanitizeSegment } from './storage.js';

const queues = new Map();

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

function withQueue(key, task) {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tracked = run.then(() => undefined, () => undefined).finally(() => {
    if (queues.get(key) === tracked) queues.delete(key);
  });
  queues.set(key, tracked);
  return run;
}

export async function loadCharacterSettings(user, characterId) {
  await assertCharacterDirectory(user, characterId);
  return readSettingsFile(settingsPath(user, characterId));
}

export async function saveCharacterSettings(user, characterId, input) {
  if (!isPlainObject(input)) throw httpError(400, 'Character settings must be an object');
  await assertCharacterDirectory(user, characterId);
  const file = settingsPath(user, characterId);
  await withQueue(file, () => writeAtomicFile(file, `${JSON.stringify(input, null, 2)}\n`));
  return input;
}

export async function updateCharacterSettings(user, characterId, mutate) {
  await assertCharacterDirectory(user, characterId);
  const file = settingsPath(user, characterId);
  return withQueue(file, async () => {
    const settings = await readSettingsFile(file);
    await mutate(settings);
    if (!isPlainObject(settings)) throw httpError(400, 'Character settings must be an object');
    await writeAtomicFile(file, `${JSON.stringify(settings, null, 2)}\n`);
    return settings;
  });
}
