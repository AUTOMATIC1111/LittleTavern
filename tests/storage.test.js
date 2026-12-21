import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-storage-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const { canonicalMessages, messageFixture, textSegment, userMessageFixture, textMessageFixture } = await import('./support/message-fixtures.js');
const { CHAT_FORMAT, CHAT_FORMAT_VERSION } = await import('../public/message-schema.js');
const {
  messageDisplayText,
  messageSpeakerOf
} = await import('../public/message-view.js');

const storageSaveChat = storage.saveChat;
function saveChat(user, character, chatName, chat, options = {}) {
  const next = { ...chat };
  if (Array.isArray(chat.messages)) next.messages = canonicalMessages(chat.messages);
  let nextOptions = options;
  if (Array.isArray(options.ops)) {
    nextOptions = {
      ...options,
      ops: options.ops.map(op => ({ ...op, ...(Array.isArray(op.insert) ? { insert: canonicalMessages(op.insert) } : {}) }))
    };
  }
  return storageSaveChat(user, character, chatName, next, nextOptions);
}

function setMessageText(message, text) {
  const clone = JSON.parse(JSON.stringify(message));
  clone.swipes[0].rounds[0].segments[0].raw = text;
  return clone;
}

const alice = { handle: 'alice' };
const fixtureText = await fs.readFile(new URL('./fixtures/st-chat.jsonl', import.meta.url), 'utf8');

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

