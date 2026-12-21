import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-image-references-'));
process.env.TAVERN_STORAGE = root;
const images = await import('../lib/character-images.js');
const codec = await import('../public/chat-codec.js');
const schema = await import('../public/message-schema.js');

const alice = { handle: 'alice' };
const userRoot = path.join(root, 'users', 'alice');
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082', 'hex');

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function createCharacter() {
  const directory = path.join(userRoot, 'characters', 'Mira');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'card.json'), JSON.stringify({ name: 'Mira' }), 'utf8');
  return directory;
}

async function saveImage(id) {
  return images.saveCharacterImage(alice, 'Mira', png, id);
}

async function imageFileExists(id) {
  try {
    await fs.access(path.join(userRoot, 'characters', 'Mira', 'images', `${id}.png`));
    return true;
  } catch {
    return false;
  }
}

async function writeV2Chat(chatName, messages, { archived = false } = {}) {
  const folder = archived ? 'archived-chats' : 'chats';
  const directory = path.join(userRoot, 'characters', 'Mira', folder);
  await fs.mkdir(directory, { recursive: true });
  const text = codec.encodeChatV2({ header: { chat_metadata: { integrity: 'rev' } }, messages }).text;
  await fs.writeFile(path.join(directory, `${chatName}.jsonl`), text, 'utf8');
  return text;
}

function image(id) {
  return schema.createImageRecord({ id, path: `/images/${id}.png`, mime: 'image/png' });
}

function messageWithSwipeImages(id, swipeImageIds, toolImageIds = []) {
  return schema.createMessage({
    id,
    role: 'assistant',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_1',
    swipes: [{
      id: 'sw_1',
      rounds: [{
        segments: [{ id: 'seg_1', type: 'text', raw: 'Hi' }],
        inlineExecutions: toolImageIds.length > 0
          ? [{
            id: 'ie_1',
            name: 'tool',
            anchor: { start: { segmentId: 'seg_1', offset: 0 }, end: { segmentId: 'seg_1', offset: 1 } },
            imageIds: toolImageIds
          }]
          : []
      }],
      images: [...new Set([...swipeImageIds, ...toolImageIds])].map(image)
    }]
  });
}

test('scans canonical image references across attachments, swipes, tools, and inline executions', async () => {
  await createCharacter();
  const attachmentId = 'imgattach1';
  const message = schema.createMessage({
    id: 'msg_a',
    role: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_u',
    attachments: { images: [image(attachmentId)] },
    swipes: [{ id: 'sw_u', rounds: [{ segments: [{ id: 'seg_u', type: 'text', raw: 'Look' }] }] }]
  });
  const assistant = messageWithSwipeImages('msg_b', ['imgswipe11'], ['imgtool222']);
  const text = await writeV2Chat('v2 chat', [message, assistant]);
  assert.deepEqual([...images.imageIdsInChatText(text)].sort(), ['imgattach1', 'imgswipe11', 'imgtool222']);
  assert.deepEqual([...images.imageIdsInChatText(`${text}\nnot json\n{"broken":`)].sort(), ['imgattach1', 'imgswipe11', 'imgtool222']);
});

test('prunes images only when no active or archived chat references them', async () => {
  await createCharacter();
  const live = await saveImage('imglivefix1');
  const archived = await saveImage('imgarchive1');
  const removed = await saveImage('imgremoved1');
  await writeV2Chat('live chat', [messageWithSwipeImages('msg_live', [live.id])]);
  await writeV2Chat('archived chat', [messageWithSwipeImages('msg_arch', [archived.id])], { archived: true });

  const pruned = await images.pruneCharacterImages(alice, 'Mira', [live.id, archived.id, removed.id]);
  assert.deepEqual(pruned.deleted, [removed.id]);
  assert.equal(await imageFileExists(live.id), true);
  assert.equal(await imageFileExists(archived.id), true);
  assert.equal(await imageFileExists(removed.id), false);

  await writeV2Chat('live chat', [messageWithSwipeImages('msg_none', [])]);
  const afterLive = await images.pruneCharacterImages(alice, 'Mira', [live.id]);
  assert.deepEqual(afterLive.deleted, [live.id]);
  assert.equal(await imageFileExists(live.id), false);
  assert.equal(await imageFileExists(archived.id), true);
});

test('deleteCharacterImage keeps an image referenced by any chat and deletes it otherwise', async () => {
  await createCharacter();
  const saved = await saveImage('imgdelete1');
  await writeV2Chat('branch', [messageWithSwipeImages('msg_branch', [saved.id])]);
  const kept = await images.deleteCharacterImage(alice, 'Mira', saved.id);
  assert.equal(kept.kept, true);
  assert.equal(await imageFileExists(saved.id), true);

  await writeV2Chat('branch', [messageWithSwipeImages('msg_empty', [])]);
  const deleted = await images.deleteCharacterImage(alice, 'Mira', saved.id);
  assert.equal(deleted.kept, false);
  assert.equal(deleted.found, true);
  assert.equal(await imageFileExists(saved.id), false);
});
