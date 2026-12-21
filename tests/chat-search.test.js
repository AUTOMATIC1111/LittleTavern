import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-chat-search-'));
process.env.TAVERN_STORAGE = root;

const storage = await import('../lib/storage.js');
const group = await import('../lib/group-chats.js');
const { searchChats } = await import('../lib/chat-search.js');
const { encodeChatV2 } = await import('../public/chat-codec.js');

const serializeChatV2 = chat => encodeChatV2(chat).text;
const { canonicalMessages, textMessageFixture } = await import('./support/message-fixtures.js');

const alice = { handle: 'alice' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function messages(...texts) {
  return texts.map((text, index) => (index % 2 === 1
    ? textMessageFixture(text, { name: 'Traveler', role: 'user' })
    : textMessageFixture(text, { speaker: { name: 'Mira' } })));
}

async function saveChat(character, name, texts, metadata = {}) {
  return storage.saveChat(
    alice,
    character,
    name,
    { header: storage.createChatHeader(metadata), messages: canonicalMessages(messages(...texts)) },
    { expectedRevision: null }
  );
}

test('finds chats by message text with a snippet and match count', async () => {
  await saveChat('Mira', 'market day', ['We walked to the market.', 'A dragon flew over the stalls.']);
  await saveChat('Mira', 'quiet evening', ['Nothing happened.', 'We slept.']);

  const results = await searchChats(alice, 'Mira', 'DRAGON');

  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'market day');
  assert.equal(results[0].matches, 1);
  assert.equal(results[0].snippet, 'A dragon flew over the stalls.');
  assert.equal(results[0].firstIndex, 1);
});

test('matches every search term inside the same message', async () => {
  await saveChat('Mira', 'two topics', ['A dragon appeared, then we found a market.']);

  const together = await searchChats(alice, 'Mira', 'dragon market');
  const apart = await searchChats(alice, 'Mira', 'dragon slept');

  assert.deepEqual(together.map(result => result.name), ['two topics']);
  assert.equal(together[0].matches, 1);
  assert.equal(together[0].firstIndex, 0);
  assert.deepEqual(apart, []);
});

test('keeps chats whose name matches without message matches', async () => {
  const results = await searchChats(alice, 'Mira', 'quiet');
  assert.deepEqual(results, [{ name: 'quiet evening', matches: 0, snippet: '' }]);
});

test('searches archived chats only when asked', async () => {
  await saveChat('Mira', 'old hunt', ['The dragon returned one last time.']);
  await storage.archiveChat(alice, 'Mira', 'old hunt');

  const live = await searchChats(alice, 'Mira', 'dragon');
  const archived = await searchChats(alice, 'Mira', 'dragon', { archived: true });

  assert.ok(!live.some(result => result.name === 'old hunt'));
  assert.deepEqual(archived.map(result => result.name), ['old hunt']);
  assert.equal(archived[0].matches, 1);
  assert.equal(archived[0].firstIndex, 0);
});

test('reads group chat content for a participant through the index', async () => {
  const created = await saveChat('Mira', 'campfire', ['The dragon circled the campfire.'], {
    group: { characters: [{ id: 'Mira', name: 'Mira' }, { id: 'Hana', name: 'Hana' }] }
  });
  await group.registerGroupChat(alice, 'Mira', 'campfire', created.header);

  const results = await searchChats(alice, 'Hana', 'campfire');

  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'campfire');
  assert.equal(results[0].groupRef.characterId, 'Mira');
  assert.equal(results[0].groupRef.chatName, 'campfire');
  assert.equal(results[0].matches, 1);
  assert.equal(results[0].firstIndex, 0);
  assert.match(results[0].snippet, /dragon circled the campfire/);
});

test('returns no results for an empty query', async () => {
  assert.deepEqual(await searchChats(alice, 'Mira', '   '), []);
});

test('reloads cached text after the chat file changes', async () => {
  const first = await searchChats(alice, 'Mira', 'newcomer');
  assert.deepEqual(first, []);

  const target = storage.chatFilePath(alice, 'Mira', 'quiet evening');
  const lines = serializeChatV2({
    header: storage.createChatHeader({ integrity: 'rev-new' }),
    messages: [textMessageFixture('A newcomer arrived.', { speaker: { name: 'Mira' } })]
  });
  await fs.writeFile(target, lines, 'utf8');

  const second = await searchChats(alice, 'Mira', 'newcomer');
  assert.deepEqual(second.map(result => result.name), ['quiet evening']);
  assert.equal(second[0].matches, 1);
  assert.equal(second[0].firstIndex, 0);
});
