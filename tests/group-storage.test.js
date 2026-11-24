import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-group-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const group = await import('../lib/group-chats.js');

const user = { handle: 'alice' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeCard(id, name) {
  const target = path.join(root, 'alice', 'characters', id, 'card.json');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify({ data: { name } }), 'utf8');
}

test('adds participants, creates dummy chats, and keeps references in sync', async () => {
  await writeCard('Alice', 'Alice');
  await writeCard('Bob', 'Bob');
  const created = await storage.saveChat(user, 'Alice', 'round table', {
    header: storage.createChatHeader({ title: 'Round table' }),
    messages: [{ name: 'Alice', is_user: false, mes: 'Hello.' }]
  }, { expectedRevision: null });

  const added = await group.addGroupCharacter(user, 'Alice', 'round table', 'Bob', {
    expectedRevision: created.revision
  });
  assert.equal(typeof added.revision, 'string');
  assert.deepEqual(added.header.chat_metadata.group.characters.map(item => item.id), ['Alice', 'Bob']);
  assert.ok(added.dummyName);

  const bobChats = await group.decorateGroupChats(user, 'Bob', await storage.listChats(user, 'Bob'));
  assert.equal(bobChats.length, 1);
  assert.equal(bobChats[0].groupRef.characterId, 'Alice');
  assert.equal(bobChats[0].groupRef.chatName, 'round table');
  assert.equal(bobChats[0].lastMessage, 'Hello.');
  assert.deepEqual(bobChats[0].groupCharacters.map(item => item.name), ['Alice', 'Bob']);

  const dummy = await storage.loadChat(user, 'Bob', added.dummyName);
  assert.equal(dummy.messages.length, 0);
  assert.equal(group.groupRefMetadata(dummy.header).characterId, 'Alice');

  const target = await group.resolveChatTarget(user, 'Bob', added.dummyName);
  assert.equal(target.characterId, 'Alice');
  assert.equal(target.chatName, 'round table');
  assert.equal(target.source.characterId, 'Bob');
  assert.equal(target.chat.header.chat_metadata.title, 'Round table');

  const renamedDummies = await group.renameGroupChat(user, 'Alice', 'round table', 'new table');
  const renamed = await storage.renameChat(user, 'Alice', 'round table', 'new table');
  assert.equal(renamed.name, 'new table');
  assert.equal(renamedDummies.dummies.length, 1);
  const renamedDummy = await storage.loadChat(user, 'Bob', renamedDummies.dummies[0]);
  assert.equal(group.groupRefMetadata(renamedDummy.header).chatName, 'new table');

  const removed = await group.removeGroupCharacter(user, 'Alice', 'new table', 'Bob');
  assert.equal(removed.removed, true);
  assert.equal(removed.header.chat_metadata.group, undefined);
  assert.deepEqual(await storage.listChats(user, 'Bob'), []);
});

test('deleting through a dummy removes the group and all of its links', async () => {
  await writeCard('Carol', 'Carol');
  await writeCard('Dave', 'Dave');
  const created = await storage.saveChat(user, 'Carol', 'fireside', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Carol', 'fireside', 'Dave', {
    expectedRevision: created.revision
  });

  const deleted = await group.deleteChatAggregate(user, 'Dave', added.dummyName);
  assert.equal(deleted.name, 'fireside');
  assert.equal(deleted.deletedPrimary, true);
  assert.deepEqual(deleted.deletedDummies, [added.dummyName]);
  await assert.rejects(storage.loadChat(user, 'Carol', 'fireside'), storage.ChatNotFoundError);
  assert.deepEqual(await storage.listChats(user, 'Dave'), []);
});

test('removing the viewing participant keeps the primary group chat intact', async () => {
  await writeCard('Erin', 'Erin');
  await writeCard('Frank', 'Frank');
  const created = await storage.saveChat(user, 'Erin', 'campfire', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Erin', 'campfire', 'Frank', {
    expectedRevision: created.revision
  });
  const dummyTarget = await group.resolveChatTarget(user, 'Frank', added.dummyName);

  const removed = await group.removeGroupCharacter(user, dummyTarget.characterId, dummyTarget.chatName, 'Frank');
  assert.equal(removed.removed, true);
  assert.equal(removed.header.chat_metadata.group, undefined);
  assert.deepEqual(await storage.listChats(user, 'Frank'), []);
  const primary = await storage.loadChat(user, 'Erin', 'campfire');
  assert.equal(primary.header.chat_metadata.group, undefined);
});
