import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-group-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const paths = await import('../lib/paths.js');
const group = await import('../lib/group-chats.js');
const index = await import('../lib/group-index.js');
const characters = await import('../lib/characters.js');
const images = await import('../lib/character-images.js');
const { messageDisplayText } = await import('../public/message-view.js');
const {
  canonicalMessages,
  imageFixture,
  messageFixture,
  roundFixture,
  swipeFixture,
  textSegment,
  textMessageFixture
} = await import('./support/message-fixtures.js');

const user = { handle: 'alice' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeCard(id, name) {
  const target = path.join(root, 'users', 'alice', 'characters', id, 'card.json');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify({ data: { name } }), 'utf8');
}

async function createChat(characterId, chatName, messages = [], options = {}) {
  return storage.saveChat(user, characterId, chatName, {
    header: options.header || storage.createChatHeader(),
    messages: canonicalMessages(messages)
  }, { expectedRevision: null });
}

async function participantChats(characterId) {
  return group.mergeGroupChats(user, characterId, await storage.listChats(user, characterId));
}

test('adds participants through the index and creates no pointer chats', async () => {
  await writeCard('Alice', 'Alice');
  await writeCard('Bob', 'Bob');
  const created = await createChat('Alice', 'round table', [textMessageFixture('Hello.', { speaker: { name: 'Alice' } })]);

  const added = await group.addGroupCharacter(user, 'Alice', 'round table', 'Bob', {
    expectedRevision: created.revision
  });
  assert.equal(typeof added.revision, 'string');
  assert.deepEqual(added.header.chat_metadata.group.characters.map(item => item.id), ['Alice', 'Bob']);

  const indexData = await index.readGroupIndex(user);
  assert.deepEqual(indexData.groups, [{
    ownerId: 'Alice',
    chatName: 'round table',
    participants: ['Alice', 'Bob']
  }]);
  assert.deepEqual(await storage.listChatNames(user, 'Bob'), []);

  const bobChats = await participantChats('Bob');
  assert.equal(bobChats.length, 1);
  assert.equal(bobChats[0].name, 'round table');
  assert.equal(bobChats[0].groupRef.characterId, 'Alice');
  assert.equal(bobChats[0].groupRef.chatName, 'round table');
  assert.equal(bobChats[0].lastMessage, 'Hello.');
  assert.deepEqual(bobChats[0].groupCharacters.map(item => item.name), ['Alice', 'Bob']);
  assert.equal(bobChats[0].revision, added.revision);

  const ownerChats = await participantChats('Alice');
  assert.equal(ownerChats.length, 1);
  assert.equal(ownerChats[0].group, true);
  assert.deepEqual(ownerChats[0].groupCharacters.map(item => item.name), ['Alice', 'Bob']);
});

test('renames the owner chat and updates participant rows', async () => {
  await writeCard('Ren', 'Ren');
  await writeCard('Sam', 'Sam');
  const created = await createChat('Ren', 'old table');
  await group.addGroupCharacter(user, 'Ren', 'old table', 'Sam', {
    expectedRevision: created.revision
  });

  const renamed = await group.renameGroupChat(user, 'Ren', 'old table', 'new table');
  assert.equal(renamed.chat.name, 'new table');

  const indexData = await index.readGroupIndex(user);
  assert.deepEqual(indexData.groups.find(entry => entry.ownerId === 'Ren'), {
    ownerId: 'Ren',
    chatName: 'new table',
    participants: ['Ren', 'Sam']
  });

  const samChats = await participantChats('Sam');
  assert.equal(samChats.length, 1);
  assert.equal(samChats[0].name, 'new table');
  assert.equal(samChats[0].groupRef.chatName, 'new table');
});

