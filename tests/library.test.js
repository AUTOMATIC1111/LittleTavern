import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from './support/zip.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-library-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const characters = await import('../lib/characters.js');
const starterCard = await import('../lib/starter-character.js');
const { activeSwipeIndex, messageDisplayText, messageSpeakerOf } = await import('../public/message-view.js');
const { canonicalMessages, messageFixture, roundFixture, swipeFixture, swipeText, textSegment, textMessageFixture } = await import('./support/message-fixtures.js');

const storageSaveChat = storage.saveChat;
function saveChat(u, character, chatName, chat, options = {}) {
  return storageSaveChat(u, character, chatName, {
    ...chat,
    ...(Array.isArray(chat.messages) ? { messages: canonicalMessages(chat.messages) } : {})
  }, options);
}

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeFile(relative, content) {
  const target = path.join(root, 'users', 'reader', relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, 'utf8');
  return target;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

function pngCard(card) {
  const encoded = Buffer.from(JSON.stringify(card)).toString('base64');
  const text = Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(encoded, 'latin1')]);
  return Buffer.concat([PNG_SIGNATURE, pngChunk('tEXt', text), pngChunk('IEND', Buffer.alloc(0))]);
}

test('lists character cards and chats-only directories', async () => {
  await writeFile('characters/Seraphina/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Seraphina' }
  }));
  await fs.mkdir(path.join(root, 'users', 'reader', 'characters', 'Mira Chat', 'chats'), { recursive: true });

  const result = await characters.listCharacters(user);
  assert.deepEqual(result.map(character => character.id), ['Mira Chat', 'Seraphina']);
  assert.deepEqual(result.map(character => character.name), ['Mira Chat', 'Seraphina']);
  assert.equal(result.find(character => character.id === 'Mira Chat').hasCard, false);
  assert.equal(result.find(character => character.id === 'Seraphina').hasCard, true);
  for (const character of result) {
    assert.equal(character.chatCount, 0);
    assert.ok(Number.isFinite(character.createdAt));
    assert.ok(Number.isFinite(character.updatedAt));
  }
});

test('reports chat counts and timestamps for character sorting', async () => {
  await writeFile('characters/Metadata/card.json', JSON.stringify({ data: { name: 'Metadata' } }));
  await writeFile('characters/Metadata/chats/one.jsonl', '{}\n');
  await writeFile('characters/Metadata/chats/two.jsonl', '{}\n');
  await writeFile('characters/Metadata/chats/notes.txt', 'ignored');
  await writeFile('characters/No Card/chats/chat.jsonl', '{}\n');

  const result = await characters.listCharacters(user);
  const card = result.find(character => character.id === 'Metadata');
  assert.equal(card.chatCount, 2);
  assert.ok(Number.isFinite(card.createdAt));
  assert.ok(Number.isFinite(card.updatedAt));
  assert.ok(card.updatedAt >= card.createdAt);

  const chatsOnly = result.find(character => character.id === 'No Card');
  assert.equal(chatsOnly.hasCard, false);
  assert.equal(chatsOnly.chatCount, 1);
  assert.ok(chatsOnly.updatedAt >= chatsOnly.createdAt);
});

test('refreshes cached character metadata when files change', async () => {
  await writeFile('characters/Cached/card.json', JSON.stringify({ data: { name: 'Cached One' } }));

  let listed = (await characters.listCharacters(user)).find(character => character.id === 'Cached');
  assert.equal(listed.name, 'Cached One');
  assert.equal(listed.chatCount, 0);

  await writeFile('characters/Cached/chats/first.jsonl', '{}\n');
  await writeFile('characters/Cached/card.json', JSON.stringify({ data: { name: 'Cached Updated' } }));

  listed = (await characters.listCharacters(user)).find(character => character.id === 'Cached');
  assert.equal(listed.name, 'Cached Updated');
  assert.equal(listed.chatCount, 1);
});

test('queries characters with search, sort, paging, and random seed', async () => {
  await writeFile('characters/Alpha/card.json', JSON.stringify({ data: { name: 'Alpha Query' } }));
  await writeFile('characters/Beta/card.json', JSON.stringify({ data: { name: 'Beta Query' } }));
  await writeFile('characters/Gamma/card.json', JSON.stringify({ data: { name: 'Gamma Query' } }));

  const first = await characters.queryCharacters(user, { query: 'query', sort: 'name-desc', page: 1, pageSize: 2 });
  assert.equal(first.total, 3);
  assert.equal(first.allTotal, (await characters.listCharacters(user)).length);
  assert.equal(first.pageCount, 2);
  assert.deepEqual(first.characters.map(character => character.name), ['Gamma Query', 'Beta Query']);

  const second = await characters.queryCharacters(user, { query: 'query', sort: 'name-desc', page: 2, pageSize: 2 });
  assert.equal(second.page, 2);
  assert.deepEqual(second.characters.map(character => character.name), ['Alpha Query']);

  const randomA = await characters.queryCharacters(user, { sort: 'random', seed: 12345, pageSize: 100 });
  const randomB = await characters.queryCharacters(user, { sort: 'random', seed: 12345, pageSize: 100 });
  assert.equal(randomA.seed, 12345);
  assert.deepEqual(randomA.characters.map(character => character.id), randomB.characters.map(character => character.id));

  const meta = await characters.getCharacterMeta(user, 'Beta');
  assert.equal(meta.name, 'Beta Query');
  assert.equal(await characters.getCharacterMeta(user, 'Missing'), null);
});

test('sorts characters by the last message date across chats', async () => {
  await writeFile('characters/Fresh/card.json', JSON.stringify({ data: { name: 'Fresh' } }));
  await writeFile('characters/Stale/card.json', JSON.stringify({ data: { name: 'Stale' } }));
  await writeFile('characters/Fresh/chats/first.jsonl', [
    JSON.stringify({ chat_metadata: {}, user_name: 'Traveler', character_name: 'Fresh' }),
    JSON.stringify(textMessageFixture('Early.', { name: 'Traveler', createdAt: '2030-01-01T00:00:00.000Z', role: 'user' })),
    ''
  ].join('\n'));
  await writeFile('characters/Fresh/chats/second.jsonl', [
    JSON.stringify({ chat_metadata: {}, user_name: 'Traveler', character_name: 'Fresh' }),
    JSON.stringify(textMessageFixture('Late.', { createdAt: '2035-06-01T00:00:00.000Z', speaker: { name: 'Fresh' } })),
    ''
  ].join('\n'));
  await writeFile('characters/Stale/chats/only.jsonl', [
    JSON.stringify({ chat_metadata: {}, user_name: 'Traveler', character_name: 'Stale' }),
    JSON.stringify(textMessageFixture('Old.', { createdAt: '2020-01-01T00:00:00.000Z', speaker: { name: 'Stale' } })),
    ''
  ].join('\n'));

  const listed = await characters.listCharacters(user);
  const fresh = listed.find(character => character.id === 'Fresh');
  assert.equal(fresh.lastMessageAt, Date.parse('2035-06-01T00:00:00.000Z'));
  assert.equal(listed.find(character => character.id === 'Stale').lastMessageAt, Date.parse('2020-01-01T00:00:00.000Z'));

  const sorted = await characters.queryCharacters(user, { sort: 'last-message-desc', pageSize: 200 });
  assert.deepEqual(sorted.characters.slice(0, 2).map(character => character.id), ['Fresh', 'Stale']);

  const ascending = await characters.queryCharacters(user, { sort: 'last-message-asc', pageSize: 200 });
  assert.ok(ascending.characters.findIndex(character => character.id === 'Stale') < ascending.characters.findIndex(character => character.id === 'Fresh'));
});

