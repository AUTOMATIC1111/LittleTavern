import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-storage-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');

const alice = { handle: 'alice' };
const fixtureText = await fs.readFile(new URL('./fixtures/st-chat.jsonl', import.meta.url), 'utf8');
const fixtureMessages = fixtureText.split('\n').filter(Boolean).map(line => JSON.parse(line)).slice(1);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeChat(user, character, chatName, content) {
  const target = storage.chatFilePath(user, character, chatName);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, 'utf8');
  return target;
}

test('creates a chat header with metadata', () => {
  assert.deepEqual(storage.createChatHeader({ title: 'First' }), {
    chat_metadata: { title: 'First' }
  });
  assert.throws(() => storage.createChatHeader(null), storage.InvalidChatError);
});

test('saves a new chat in SillyTavern JSONL shape', async () => {
  const messages = [
    { name: 'Mira', is_user: false, is_system: false, mes: 'Hello.', extra: { custom: true } },
    { name: 'Traveler', is_user: true, is_system: false, mes: 'Hi.', extra: {} }
  ];
  const result = await storage.saveChat(
    alice,
    'Mira',
    'first chat',
    { header: storage.createChatHeader({ title: 'First' }), messages },
    { expectedRevision: null, backupThrottleMs: 0 }
  );

  assert.equal(typeof result.revision, 'string');
  const raw = await fs.readFile(result.path, 'utf8');
  assert.ok(raw.endsWith('}'));
  assert.ok(!raw.endsWith('\n'));

  const lines = raw.split('\n');
  assert.equal(lines.length, 3);
  const savedHeader = JSON.parse(lines[0]);
  assert.equal(savedHeader.chat_metadata.title, 'First');
  assert.equal(savedHeader.chat_metadata.integrity, result.revision);
  assert.deepEqual(lines.slice(1).map(line => JSON.parse(line)), messages);
});

test('round-trips a SillyTavern fixture without losing unknown fields', async () => {
  await writeChat(alice, 'Seraphina', 'legacy chat', fixtureText);

  const loaded = await storage.loadChat(alice, 'Seraphina', 'legacy chat');
  assert.equal(loaded.revision, 'legacy-integrity');
  assert.deepEqual(loaded.messages, fixtureMessages);
  assert.equal(loaded.messages[0].mes, loaded.messages[0].swipes[loaded.messages[0].swipe_id]);
  assert.equal(loaded.header.chat_metadata.note, 'preserve me');

  const result = await storage.saveChat(alice, 'Seraphina', 'legacy chat', loaded, {
    expectedRevision: loaded.revision,
    backupThrottleMs: 0
  });
  const reloaded = await storage.loadChat(alice, 'Seraphina', 'legacy chat');

  assert.notEqual(result.revision, 'legacy-integrity');
  assert.deepEqual(reloaded.messages, fixtureMessages);
  assert.equal(reloaded.header.chat_metadata.note, 'preserve me');
  assert.equal(reloaded.header.chat_metadata.tainted, true);
  assert.equal('user_name' in reloaded.header, false);
  assert.equal('character_name' in reloaded.header, false);
  assert.equal(reloaded.revision, result.revision);
});

test('appends messages in place and only replaces the header revision', async () => {
  const firstMessages = [
    { name: 'Mira', is_user: false, mes: 'One.', extra: {} },
    { name: 'Traveler', is_user: true, mes: 'Two.', extra: {} }
  ];
  const header = storage.createChatHeader({ note: 'keep' });
  const first = await storage.saveChat(alice, 'Mira', 'append chat', { header, messages: firstMessages }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });
  const before = await fs.readFile(first.path, 'utf8');

  const second = await storage.saveChat(alice, 'Mira', 'append chat', {
    header,
    messages: [...firstMessages, { name: 'Mira', is_user: false, mes: 'Three.', extra: {} }]
  }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });

  assert.equal(second.appended, true);
  assert.notEqual(second.revision, first.revision);

  const after = await fs.readFile(second.path, 'utf8');
  const beforeBreak = before.indexOf('\n');
  const afterBreak = after.indexOf('\n');
  assert.equal(afterBreak, beforeBreak);

  const beforeHeader = JSON.parse(before.slice(0, beforeBreak));
  const afterHeader = JSON.parse(after.slice(0, afterBreak));
  assert.equal(afterHeader.chat_metadata.integrity, second.revision);
  delete beforeHeader.chat_metadata.integrity;
  delete afterHeader.chat_metadata.integrity;
  assert.deepEqual(afterHeader, beforeHeader);

  const beforeBody = before.slice(beforeBreak + 1);
  const afterBody = after.slice(afterBreak + 1);
  assert.ok(afterBody.startsWith(`${beforeBody}\n`));

  const loaded = await storage.loadChat(alice, 'Mira', 'append chat');
  assert.deepEqual(loaded.messages.map(message => message.mes), ['One.', 'Two.', 'Three.']);
  assert.equal(loaded.revision, second.revision);

  const backupDir = path.join(root, 'users', 'alice', 'backups');
  const backups = await Promise.all(
    (await fs.readdir(backupDir))
      .filter(name => name.startsWith('chat_'))
      .map(name => fs.readFile(path.join(backupDir, name), 'utf8'))
  );
  assert.ok(backups.includes(after));
});