test('checks revisions when adding and removing participants', async () => {
  await writeCard('Irisa', 'Irisa');
  await writeCard('Juno', 'Juno');
  const created = await createChat('Irisa', 'already there');
  const added = await group.addGroupCharacter(user, 'Irisa', 'already there', 'Juno', {
    expectedRevision: created.revision
  });

  await assert.rejects(
    group.addGroupCharacter(user, 'Irisa', 'already there', 'Juno', { expectedRevision: created.revision }),
    error => error.name === 'RevisionConflictError'
  );
  const noop = await group.addGroupCharacter(user, 'Irisa', 'already there', 'Juno', {
    expectedRevision: added.revision
  });
  assert.equal(noop.revision, added.revision);

  await assert.rejects(
    group.removeGroupCharacter(user, 'Irisa', 'already there', 'Juno', { expectedRevision: created.revision }),
    error => error.name === 'RevisionConflictError'
  );
  const removed = await group.removeGroupCharacter(user, 'Irisa', 'already there', 'Juno', {
    expectedRevision: added.revision
  });
  assert.equal(removed.removed, true);
  assert.equal(removed.header.chat_metadata.group, undefined);
  assert.deepEqual((await index.readGroupIndex(user)).groups.filter(entry => entry.ownerId === 'Irisa'), []);
  assert.deepEqual(await participantChats('Juno'), []);
});

test('archiving hides the group from participants and restoring brings it back', async () => {
  await writeCard('Nina', 'Nina');
  await writeCard('Omar', 'Omar');
  const created = await createChat('Nina', 'meadow', [textMessageFixture('Welcome.', { speaker: { name: 'Nina' } })]);
  await group.addGroupCharacter(user, 'Nina', 'meadow', 'Omar', {
    expectedRevision: created.revision
  });

  const archived = await group.archiveChatAggregate(user, 'Nina', 'meadow');
  assert.equal(archived.archivedName, 'meadow');
  await assert.rejects(storage.loadChat(user, 'Nina', 'meadow'), storage.ChatNotFoundError);
  assert.deepEqual(await participantChats('Omar'), []);
  assert.deepEqual((await index.readGroupIndex(user)).groups.filter(entry => entry.ownerId === 'Nina'), []);
  assert.deepEqual((await storage.listArchivedChats(user, 'Nina')).map(chat => chat.name), ['meadow']);

  const restored = await group.restoreArchivedChatAggregate(user, 'Nina', 'meadow');
  assert.equal(restored.name, 'meadow');
  const omarChats = await participantChats('Omar');
  assert.equal(omarChats.length, 1);
  assert.equal(omarChats[0].groupRef.chatName, 'meadow');
  assert.equal(messageDisplayText((await storage.loadChat(user, 'Nina', 'meadow')).messages[0]), 'Welcome.');
});

test('permanently deleting an archived group removes its entry and images', async () => {
  await writeCard('Pia', 'Pia');
  await writeCard('Quinn', 'Quinn');
  const image = await images.saveCharacterImage(user, 'Pia', png);
  const created = await createChat('Pia', 'harvest', [messageFixture({
    swipes: [swipeFixture({
      speaker: { name: 'Pia' },
      rounds: [roundFixture({ segments: [textSegment('Picture.')] })],
      images: [imageFixture({ id: image.id, path: image.path })]
    })]
  })]);
  await group.addGroupCharacter(user, 'Pia', 'harvest', 'Quinn', {
    expectedRevision: created.revision
  });
  await group.archiveChatAggregate(user, 'Pia', 'harvest');

  const deleted = await group.deleteArchivedChatAggregate(user, 'Pia', 'harvest');
  assert.equal(deleted.name, 'harvest');
  assert.deepEqual(deleted.deletedImages, [image.id]);
  assert.deepEqual(await storage.listArchivedChats(user, 'Pia'), []);
  assert.deepEqual(await participantChats('Quinn'), []);
  assert.deepEqual((await index.readGroupIndex(user)).groups.filter(entry => entry.ownerId === 'Pia'), []);
});

test('removing a participant without deleting the host chat', async () => {
  await writeCard('Erin', 'Erin');
  await writeCard('Frank', 'Frank');
  const created = await createChat('Erin', 'campfire');
  await group.addGroupCharacter(user, 'Erin', 'campfire', 'Frank', {
    expectedRevision: created.revision
  });

  const removed = await group.removeGroupCharacter(user, 'Erin', 'campfire', 'Frank');
  assert.equal(removed.removed, true);
  assert.equal(removed.header.chat_metadata.group, undefined);
  assert.deepEqual(await participantChats('Frank'), []);
  const primary = await storage.loadChat(user, 'Erin', 'campfire');
  assert.equal(primary.header.chat_metadata.group, undefined);
});