test('saves a new chat in canonical v2 JSONL shape', async () => {
  const messages = [
    textMessageFixture('Hello.', { speaker: { name: 'Mira' } }),
    textMessageFixture('Hi.', { name: 'Traveler', role: 'user' })
  ];
  const result = await saveChat(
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
  assert.equal(savedHeader.format, CHAT_FORMAT);
  assert.equal(savedHeader.version, CHAT_FORMAT_VERSION);
  assert.equal(savedHeader.chat_metadata.title, 'First');
  assert.equal(savedHeader.chat_metadata.integrity, result.revision);
  const savedMessages = lines.slice(1).map(line => JSON.parse(line));
  assert.equal(savedMessages[0].role, 'assistant');
  assert.equal(messageSpeakerOf(savedMessages[0])?.name, 'Mira');
  assert.equal(messageDisplayText(savedMessages[0]), 'Hello.');
  assert.equal('mes' in savedMessages[0], false);
  assert.equal('extra' in savedMessages[0], false);
  assert.equal(savedMessages[1].role, 'user');
  assert.equal(messageDisplayText(savedMessages[1]), 'Hi.');
});

test('rejects legacy chat files on load', async () => {
  const target = await writeChat(alice, 'Seraphina', 'legacy chat', fixtureText);

  await assert.rejects(
    storage.loadChat(alice, 'Seraphina', 'legacy chat'),
    storage.CorruptChatError
  );
  await assert.rejects(
    saveChat(alice, 'Seraphina', 'legacy chat', { messages: [] }, {
      expectedRevision: 'legacy-integrity',
      backupThrottleMs: 0
    }),
    storage.CorruptChatError
  );
  assert.equal(await fs.readFile(target, 'utf8'), fixtureText);
});

test('appends messages in place and only replaces the header revision', async () => {
  const firstMessages = [
    textMessageFixture('One.', { speaker: { name: 'Mira' } }),
    textMessageFixture('Two.', { name: 'Traveler', role: 'user' })
  ];
  const header = storage.createChatHeader({ note: 'keep' });
  const first = await saveChat(alice, 'Mira', 'append chat', { header, messages: firstMessages }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });
  const before = await fs.readFile(first.path, 'utf8');

  const second = await saveChat(alice, 'Mira', 'append chat', {
    header,
    messages: [...firstMessages, textMessageFixture('Three.', { speaker: { name: 'Mira' } })]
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
  assert.deepEqual(loaded.messages.map(messageDisplayText), ['One.', 'Two.', 'Three.']);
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
  const messages = [textMessageFixture('One.', { speaker: { name: 'Mira' } })];
  const header = storage.createChatHeader({ note: 'keep' });
  const first = await saveChat(alice, 'Mira', 'revision only', { header, messages }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });
  const before = await fs.readFile(first.path, 'utf8');

  const second = await saveChat(alice, 'Mira', 'revision only', { header, messages }, {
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
  const messages = [textMessageFixture('One.', { speaker: { name: 'Mira' } })];
  const first = await saveChat(alice, 'Mira', 'metadata chat', {
    header: storage.createChatHeader({ note: 'one' }),
    messages
  }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const second = await saveChat(alice, 'Mira', 'metadata chat', {
    header: storage.createChatHeader({ note: 'two' }),
    messages
  }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });

  assert.equal(second.appended, false);
  const loaded = await storage.loadChat(alice, 'Mira', 'metadata chat');
  assert.equal(loaded.header.chat_metadata.note, 'two');
  assert.deepEqual(loaded.messages.map(messageDisplayText), ['One.']);
  assert.equal(loaded.messages[0].role, 'assistant');
});

test('rewrites the whole file when an earlier message changes', async () => {
  const firstMessages = [
    textMessageFixture('One.', { speaker: { name: 'Mira' } }),
    textMessageFixture('Two.', { name: 'Traveler', role: 'user' })
  ];
  const first = await saveChat(alice, 'Mira', 'edited chat', {
    messages: firstMessages
  }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const second = await saveChat(alice, 'Mira', 'edited chat', {
    messages: [
      textMessageFixture('One changed.', { speaker: { name: 'Mira' } }),
      textMessageFixture('Two.', { name: 'Traveler', role: 'user' }),
      textMessageFixture('Three.', { speaker: { name: 'Mira' } })
    ]
  }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });

  assert.equal(second.appended, false);
  const loaded = await storage.loadChat(alice, 'Mira', 'edited chat');
  assert.deepEqual(loaded.messages.map(messageDisplayText), ['One changed.', 'Two.', 'Three.']);
});

test('serializes concurrent saves so only one revision wins', async () => {
  const first = await saveChat(alice, 'Rin', 'concurrent', { messages: [] }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const results = await Promise.allSettled([
    saveChat(alice, 'Rin', 'concurrent', { messages: [textMessageFixture('a', {  })] }, {
      expectedRevision: first.revision,
      backupThrottleMs: 0
    }),
    saveChat(alice, 'Rin', 'concurrent', { messages: [textMessageFixture('b', {  })] }, {
      expectedRevision: first.revision,
      backupThrottleMs: 0
    })
  ]);

  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.filter(result => result.status === 'rejected');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, 'RevisionConflictError');
});

test('rejects a legacy chat with no integrity slug', async () => {
  const header = JSON.stringify({ user_name: 'unused', character_name: 'unused', chat_metadata: { note: 'legacy' } });
  const message = JSON.stringify(textMessageFixture('Old.', {}));
  await writeChat(alice, 'Mira', 'no-integrity', `${header}\n${message}`);

  await assert.rejects(storage.loadChat(alice, 'Mira', 'no-integrity'), storage.CorruptChatError);
});

test('requires and checks revisions when overwriting', async () => {
  const first = await saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  await assert.rejects(
    saveChat(alice, 'Rin', 'revision chat', { messages: [] }, { backupThrottleMs: 0 }),
    storage.RevisionRequiredError
  );
  await assert.rejects(
    saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
      expectedRevision: 'stale',
      backupThrottleMs: 0
    }),
    storage.RevisionConflictError
  );

  const second = await saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
    expectedRevision: first.revision,
    backupThrottleMs: 0
  });
  assert.notEqual(second.revision, first.revision);

  const forced = await saveChat(alice, 'Rin', 'revision chat', { messages: [] }, {
    expectedRevision: 'stale',
    force: true,
    backupThrottleMs: 0
  });
  assert.ok(forced.revision);
});