test('uses canonical message createdAt for the last message date', async () => {
  await writeFile('characters/Canonical/card.json', JSON.stringify({ data: { name: 'Canonical' } }));
  await saveChat(user, 'Canonical', 'modern', {
    header: { chat_metadata: {}, user_name: 'Traveler', character_name: 'Canonical' },
    messages: [messageFixture({
      id: 'msg_modern',
      createdAt: '2037-02-03T04:05:06.000Z',
      swipes: [{
        createdAt: '2037-02-03T04:05:06.000Z',
        rounds: [{ segments: [textSegment('Modern.')] }]
      }]
    })]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  const listed = await characters.listCharacters(user);
  assert.equal(listed.find(character => character.id === 'Canonical').lastMessageAt, Date.parse('2037-02-03T04:05:06.000Z'));
});

test('refreshes the cached last message date after an in-place chat append', async () => {
  await writeFile('characters/Append Target/card.json', JSON.stringify({ data: { name: 'Append Target' } }));
  await writeFile('characters/Append Rival/card.json', JSON.stringify({ data: { name: 'Append Rival' } }));
  const firstMessage = textMessageFixture('Early.', { createdAt: '2038-01-01T00:00:00.000Z', speaker: { name: 'Append Target' } });
  const rivalMessage = textMessageFixture('Middle.', { createdAt: '2038-03-01T00:00:00.000Z', speaker: { name: 'Append Rival' } });
  const targetHeader = { chat_metadata: {}, user_name: 'Traveler', character_name: 'Append Target' };
  const rivalHeader = { chat_metadata: {}, user_name: 'Traveler', character_name: 'Append Rival' };
  const first = await saveChat(user, 'Append Target', 'thread', {
    header: targetHeader,
    messages: [firstMessage]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  await saveChat(user, 'Append Rival', 'thread', {
    header: rivalHeader,
    messages: [rivalMessage]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  let sorted = await characters.queryCharacters(user, { query: 'Append', sort: 'last-message-desc', pageSize: 200 });
  assert.deepEqual(sorted.characters.map(character => character.id), ['Append Rival', 'Append Target']);

  const second = await saveChat(user, 'Append Target', 'thread', {
    header: targetHeader,
    messages: [
      firstMessage,
      textMessageFixture('Later.', { createdAt: '2038-06-01T00:00:00.000Z', speaker: { name: 'Append Target' } })
    ]
  }, { expectedRevision: first.revision, backupThrottleMs: 0 });
  assert.equal(second.appended, true);

  const listed = (await characters.listCharacters(user)).find(character => character.id === 'Append Target');
  assert.equal(listed.lastMessageAt, Date.parse('2038-06-01T00:00:00.000Z'));
  sorted = await characters.queryCharacters(user, { query: 'Append', sort: 'last-message-desc', pageSize: 200 });
  assert.deepEqual(sorted.characters.map(character => character.id), ['Append Target', 'Append Rival']);
});

test('lists chats with message metadata and unreadable files', async () => {
  const first = await saveChat(user, 'Seraphina', 'evening', {
    messages: [
      textMessageFixture('Hello.', { name: 'Traveler', role: 'user' }),
      textMessageFixture('Welcome back.', { speaker: { name: 'Seraphina' } })
    ]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  await writeFile('characters/Seraphina/chats/broken.jsonl', '{not json');

  const chats = await storage.listChats(user, 'Seraphina');
  assert.equal(chats.length, 2);

  const evening = chats.find(chat => chat.name === 'evening');
  assert.equal(evening.revision, first.revision);
  assert.equal(evening.messageCount, 2);
  assert.equal(evening.lastMessage, 'Welcome back.');
  assert.equal(evening.error, undefined);

  const broken = chats.find(chat => chat.name === 'broken');
  assert.ok(broken.error);
  assert.equal(broken.messageCount, 0);
});

test('returns an empty chat list for an unknown character', async () => {
  assert.deepEqual(await storage.listChats(user, 'Nobody'), []);
});

test('lists chat names without reading summaries', async () => {
  await saveChat(user, 'NameOnly', 'first', { messages: [] }, { expectedRevision: null });
  await saveChat(user, 'NameOnly', 'second', { messages: [] }, { expectedRevision: null });
  await writeFile('characters/NameOnly/chats/broken.jsonl', '{not json');

  assert.deepEqual(await storage.listChatNames(user, 'NameOnly'), ['broken', 'first', 'second']);
  assert.deepEqual(await storage.listChatNames(user, 'Nobody'), []);
});

test('creates a character card and keeps ids unique', async () => {
  const created = await characters.createCharacter(user, {
    name: 'Mira',
    description: 'A traveler.',
    first_mes: 'Hello there.'
  });

  assert.equal(created.id, 'Mira');
  assert.equal(created.name, 'Mira');
  assert.equal(created.hasCard, true);

  const card = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Mira', 'card.json'), 'utf8'));
  assert.equal(card.spec, 'chara_card_v2');
  assert.equal(card.data.name, 'Mira');
  assert.equal(card.data.first_mes, 'Hello there.');

  const second = await characters.createCharacter(user, { name: 'Mira' });
  assert.notEqual(second.id, created.id);
});

test('creates a new chat with the character first message', async () => {
  await characters.createCharacter(user, {
    name: 'Orion',
    first_mes: 'The observatory doors open.'
  });

  const first = await characters.createChat(user, 'Orion');
  assert.match(first.name, /^Chat /);
  assert.equal(first.messageCount, 1);
  assert.equal(typeof first.revision, 'string');

  const loaded = await storage.loadChat(user, 'Orion', first.name);
  assert.equal(loaded.messages.length, 1);
  const greeting = loaded.messages[0];
  assert.equal(greeting.role, 'assistant');
  assert.equal(messageSpeakerOf(greeting)?.name, 'Orion');
  assert.equal(messageDisplayText(greeting), 'The observatory doors open.');
  assert.equal(greeting.swipes.length, 1);
  assert.equal(swipeText(greeting, 0), 'The observatory doors open.');
  assert.equal(activeSwipeIndex(greeting), 0);

  const second = await characters.createChat(user, 'Orion');
  assert.notEqual(second.name, first.name);
});

test('updates greeting-only chats when the character greeting changes', async () => {
  await characters.createCharacter(user, { name: 'Greeting Sync', first_mes: 'Old greeting.' });
  const greetingOnly = await characters.createChat(user, 'Greeting Sync');
  const withHistory = await characters.createChat(user, 'Greeting Sync');

  const historyChat = await storage.loadChat(user, 'Greeting Sync', withHistory.name);
  historyChat.messages.push(canonicalMessages([textMessageFixture('Hi.', { name: 'Traveler', role: 'user' })])[0]);
  await saveChat(user, 'Greeting Sync', withHistory.name, {
    header: historyChat.header,
    messages: historyChat.messages
  }, { expectedRevision: historyChat.revision });

  await characters.updateCharacter(user, 'Greeting Sync', { name: 'Greeting Sync', first_mes: 'New greeting.' });

  const updated = await storage.loadChat(user, 'Greeting Sync', greetingOnly.name);
  assert.equal(updated.messages.length, 1);
  assert.equal(messageDisplayText(updated.messages[0]), 'New greeting.');
  assert.equal(swipeText(updated.messages[0], 0), 'New greeting.');
  assert.equal(activeSwipeIndex(updated.messages[0]), 0);

  const untouched = await storage.loadChat(user, 'Greeting Sync', withHistory.name);
  assert.equal(messageDisplayText(untouched.messages[0]), 'Old greeting.');
  assert.equal(untouched.messages.length, 2);
});

test('updates greeting speaker names when the character is renamed', async () => {
  await characters.createCharacter(user, {
    name: 'Speaker Rename',
    first_mes: 'Hello.',
    alternate_greetings: ['Second.']
  });
  const chat = await characters.createChat(user, 'Speaker Rename');
  const before = await storage.loadChat(user, 'Speaker Rename', chat.name);
  assert.equal(messageSpeakerOf(before.messages[0])?.name, 'Speaker Rename');
  assert.deepEqual(
    before.messages[0].swipes.map(swipe => swipe.speaker?.name),
    ['Speaker Rename', 'Speaker Rename']
  );

  await characters.updateCharacter(user, 'Speaker Rename', {
    name: 'Renamed Speaker',
    first_mes: 'Hello.',
    alternate_greetings: ['Second.']
  });

  const after = await storage.loadChat(user, 'Speaker Rename', chat.name);
  assert.equal(messageSpeakerOf(after.messages[0])?.name, 'Renamed Speaker');
  assert.deepEqual(
    after.messages[0].swipes.map(swipe => swipe.speaker?.name),
    ['Renamed Speaker', 'Renamed Speaker']
  );
});

test('adds a greeting to an empty chat when the character gains one', async () => {
  await characters.createCharacter(user, { name: 'Late Greeting' });
  const created = await characters.createChat(user, 'Late Greeting');
  const empty = await storage.loadChat(user, 'Late Greeting', created.name);
  assert.equal(empty.messages.length, 0);

  await characters.updateCharacter(user, 'Late Greeting', { name: 'Late Greeting', first_mes: 'Finally here.' });

  const updated = await storage.loadChat(user, 'Late Greeting', created.name);
  assert.equal(updated.messages.length, 1);
  assert.equal(messageDisplayText(updated.messages[0]), 'Finally here.');
  assert.equal(swipeText(updated.messages[0], 0), 'Finally here.');
  assert.equal(activeSwipeIndex(updated.messages[0]), 0);
});

test('creates a new chat with alternate greetings as swipes', async () => {
  await characters.createCharacter(user, {
    name: 'Many Greetings',
    first_mes: 'First.',
    alternate_greetings: ['Second.', 'Third.', '']
  });
  const created = await characters.createChat(user, 'Many Greetings');
  const loaded = await storage.loadChat(user, 'Many Greetings', created.name);
  assert.deepEqual([0, 1, 2].map(index => swipeText(loaded.messages[0], index)), ['First.', 'Second.', 'Third.']);
  assert.equal(messageDisplayText(loaded.messages[0]), 'First.');
  assert.equal(activeSwipeIndex(loaded.messages[0]), 0);
  assert.equal(loaded.messages[0].swipes.length, 3);

  await characters.updateCharacter(user, 'Many Greetings', {
    name: 'Many Greetings',
    first_mes: 'First new.',
    alternate_greetings: ['Second new.', 'Third.', '']
  });

  const updated = await storage.loadChat(user, 'Many Greetings', created.name);
  assert.deepEqual([0, 1, 2].map(index => swipeText(updated.messages[0], index)), ['First new.', 'Second new.', 'Third.']);
  assert.equal(messageDisplayText(updated.messages[0]), 'First new.');
  assert.equal(activeSwipeIndex(updated.messages[0]), 0);
});

test('creates a chat from provided draft messages and header', async () => {
  await characters.createCharacter(user, { name: 'Draft Card', first_mes: 'Ignored greeting.' });
  const messages = [messageFixture({
    id: 'msg_draft',
    role: 'assistant',
    createdAt: '2026-11-15T00:00:00.000Z',
    activeSwipeId: 'sw_2',
    swipes: [
      swipeFixture({
        id: 'sw_1',
        speaker: { name: 'Draft Card' },
        createdAt: '2026-11-15T00:00:00.000Z',
        rounds: [roundFixture({ segments: [textSegment('First greeting.')] })]
      }),
      swipeFixture({
        id: 'sw_2',
        speaker: { name: 'Draft Card' },
        createdAt: '2026-11-15T00:00:00.000Z',
        rounds: [roundFixture({ segments: [textSegment('Second greeting.')] })]
      })
    ]
  })];

  const created = await characters.createChat(user, 'Draft Card', {
    messages,
    header: { chat_metadata: { note: 'keep' } }
  });

  assert.equal(created.messageCount, 1);
  assert.equal(created.header.chat_metadata.note, 'keep');
  assert.equal(typeof created.header.chat_metadata.integrity, 'string');

  const loaded = await storage.loadChat(user, 'Draft Card', created.name);
  assert.deepEqual([0, 1].map(index => swipeText(loaded.messages[0], index)), ['First greeting.', 'Second greeting.']);
  assert.equal(messageDisplayText(loaded.messages[0]), 'Second greeting.');
  assert.equal(activeSwipeIndex(loaded.messages[0]), 1);
  assert.equal(loaded.header.chat_metadata.note, 'keep');
});

test('updates a character card and preserves unknown fields', async () => {
  await writeFile('characters/Ines/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    extra_top: 'keep',
    data: {
      name: 'Ines',
      description: 'Old',
      extensions: { foo: 'bar' }
    }
  }));

  const updated = await characters.updateCharacter(user, 'Ines', {
    name: 'Ines Vale',
    description: 'New',
    personality: 'Calm',
    creator: 'Ari',
    character_version: '1.2',
    creator_notes: 'Best at dusk.',
    tags: ['calm', ' watcher '],
    alternate_greetings: ['Another opening.', ''],
    persona: true,
    persona_fields: ['description', 'personality', 'unknown']
  });

  assert.equal(updated.id, 'Ines');
  assert.equal(updated.name, 'Ines Vale');
  assert.equal(updated.description, 'New');
  assert.equal(updated.personality, 'Calm');
  assert.equal(updated.creator, 'Ari');
  assert.equal(updated.character_version, '1.2');
  assert.equal(updated.creator_notes, 'Best at dusk.');
  assert.deepEqual(updated.tags, ['calm', 'watcher']);
  assert.deepEqual(updated.alternate_greetings, ['Another opening.', '']);
  assert.equal(updated.persona, true);
  assert.deepEqual(updated.personaFields, ['description', 'personality']);

  const raw = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Ines', 'card.json'), 'utf8'));
  assert.equal(raw.extra_top, 'keep');
  assert.deepEqual(raw.data.extensions, {
    foo: 'bar',
    little_tavern: { persona: true, persona_fields: ['description', 'personality'], creator_notes_plain: 'Best at dusk.' }
  });

  const exported = await characters.exportCharacterCard(user, 'Ines');
  assert.equal(exported.data.extensions.little_tavern, undefined);
  assert.equal(exported.data.extensions.foo, 'bar');
  assert.equal(raw.data.name, 'Ines Vale');
  assert.equal(raw.data.personality, 'Calm');
  assert.equal(raw.data.creator, 'Ari');
  assert.equal(raw.data.character_version, '1.2');
  assert.equal(raw.data.creator_notes, 'Best at dusk.');
  assert.deepEqual(raw.data.tags, ['calm', 'watcher']);
  assert.deepEqual(raw.data.alternate_greetings, ['Another opening.', '']);

  await assert.rejects(characters.updateCharacter(user, 'Ines', { name: '' }));
});

test('returns full character card fields', async () => {
  await characters.createCharacter(user, {
    name: 'Vale',
    description: 'A quiet watcher.',
    personality: 'Patient.',
    scenario: 'A rooftop.',
    first_mes: 'You are late.',
    alternate_greetings: ['You are early.', ''],
    system_prompt: 'Speak plainly.',
    creator: 'Ari',
    character_version: '2.0',
    creator_notes: 'Written for night scenes.',
    tags: ['quiet', 'watcher'],
    persona: true,
    persona_fields: ['description']
  });

  const card = await characters.getCharacterCard(user, 'Vale');
  assert.equal(card.name, 'Vale');
  assert.equal(card.description, 'A quiet watcher.');
  assert.equal(card.personality, 'Patient.');
  assert.equal(card.scenario, 'A rooftop.');
  assert.equal(card.first_mes, 'You are late.');
  assert.deepEqual(card.alternate_greetings, ['You are early.', '']);
  assert.equal(card.system_prompt, 'Speak plainly.');
  assert.equal(card.creator, 'Ari');
  assert.equal(card.character_version, '2.0');
  assert.equal(card.creator_notes, 'Written for night scenes.');
  assert.deepEqual(card.tags, ['quiet', 'watcher']);
  assert.equal(card.persona, true);
  assert.deepEqual(card.personaFields, ['description']);
});

test('stores creator notes as plain text for character subtitles', async () => {
  await writeFile('characters/Plain Notes/card.json', JSON.stringify({
    data: { name: 'Plain Notes', creator_notes: '<p>Old <strong>HTML</strong> note</p>' }
  }));

  let listed = (await characters.listCharacters(user)).find(character => character.id === 'Plain Notes');
  assert.equal(listed.creatorNotes, 'Old HTML note');

  const created = await characters.createCharacter(user, {
    name: 'Markdown Notes',
    creator_notes: '# Title\n\nA **bold** [link](https://example.test).'
  });
  const raw = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Markdown Notes', 'card.json'), 'utf8'));
  assert.equal(raw.data.creator_notes, '# Title\n\nA **bold** [link](https://example.test).');
  assert.equal(raw.data.extensions.little_tavern.creator_notes_plain, 'Title\n\nA bold link.');

  listed = (await characters.listCharacters(user)).find(character => character.id === created.id);
  assert.equal(listed.creatorNotes, 'Title\n\nA bold link.');

  const updated = await characters.updateCharacter(user, created.id, {
    name: 'Markdown Notes',
    creator_notes: '<p>New <em>plain</em> note</p>'
  });
  assert.equal(updated.creator_notes, '<p>New <em>plain</em> note</p>');

  listed = (await characters.listCharacters(user)).find(character => character.id === created.id);
  assert.equal(listed.creatorNotes, 'New plain note');

  const updatedRaw = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Markdown Notes', 'card.json'), 'utf8'));
  assert.equal(updatedRaw.data.extensions.little_tavern.creator_notes_plain, 'New plain note');
});

test('truncates creator notes in list results while searching the full text', async () => {
  const longNotes = `${'a'.repeat(characters.CREATOR_NOTES_PREVIEW_LIMIT + 100)} needle`;
  await writeFile('characters/Long Notes/card.json', JSON.stringify({
    data: { name: 'Long Notes', creator_notes: longNotes }
  }));

  const found = await characters.queryCharacters(user, { query: 'needle', pageSize: 100 });
  const listed = found.characters.find(character => character.id === 'Long Notes');
  assert.ok(listed);
  assert.equal(listed.creatorNotes, longNotes.slice(0, characters.CREATOR_NOTES_PREVIEW_LIMIT));
  assert.equal(
    (await characters.listCharacters(user)).find(character => character.id === 'Long Notes').creatorNotes,
    longNotes
  );
});

test('exports the stored card unchanged', async () => {
  const source = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Exported', custom_field: 'kept' },
    custom_root: { kept: true }
  };
  await writeFile('characters/Exported/card.json', JSON.stringify(source));

  assert.deepEqual(await characters.exportCharacterCard(user, 'Exported'), source);
  await assert.rejects(characters.exportCharacterCard(user, 'Missing'), error => error.status === 404);
});

test('stores a persona override on the character card', async () => {
  const created = await characters.createCharacter(user, {
    name: 'Override Holder',
    persona_override: 'Narrator Persona'
  });

  const card = await characters.getCharacterCard(user, created.id);
  assert.equal(card.personaOverride, 'Narrator Persona');

  const listed = (await characters.listCharacters(user)).find(character => character.id === created.id);
  assert.equal(listed.personaOverride, 'Narrator Persona');

  const meta = await characters.getCharacterMeta(user, created.id);
  assert.equal(meta.personaOverride, 'Narrator Persona');

  const updated = await characters.updateCharacter(user, created.id, {
    name: 'Override Holder',
    persona_override: ''
  });
  assert.equal(updated.personaOverride, '');
});

test('stores a context builder override on the character card', async () => {
  const created = await characters.createCharacter(user, {
    name: 'Context Override Holder',
    context_override: 'compact'
  });

  const card = await characters.getCharacterCard(user, created.id);
  assert.equal(card.contextOverride, 'compact');

  const exported = await characters.exportCharacterCard(user, created.id);
  assert.equal(exported.data.extensions?.little_tavern?.context_override, undefined);

  const listed = (await characters.listCharacters(user)).find(character => character.id === created.id);
  assert.equal(listed.contextOverride, 'compact');

  const meta = await characters.getCharacterMeta(user, created.id);
  assert.equal(meta.contextOverride, 'compact');

  const updated = await characters.updateCharacter(user, created.id, {
    name: 'Context Override Holder',
    context_override: ''
  });
  assert.equal(updated.contextOverride, '');
});

test('stores an avatar crop on the character card and exports it as an extension field', async () => {
  const created = await characters.createCharacter(user, { name: 'Crop Holder' });

  const updated = await characters.updateCharacter(user, created.id, {
    name: 'Crop Holder',
    avatar_crop: { zoom: 1.8, x: 0.25, y: 0.75 }
  });
  assert.deepEqual(updated.avatarCrop, { zoom: 1.8, x: 0.25, y: 0.75 });

  const card = await characters.getCharacterCard(user, created.id);
  assert.deepEqual(card.avatarCrop, { zoom: 1.8, x: 0.25, y: 0.75 });

  const listed = (await characters.listCharacters(user)).find(character => character.id === created.id);
  assert.deepEqual(listed.avatarCrop, { zoom: 1.8, x: 0.25, y: 0.75 });

  const persona = await characters.createCharacter(user, { name: 'Crop Persona', persona: true });
  await characters.updateCharacter(user, persona.id, {
    name: 'Crop Persona',
    persona: true,
    avatar_crop: { zoom: 1.5, x: 0.4, y: 0.6 }
  });
  const listedPersona = (await characters.queryCharacters(user, { pageSize: 200 })).personas.find(item => item.id === persona.id);
  assert.deepEqual(listedPersona.avatarCrop, { zoom: 1.5, x: 0.4, y: 0.6 });

  const exported = await characters.exportCharacterCard(user, created.id);
  assert.deepEqual(exported.data.extensions.little_tavern.avatar_crop, { zoom: 1.8, x: 0.25, y: 0.75 });

  const reimported = await characters.importCharacterCard(user, {
    data: Buffer.from(JSON.stringify(exported)),
    filename: 'crop-holder.json'
  });
  assert.deepEqual((await characters.getCharacterCard(user, reimported.id)).avatarCrop, { zoom: 1.8, x: 0.25, y: 0.75 });

  await writeFile('characters/Hand Crop/card.json', JSON.stringify({
    data: {
      name: 'Hand Crop',
      extensions: { little_tavern: { avatar_crop: { zoom: 2, x: 0.25, y: -0.25 } } }
    }
  }));
  assert.deepEqual((await characters.getCharacterCard(user, 'Hand Crop')).avatarCrop, { zoom: 2, x: 0.25, y: 0 });

  const clamped = await characters.updateCharacter(user, created.id, {
    name: 'Crop Holder',
    avatar_crop: { zoom: 20, x: 9, y: -9 }
  });
  assert.deepEqual(clamped.avatarCrop, { zoom: 8, x: 1, y: 0 });

  await characters.updateCharacter(user, created.id, { name: 'Crop Holder', avatar_crop: null });
  const cleared = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Crop Holder', 'card.json'), 'utf8'));
  assert.equal(cleared.data.extensions?.little_tavern?.avatar_crop, undefined);
});

test('stores extension fields on the character card and exports them', async () => {
  const created = await characters.createCharacter(user, { name: 'Sound Keeper' });
  const sounds = [{ title: 'Bell; category=music; music=1', code: 's("bell")' }];

  const updated = await characters.updateCharacter(user, created.id, {
    name: 'Sound Keeper',
    extensions: { little_tavern_strudel: { sounds } }
  });
  assert.deepEqual(updated.extensions.little_tavern_strudel, { sounds });

  const card = await characters.getCharacterCard(user, created.id);
  assert.deepEqual(card.extensions.little_tavern_strudel, { sounds });

  const exported = await characters.exportCharacterCard(user, created.id);
  assert.deepEqual(exported.data.extensions.little_tavern_strudel.sounds, sounds);

  const reimported = await characters.importCharacterCard(user, {
    data: Buffer.from(JSON.stringify(exported)),
    filename: 'sound-keeper.json'
  });
  assert.deepEqual((await characters.getCharacterCard(user, reimported.id)).extensions.little_tavern_strudel.sounds, sounds);
});

test('exports card extension fields as stored without key aliasing', async () => {
  const sounds = [{ title: 'Bell; music=1', code: 's("bell")' }];
  await writeFile('characters/Legacy Sounds/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Legacy Sounds',
      extensions: { strudel: { sounds } }
    }
  }));

  const exported = await characters.exportCharacterCard(user, 'Legacy Sounds');
  assert.deepEqual(exported.data.extensions.strudel, { sounds });
  assert.equal(exported.data.extensions.little_tavern_strudel, undefined);
});

test('deletes a character with its chats and avatar', async () => {
  const png = pngCard({ data: { name: 'Doomed' } });
  await characters.importCharacterCard(user, { data: png, filename: 'doomed.png' });
  await characters.createChat(user, 'Doomed');

  const characterPath = path.join(root, 'users', 'reader', 'characters', 'Doomed', 'card.json');
  const chatsPath = path.join(root, 'users', 'reader', 'characters', 'Doomed', 'chats');
  const avatarPath = path.join(root, 'users', 'reader', 'characters', 'Doomed', 'avatar.png');
  assert.ok((await fs.stat(chatsPath)).isDirectory());

  const deleted = await characters.deleteCharacter(user, 'Doomed');
  assert.equal(deleted.id, 'Doomed');
  await assert.rejects(fs.stat(characterPath));
  await assert.rejects(fs.stat(chatsPath));
  await assert.rejects(fs.stat(avatarPath));
  assert.equal((await characters.listCharacters(user)).some(character => character.id === 'Doomed'), false);
  await assert.rejects(characters.deleteCharacter(user, 'Doomed'));
});

test('adds the Seraphina card from its asset archive', async () => {
  const archive = path.join(root, 'seraphina-fixture.zip');
  const png = pngCard({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Seraphina', description: 'Starter card.' }
  });
  await fs.writeFile(archive, makeZip([{ name: 'Seraphina.png', data: png }]));

  const starterUser = { handle: 'seraphina-reader' };
  const imported = await starterCard.addSeraphinaCard(starterUser, { archive });
  assert.equal(imported.name, 'Seraphina');
  assert.equal(imported.hasCard, true);
  assert.equal(imported.hasAvatar, true);
  const stored = await characters.getCharacterCard(starterUser, imported.id);
  assert.equal(stored.name, 'Seraphina');
  assert.equal(stored.description, 'Starter card.');

  await assert.rejects(
    starterCard.loadSeraphinaCard({ archive: path.join(root, 'missing-seraphina.zip') }),
    error => error.code === 'ENOENT'
  );
  const badArchive = path.join(root, 'bad-seraphina.zip');
  await fs.writeFile(badArchive, makeZip([{ name: 'notes.txt', data: 'not a card' }]));
  await assert.rejects(
    starterCard.loadSeraphinaCard({ archive: badArchive }),
    /Seraphina card was not found/
  );
});

test('adds the Tutorial Wisp card from its extension', async () => {
  const starterUser = { handle: 'tutorial-reader' };
  const imported = await starterCard.addTutorialWispCard(starterUser);
  assert.equal(imported.name, 'Tutorial Wisp');
  assert.equal(imported.hasCard, true);
  assert.equal(imported.hasAvatar, true);
  const stored = await characters.getCharacterCard(starterUser, imported.id);
  assert.equal(stored.name, 'Tutorial Wisp');
  assert.equal(stored.alternate_greetings.length, 2);
  assert.match(stored.alternate_greetings[1], /^That's it - I only made two/);
  assert.doesNotMatch(stored.alternate_greetings[1], /end_chat/);
  assert.match(stored.first_mes, /<tutorial-line>.* -> the right arrow<\/tutorial-line>/);
  assert.match(stored.first_mes, /<end_chat>/);
  assert.deepEqual(stored.extensions.little_tavern.avatar_crop, {
    zoom: 2.149,
    x: 0.6308,
    y: 0.5614
  });
  assert.equal(imported.importSummary.avatar.imported, true);
  const avatarFile = path.join(root, 'users', 'tutorial-reader', 'characters', 'Tutorial Wisp', 'avatar.svg');
  assert.ok((await fs.stat(avatarFile)).isFile());
  await assert.rejects(fs.stat(path.join(root, 'users', 'tutorial-reader', 'characters', 'Tutorial Wisp', 'avatar.png')));
  const avatar = await characters.readAvatar(starterUser, imported.id);
  assert.equal(avatar.contentType, 'image/svg+xml');
  await assert.rejects(
    characters.saveAvatar(starterUser, imported.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    /PNG, JPEG, or WebP/
  );
  await assert.rejects(characters.saveSvgAvatar(starterUser, imported.id, Buffer.alloc(0)), /Avatar image is empty/);
  await assert.rejects(characters.saveSvgAvatar(starterUser, imported.id, Buffer.from('<div></div>')), /Avatar must be an SVG image/);
  await assert.rejects(
    characters.saveSvgAvatar(starterUser, imported.id, Buffer.from('<svg><script>alert(1)</script></svg>')),
    /Avatar must be a safe SVG image/
  );
  await assert.rejects(
    characters.saveSvgAvatar(starterUser, imported.id, Buffer.from('<svg onload="alert(1)"></svg>')),
    /Avatar must be a safe SVG image/
  );
  await assert.rejects(
    characters.saveSvgAvatar(starterUser, imported.id, Buffer.from('<svg><a href="javascript:alert(1)"></a></svg>')),
    /Avatar must be a safe SVG image/
  );
  await assert.rejects(
    starterCard.loadTutorialWispCard({ card: path.join(root, 'missing-tutorial-wisp.json') }),
    error => error.code === 'ENOENT'
  );
  await assert.rejects(
    starterCard.loadTutorialWispAvatar({ avatar: path.join(root, 'missing-wisp.svg') }),
    error => error.code === 'ENOENT'
  );
});

test('keeps Tutorial Wisp ahead of Seraphina on a new profile', async () => {
  const archive = path.join(root, 'wisp-order-seraphina.zip');
  const png = pngCard({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Seraphina', description: 'Starter card.' }
  });
  await fs.writeFile(archive, makeZip([{ name: 'Seraphina.png', data: png }]));
  const user = { handle: 'wisp-order-reader' };
  await starterCard.addSeraphinaCard(user, { archive });
  const imported = await starterCard.addTutorialWispCard(user, { updatedAfter: Date.now() });
  assert.equal(imported.name, 'Tutorial Wisp');
  const listed = await characters.queryCharacters(user, { sort: 'updated-desc', page: 1, pageSize: 10 });
  assert.deepEqual(listed.characters.map(character => character.name), ['Tutorial Wisp', 'Seraphina']);
});

test('imports a PNG card with an avatar and lorebook', async () => {
  const png = pngCard({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Imported Ivy',
      description: 'A fae.',
      first_mes: 'Hello.',
      character_book: { entries: [{ id: 1 }, { id: 2 }] },
      tags: ['fae'],
      extensions: { source: 'test' }
    }
  });

  const imported = await characters.importCharacterCard(user, {
    data: png,
    filename: 'main_ivy.png',
    contentType: 'image/png'
  });

  assert.equal(imported.id, 'Imported Ivy');
  assert.equal(imported.hasAvatar, true);
  assert.equal(imported.lorebookEntries, 2);
  assert.match(imported.avatarUrl, /^\/api\/characters\/Imported%20Ivy\/avatar\?v=/);
  assert.equal(imported.importSummary.format, 'PNG');
  assert.equal(imported.importSummary.bytes, png.length);
  assert.equal(imported.importSummary.greetings, 1);
  assert.deepEqual(imported.importSummary.lorebook, { entries: 2, disabled: 0 });
  assert.ok(imported.importSummary.tokens > 0);
  assert.equal(imported.importSummary.avatar.imported, true);
  assert.equal(imported.importSummary.avatar.resized, false);

  const card = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Imported Ivy', 'card.json'), 'utf8'));
  assert.equal(card.data.name, 'Imported Ivy');
  assert.equal(card.data.character_book.entries.length, 2);
  assert.deepEqual(card.data.tags, ['fae']);

  const avatar = await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Imported Ivy', 'avatar.png'));
  assert.deepEqual(avatar, png);

  const listed = (await characters.listCharacters(user)).find(character => character.id === 'Imported Ivy');
  assert.equal(listed.hasAvatar, true);
  assert.equal(listed.lorebookEntries, 2);

  const loaded = await characters.getCharacterCard(user, 'Imported Ivy');
  assert.equal(loaded.lorebookEntries, 2);
  assert.equal(loaded.hasAvatar, true);

  const storedAvatar = await characters.readAvatar(user, 'Imported Ivy');
  assert.equal(storedAvatar.contentType, 'image/png');
  assert.deepEqual(storedAvatar.data, png);
});

test('keeps imported lorebooks when editing and can remove avatars', async () => {
  await writeFile('characters/Bookkeeper/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Bookkeeper',
      description: 'Old',
      character_book: { name: 'Archive', entries: [{ id: 7 }] }
    }
  }));

  const updated = await characters.updateCharacter(user, 'Bookkeeper', {
    name: 'Bookkeeper',
    description: 'New'
  });
  assert.equal(updated.lorebookEntries, 1);

  const raw = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Bookkeeper', 'card.json'), 'utf8'));
  assert.equal(raw.data.character_book.name, 'Archive');
  assert.equal(raw.data.character_book.entries[0].id, 7);

  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(32)]);
  const saved = await characters.saveAvatar(user, 'Bookkeeper', jpeg);
  assert.equal(saved.hasAvatar, true);
  assert.equal((await characters.readAvatar(user, 'Bookkeeper')).contentType, 'image/jpeg');

  await characters.removeAvatar(user, 'Bookkeeper');
  assert.equal(await characters.readAvatar(user, 'Bookkeeper'), null);
  assert.equal((await characters.getCharacterCard(user, 'Bookkeeper')).hasAvatar, false);
});

