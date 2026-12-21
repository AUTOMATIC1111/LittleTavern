import {
  imageFixture,
  messageFixture,
  roundFixture,
  swipeFixture,
  textSegment,
  textMessageFixture
} from './support/message-fixtures.js';
import { encodeChatV2 } from '../public/chat-codec.js';

const serializeChatV2 = chat => encodeChatV2(chat).text;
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
  assert.equal(saved.path, `/images/${saved.id}.png`);

  const fileName = `${saved.id}.png`;
  const stored = await images.readCharacterImage(user, character.id, fileName);
  assert.deepEqual(stored.data, png);
  assert.equal(stored.contentType, 'image/png');

  const directory = path.join(root, 'users', user.handle, 'characters', character.id, 'images');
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

test('prunes deleted chat images that no remaining chat references', async () => {
  const character = await characters.createCharacter(user, { name: 'Prune card' });
  const kept = await images.saveCharacterImage(user, character.id, png);
  const removed = await images.saveCharacterImage(user, character.id, png);
  const mentioned = await images.saveCharacterImage(user, character.id, png);
  const orphan = await images.saveCharacterImage(user, character.id, png);
  const directory = path.join(root, 'users', user.handle, 'characters', character.id, 'images');
  const chats = path.join(root, 'users', user.handle, 'characters', character.id, 'chats');
  await fs.mkdir(chats, { recursive: true });
  await fs.writeFile(path.join(chats, 'kept chat.jsonl'), serializeChatV2({
    header: { chat_metadata: {} },
    messages: [messageFixture({
      swipes: [swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Kept image.')] })],
        images: [imageFixture({ id: kept.id, path: kept.path })]
      })]
    })]
  }), 'utf8');
  await fs.writeFile(path.join(chats, 'mention chat.jsonl'), serializeChatV2({
    header: { chat_metadata: {} },
    messages: [textMessageFixture(`This line mentions ${mentioned.id} without attaching it.`, { speaker: { name: 'Iris' } })]
  }), 'utf8');

  const pruned = await images.pruneCharacterImages(user, character.id, [kept.id, removed.id, mentioned.id]);
  assert.deepEqual(pruned.deleted.sort(), [removed.id, mentioned.id].sort());
  assert.deepEqual((await fs.readdir(directory)).sort(), [`${kept.id}.png`, `${orphan.id}.png`].sort());

  assert.deepEqual((await images.pruneCharacterImages(user, character.id, [])).deleted, []);
  assert.deepEqual((await images.pruneCharacterImages(user, 'missing-character', [kept.id])).deleted, []);
  await characters.deleteCharacter(user, character.id);
});

test('keeps images referenced by another chat in the same character directory', async () => {
  const character = await characters.createCharacter(user, { name: 'Branch card' });
  const saved = await images.saveCharacterImage(user, character.id, png);
  const directory = path.join(root, 'users', user.handle, 'characters', character.id, 'images');
  const chats = path.join(root, 'users', user.handle, 'characters', character.id, 'chats');
  const branch = path.join(chats, 'branch.jsonl');
  await fs.mkdir(chats, { recursive: true });
  await fs.writeFile(branch, serializeChatV2({
    header: { chat_metadata: {} },
    messages: [messageFixture({
      swipes: [swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Branch image.')] })],
        images: [imageFixture({ id: saved.id, path: saved.path })]
      })]
    })]
  }), 'utf8');

  const kept = await images.deleteCharacterImage(user, character.id, saved.id);
  assert.equal(kept.deleted, saved.id);
  assert.equal(kept.kept, true);
  assert.deepEqual((await fs.readdir(directory)), [`${saved.id}.png`]);
  assert.deepEqual((await images.readCharacterImage(user, character.id, `${saved.id}.png`)).data, png);

  await fs.writeFile(branch, serializeChatV2({
    header: { chat_metadata: {} },
    messages: [textMessageFixture('No image.', { speaker: { name: 'Iris' } })]
  }), 'utf8');
  const removed = await images.deleteCharacterImage(user, character.id, saved.id);
  assert.equal(removed.deleted, saved.id);
  assert.equal(removed.found, true);
  assert.equal(removed.kept, false);
  await assert.rejects(images.readCharacterImage(user, character.id, `${saved.id}.png`));

  await characters.deleteCharacter(user, character.id);
});