test('reads BOM and CRLF files and writes clean UTF-8 lines', async () => {
  const original = textMessageFixture('Kept.', { speaker: { name: 'Seraphina' } });
  const saved = await saveChat(alice, 'Seraphina', 'crlf chat', {
    header: storage.createChatHeader({ note: 'crlf' }),
    messages: [original]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const v2Text = await fs.readFile(saved.path, 'utf8');
  await writeChat(alice, 'Seraphina', 'crlf chat', `\uFEFF${v2Text.replace(/\n/g, '\r\n')}`);

  const loaded = await storage.loadChat(alice, 'Seraphina', 'crlf chat');
  assert.deepEqual(loaded.messages, [original]);
  assert.equal(loaded.warnings.length, 0);

  const result = await saveChat(alice, 'Seraphina', 'crlf chat', loaded, {
    expectedRevision: loaded.revision,
    backupThrottleMs: 0
  });
  const raw = await fs.readFile(result.path, 'utf8');
  assert.notEqual(raw.charCodeAt(0), 0xFEFF);
  assert.equal(raw.includes('\r'), false);
  assert.deepEqual((await storage.loadChat(alice, 'Seraphina', 'crlf chat')).messages, [original]);
});

test('ignores a truncated final line', async () => {
  const saved = await saveChat(alice, 'Mira', 'truncated', {
    messages: [textMessageFixture('Kept.', { speaker: { name: 'Mira' } })]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const content = await fs.readFile(saved.path, 'utf8');
  await writeChat(alice, 'Mira', 'truncated', `${content}\n{"mes":"half`);

  const loaded = await storage.loadChat(alice, 'Mira', 'truncated');
  assert.equal(loaded.messages.length, 1);
  assert.equal(loaded.warnings.length, 1);

  const result = await saveChat(alice, 'Mira', 'truncated', loaded, {
    expectedRevision: loaded.revision,
    backupThrottleMs: 0
  });
  assert.equal((await fs.readFile(result.path, 'utf8')).split('\n').length, 2);
});

test('rejects corrupt lines before the end of the chat', async () => {
  const saved = await saveChat(alice, 'Mira', 'corrupt', {
    messages: [textMessageFixture('Kept.', {})]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const content = await fs.readFile(saved.path, 'utf8');
  const newline = content.indexOf('\n');
  await writeChat(alice, 'Mira', 'corrupt', `${content.slice(0, newline + 1)}not json\n${content.slice(newline + 1)}`);

  await assert.rejects(storage.loadChat(alice, 'Mira', 'corrupt'), storage.CorruptChatError);
});

test('writes throttled backups and prunes them', async () => {
  const backupUser = { handle: 'backup-user' };
  let revision = null;

  for (let index = 0; index < 5; index++) {
    const result = await saveChat(backupUser, 'Archivist', 'backups', {
      messages: [textMessageFixture(`message ${index}`, { speaker: { name: 'Archivist' } })]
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
  const first = await saveChat(throttleUser, 'Archivist', 'throttled', { messages: [] }, {
    expectedRevision: null
  });
  await saveChat(throttleUser, 'Archivist', 'throttled', { messages: [] }, {
    expectedRevision: first.revision
  });

  const files = await fs.readdir(path.join(root, 'users', 'throttle-user', 'backups'));
  assert.equal(files.filter(name => name.startsWith('chat_')).length, 1);
});

test('leaves no temporary files after saving', async () => {
  const result = await saveChat(alice, 'Mira', 'atomic', { messages: [] }, {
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

  const result = await saveChat(alice, 'Mira', 'empty', loaded, { backupThrottleMs: 0 });
  assert.ok(result.revision);
});

test('renames a chat without touching its contents', async () => {
  const saved = await saveChat(alice, 'Mira', 'old name', {
    messages: [textMessageFixture('Kept.', { speaker: { name: 'Mira' } })]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const before = await fs.readFile(saved.path, 'utf8');

  const renamed = await storage.renameChat(alice, 'Mira', 'old name', 'new name');
  assert.equal(renamed.name, 'new name');

  await assert.rejects(storage.loadChat(alice, 'Mira', 'old name'), storage.ChatNotFoundError);
  assert.equal(await storage.readChatFile(alice, 'Mira', 'new name'), before);
  const loaded = await storage.loadChat(alice, 'Mira', 'new name');
  assert.equal(loaded.revision, saved.revision);
  assert.equal(messageDisplayText(loaded.messages[0]), 'Kept.');
});

test('refuses to rename onto an existing chat', async () => {
  await saveChat(alice, 'Mira', 'first', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await saveChat(alice, 'Mira', 'second', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });

  await assert.rejects(storage.renameChat(alice, 'Mira', 'first', 'second'), storage.InvalidChatError);
  await assert.rejects(storage.renameChat(alice, 'Mira', 'missing', 'other'), storage.ChatNotFoundError);
});

test('keeps a renamed chat in place when its data sidecar cannot move', async () => {
  const content = `${JSON.stringify(storage.createChatHeader())}\n${JSON.stringify(textMessageFixture('Kept.', { speaker: { name: 'Mira' } }))}`;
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
  await saveChat(alice, 'Mira', 'to delete', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });

  const result = await storage.deleteChat(alice, 'Mira', 'to delete');
  assert.equal(result.name, 'to delete');
  await assert.rejects(storage.loadChat(alice, 'Mira', 'to delete'), storage.ChatNotFoundError);
  await assert.rejects(storage.deleteChat(alice, 'Mira', 'to delete'), storage.ChatNotFoundError);
});

test('archives a chat with its data and restores it', async () => {
  await saveChat(alice, 'Mira', 'archive me', {
    messages: [textMessageFixture('Kept.', { speaker: { name: 'Mira' } })]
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
  assert.equal(messageDisplayText((await storage.loadArchivedChat(alice, 'Mira', 'archive me')).messages[0]), 'Kept.');

  const restored = await storage.restoreChat(alice, 'Mira', 'archive me');
  assert.equal(restored.name, 'archive me');
  assert.deepEqual(await storage.loadChatData(alice, 'Mira', 'archive me'), { authorsNote: { text: 'Keep.' } });
  assert.equal(messageDisplayText((await storage.loadChat(alice, 'Mira', 'archive me')).messages[0]), 'Kept.');
  assert.deepEqual(await storage.listArchivedChats(alice, 'Mira'), []);
});

test('keeps archived names unique and suffixes a restoring collision', async () => {
  await saveChat(alice, 'Mira', 'twin', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.archiveChat(alice, 'Mira', 'twin');
  await saveChat(alice, 'Mira', 'twin', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.archiveChat(alice, 'Mira', 'twin');

  assert.deepEqual((await storage.listArchivedChats(alice, 'Mira')).map(chat => chat.name).sort(), ['twin', 'twin 2']);

  assert.equal((await storage.restoreChat(alice, 'Mira', 'twin')).name, 'twin');
  assert.equal((await storage.restoreChat(alice, 'Mira', 'twin 2')).name, 'twin 2');
  assert.deepEqual(await storage.listArchivedChats(alice, 'Mira'), []);
  assert.deepEqual((await storage.listChats(alice, 'Mira')).map(chat => chat.name).filter(name => name.startsWith('twin')).sort(), ['twin', 'twin 2']);
});

test('permanently deletes an archived chat', async () => {
  await saveChat(alice, 'Mira', 'gone soon', { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
  await storage.saveChatData(alice, 'Mira', 'gone soon', { keep: false });
  await storage.archiveChat(alice, 'Mira', 'gone soon');

  const removed = await storage.deleteArchivedChat(alice, 'Mira', 'gone soon');
  assert.equal(removed.name, 'gone soon');
  await assert.rejects(storage.loadArchivedChat(alice, 'Mira', 'gone soon'), storage.ChatNotFoundError);
  await assert.rejects(storage.deleteArchivedChat(alice, 'Mira', 'gone soon'), storage.ChatNotFoundError);
  assert.deepEqual(await storage.listArchivedChats(alice, 'Mira'), []);
});

test('stores chat data separately and moves it with the chat', async () => {
  await saveChat(alice, 'Mira', 'data chat', {
    messages: [textMessageFixture('Kept.', { speaker: { name: 'Mira' } })]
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
    messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('One.')] }] }] }),
    userMessageFixture('Two.', { name: 'Traveler' }),
    messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('Three.')] }] }] })
  ];
  const saved = await saveChat(alice, 'Mira', 'patch chat', {
    header: storage.createChatHeader({ note: 'keep' }),
    messages: initial
  }, { expectedRevision: null, backupThrottleMs: 0 });

  const changed = setMessageText(initial[1], 'Two changed.');
  const patched = await saveChat(alice, 'Mira', 'patch chat', {
    header: saved.header
  }, {
    expectedRevision: saved.revision,
    backupThrottleMs: 0,
    ops: [{ index: 1, delete: 1, insert: [changed] }],
    baseCount: 3
  });

  assert.equal(patched.appended, false);
  const loaded = await storage.loadChat(alice, 'Mira', 'patch chat');
  assert.deepEqual(loaded.messages.map(messageDisplayText), ['One.', 'Two changed.', 'Three.']);
  assert.equal(loaded.messages[1].role, 'user');
  assert.equal(loaded.header.chat_metadata.note, 'keep');
});

test('appends through index operations without rewriting the body', async () => {
  const initial = [messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('One.')] }] }] })];
  const first = await saveChat(alice, 'Mira', 'patch append', {
    header: storage.createChatHeader({ note: 'keep' }),
    messages: initial
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const before = await fs.readFile(first.path, 'utf8');

  const appended = messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('Two.')] }] }] });
  const second = await saveChat(alice, 'Mira', 'patch append', {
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
  assert.deepEqual(loaded.messages.map(messageDisplayText), ['One.', 'Two.']);
});