test('updates only the revision when messages are unchanged', async () => {
  const messages = [{ name: 'Mira', is_user: false, mes: 'One.', extra: {} }];
  const header = storage.createChatHeader({ note: 'keep' });
  const first = await storage.saveChat(alice, 'Mira', 'revision only', { header, messages }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });
  const before = await fs.readFile(first.path, 'utf8');

  const second = await storage.saveChat(alice, 'Mira', 'revision only', { header, messages }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });

  assert.equal(second.appended, true);
  const after = await fs.readFile(second.path, 'utf8');
  const beforeBreak = before.indexOf('\n');
  const afterBreak = after.indexOf('\n');
  assert.equal(afterBreak, beforeBreak);
  assert.equal(after.slice(afterBreak + 1), before.slice(beforeBreak + 1));
});

test('rewrites the whole file when header metadata changes', async () => {
  const messages = [{ name: 'Mira', is_user: false, mes: 'One.', extra: {} }];
  const first = await storage.saveChat(alice, 'Mira', 'metadata chat', {
    header: storage.createChatHeader({ note: 'one' }),
    messages
  }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const second = await storage.saveChat(alice, 'Mira', 'metadata chat', {
    header: storage.createChatHeader({ note: 'two' }),
    messages
  }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });

  assert.equal(second.appended, false);
  const loaded = await storage.loadChat(alice, 'Mira', 'metadata chat');
  assert.equal(loaded.header.chat_metadata.note, 'two');
  assert.deepEqual(loaded.messages, messages);
});

test('rewrites the whole file when an earlier message changes', async () => {
  const firstMessages = [
    { name: 'Mira', is_user: false, mes: 'One.', extra: {} },
    { name: 'Traveler', is_user: true, mes: 'Two.', extra: {} }
  ];
  const first = await storage.saveChat(alice, 'Mira', 'edited chat', {
    messages: firstMessages
  }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const second = await storage.saveChat(alice, 'Mira', 'edited chat', {
    messages: [
      { name: 'Mira', is_user: false, mes: 'One changed.', extra: {} },
      { name: 'Traveler', is_user: true, mes: 'Two.', extra: {} },
      { name: 'Mira', is_user: false, mes: 'Three.', extra: {} }
    ]
  }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });

  assert.equal(second.appended, false);
  const loaded = await storage.loadChat(alice, 'Mira', 'edited chat');
  assert.deepEqual(loaded.messages.map(message => message.mes), ['One changed.', 'Two.', 'Three.']);
});

test('serializes concurrent saves so only one revision wins', async () => {
  const first = await storage.saveChat(alice, 'Rin', 'concurrent', { messages: [] }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const results = await Promise.allSettled([
    storage.saveChat(alice, 'Rin', 'concurrent', { messages: [{ mes: 'a' }] }, {
      expectedRevision: first.revision,
      backupThrottleMs: 0
    }),
    storage.saveChat(alice, 'Rin', 'concurrent', { messages: [{ mes: 'b' }] }, {
      expectedRevision: first.revision,
      backupThrottleMs: 0
    })
  ]);

  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.filter(result => result.status === 'rejected');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, 'RevisionConflictError');
});

test('upgrades a legacy chat with no integrity slug', async () => {
  const header = JSON.stringify({ user_name: 'unused', character_name: 'unused', chat_metadata: { note: 'legacy' } });
  const message = JSON.stringify({ mes: 'Old.' });
  await writeChat(alice, 'Mira', 'no-integrity', `${header}\n${message}`);

  const loaded = await storage.loadChat(alice, 'Mira', 'no-integrity');
  assert.equal(loaded.revision, null);

  const result = await storage.saveChat(alice, 'Mira', 'no-integrity', loaded, {
    expectedRevision: null,
    backupThrottleMs: 0
  });
  assert.equal(typeof result.revision, 'string');

  const reloaded = await storage.loadChat(alice, 'Mira', 'no-integrity');
  assert.equal(reloaded.header.chat_metadata.note, 'legacy');
  assert.equal(reloaded.revision, result.revision);
});