test('exposes lorebook entries with content and metadata', async () => {
  await writeFile('characters/Lorekeeper/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Lorekeeper',
      character_book: {
        name: 'Tome',
        description: 'Old notes',
        scan_depth: 4,
        token_budget: 512,
        recursive_scanning: true,
        entries: [{
          id: 7,
          name: 'The Gate',
          comment: 'Behind the gate',
          keys: ['gate', 'door'],
          secondary_keys: ['key'],
          content: 'The **gate** is locked.',
          enabled: false,
          constant: true,
          insertion_order: 25,
          priority: 40,
          position: 'before_char'
        }]
      }
    }
  }));

  const loaded = await characters.getCharacterCard(user, 'Lorekeeper');
  assert.equal(loaded.lorebookEntries, 1);
  assert.deepEqual(loaded.lorebook, {
    name: 'Tome',
    description: 'Old notes',
    scanDepth: 4,
    tokenBudget: 512,
    recursiveScanning: true,
    enabled: true,
    entries: [{
      id: 7,
      name: 'The Gate',
      comment: 'Behind the gate',
      keys: ['gate', 'door'],
      secondaryKeys: ['key'],
      content: 'The **gate** is locked.',
      enabled: false,
      constant: true,
      selective: true,
      insertionOrder: 25,
      position: 'before_char',
      depth: 4,
      logic: 'and-any',
      caseSensitive: null
    }]
  });
});