test('verifies index entries against the host roster', async () => {
  await writeCard('Dara', 'Dara');
  await writeCard('Ewan', 'Ewan');
  const created = await createChat('Dara', 'stale pointers');
  await group.addGroupCharacter(user, 'Dara', 'stale pointers', 'Ewan', {
    expectedRevision: created.revision
  });

  const primary = await storage.loadChat(user, 'Dara', 'stale pointers');
  primary.header.chat_metadata.group = {
    characters: [{ id: 'Dara', name: 'Dara' }]
  };
  const saved = await storage.saveChat(user, 'Dara', 'stale pointers', {
    header: primary.header,
    messages: primary.messages
  }, { expectedRevision: primary.revision });
  assert.equal(typeof saved.revision, 'string');

  assert.deepEqual(await participantChats('Ewan'), []);

  const stale = await index.readGroupIndex(user);
  assert.ok(stale.groups.some(entry => entry.ownerId === 'Dara' && entry.participants.includes('Ewan')));
});

test('rebuilds the index from existing group chat headers', async () => {
  await writeCard('Nora', 'Nora');
  await writeCard('Owen', 'Owen');
  await createChat('Nora', 'haunted', [], {
    header: storage.createChatHeader({
      group: {
        characters: [
          { id: 'Nora', name: 'Nora' },
          { id: 'Owen', name: 'Owen' }
        ]
      }
    })
  });

  await fs.rm(path.join(root, 'users', user.handle, 'groups.json'), { force: true });
  const owenChats = await participantChats('Owen');
  assert.equal(owenChats.length, 1);
  assert.equal(owenChats[0].name, 'haunted');
  assert.equal(owenChats[0].groupRef.characterId, 'Nora');
});

test('lists chats carrying removed group_ref metadata normally', async () => {
  await writeCard('Legacy', 'Legacy');
  await writeCard('Legacy Viewer', 'Legacy Viewer');
  await storage.saveChat(user, 'Legacy Viewer', 'legacy pointer', {
    header: storage.createChatHeader({
      group_ref: { characterId: 'Legacy', chatName: 'original', characterName: 'Legacy' }
    }),
    messages: []
  }, { expectedRevision: null });

  assert.deepEqual((await storage.listChats(user, 'Legacy Viewer')).map(chat => chat.name), ['legacy pointer']);
  assert.deepEqual(await storage.listChatNames(user, 'Legacy Viewer'), ['legacy pointer']);
});

test('hides groups while the owner is in trash and reindexes on restore', async () => {
  await writeCard('Owner', 'Owner');
  await writeCard('Viewer', 'Viewer');
  const created = await createChat('Owner', 'orphan room', [textMessageFixture('Hello.', { speaker: { name: 'Owner' } })]);
  await group.addGroupCharacter(user, 'Owner', 'orphan room', 'Viewer', {
    expectedRevision: created.revision
  });

  const deleted = await characters.deleteCharacter(user, 'Owner');
  assert.deepEqual(await participantChats('Viewer'), []);

  const restored = await characters.restoreDeletedCharacter(user, deleted.deleted);
  await group.syncCharacterGroups(user, restored.character.id);
  const viewerChats = await participantChats('Viewer');
  assert.equal(viewerChats.length, 1);
  assert.equal(viewerChats[0].groupRef.characterId, restored.character.id);
  assert.equal(viewerChats[0].groupRef.chatName, 'orphan room');
});