test('requires and checks revisions when overwriting', async () => {
  const first = await storage.saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  await assert.rejects(
    storage.saveChat(alice, 'Rin', 'revision chat', { messages: [] }, { backupThrottleMs: 0 }),
    storage.RevisionRequiredError
  );
  await assert.rejects(
    storage.saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
      expectedRevision: 'stale',
      backupThrottleMs: 0
    }),
    storage.RevisionConflictError
  );

  const second = await storage.saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });
  assert.notEqual(second.revision, first.revision);

  const forced = await storage.saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
    expectedRevision: 'stale',
    force: true,
    backupThrottleMs: 0
  });
  assert.ok(forced.revision);
});

test('reads BOM and CRLF files and writes clean UTF-8 lines', async () => {
  const crlf = `\uFEFF${fixtureText.replace(/\n/g, '\r\n')}`;
  await writeChat(alice, 'Seraphina', 'crlf chat', crlf);

  const loaded = await storage.loadChat(alice, 'Seraphina', 'crlf chat');
  assert.deepEqual(loaded.messages, fixtureMessages);
  assert.equal(loaded.warnings.length, 0);

  const result = await storage.saveChat(alice, 'Seraphina', 'crlf chat', loaded, {
    expectedRevision: loaded.revision,
    backupThrottleMs: 0
  });
  const raw = await fs.readFile(result.path, 'utf8');
  assert.notEqual(raw.charCodeAt(0), 0xFEFF);
  assert.equal(raw.includes('\r'), false);
  assert.deepEqual((await storage.loadChat(alice, 'Seraphina', 'crlf chat')).messages, fixtureMessages);
});

test('ignores a truncated final line like SillyTavern', async () => {
  const header = JSON.stringify(storage.createChatHeader({ integrity: 'revision-before-truncation' }));
  const message = JSON.stringify({ name: 'Mira', is_user: false, mes: 'Kept.', extra: {} });
  await writeChat(alice, 'Mira', 'truncated', `${header}\n${message}\n{"mes":"half`);

  const loaded = await storage.loadChat(alice, 'Mira', 'truncated');
  assert.equal(loaded.messages.length, 1);
  assert.equal(loaded.warnings.length, 1);

  const result = await storage.saveChat(alice, 'Mira', 'truncated', loaded, {
    expectedRevision: loaded.revision,
    backupThrottleMs: 0
  });
  assert.equal((await fs.readFile(result.path, 'utf8')).split('\n').length, 2);
});

test('rejects corrupt lines before the end of the chat', async () => {
  const header = JSON.stringify(storage.createChatHeader());
  const message = JSON.stringify({ mes: 'Kept.' });
  await writeChat(alice, 'Mira', 'corrupt', `${header}\nnot json\n${message}`);

  await assert.rejects(storage.loadChat(alice, 'Mira', 'corrupt'), storage.CorruptChatError);
});

test('writes throttled backups and prunes them', async () => {
  const backupUser = { handle: 'backup-user' };
  let revision = null;

  for (let index = 0; index < 5; index++) {
    const result = await storage.saveChat(backupUser, 'Archivist', 'backups', {
      messages: [{ name: 'Archivist', is_user: false, mes: `message ${index}`, extra: {} }]
    }, {
      expectedRevision: revision,
      backupThrottleMs: 0,
      maxBackups: 3
    });
    revision = result.revision;
  }

  const directory = path.join(root, 'users', 'backup-user', 'backups');
  const files = (await fs.readdir(directory)).filter(name => name.startsWith('chat_')).sort();
  assert.equal(files.length, 3);

  const backups = await Promise.all(files.map(name => fs.readFile(path.join(directory, name), 'utf8')));
  const current = await fs.readFile(storage.chatFilePath(backupUser, 'Archivist', 'backups'), 'utf8');
  assert.ok(backups.includes(current));
});