test('edits lorebook entries and preserves extension data', async () => {
  await writeFile('characters/Editor/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Editor',
      character_book: {
        name: 'Old book',
        description: 'Old description',
        scan_depth: 2,
        token_budget: 100,
        recursive_scanning: true,
        extensions: { custom: 'book' },
        entries: [
          {
            id: 7,
            name: 'Gate',
            comment: 'Gate note',
            keys: ['gate'],
            secondary_keys: ['key'],
            content: 'Old content',
            enabled: true,
            constant: true,
            selective: true,
            insertion_order: 10,
            priority: 5,
            position: 'before_char',
            extensions: { depth: 4, custom: 'entry' }
          },
          {
            id: 8,
            name: 'Keep',
            keys: ['keep'],
            content: 'Keep content',
            enabled: true
          }
        ]
      }
    }
  }));

  const updated = await characters.updateCharacter(user, 'Editor', {
    name: 'Editor',
    lorebook: {
      name: 'New book',
      description: 'New description',
      scanDepth: 6,
      tokenBudget: 256,
      recursiveScanning: false,
      entries: [
        {
          id: 7,
          name: 'Gate',
          comment: 'Gate note',
          keys: ['gate', 'door'],
          secondaryKeys: ['key', 'lock'],
          content: 'New content',
          enabled: false,
          constant: false,
          position: 'after_char',
          caseSensitive: true
        },
        {
          id: 8,
          name: 'Keep',
          keys: ['keep'],
          content: 'Keep content',
          enabled: true,
          constant: false,
          position: '',
          caseSensitive: null
        },
        {
          id: 9,
          name: 'Added',
          keys: ['add'],
          content: 'Added content',
          enabled: true,
          constant: false,
          position: 'depth:assistant',
          depth: 6,
          logic: 'not-all',
          caseSensitive: null
        }
      ]
    }
  });

  assert.equal(updated.lorebookEntries, 3);
  assert.equal(updated.lorebook.name, 'New book');
  assert.deepEqual(updated.lorebook.entries[0], {
    id: 7,
    name: 'Gate',
    comment: 'Gate note',
    keys: ['gate', 'door'],
    secondaryKeys: ['key', 'lock'],
    content: 'New content',
    enabled: false,
    constant: false,
    selective: true,
    insertionOrder: 0,
    position: 'after_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: true
  });

  const raw = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Editor', 'card.json'), 'utf8'));
  const book = raw.data.character_book;
  assert.equal(book.name, 'New book');
  assert.equal(book.description, 'New description');
  assert.equal(book.scan_depth, 6);
  assert.equal(book.token_budget, 256);
  assert.equal(book.recursive_scanning, undefined);
  assert.equal(book.extensions.custom, 'book');
  assert.equal(book.entries.length, 3);
  assert.equal(book.entries[0].position, 'after_char');
  assert.equal(book.entries[0].extensions.position, 1);
  assert.equal(book.entries[0].extensions.depth, 4);
  assert.equal(book.entries[0].extensions.custom, 'entry');
  assert.equal(book.entries[0].case_sensitive, true);
  assert.equal(book.entries[0].selective, true);
  assert.equal(book.entries[0].priority, undefined);
  assert.deepEqual(book.entries[0].secondary_keys, ['key', 'lock']);
  assert.equal(book.entries[0].insertion_order, 0);
  assert.equal(book.entries[0].extensions.display_index, 0);
  assert.equal(book.entries[0].extensions.selectiveLogic, 0);
  assert.equal(book.entries[1].insertion_order, 10);
  assert.equal(book.entries[1].priority, undefined);
  assert.equal(book.entries[1].position, 'before_char');
  assert.equal(book.entries[2].id, 9);
  assert.equal(book.entries[2].insertion_order, 20);
  assert.equal(book.entries[2].position, 'after_char');
  assert.equal(book.entries[2].extensions.position, 4);
  assert.equal(book.entries[2].extensions.role, 2);
  assert.equal(book.entries[2].extensions.depth, 6);
  assert.equal(book.entries[2].extensions.selectiveLogic, 1);
  assert.equal(updated.lorebook.entries[2].position, 'depth:assistant');
  assert.equal(updated.lorebook.entries[2].depth, 6);
  assert.equal(updated.lorebook.entries[2].logic, 'not-all');

  const removed = await characters.updateCharacter(user, 'Editor', { name: 'Editor', lorebook: null });
  assert.equal(removed.lorebook, null);
  const rawRemoved = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Editor', 'card.json'), 'utf8'));
  assert.equal(rawRemoved.data.character_book, null);
});