test('filters participants whose character no longer exists', async () => {
  await writeCard('Nora', 'Nora');
  await writeCard('Olga', 'Olga');
  await createChat('Nora', 'lost member', [], {
    header: storage.createChatHeader({
      group: {
        characters: [
          { id: 'Nora', name: 'Nora' },
          { id: 'Missing', name: 'Nina' },
          { id: 'Olga', name: 'Olga' }
        ]
      }
    })
  });
  await fs.rm(path.join(root, 'users', user.handle, 'groups.json'), { force: true });

  const chats = await participantChats('Olga');
  assert.equal(chats.length, 1);
  assert.deepEqual(chats[0].groupCharacters.map(item => item.id), ['Nora', 'Olga']);
});

test('keeps synthetic group names within the chat name limit', async () => {
  await writeCard('Longowner', 'Longowner');
  await writeCard('Longguest', 'Longguest');
  const longName = 'x'.repeat(100);
  const created = await createChat('Longowner', longName);
  await createChat('Longguest', longName);
  await group.addGroupCharacter(user, 'Longowner', longName, 'Longguest', {
    expectedRevision: created.revision
  });

  const chats = await participantChats('Longguest');
  assert.equal(chats.length, 2);
  const groupChat = chats.find(chat => chat.groupRef);
  assert.ok(groupChat);
  assert.ok(groupChat.name.length <= paths.MAX_CHAT_NAME_LENGTH);
  assert.notEqual(groupChat.name, longName);
});

test('removes a purged participant from the host and the index', async () => {
  await writeCard('Kara', 'Kara');
  await writeCard('Liam', 'Liam');
  await writeCard('Mona', 'Mona');
  const created = await createChat('Kara', 'stale delete');
  const withLiam = await group.addGroupCharacter(user, 'Kara', 'stale delete', 'Liam', {
    expectedRevision: created.revision
  });
  const withMona = await group.addGroupCharacter(user, 'Kara', 'stale delete', 'Mona', {
    expectedRevision: withLiam.revision
  });

  const cleanup = await group.removeCharacterFromGroups(user, 'Liam');
  assert.equal(cleanup.updated, 1);
  assert.equal(cleanup.removed, 0);

  const primary = await storage.loadChat(user, 'Kara', 'stale delete');
  assert.deepEqual(primary.header.chat_metadata.group.characters.map(item => item.id), ['Kara', 'Mona']);
  const monaChats = await participantChats('Mona');
  assert.equal(monaChats.length, 1);
  assert.equal(monaChats[0].groupRef.chatName, 'stale delete');
  assert.ok(withMona.revision);
});

test('drops entries owned by a purged character', async () => {
  await writeCard('Carol', 'Carol');
  await writeCard('Dave', 'Dave');
  const created = await createChat('Carol', 'purge camp');
  await group.addGroupCharacter(user, 'Carol', 'purge camp', 'Dave', {
    expectedRevision: created.revision
  });

  const cleanup = await group.removeCharacterFromGroups(user, 'Carol');
  assert.equal(cleanup.removed, 1);
  assert.deepEqual(await participantChats('Dave'), []);
  assert.deepEqual((await index.readGroupIndex(user)).groups.filter(entry => entry.ownerId === 'Carol'), []);
});

test('rejects adding a missing character without creating a directory', async () => {
  await writeCard('Helen', 'Helen');
  const created = await createChat('Helen', 'empty room');
  await assert.rejects(
    group.addGroupCharacter(user, 'Helen', 'empty room', 'Ghost', { expectedRevision: created.revision }),
    /Character not found/
  );
  await assert.rejects(fs.access(path.join(root, 'users', 'alice', 'characters', 'Ghost')), { code: 'ENOENT' });
});

test('editing a participant card leaves the host chat untouched', async () => {
  await writeCard('Ivan', 'Ivan');
  await writeCard('June', 'June');
  const cardFile = path.join(root, 'users', 'alice', 'characters', 'June', 'card.json');
  await fs.writeFile(cardFile, JSON.stringify({ data: { name: 'June', first_mes: 'Old hello.' } }), 'utf8');
  const created = await createChat('Ivan', 'workbench');
  await group.addGroupCharacter(user, 'Ivan', 'workbench', 'June', {
    expectedRevision: created.revision
  });

  await characters.updateCharacter(user, 'June', { name: 'June', first_mes: 'New hello.' });

  const host = await storage.loadChat(user, 'Ivan', 'workbench');
  assert.equal(host.messages.length, 0);
  assert.deepEqual(await storage.listChatNames(user, 'June'), []);
});