test('skips backups inside the throttle window', async () => {
  const throttleUser = { handle: 'throttle-user' };
  const first = await storage.saveChat(throttleUser, 'Archivist', 'throttled', { messages: [] }, {
    expectedRevision: null
  });
  await storage.saveChat(throttleUser, 'Archivist', 'throttled', { messages: [] }, {
    expectedRevision: first.revision
  });

  const files = await fs.readdir(path.join(root, 'users', 'throttle-user', 'backups'));
  assert.equal(files.filter(name => name.startsWith('chat_')).length, 1);
});

test('leaves no temporary files after saving', async () => {
  const result = await storage.saveChat(alice, 'Mira', 'atomic', { messages: [] }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });
  const files = await fs.readdir(path.dirname(result.path));
  assert.deepEqual(files.filter(name => name.startsWith('.tmp-')), []);
  assert.ok(files.includes(path.basename(result.path)));
});

test('sanitizes path segments and keeps chats inside the user directory', () => {
  const target = storage.chatFilePath(alice, '../Mira', '../../escape');
  const chatsRoot = path.join(root, 'users', 'alice', 'characters', 'Mira', 'chats');
  assert.ok(target.startsWith(`${chatsRoot}${path.sep}`));
  assert.equal(target.includes('..'), false);
  assert.ok(target.includes('Mira'));

  const reserved = storage.chatFilePath(alice, 'CON', 'NUL');
  assert.ok(reserved.endsWith(path.join('CON-file', 'chats', 'NUL-file.jsonl')));
  assert.throws(() => storage.chatFilePath({ handle: '../bad' }, 'Mira', 'chat'));
});

test('treats an empty file as a new chat', async () => {
  await writeChat(alice, 'Mira', 'empty', '');
  const loaded = await storage.loadChat(alice, 'Mira', 'empty');
  assert.deepEqual(loaded.messages, []);
  assert.equal(loaded.revision, null);

  const result = await storage.saveChat(alice, 'Mira', 'empty', loaded, { backupThrottleMs: 0 });
  assert.ok(result.revision);
});

test('renames a chat without touching its contents', async () => {
  const saved = await storage.saveChat(alice, 'Mira', 'old name', {
    messages: [{ name: 'Mira', is_user: false, mes: 'Kept.', extra: {} }]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const before = await fs.readFile(saved.path, 'utf8');

  const renamed = await storage.renameChat(alice, 'Mira', 'old name', 'new name');
  assert.equal(renamed.name, 'new name');

  await assert.rejects(storage.loadChat(alice, 'Mira', 'old name'), storage.ChatNotFoundError);
  assert.equal(await storage.readChatFile(alice, 'Mira', 'new name'), before);
  const loaded = await storage.loadChat(alice, 'Mira', 'new name');
  assert.equal(loaded.revision, saved.revision);
  assert.equal(loaded.messages[0].mes, 'Kept.');
});

test('refuses to rename onto an existing chat', async () => {
  await storage.saveChat(alice, 'Mira', 'first', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.saveChat(alice, 'Mira', 'second', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });

  await assert.rejects(storage.renameChat(alice, 'Mira', 'first', 'second'), storage.InvalidChatError);
  await assert.rejects(storage.renameChat(alice, 'Mira', 'missing', 'other'), storage.ChatNotFoundError);
});

test('keeps a renamed chat in place when its data sidecar cannot move', async () => {
  const content = `${JSON.stringify(storage.createChatHeader())}\n${JSON.stringify({ name: 'Mira', is_user: false, mes: 'Kept.', extra: {} })}`;
  const sourcePath = await writeChat(alice, 'Mira', 'move source', content);
  await storage.saveChatData(alice, 'Mira', 'move source', { authorsNote: { text: 'Keep.' } });
  const blocker = storage.chatDataFilePath(alice, 'Mira', 'move target');
  await fs.mkdir(blocker, { recursive: true });
  await fs.writeFile(path.join(blocker, 'keep.txt'), 'x', 'utf8');
  try {
    await assert.rejects(storage.renameChat(alice, 'Mira', 'move source', 'move target'));
    assert.equal(await fs.readFile(sourcePath, 'utf8'), content);
    await assert.rejects(storage.loadChat(alice, 'Mira', 'move target'), storage.ChatNotFoundError);
    assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'move source'), { authorsNote: { text: 'Keep.' } });
  } finally {
    await fs.rm(blocker, { recursive: true, force: true });
  }
});

test('deletes a chat file', async () => {
  await storage.saveChat(alice, 'Mira', 'to delete', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });

  const result = await storage.deleteChat(alice, 'Mira', 'to delete');
  assert.equal(result.name, 'to delete');
  await assert.rejects(storage.loadChat(alice, 'Mira', 'to delete'), storage.ChatNotFoundError);
  await assert.rejects(storage.deleteChat(alice, 'Mira', 'to delete'), storage.ChatNotFoundError);
});

