import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-greeting-images-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const characters = await import('../lib/characters.js');
const images = await import('../lib/character-images.js');
const schema = await import('../public/message-schema.js');

const user = { handle: 'greeting-image-user' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function imageRecord(image, extra = {}) {
  return {
    id: image.id,
    path: image.path,
    mime: image.mime,
    ...extra
  };
}

test('stores greeting image flags in the card and materializes them on greeting swipes', async () => {
  const character = await characters.createCharacter(user, {
    name: 'Greeting Images',
    first_mes: 'First.',
    alternate_greetings: ['Second.']
  });
  const first = await images.saveCharacterImage(user, character.id, png);
  const second = await images.saveCharacterImage(user, character.id, png);

  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Images',
    first_mes: 'First.',
    alternate_greetings: ['Second.'],
    greeting_images: [
      [imageRecord(first, {
        assetUri: 'embeded://assets/other/image/first.png',
        modelVisible: true,
        fullsize: true
      })],
      []
    ]
  });
  const card = await characters.getCharacterCard(user, character.id);
  assert.deepEqual(card.greeting_images.map(list => list.length), [1, 0]);
  assert.equal(card.greeting_images[0][0].id, first.id);
  assert.equal(card.greeting_images[0][0].assetUri, 'embeded://assets/other/image/first.png');
  assert.equal(card.greeting_images[0][0].modelVisible, true);
  assert.equal(card.greeting_images[0][0].fullsize, true);

  const chat = await characters.createChat(user, character.id);
  const loaded = await storage.loadChat(user, character.id, chat.name);
  const message = loaded.messages[0];
  assert.equal(message.swipes[0].images.length, 1);
  assert.equal(message.swipes[0].images[0].id, first.id);
  assert.equal(message.swipes[0].images[0].assetUri, 'embeded://assets/other/image/first.png');
  assert.equal(message.swipes[0].images[0].modelVisible, true);
  assert.equal(message.swipes[0].images[0].fullsize, true);
  assert.equal(message.swipes[1].images, undefined);
  assert.deepEqual(schema.messageInvariantErrors(message), []);

  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Images',
    first_mes: 'First.',
    alternate_greetings: ['Second.'],
    greeting_images: [
      [imageRecord(first, { fullsize: true })],
      [imageRecord(second, { modelVisible: true })]
    ]
  });
  const updated = await storage.loadChat(user, character.id, chat.name);
  const updatedMessage = updated.messages[0];
  assert.equal(updatedMessage.swipes[0].images[0].modelVisible, undefined);
  assert.equal(updatedMessage.swipes[0].images[0].fullsize, true);
  assert.equal(updatedMessage.swipes[1].images[0].id, second.id);
  assert.equal(updatedMessage.swipes[1].images[0].modelVisible, true);
  assert.deepEqual(schema.messageInvariantErrors(updatedMessage), []);

  const exported = await characters.exportCharacterCard(user, character.id);
  assert.equal(exported.data.extensions?.little_tavern?.greeting_images, undefined);
});

test('keeps card-referenced greeting images and prunes removed ones after saving', async () => {
  const character = await characters.createCharacter(user, { name: 'Greeting Prune' });
  const kept = await images.saveCharacterImage(user, character.id, png);
  const removed = await images.saveCharacterImage(user, character.id, png);
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Prune',
    first_mes: 'Hello.',
    greeting_images: [[
      imageRecord(kept),
      imageRecord(removed)
    ]]
  });

  const keptDelete = await images.deleteCharacterImage(user, character.id, kept.id);
  assert.equal(keptDelete.kept, true);
  assert.deepEqual((await images.pruneCharacterImages(user, character.id, [kept.id])).deleted, []);

  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Prune',
    first_mes: 'Hello.',
    greeting_images: [[imageRecord(kept, { modelVisible: true })]]
  });
  await assert.rejects(images.readCharacterImage(user, character.id, `${removed.id}.png`));
  assert.ok((await images.readCharacterImage(user, character.id, `${kept.id}.png`)).data.length > 0);
  await characters.deleteCharacter(user, character.id);
});

test('keeps inline greeting asset references on the card and strips them on export', async () => {
  const character = await characters.createCharacter(user, { name: 'Greeting Inline' });
  const image = await images.saveCharacterImage(user, character.id, png);
  const marker = '![Station](embeded://assets/other/image/station.png)';
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Inline',
    first_mes: `Look.\n\n${marker}\n\nDone.`,
    greeting_images: [[imageRecord(image, { assetUri: 'embeded://assets/other/image/station.png' })]]
  });

  const card = await characters.getCharacterCard(user, character.id);
  assert.equal(card.first_mes, `Look.\n\n${marker}\n\nDone.`);
  const chat = await characters.createChat(user, character.id);
  const loaded = await storage.loadChat(user, character.id, chat.name);
  assert.equal(loaded.messages[0].swipes[0].images[0].assetUri, 'embeded://assets/other/image/station.png');
  assert.equal(loaded.messages[0].swipes[0].rounds[0].segments[0].raw, `Look.\n\n${marker}\n\nDone.`);

  const exported = await characters.exportCharacterCard(user, character.id);
  assert.equal(exported.data.first_mes, `Look.\n\n${marker}\n\nDone.`);
  assert.equal(exported.data.extensions?.little_tavern?.greeting_images, undefined);
  await characters.deleteCharacter(user, character.id);
});

