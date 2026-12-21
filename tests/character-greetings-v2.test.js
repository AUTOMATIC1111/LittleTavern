import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-greetings-v2-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const characters = await import('../lib/characters.js');
const schema = await import('../public/message-schema.js');

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function swipeText(swipe) {
  return (swipe.rounds || [])
    .flatMap(round => round.segments || [])
    .filter(segment => segment.type === 'text')
    .map(segment => segment.raw)
    .join('');
}

function swipeTexts(message) {
  return message.swipes.map(swipeText);
}

test('creates canonical greeting messages with swipes, speakers, and active swipe pointer', async () => {
  await characters.createCharacter(user, {
    name: 'Canonical Greeter',
    first_mes: 'First.',
    alternate_greetings: ['Second.', 'Third.', '']
  });
  const created = await characters.createChat(user, 'Canonical Greeter');
  const loaded = await storage.loadChat(user, 'Canonical Greeter', created.name);
  assert.equal(loaded.messages.length, 1);
  const message = loaded.messages[0];
  assert.equal(message.role, 'assistant');
  assert.equal(message.id, 'msg_greeting');
  assert.equal(message.activeSwipeId, message.swipes[0].id);
  assert.deepEqual(swipeTexts(message), ['First.', 'Second.', 'Third.']);
  assert.equal(message.swipes[0].speaker.name, 'Canonical Greeter');
  assert.equal('mes' in message, false);
  assert.equal('swipe_info' in message, false);
  assert.deepEqual(schema.messageInvariantErrors(message), []);
});

test('updates canonical greeting swipes in place and renames their speakers', async () => {
  await characters.createCharacter(user, {
    name: 'Speaker V2',
    first_mes: 'Hello.',
    alternate_greetings: ['Second.']
  });
  const chat = await characters.createChat(user, 'Speaker V2');
  const loaded = await storage.loadChat(user, 'Speaker V2', chat.name);
  const message = loaded.messages[0];
  await storage.saveChat(user, 'Speaker V2', chat.name, {
    header: loaded.header,
    messages: [{ ...message, activeSwipeId: message.swipes[1].id }]
  }, { expectedRevision: loaded.revision, backupThrottleMs: 0 });

  await characters.updateCharacter(user, 'Speaker V2', {
    name: 'Renamed V2',
    first_mes: 'Hello new.',
    alternate_greetings: ['Second new.']
  });
  const updated = await storage.loadChat(user, 'Speaker V2', chat.name);
  const next = updated.messages[0];
  assert.deepEqual(swipeTexts(next), ['Hello new.', 'Second new.']);
  assert.equal(next.activeSwipeId, next.swipes[1].id);
  assert.deepEqual(next.swipes.map(swipe => swipe.speaker.name), ['Renamed V2', 'Renamed V2']);
  assert.deepEqual(next.swipes.map(swipe => swipe.speaker.id), ['Speaker V2', 'Speaker V2']);
  assert.deepEqual(schema.messageInvariantErrors(next), []);
});

test('adds a canonical greeting to an empty chat when the character gains one', async () => {
  await characters.createCharacter(user, { name: 'Late V2' });
  const created = await characters.createChat(user, 'Late V2');
  const empty = await storage.loadChat(user, 'Late V2', created.name);
  assert.equal(empty.messages.length, 0);
  await characters.updateCharacter(user, 'Late V2', { name: 'Late V2', first_mes: 'Finally here.' });
  const updated = await storage.loadChat(user, 'Late V2', created.name);
  assert.equal(updated.messages.length, 1);
  assert.deepEqual(swipeTexts(updated.messages[0]), ['Finally here.']);
  assert.equal(updated.messages[0].role, 'assistant');
});

test('does not rewrite greeting chats with real history', async () => {
  await characters.createCharacter(user, { name: 'History V2', first_mes: 'Old.' });
  const chat = await characters.createChat(user, 'History V2');
  const loaded = await storage.loadChat(user, 'History V2', chat.name);
  const userMessage = schema.createMessage({
    id: 'msg_u',
    role: 'user',
    name: 'Traveler',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_u',
    swipes: [{ id: 'sw_u', rounds: [{ segments: [{ id: 'seg_u', type: 'text', raw: 'Hi.' }] }] }]
  });
  await storage.saveChat(user, 'History V2', chat.name, {
    header: loaded.header,
    messages: [...loaded.messages, userMessage]
  }, { expectedRevision: loaded.revision, backupThrottleMs: 0 });
  await characters.updateCharacter(user, 'History V2', { name: 'History V2', first_mes: 'New.' });
  const updated = await storage.loadChat(user, 'History V2', chat.name);
  assert.equal(updated.messages.length, 2);
  assert.deepEqual(swipeTexts(updated.messages[0]), ['Old.']);
});