test('archives a chat with its data and restores it', async () => {
  await storage.saveChat(alice, 'Mira', 'archive me', {
    messages: [{ name: 'Mira', is_user: false, mes: 'Kept.', extra: {} }]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.saveChatData(alice, 'Mira', 'archive me', { authorsNote: { text: 'Keep.' } });

  const archived = await storage.archiveChat(alice, 'Mira', 'archive me');
  assert.equal(archived.name, 'archive me');
  await assert.rejects(storage.loadChat(alice, 'Mira', 'archive me'), storage.ChatNotFoundError);
  assert.equal((await storage.listChats(alice, 'Mira')).some(chat => chat.name === 'archive me'), false);
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'archive me'), {});

  const archivedList = await storage.listArchivedChats(alice, 'Mira');
  const entry = archivedList.find(chat => chat.name === 'archive me');
  assert.equal(entry.messageCount, 1);
  assert.equal(entry.lastMessage, 'Kept.');
  assert.ok(entry.archivedAt);
  assert.equal((await storage.loadArchivedChat(alice, 'Mira', 'archive me')).messages[0].mes, 'Kept.');

  const restored = await storage.restoreChat(alice, 'Mira', 'archive me');
  assert.equal(restored.name, 'archive me');
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'archive me'), { authorsNote: { text: 'Keep.' } });
  assert.equal((await storage.loadChat(alice, 'Mira', 'archive me')).messages[0].mes, 'Kept.');
  assert.deepEqual(await storage.listArchivedChats(alice, 'Mira'), []);
});

test('keeps archived names unique and suffixes a restoring collision', async () => {
  await storage.saveChat(alice, 'Mira', 'twin', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.archiveChat(alice, 'Mira', 'twin');
  await storage.saveChat(alice, 'Mira', 'twin', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.archiveChat(alice, 'Mira', 'twin');

  assert.deepEqual((await storage.listArchivedChats(alice, 'Mira')).map(chat => chat.name).sort(), ['twin', 'twin 2']);

  assert.equal((await storage.restoreChat(alice, 'Mira', 'twin')).name, 'twin');
  assert.equal((await storage.restoreChat(alice, 'Mira', 'twin 2')).name, 'twin 2');
  assert.deepEqual(await storage.listArchivedChats(alice, 'Mira'), []);
  assert.deepEqual((await storage.listChats(alice, 'Mira')).map(chat => chat.name).filter(name => name.startsWith('twin')).sort(), ['twin', 'twin 2']);
});

test('permanently deletes an archived chat', async () => {
  await storage.saveChat(alice, 'Mira', 'gone soon', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.saveChatData(alice, 'Mira', 'gone soon', { keep: false });
  await storage.archiveChat(alice, 'Mira', 'gone soon');

  const removed = await storage.deleteArchivedChat(alice, 'Mira', 'gone soon');
  assert.equal(removed.name, 'gone soon');
  await assert.rejects(storage.loadArchivedChat(alice, 'Mira', 'gone soon'), storage.ChatNotFoundError);
  await assert.rejects(storage.deleteArchivedChat(alice, 'Mira', 'gone soon'), storage.ChatNotFoundError);
  assert.deepEqual(await storage.listArchivedChats(alice, 'Mira'), []);
});

test('stores chat data separately and moves it with the chat', async () => {
  await storage.saveChat(alice, 'Mira', 'data chat', {
    messages: [{ name: 'Mira', is_user: false, mes: 'Kept.', extra: {} }]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const before = await storage.readChatFile(alice, 'Mira', 'data chat');

  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'data chat'), {});
  await storage.saveChatData(alice, 'Mira', 'data chat', { authorsNote: { text: 'Rule.' } });
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'data chat'), { authorsNote: { text: 'Rule.' } });
  assert.equal(await storage.readChatFile(alice, 'Mira', 'data chat'), before);

  await storage.renameChat(alice, 'Mira', 'data chat', 'renamed data chat');
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'renamed data chat'), { authorsNote: { text: 'Rule.' } });
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'data chat'), {});

  await storage.deleteChat(alice, 'Mira', 'renamed data chat');
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'renamed data chat'), {});
  await assert.rejects(storage.saveChatData(alice, 'Mira', 'missing', {}), storage.ChatNotFoundError);
});