test('keeps greeting images on blank greetings', async () => {
  const character = await characters.createCharacter(user, { name: 'Greeting Blank Image' });
  const image = await images.saveCharacterImage(user, character.id, png);
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Blank Image',
    first_mes: '',
    greeting_images: [[imageRecord(image, { modelVisible: true })]]
  });
  const chat = await characters.createChat(user, character.id);
  const loaded = await storage.loadChat(user, character.id, chat.name);
  assert.equal(loaded.messages.length, 1);
  assert.deepEqual(loaded.messages[0].swipes[0].images.map(item => item.id), [image.id]);
  await characters.deleteCharacter(user, character.id);
});

test('keeps duplicate blank greeting texts with distinct images on sync', async () => {
  const character = await characters.createCharacter(user, {
    name: 'Greeting Duplicate Blank',
    first_mes: ''
  });
  const first = await images.saveCharacterImage(user, character.id, png);
  const second = await images.saveCharacterImage(user, character.id, png);
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Duplicate Blank',
    first_mes: '',
    greeting_images: [[imageRecord(first, { assetUri: 'embeded://assets/other/image/first.png' })]]
  });
  const chat = await characters.createChat(user, character.id);
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Duplicate Blank',
    first_mes: '',
    alternate_greetings: [''],
    greeting_images: [
      [imageRecord(first, { assetUri: 'embeded://assets/other/image/first.png' })],
      [imageRecord(second, { assetUri: 'embeded://assets/other/image/second.png' })]
    ]
  });
  const loaded = await storage.loadChat(user, character.id, chat.name);
  assert.equal(loaded.messages[0].swipes.length, 2);
  assert.deepEqual(loaded.messages[0].swipes.map(swipe => swipe.images?.map(item => item.id) || []), [[first.id], [second.id]]);
  assert.deepEqual(schema.messageInvariantErrors(loaded.messages[0]), []);
  await characters.deleteCharacter(user, character.id);
});

test('normalizes stored greeting images when greeting texts change without greeting_images', async () => {
  const character = await characters.createCharacter(user, { name: 'Greeting Partial Update' });
  const kept = await images.saveCharacterImage(user, character.id, png);
  const removed = await images.saveCharacterImage(user, character.id, png);
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Partial Update',
    first_mes: 'First.',
    alternate_greetings: ['Second.'],
    greeting_images: [[imageRecord(kept)], [imageRecord(removed)]]
  });
  await characters.updateCharacter(user, character.id, {
    name: 'Greeting Partial Update',
    first_mes: 'First.',
    alternate_greetings: []
  });
  const card = await characters.getCharacterCard(user, character.id);
  assert.deepEqual(card.greeting_images.map(list => list.map(item => item.id)), [[kept.id]]);
  await assert.rejects(images.readCharacterImage(user, character.id, `${removed.id}.png`));
  await characters.deleteCharacter(user, character.id);
});

test('leaves greeting chats with real history untouched when greeting images change', async () => {
  const character = await characters.createCharacter(user, {
    name: 'Greeting History',
    first_mes: 'Old greeting.'
  });
  const image = await images.saveCharacterImage(user, character.id, png);
  const chat = await characters.createChat(user, character.id);
  const loaded = await storage.loadChat(user, character.id, chat.name);
  const userMessage = schema.createMessage({
    id: 'msg_history_user',
    role: 'user',
    name: 'Traveler',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_history_user',
    swipes: [{ id: 'sw_history_user', rounds: [{ segments: [{ id: 'seg_history_user', type: 'text', raw: 'Hi.' }] }] }]
  });
  await storage.saveChat(user, character.id, chat.name, {
    header: loaded.header,
    messages: [...loaded.messages, userMessage]
  }, { expectedRevision: loaded.revision, backupThrottleMs: 0 });

  await characters.updateCharacter(user, character.id, {
    name: 'Greeting History',
    first_mes: 'New greeting.',
    greeting_images: [[imageRecord(image, { modelVisible: true })]]
  });
  const updated = await storage.loadChat(user, character.id, chat.name);
  assert.equal(updated.messages.length, 2);
  const firstSwipe = updated.messages[0].swipes[0];
  assert.equal(firstSwipe.images, undefined);
  const text = firstSwipe.rounds[0].segments[0].raw;
  assert.equal(text, 'Old greeting.');
  await characters.deleteCharacter(user, character.id);
});
