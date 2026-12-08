import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-group-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const group = await import('../lib/group-chats.js');
const characters = await import('../lib/characters.js');
const images = await import('../lib/character-images.js');

const user = { handle: 'alice' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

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
  assert.equal(group.groupRefMetadata(dummy.header).characterName, 'Alice');

  const target = await group.resolveChatTarget(user, 'Bob', added.dummyName, { withChat: true });
  assert.equal(target.characterId, 'Alice');
  assert.equal(target.chatName, 'round table');
  assert.equal(target.source.characterId, 'Bob');
  assert.equal(target.chat.header.chat_metadata.title, 'Round table');

  const idsOnly = await group.resolveChatTarget(user, 'Bob', added.dummyName);
  assert.equal(idsOnly.characterId, 'Alice');
  assert.equal(idsOnly.chatName, 'round table');
  assert.equal(idsOnly.chat, null);

  const renamed = await group.renameGroupChat(user, 'Alice', 'round table', 'new table');
  assert.equal(renamed.chat.name, 'new table');
  assert.equal(renamed.dummies.length, 1);
  const renamedDummy = await storage.loadChat(user, 'Bob', renamed.dummies[0]);
  assert.equal(group.groupRefMetadata(renamedDummy.header).chatName, 'new table');
  assert.equal(group.groupRefMetadata(renamedDummy.header).characterName, 'Alice');

  const removed = await group.removeGroupCharacter(user, 'Alice', 'new table', 'Bob');
  assert.equal(removed.removed, true);
  assert.equal(removed.header.chat_metadata.group, undefined);
  assert.deepEqual(await storage.listChats(user, 'Bob'), []);
});