test('applies inserts and deletes against the saved baseline', async () => {
  const initial = [
    messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('One.')] }] }] }),
    messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('Two.')] }] }] }),
    messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('Three.')] }] }] })
  ];
  const saved = await saveChat(alice, 'Mira', 'patch shape', { messages: initial }, {
    expectedRevision: null,
    backupThrottleMs: 0
  });

  const inserted = messageFixture({ swipes: [{ speaker: { name: 'Mira' }, rounds: [{ segments: [textSegment('Middle.')] }] }] });
  const first = await saveChat(alice, 'Mira', 'patch shape', {}, {
    expectedRevision: saved.revision,
    backupThrottleMs: 0,
    ops: [{ index: 1, delete: 0, insert: [inserted] }],
    baseCount: 3
  });

  const second = await saveChat(alice, 'Mira', 'patch shape', {}, {
    expectedRevision: first.revision,
    backupThrottleMs: 0,
    ops: [{ index: 0, delete: 2, insert: [] }],
    baseCount: 4
  });
  assert.ok(second.revision);

  const loaded = await storage.loadChat(alice, 'Mira', 'patch shape');
  assert.deepEqual(loaded.messages.map(messageDisplayText), ['Two.', 'Three.']);
});

test('rejects operations against a stale or invalid baseline', async () => {
  const saved = await saveChat(alice, 'Mira', 'bad patch', {
    messages: [textMessageFixture('One.', {  })]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  await assert.rejects(
    saveChat(alice, 'Mira', 'bad patch', {}, {
      expectedRevision: saved.revision,
      backupThrottleMs: 0,
      ops: [{ index: 0, delete: 1, insert: [] }],
      baseCount: 2
    }),
    storage.RevisionConflictError
  );
  await assert.rejects(
    saveChat(alice, 'Mira', 'bad patch', {}, {
      expectedRevision: saved.revision,
      backupThrottleMs: 0,
      ops: [{ index: 2, delete: 0, insert: [] }],
      baseCount: 1
    }),
    storage.InvalidChatError
  );
  await assert.rejects(
    saveChat(alice, 'Mira', 'missing patch', {}, {
      expectedRevision: null,
      backupThrottleMs: 0,
      ops: [],
      baseCount: 0
    }),
    storage.InvalidChatError
  );
});