test('imports a JSON card file and keeps alternate greetings', async () => {
  const json = Buffer.from(JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Json Card',
      description: 'Stored as JSON',
      creator_notes: '<p>Stored <strong>as</strong> JSON</p>',
      alternate_greetings: ['One', 'Two']
    }
  }));

  const imported = await characters.importCharacterCard(user, {
    data: json,
    filename: 'card.json',
    contentType: 'application/json'
  });

  assert.equal(imported.hasAvatar, false);
  assert.equal(imported.importSummary.format, 'JSON');
  assert.equal(imported.importSummary.bytes, json.length);
  assert.equal(imported.importSummary.greetings, 2);
  assert.deepEqual(imported.importSummary.lorebook, { entries: 0, disabled: 0 });
  assert.equal(imported.importSummary.avatar.imported, false);

  const raw = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Json Card', 'card.json'), 'utf8'));
  assert.deepEqual(raw.data.alternate_greetings, ['One', 'Two']);
  assert.equal(raw.data.creator_notes, '<p>Stored <strong>as</strong> JSON</p>');
  assert.equal(raw.data.extensions.little_tavern.creator_notes_plain, 'Stored as JSON');
});

test('reads and writes a default author note from the depth prompt extension', async () => {
  await writeFile('characters/Note Keeper/card.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Note Keeper',
      extensions: { depth_prompt: { prompt: 'Stay tense.', depth: 6, role: 'assistant' } }
    }
  }));

  const loaded = await characters.getCharacterCard(user, 'Note Keeper');
  assert.deepEqual(loaded.authorNote, { enabled: true, text: 'Stay tense.', depth: 6, role: 'assistant' });

  const updated = await characters.updateCharacter(user, 'Note Keeper', {
    name: 'Note Keeper',
    author_note: 'New guidance.',
    author_note_depth: 2,
    author_note_role: 'user'
  });
  assert.deepEqual(updated.authorNote, { enabled: true, text: 'New guidance.', depth: 2, role: 'user' });

  const stored = JSON.parse(await fs.readFile(path.join(root, 'users', 'reader', 'characters', 'Note Keeper', 'card.json'), 'utf8'));
  assert.deepEqual(stored.data.extensions.depth_prompt, { prompt: 'New guidance.', depth: 2, role: 'user' });

  const cleared = await characters.updateCharacter(user, 'Note Keeper', {
    name: 'Note Keeper',
    author_note: '',
    author_note_depth: 4,
    author_note_role: 'system'
  });
  assert.equal(cleared.authorNote, null);
});