test('applies index operations to the saved messages', async () => {
  const initial = [
    { name: 'Mira', is_user: false, mes: 'One.', extra: { keep: 1 } },
    { name: 'Traveler', is_user: true, mes: 'Two.', extra: {} },
    { name: 'Mira', is_user: false, mes: 'Three.', extra: { keep: 3 } }
  ];
  const saved = await storage.saveChat(alice, 'Mira', 'patch chat', {
    header: storage.createChatHeader({ note: 'keep' }),
    messages: initial
  }, { expectedRevision: null, backupThrottleMs: 0 });

  const changed = { ...initial[1], mes: 'Two changed.' };
  const patched = await storage.saveChat(alice, 'Mira', 'patch chat', {
    header: saved.header
  }, {
    expectedRevision: saved.revision,
    backupThrottleMs: 0,
    ops: [{ index: 1, delete: 1, insert: [changed] }],
    baseCount: 3
  });

  assert.equal(patched.appended, false);
  const loaded = await storage.loadChat(alice, 'Mira', 'patch chat');
  assert.deepEqual(loaded.messages, [initial[0], changed, initial[2]]);
  assert.equal(loaded.header.chat_metadata.note, 'keep');
});

test('appends through index operations without rewriting the body', async () => {
  const initial = [{ name: 'Mira', is_user: false, mes: 'One.', extra: {} }];
  const first = await storage.saveChat(alice, 'Mira', 'patch append', {
    header: storage.createChatHeader({ note: 'keep' }),
    messages: initial
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const before = await fs.readFile(first.path, 'utf8');

  const appended = { name: 'Mira', is_user: false, mes: 'Two.', extra: {} };
  const second = await storage.saveChat(alice, 'Mira', 'patch append', {
    header: first.header
  }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0,
    ops: [{ index: 1, delete: 0, insert: [appended] }],
    baseCount: 1
  });

  assert.equal(second.appended, true);
  const after = await fs.readFile(second.path, 'utf8');
  const beforeBreak = before.indexOf('\n');
  const afterBreak = after.indexOf('\n');
  assert.equal(afterBreak, beforeBreak);
  assert.ok(after.slice(afterBreak + 1).startsWith(before.slice(beforeBreak + 1)));
  const loaded = await storage.loadChat(alice, 'Mira', 'patch append');
  assert.deepEqual(loaded.messages, [initial[0], appended]);
});

test('applies inserts and deletes against the saved baseline', async () => {
  const initial = [{ mes: 'One.', extra: {} }, { mes: 'Two.', extra: {} }, { mes: 'Three.', extra: {} }];
  const saved = await storage.saveChat(alice, 'Mira', 'patch shape', { messages: initial }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const inserted = { mes: 'Middle.', extra: { added: true } };
  const first = await storage.saveChat(alice, 'Mira', 'patch shape', {}, {
    expectedRevision: saved.revision,
    backupThrottleMs: 0,
    ops: [{ index: 1, delete: 0, insert: [inserted] }],
    baseCount: 3
  });

  const second = await storage.saveChat(alice, 'Mira', 'patch shape', {}, {
    expectedRevision: first.revision,
    backupThrottleMs: 0,
    ops: [{ index: 0, delete: 2, insert: [] }],
    baseCount: 4
  });
  assert.ok(second.revision);

  const loaded = await storage.loadChat(alice, 'Mira', 'patch shape');
  assert.deepEqual(loaded.messages, [initial[1], initial[2]]);
});

test('rejects operations against a stale or invalid baseline', async () => {
  const saved = await storage.saveChat(alice, 'Mira', 'bad patch', {
    messages: [{ mes: 'One.', extra: {} }]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  await assert.rejects(
    storage.saveChat(alice, 'Mira', 'bad patch', {}, {
      expectedRevision: saved.revision,
      backupThrottleMs: 0,
      ops: [{ index: 0, delete: 1, insert: [] }],
      baseCount: 2
    }),
    storage.RevisionConflictError
  );
  await assert.rejects(
    storage.saveChat(alice, 'Mira', 'bad patch', {}, {
      expectedRevision: saved.revision,
      backupThrottleMs: 0,
      ops: [{ index: 2, delete: 0, insert: [] }],
      baseCount: 1
    }),
    storage.InvalidChatError
  );
  await assert.rejects(
    storage.saveChat(alice, 'Mira', 'missing patch', {}, {
      expectedRevision: null,
      backupThrottleMs: 0,
      ops: [],
      baseCount: 0
    }),
    storage.InvalidChatError
  );
});
