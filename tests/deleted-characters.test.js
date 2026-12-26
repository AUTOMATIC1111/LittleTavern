import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-deleted-characters-'));
process.env.TAVERN_STORAGE = root;
const characters = await import('../lib/characters.js');
const storage = await import('../lib/storage.js');
const { activeSwipeOf } = await import('../public/message-view.js');
const {
  imageFixture,
  messageFixture,
  roundFixture,
  swipeFixture,
  textSegment
} = await import('./support/message-fixtures.js');

const user = { handle: 'trash-user' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('moves characters to trash and restores them with their chats', async () => {
  await characters.createCharacter(user, { name: 'Hana', description: 'A keeper.' });
  await characters.saveAvatar(user, 'Hana', png);
  const chat = await characters.createChat(user, 'Hana');
  const imageDirectory = path.join(root, 'users', user.handle, 'characters', 'Hana', 'images');
  await fs.mkdir(imageDirectory, { recursive: true });
  await fs.writeFile(path.join(imageDirectory, 'kept.png'), png);

  const deleted = await characters.deleteCharacter(user, 'Hana');
  assert.match(deleted.deleted, /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-Hana$/);
  assert.equal((await characters.listCharacters(user)).some(character => character.id === 'Hana'), false);

  const trash = await characters.listDeletedCharacters(user);
  assert.equal(trash.length, 1);
  const info = trash[0];
  assert.equal(info.id, deleted.deleted);
  assert.equal(info.originalId, 'Hana');
  assert.equal(info.name, 'Hana');
  assert.equal(info.deleted, true);
  assert.equal(info.hasCard, true);
  assert.equal(info.hasAvatar, true);
  assert.equal(info.chatCount, 1);
  assert.ok(Number.isFinite(info.deletedAt));

  assert.deepEqual((await characters.readDeletedAvatar(user, info.id)).data, png);
  const card = await characters.getDeletedCharacterCard(user, info.id);
  assert.equal(card.deleted, true);
  assert.equal(card.description, 'A keeper.');

  const restored = await characters.restoreDeletedCharacter(user, info.id);
  assert.equal(restored.renamed, false);
  assert.equal(restored.previousId, 'Hana');
  assert.equal(restored.character.id, 'Hana');
  assert.equal((await storage.listChats(user, 'Hana')).length, 1);
  assert.deepEqual(await fs.readFile(path.join(root, 'users', user.handle, 'characters', 'Hana', 'images', 'kept.png')), png);
  assert.equal((await characters.listDeletedCharacters(user)).length, 0);
  assert.equal(chat.name, (await storage.listChats(user, 'Hana'))[0].name);
});

test('allocates a new id when restoring onto an existing character and purges records', async () => {
  await characters.createCharacter(user, { name: 'Echo', description: 'First.' });
  await storage.saveChat(user, 'Echo', 'saved', {
    messages: [messageFixture({
      swipes: [swipeFixture({
        speaker: { name: 'Echo' },
        rounds: [roundFixture({ segments: [textSegment('Kept.')] })],
        images: [imageFixture({ id: 'image-1', path: '/images/image-1.png', mime: 'image/png' })]
      })]
    })]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  const deleted = await characters.deleteCharacter(user, 'Echo');
  await characters.createCharacter(user, { name: 'Echo', description: 'Second.' });

  const restored = await characters.restoreDeletedCharacter(user, deleted.deleted);
  assert.equal(restored.renamed, true);
  assert.equal(restored.previousId, 'Echo');
  assert.equal(restored.character.id, 'Echo-2');
  assert.equal(restored.character.description, 'First.');
  assert.equal(activeSwipeOf((await storage.loadChat(user, 'Echo-2', 'saved')).messages[0]).images[0].path, '/images/image-1.png');

  await characters.createCharacter(user, { name: 'Temporary' });
  const trashed = await characters.deleteCharacter(user, 'Temporary');
  assert.equal((await characters.listDeletedCharacters(user)).some(character => character.id === trashed.deleted), true);
  await characters.purgeDeletedCharacter(user, trashed.deleted);
  assert.equal((await characters.listDeletedCharacters(user)).some(character => character.id === trashed.deleted), false);
  await assert.rejects(characters.purgeDeletedCharacter(user, trashed.deleted), error => error.status === 404);
});

test('handles chats-only characters in trash', async () => {
  const directory = path.join(root, 'users', user.handle, 'characters', 'Orphan');
  await fs.mkdir(path.join(directory, 'chats'), { recursive: true });
  await fs.writeFile(path.join(directory, 'chats', 'only.jsonl'), '{}\n');

  const deleted = await characters.deleteCharacter(user, 'Orphan');
  const info = (await characters.listDeletedCharacters(user)).find(character => character.id === deleted.deleted);
  assert.equal(info.hasCard, false);
  assert.equal(info.name, 'Orphan');
  assert.equal(info.chatCount, 1);

  const restored = await characters.restoreDeletedCharacter(user, deleted.deleted);
  assert.equal(restored.character.id, 'Orphan');
  assert.equal(restored.renamed, false);
  assert.equal((await storage.listChats(user, 'Orphan')).length, 1);
});

test('rejects deleted character records with path separators', async () => {
  await characters.createCharacter(user, { name: 'Traversal Target' });
  const slashRecord = '2026-01-01-00-00-00-../../characters/Traversal Target';
  const backslashRecord = '2026-01-01-00-00-00-..\\..\\characters\\Traversal Target';

  await assert.rejects(characters.purgeDeletedCharacter(user, slashRecord), error => error.status === 400);
  await assert.rejects(characters.getDeletedCharacterCard(user, slashRecord), error => error.status === 400);
  await assert.rejects(characters.readDeletedAvatar(user, slashRecord), error => error.status === 400);
  await assert.rejects(characters.restoreDeletedCharacter(user, slashRecord), error => error.status === 400);
  await assert.rejects(characters.purgeDeletedCharacter(user, backslashRecord), error => error.status === 400);

  assert.ok((await characters.listCharacters(user)).some(character => character.id === 'Traversal Target'));
});

test('keeps the original id when deleting a recreated character in the same second', async () => {
  const RealDate = globalThis.Date;
  const fixedTime = RealDate.parse('2026-01-02T03:04:05Z');
  globalThis.Date = class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedTime);
      else super(...args);
    }

    static now() {
      return fixedTime;
    }
  };
  try {
    await characters.createCharacter(user, { name: 'Repeat' });
    const first = await characters.deleteCharacter(user, 'Repeat');
    await characters.createCharacter(user, { name: 'Repeat' });
    const second = await characters.deleteCharacter(user, 'Repeat');

    assert.notEqual(second.deleted, first.deleted);
    const records = await characters.listDeletedCharacters(user);
    assert.equal(records.find(item => item.id === first.deleted).originalId, 'Repeat');
    assert.equal(records.find(item => item.id === second.deleted).originalId, 'Repeat');
  } finally {
    globalThis.Date = RealDate;
  }
});