test('sanitizes chat names and keeps suffixed names within the limit', async () => {
  await characters.createCharacter(user, { name: 'Long Chat Card', first_mes: 'Hi.' });
  const longBase = 'A'.repeat(150);
  const first = await characters.createChat(user, 'Long Chat Card', { name: longBase });
  assert.equal(first.name, 'A'.repeat(100));
  assert.equal(first.name.length, 100);

  const second = await characters.createChat(user, 'Long Chat Card', { name: longBase });
  assert.equal(second.name.length, 100);
  assert.notEqual(second.name, first.name);
  assert.equal(messageDisplayText((await storage.loadChat(user, 'Long Chat Card', second.name)).messages[0]), 'Hi.');

  const names = new Set([first.name, second.name]);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next = await characters.createChat(user, 'Long Chat Card', { name: longBase });
    assert.ok(next.name.length <= 100);
    assert.equal(names.has(next.name), false);
    names.add(next.name);
    await storage.loadChat(user, 'Long Chat Card', next.name);
  }

  const weird = await characters.createChat(user, 'Long Chat Card', { name: 'A: chat? <name>|*' });
  assert.equal(weird.name, 'A chat name');
  assert.ok((await storage.listChats(user, 'Long Chat Card')).some(chat => chat.name === weird.name));
});

test('refreshes cached chat summaries when a chat file changes', async () => {
  const first = await saveChat(user, 'Cache Test', 'cached', {
    messages: [textMessageFixture('One.', { speaker: { name: 'Iris' } })]
  }, { expectedRevision: null });
  const initial = (await storage.listChats(user, 'Cache Test'))[0];
  assert.equal(initial.revision, first.revision);
  assert.equal(initial.messageCount, 1);
  assert.equal(initial.lastMessage, 'One.');

  const second = await saveChat(user, 'Cache Test', 'cached', {
    messages: [
      textMessageFixture('One.', { speaker: { name: 'Iris' } }),
      textMessageFixture('Two.', { name: 'Reader', role: 'user' })
    ]
  }, { expectedRevision: first.revision });
  const updated = (await storage.listChats(user, 'Cache Test'))[0];
  assert.equal(updated.revision, second.revision);
  assert.equal(updated.messageCount, 2);
  assert.equal(updated.lastMessage, 'Two.');
});