test('rebuilds the index when an owner listing finds a missing entry', async () => {
  await writeCard('Rhea', 'Rhea');
  await writeCard('Seth', 'Seth');
  await createChat('Rhea', 'lost hall', [], {
    header: storage.createChatHeader({
      group: {
        characters: [
          { id: 'Rhea', name: 'Rhea' },
          { id: 'Seth', name: 'Seth' }
        ]
      }
    })
  });
  await index.removeGroupEntry(user, 'Rhea', 'lost hall');

  assert.deepEqual(await participantChats('Seth'), []);

  const ownerRows = await participantChats('Rhea');
  assert.equal(ownerRows.length, 1);
  assert.equal(ownerRows[0].group, true);
  assert.equal(Object.hasOwn(ownerRows[0], 'groupRoster'), false);

  const sethRows = await participantChats('Seth');
  assert.equal(sethRows.length, 1);
  assert.equal(sethRows[0].groupRef.chatName, 'lost hall');
  assert.equal(Object.hasOwn(sethRows[0], 'groupRoster'), false);
  assert.equal(
    (await index.readGroupIndex(user)).groups.some(entry => entry.ownerId === 'Rhea' && entry.chatName === 'lost hall'),
    true
  );
});

test('keeps the group indexed when a rename cannot move its data sidecar', async () => {
  await writeCard('Tyra', 'Tyra');
  await writeCard('Ugo', 'Ugo');
  const created = await createChat('Tyra', 'old room');
  await group.addGroupCharacter(user, 'Tyra', 'old room', 'Ugo', {
    expectedRevision: created.revision
  });
  await storage.saveChatData(user, 'Tyra', 'old room', { probe: true });
  const blocker = path.join(root, 'users', 'alice', 'characters', 'Tyra', 'chat-data', 'new room.json');
  await fs.mkdir(blocker, { recursive: true });
  await fs.writeFile(path.join(blocker, 'keep.txt'), 'x', 'utf8');
  try {
    await assert.rejects(group.renameGroupChat(user, 'Tyra', 'old room', 'new room'));
    assert.deepEqual(await storage.listChatNames(user, 'Tyra'), ['old room']);
    const entries = (await index.readGroupIndex(user)).groups.filter(entry => entry.ownerId === 'Tyra');
    assert.deepEqual(entries.map(entry => entry.chatName), ['old room']);
    const ugoRows = await participantChats('Ugo');
    assert.equal(ugoRows.some(row => row.groupRef?.chatName === 'old room'), true);
  } finally {
    await fs.rm(blocker, { recursive: true, force: true });
  }
});

test('gives two hosts with the same group name distinct participant rows', async () => {
  await writeCard('Vera', 'Vera');
  await writeCard('Wade', 'Wade');
  await writeCard('Xena', 'Xena');
  const vera = await createChat('Vera', 'same hall', [], {
    header: storage.createChatHeader({
      group: {
        characters: [
          { id: 'Vera', name: 'Vera' },
          { id: 'Xena', name: 'Xena' }
        ]
      }
    })
  });
  await group.registerGroupChat(user, 'Vera', 'same hall', vera.header);
  const wade = await createChat('Wade', 'same hall', [], {
    header: storage.createChatHeader({
      group: {
        characters: [
          { id: 'Wade', name: 'Wade' },
          { id: 'Xena', name: 'Xena' }
        ]
      }
    })
  });
  await group.registerGroupChat(user, 'Wade', 'same hall', wade.header);

  const rows = await participantChats('Xena');
  const nameByOwner = new Map(rows.map(row => [row.groupRef.characterId, row.name]));
  assert.equal(nameByOwner.get('Vera'), 'same hall');
  assert.equal(nameByOwner.get('Wade'), 'same hall 2');
  assert.deepEqual([...new Set(rows.map(row => row.groupRef.chatName))], ['same hall']);
});
