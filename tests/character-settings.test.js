import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-character-settings-'));
process.env.TAVERN_STORAGE = root;
const characterSettings = await import('../lib/character-settings.js');
const paths = await import('../lib/paths.js');

const user = { handle: 'settings-user' };
const characterId = 'hero';

await fs.mkdir(path.join(paths.charactersRoot(user), characterId), { recursive: true });

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('missing character settings read as an empty object', async () => {
  assert.deepEqual(await characterSettings.loadCharacterSettings(user, characterId), {});
});

test('saves and loads the whole character settings object', async () => {
  const input = { tools: { overrides: { 'group:stats': false } }, extensions: { stats: { score: 3 } } };
  const saved = await characterSettings.saveCharacterSettings(user, characterId, input);
  assert.deepEqual(saved, input);
  assert.deepEqual(await characterSettings.loadCharacterSettings(user, characterId), input);

  const file = path.join(paths.charactersRoot(user), characterId, 'settings.json');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), input);
});

test('updates are serialized and keep each change', async () => {
  await characterSettings.saveCharacterSettings(user, characterId, {});

  await Promise.all([
    characterSettings.updateCharacterSettings(user, characterId, settings => {
      settings.first = true;
    }),
    characterSettings.updateCharacterSettings(user, characterId, settings => {
      settings.second = true;
    })
  ]);

  assert.deepEqual(await characterSettings.loadCharacterSettings(user, characterId), {
    first: true,
    second: true
  });
});

test('rejects invalid character settings', async () => {
  await assert.rejects(characterSettings.saveCharacterSettings(user, characterId, null));
  await assert.rejects(characterSettings.saveCharacterSettings(user, characterId, []));
});

test('rejects missing characters', async () => {
  await assert.rejects(characterSettings.loadCharacterSettings(user, 'missing'), error => error.status === 404);
  await assert.rejects(characterSettings.saveCharacterSettings(user, 'missing', {}), error => error.status === 404);
});
