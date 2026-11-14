import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-library-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const characters = await import('../lib/characters.js');

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeFile(relative, content) {
  const target = path.join(root, 'reader', relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, 'utf8');
  return target;
}

test('lists character cards and chats-only directories', async () => {
  await writeFile('characters/Seraphina.json', JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Seraphina' }
  }));
  await fs.mkdir(path.join(root, 'reader', 'chats', 'Mira'), { recursive: true });

  const result = await characters.listCharacters(user);
  assert.deepEqual(result.map(character => character.id), ['Mira', 'Seraphina']);
  assert.deepEqual(result.map(character => character.name), ['Mira', 'Seraphina']);
  assert.equal(result.find(character => character.id === 'Mira').hasCard, false);
  assert.equal(result.find(character => character.id === 'Seraphina').hasCard, true);
});

test('lists chats with message metadata and unreadable files', async () => {
  const first = await storage.saveChat(user, 'Seraphina', 'evening', {
    messages: [
      { name: 'Traveler', is_user: true, mes: 'Hello.', extra: {} },
      { name: 'Seraphina', is_user: false, mes: 'Welcome back.', extra: {} }
    ]
  }, { expectedRevision: null, backupThrottleMs: 0 });

  await writeFile('chats/Seraphina/broken.jsonl', '{not json');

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

test('creates a character card and keeps ids unique', async () => {
  const created = await characters.createCharacter(user, {
    name: 'Mira',
    description: 'A traveler.',
    first_mes: 'Hello there.'
  });

  assert.equal(created.id, 'Mira');
  assert.equal(created.name, 'Mira');
  assert.equal(created.hasCard, true);

  const card = JSON.parse(await fs.readFile(path.join(root, 'reader', 'characters', 'Mira.json'), 'utf8'));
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
  assert.equal(loaded.messages[0].name, 'Orion');
  assert.equal(loaded.messages[0].mes, 'The observatory doors open.');

  const second = await characters.createChat(user, 'Orion');
  assert.notEqual(second.name, first.name);
});

test('updates a character card and preserves unknown fields', async () => {
  await writeFile('characters/Ines.json', JSON.stringify({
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
    personality: 'Calm'
  });

  assert.equal(updated.id, 'Ines');
  assert.equal(updated.name, 'Ines Vale');
  assert.equal(updated.description, 'New');
  assert.equal(updated.personality, 'Calm');

  const raw = JSON.parse(await fs.readFile(path.join(root, 'reader', 'characters', 'Ines.json'), 'utf8'));
  assert.equal(raw.extra_top, 'keep');
  assert.deepEqual(raw.data.extensions, { foo: 'bar' });
  assert.equal(raw.data.name, 'Ines Vale');
  assert.equal(raw.data.personality, 'Calm');

  await assert.rejects(characters.updateCharacter(user, 'Ines', { name: '' }));
});

test('returns full character card fields', async () => {
  await characters.createCharacter(user, {
    name: 'Vale',
    description: 'A quiet watcher.',
    personality: 'Patient.',
    scenario: 'A rooftop.',
    first_mes: 'You are late.',
    system_prompt: 'Speak plainly.'
  });

  const card = await characters.getCharacterCard(user, 'Vale');
  assert.equal(card.name, 'Vale');
  assert.equal(card.description, 'A quiet watcher.');
  assert.equal(card.personality, 'Patient.');
  assert.equal(card.scenario, 'A rooftop.');
  assert.equal(card.first_mes, 'You are late.');
  assert.equal(card.system_prompt, 'Speak plainly.');
});
