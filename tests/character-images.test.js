import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-character-images-'));
process.env.TAVERN_STORAGE = root;
const characters = await import('../lib/characters.js');
const images = await import('../lib/character-images.js');

const user = { handle: 'image-card-user' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('stores, serves, restores, and deletes images under the character directory', async () => {
  const character = await characters.createCharacter(user, { name: 'Image card' });
  const saved = await images.saveCharacterImage(user, character.id, png);
  assert.ok(saved.id);
  assert.equal(saved.mime, 'image/png');
  assert.equal(saved.url, `/api/characters/${encodeURIComponent(character.id)}/images/${saved.id}.png`);

  const fileName = `${saved.id}.png`;
  const stored = await images.readCharacterImage(user, character.id, fileName);
  assert.deepEqual(stored.data, png);
  assert.equal(stored.contentType, 'image/png');

  const directory = path.join(root, user.handle, 'characters', 'imagegen', 'chats', character.id);
  const files = await fs.readdir(directory);
  assert.deepEqual(files, [fileName]);

  const removed = await images.deleteCharacterImage(user, character.id, saved.id);
  assert.equal(removed.deleted, saved.id);
  await assert.rejects(
    images.readCharacterImage(user, character.id, fileName)
  );

  const restored = await images.saveCharacterImage(user, character.id, png, saved.id);
  assert.equal(restored.id, saved.id);
  assert.deepEqual((await images.readCharacterImage(user, character.id, fileName)).data, png);

  await characters.deleteCharacter(user, character.id);
  await assert.rejects(
    fs.access(directory)
  );
});

test('rejects images for missing characters and unsupported data', async () => {
  const character = await characters.createCharacter(user, { name: 'Image card two' });
  await assert.rejects(
    images.saveCharacterImage(user, 'missing-character', png),
    error => error.status === 404 && error.message === 'Character not found'
  );
  await assert.rejects(
    images.saveCharacterImage(user, character.id, Buffer.from('not an image')),
    error => error.status === 400
  );
  await assert.rejects(
    images.saveCharacterImage(user, character.id, png, '../unsafe'),
    error => error.status === 400
  );
  await characters.deleteCharacter(user, character.id);
  await assert.rejects(
    characters.deleteCharacter(user, character.id),
    error => error.status === 404 && error.message === 'Character not found'
  );
});