test('rolls back a dummy filename when its ref update fails', async () => {
  await writeCard('Sable', 'Sable');
  await writeCard('Tarin', 'Tarin');
  const created = await storage.saveChat(user, 'Sable', 'old table', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Sable', 'old table', 'Tarin', {
    expectedRevision: created.revision
  });
  const dummyPath = storage.chatFilePath(user, 'Tarin', added.dummyName);
  await fs.chmod(dummyPath, 0o444);
  try {
    await assert.rejects(group.renameGroupChat(user, 'Sable', 'old table', 'new table'));
  } finally {
    await fs.chmod(dummyPath, 0o666).catch(() => {});
    await fs.chmod(storage.chatFilePath(user, 'Tarin', 'new table'), 0o666).catch(() => {});
  }

  assert.deepEqual(await storage.listChatNames(user, 'Tarin'), ['old table']);
  const dummy = await storage.loadChat(user, 'Tarin', 'old table');
  assert.equal(group.groupRefMetadata(dummy.header).chatName, 'old table');
  await assert.rejects(storage.loadChat(user, 'Tarin', 'new table'), storage.ChatNotFoundError);
  const primary = await storage.loadChat(user, 'Sable', 'old table');
  assert.equal(primary.header.chat_metadata.group.characters.length, 2);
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

test('archiving a group chat hides its links and restores them', async () => {
  await writeCard('Nina', 'Nina');
  await writeCard('Omar', 'Omar');
  const created = await storage.saveChat(user, 'Nina', 'meadow', {
    header: storage.createChatHeader(),
    messages: [{ name: 'Nina', is_user: false, mes: 'Welcome.', extra: {} }]
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Nina', 'meadow', 'Omar', {
    expectedRevision: created.revision
  });

  const archived = await group.archiveChatAggregate(user, 'Omar', added.dummyName);
  assert.equal(archived.characterId, 'Nina');
  await assert.rejects(storage.loadChat(user, 'Nina', 'meadow'), storage.ChatNotFoundError);
  assert.deepEqual(await group.decorateGroupChats(user, 'Omar', await storage.listChats(user, 'Omar')), []);
  assert.deepEqual(await storage.listChats(user, 'Nina'), []);
  assert.deepEqual((await storage.listArchivedChats(user, 'Nina')).map(chat => chat.name), ['meadow']);

  const restored = await group.restoreArchivedChatAggregate(user, 'Nina', 'meadow');
  assert.equal(restored.name, 'meadow');
  assert.deepEqual(await storage.listArchivedChats(user, 'Nina'), []);
  const omarChats = await group.decorateGroupChats(user, 'Omar', await storage.listChats(user, 'Omar'));
  assert.equal(omarChats.length, 1);
  assert.equal(omarChats[0].groupRef.chatName, 'meadow');
  assert.equal((await storage.loadChat(user, 'Nina', 'meadow')).messages[0].mes, 'Welcome.');
});

test('permanently deleting an archived group chat removes its links and images', async () => {
  await writeCard('Pia', 'Pia');
  await writeCard('Quinn', 'Quinn');
  const image = await images.saveCharacterImage(user, 'Pia', png);
  const created = await storage.saveChat(user, 'Pia', 'harvest', {
    header: storage.createChatHeader(),
    messages: [{
      name: 'Pia',
      is_user: false,
      mes: 'Picture.',
      extra: { images: [{ id: image.id, path: image.path }] }
    }]
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Pia', 'harvest', 'Quinn', {
    expectedRevision: created.revision
  });
  await group.archiveChatAggregate(user, 'Pia', 'harvest');

  const deleted = await group.deleteArchivedChatAggregate(user, 'Pia', 'harvest');
  assert.equal(deleted.name, 'harvest');
  assert.deepEqual(deleted.deletedDummies, [added.dummyName]);
  assert.deepEqual(deleted.deletedImages, [image.id]);
  assert.deepEqual(await storage.listArchivedChats(user, 'Pia'), []);
  assert.deepEqual(await storage.listChats(user, 'Quinn'), []);
});

test('deleting a group chat prunes only the images it referenced', async () => {
  await writeCard('Gale', 'Gale');
  await writeCard('Hana', 'Hana');
  const saved = await images.saveCharacterImage(user, 'Gale', png);
  const created = await storage.saveChat(user, 'Gale', 'windy', {
    header: storage.createChatHeader(),
    messages: [{
      name: 'Gale',
      is_user: false,
      mes: 'Picture.',
      extra: { images: [{ id: saved.id, path: saved.path }] }
    }]
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Gale', 'windy', 'Hana', {
    expectedRevision: created.revision
  });

  const deleted = await group.deleteChatAggregate(user, 'Hana', added.dummyName);
  assert.deepEqual(deleted.deletedImages, [saved.id]);
  const directory = path.join(root, user.handle, 'characters', 'Gale', 'images');
  assert.deepEqual(await fs.readdir(directory), []);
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

test('deletes only the dummy when its participant was removed from the group', async () => {
  await writeCard('Kara', 'Kara');
  await writeCard('Liam', 'Liam');
  await writeCard('Mona', 'Mona');
  const created = await storage.saveChat(user, 'Kara', 'stale delete', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const withLiam = await group.addGroupCharacter(user, 'Kara', 'stale delete', 'Liam', {
    expectedRevision: created.revision
  });
  const withMona = await group.addGroupCharacter(user, 'Kara', 'stale delete', 'Mona', {
    expectedRevision: withLiam.revision
  });

  const primary = await storage.loadChat(user, 'Kara', 'stale delete');
  primary.header.chat_metadata.group = {
    characters: [
      { id: 'Kara', name: 'Kara' },
      { id: 'Mona', name: 'Mona' }
    ]
  };
  await storage.saveChat(user, 'Kara', 'stale delete', {
    header: primary.header,
    messages: primary.messages
  }, { expectedRevision: primary.revision });

  const deleted = await group.deleteChatAggregate(user, 'Liam', withLiam.dummyName);
  assert.equal(deleted.deletedPrimary, false);
  assert.deepEqual(await storage.listChatNames(user, 'Liam'), []);

  const primaryAfter = await storage.loadChat(user, 'Kara', 'stale delete');
  assert.ok(primaryAfter.header.chat_metadata.group.characters.some(participant => participant.id === 'Mona'));
  const monaChats = await group.decorateGroupChats(user, 'Mona', await storage.listChats(user, 'Mona'));
  assert.equal(monaChats.length, 1);
  assert.equal(withMona.dummyName, monaChats[0].name);
});

test('reuses an orphaned dummy when adding the same participant again', async () => {
  await writeCard('Gale', 'Gale');
  await writeCard('Hale', 'Hale');
  const created = await storage.saveChat(user, 'Gale', 'orphan dupe', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Gale', 'orphan dupe', 'Hale', {
    expectedRevision: created.revision
  });

  const primary = await storage.loadChat(user, 'Gale', 'orphan dupe');
  primary.header.chat_metadata.group = { characters: [{ id: 'Gale', name: 'Gale' }] };
  const orphaned = await storage.saveChat(user, 'Gale', 'orphan dupe', {
    header: primary.header,
    messages: primary.messages
  }, { expectedRevision: primary.revision });

  const readded = await group.addGroupCharacter(user, 'Gale', 'orphan dupe', 'Hale', {
    expectedRevision: orphaned.revision
  });
  assert.equal(readded.dummyName, added.dummyName);
  assert.deepEqual(await storage.listChatNames(user, 'Hale'), [added.dummyName]);
});

test('checks the revision when the participant is already in the group', async () => {
  await writeCard('Irisa', 'Irisa');
  await writeCard('Juno', 'Juno');
  const created = await storage.saveChat(user, 'Irisa', 'already there', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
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
  assert.equal(noop.dummyName, null);
  assert.equal(noop.revision, added.revision);
});

test('hides and rejects stale dummy pointers for removed participants', async () => {
  await writeCard('Dara', 'Dara');
  await writeCard('Ewan', 'Ewan');
  await writeCard('Fenn', 'Fenn');
  const created = await storage.saveChat(user, 'Dara', 'stale pointers', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const withEwan = await group.addGroupCharacter(user, 'Dara', 'stale pointers', 'Ewan', {
    expectedRevision: created.revision
  });
  const withFenn = await group.addGroupCharacter(user, 'Dara', 'stale pointers', 'Fenn', {
    expectedRevision: withEwan.revision
  });

  const primary = await storage.loadChat(user, 'Dara', 'stale pointers');
  primary.header.chat_metadata.group = {
    characters: [
      { id: 'Dara', name: 'Dara' },
      { id: 'Fenn', name: 'Fenn' }
    ]
  };
  await storage.saveChat(user, 'Dara', 'stale pointers', {
    header: primary.header,
    messages: primary.messages
  }, { expectedRevision: primary.revision });

  assert.deepEqual(await storage.listChatNames(user, 'Ewan'), [withEwan.dummyName]);
  await assert.rejects(
    group.resolveChatTarget(user, 'Ewan', withEwan.dummyName),
    error => error.status === 404
  );
  assert.deepEqual(await group.decorateGroupChats(user, 'Ewan', await storage.listChats(user, 'Ewan')), []);
  const fennChats = await group.decorateGroupChats(user, 'Fenn', await storage.listChats(user, 'Fenn'));
  assert.equal(fennChats.length, 1);
  assert.equal(await group.resolveChatOwner(user, 'Fenn', withFenn.dummyName), 'Dara');
  await assert.rejects(
    group.resolveChatOwner(user, 'Ewan', withEwan.dummyName),
    error => error.status === 404
  );

  const solo = await storage.loadChat(user, 'Dara', 'stale pointers');
  delete solo.header.chat_metadata.group;
  await storage.saveChat(user, 'Dara', 'stale pointers', {
    header: solo.header,
    messages: solo.messages
  }, { expectedRevision: solo.revision });

  await assert.rejects(
    group.resolveChatTarget(user, 'Fenn', withFenn.dummyName),
    error => error.status === 404
  );
  await assert.rejects(
    group.resolveChatOwner(user, 'Fenn', withFenn.dummyName),
    error => error.status === 404
  );
  assert.deepEqual(await group.decorateGroupChats(user, 'Fenn', await storage.listChats(user, 'Fenn')), []);
});

test('rejects removing a participant with a stale revision', async () => {
  await writeCard('Quinn', 'Quinn');
  await writeCard('Rhea', 'Rhea');
  const created = await storage.saveChat(user, 'Quinn', 'stale room', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Quinn', 'stale room', 'Rhea', {
    expectedRevision: created.revision
  });

  await assert.rejects(
    group.removeGroupCharacter(user, 'Quinn', 'stale room', 'Rhea', { expectedRevision: created.revision }),
    error => error.name === 'RevisionConflictError'
  );
  const current = await group.primaryGroupInfo(user, 'Quinn', 'stale room');
  assert.ok(current.group.characters.some(participant => participant.id === 'Rhea'));

  await group.removeGroupCharacter(user, 'Quinn', 'stale room', 'Rhea', { expectedRevision: added.revision });
  const after = await storage.loadChat(user, 'Quinn', 'stale room');
  assert.equal(after.header.chat_metadata.group, undefined);
});

test('rejects adding a missing character without creating a directory', async () => {
  await writeCard('Helen', 'Helen');
  const created = await storage.saveChat(user, 'Helen', 'empty room', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  await assert.rejects(
    group.addGroupCharacter(user, 'Helen', 'empty room', 'Ghost', { expectedRevision: created.revision }),
    /Character not found/
  );
  await assert.rejects(fs.access(path.join(root, 'alice', 'characters', 'Ghost')), { code: 'ENOENT' });
});

test('skips dummies for missing participants when linking a group header', async () => {
  await writeCard('Nora', 'Nora');
  await writeCard('Owen', 'Owen');
  const header = storage.createChatHeader({
    group: {
      characters: [
        { id: 'Nora', name: 'Nora' },
        { id: 'Owen', name: 'Owen' },
        { id: 'Phantom', name: 'Phantom' }
      ]
    }
  });
  const created = await storage.saveChat(user, 'Nora', 'haunted', {
    header,
    messages: []
  }, { expectedRevision: null });

  const linked = await group.ensureGroupDummies(user, 'Nora', 'haunted', created.header);
  assert.deepEqual(linked, ['Owen']);
  assert.deepEqual((await storage.listChats(user, 'Owen')).map(chat => chat.name), ['haunted']);
  await assert.rejects(fs.access(path.join(root, 'alice', 'characters', 'Phantom')), { code: 'ENOENT' });
});

test('hides group dummy chats while the owner character is in trash', async () => {
  await writeCard('Owner', 'Owner');
  await writeCard('Viewer', 'Viewer');
  const created = await storage.saveChat(user, 'Owner', 'orphan room', {
    header: storage.createChatHeader(),
    messages: [{ name: 'Owner', is_user: false, mes: 'Hello.' }]
  }, { expectedRevision: null });
  await group.addGroupCharacter(user, 'Owner', 'orphan room', 'Viewer', {
    expectedRevision: created.revision
  });

  const deleted = await characters.deleteCharacter(user, 'Owner');
  const hidden = await group.decorateGroupChats(user, 'Viewer', await storage.listChats(user, 'Viewer'));
  assert.deepEqual(hidden, []);

  await characters.restoreDeletedCharacter(user, deleted.deleted);
  const restored = await group.decorateGroupChats(user, 'Viewer', await storage.listChats(user, 'Viewer'));
  assert.equal(restored.length, 1);
  assert.equal(restored[0].groupRef.characterId, 'Owner');
  assert.equal(restored[0].groupRef.chatName, 'orphan room');
});

test('editing a participant card leaves group dummies empty', async () => {
  await writeCard('Ivan', 'Ivan');
  await writeCard('June', 'June');
  const cardFile = path.join(root, 'alice', 'characters', 'June', 'card.json');
  await fs.writeFile(cardFile, JSON.stringify({ data: { name: 'June', first_mes: 'Old hello.' } }), 'utf8');
  const created = await storage.saveChat(user, 'Ivan', 'workbench', {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Ivan', 'workbench', 'June', {
    expectedRevision: created.revision
  });

  await characters.updateCharacter(user, 'June', { name: 'June', first_mes: 'New hello.' });

  const dummy = await storage.loadChat(user, 'June', added.dummyName);
  assert.equal(dummy.messages.length, 0);
});

test('orders group dummies by the primary chat file time', async () => {
  await writeCard('Karl', 'Karl');
  await writeCard('Lena', 'Lena');
  const created = await storage.saveChat(user, 'Karl', 'night watch', {
    header: storage.createChatHeader(),
    messages: [{ name: 'Karl', is_user: false, mes: 'Late.', send_date: '2099-01-01T00:00:00.000Z' }]
  }, { expectedRevision: null });
  const added = await group.addGroupCharacter(user, 'Karl', 'night watch', 'Lena', {
    expectedRevision: created.revision
  });
  await storage.saveChat(user, 'Lena', 'morning walk', {
    header: storage.createChatHeader(),
    messages: [{ name: 'Lena', is_user: false, mes: 'Early.', send_date: '2000-01-01T00:00:00.000Z' }]
  }, { expectedRevision: null });

  const primaryFile = storage.chatFilePath(user, 'Karl', 'night watch');
  const otherFile = storage.chatFilePath(user, 'Lena', 'morning walk');
  const primaryTime = new Date('1990-01-01T00:00:00.000Z');
  const otherTime = new Date('2000-01-01T00:00:00.000Z');
  await fs.utimes(primaryFile, primaryTime, primaryTime);
  await fs.utimes(otherFile, otherTime, otherTime);

  const chats = await group.decorateGroupChats(user, 'Lena', await storage.listChats(user, 'Lena'));
  assert.equal(chats[0].name, 'morning walk');
  assert.equal(chats[1].name, added.dummyName);
});

test('keeps long group dummy names within the chat name limit', async () => {
  await writeCard('Longowner', 'Longowner');
  await writeCard('Longguest', 'Longguest');
  const longName = 'x'.repeat(100);
  const created = await storage.saveChat(user, 'Longowner', longName, {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });
  await storage.saveChat(user, 'Longguest', longName, {
    header: storage.createChatHeader(),
    messages: []
  }, { expectedRevision: null });

  const added = await group.addGroupCharacter(user, 'Longowner', longName, 'Longguest', {
    expectedRevision: created.revision
  });

  assert.ok(added.dummyName.length <= storage.MAX_CHAT_NAME_LENGTH);
  assert.notEqual(added.dummyName, longName);
  const dummy = await storage.loadChat(user, 'Longguest', added.dummyName);
  assert.equal(group.groupRefMetadata(dummy.header).chatName, longName);
});

test('hides group participants whose character no longer exists', async () => {
  await writeCard('Nora', 'Nora');
  await writeCard('Olga', 'Olga');
  await storage.saveChat(user, 'Nora', 'lost member', {
    header: storage.createChatHeader({
      group: {
        characters: [
          { id: 'Nora', name: 'Nora' },
          { id: 'Missing', name: 'Nina' },
          { id: 'Olga', name: 'Olga' }
        ]
      }
    }),
    messages: []
  }, { expectedRevision: null });

  const chats = await group.decorateGroupChats(user, 'Nora', await storage.listChats(user, 'Nora'));
  assert.deepEqual(chats[0].groupCharacters.map(item => item.id), ['Nora', 'Olga']);
});
