import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomicBuffer } from './atomic.js';
import { detectImageType } from './characters.js';
import { sanitizeSegment } from './storage.js';

const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));

const IMAGE_ID = /^[a-z0-9][a-z0-9-]{7,63}$/i;
const IMAGE_FILE = /^([a-z0-9][a-z0-9-]{7,63})\.(png|jpg|webp)$/i;
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.webp'];
const IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

function assertUserHandle(user) {
  if (!user || typeof user.handle !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(user.handle)) {
    throw new Error('Invalid user handle');
  }
}

function charactersRoot(user) {
  assertUserHandle(user);
  return path.join(STORAGE_ROOT, user.handle, 'characters');
}

function characterDirectory(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  return path.join(charactersRoot(user), 'imagegen', 'chats', id);
}

function normalizeImageId(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (!IMAGE_ID.test(id)) throw new Error('Invalid image id');
  return id;
}

async function assertCharacterExists(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  try {
    await fs.access(path.join(charactersRoot(user), `${id}.json`));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Character not found');
    throw error;
  }
  return id;
}

function imageUrl(characterId, imageId, extension) {
  return `/api/characters/${encodeURIComponent(characterId)}/images/${encodeURIComponent(imageId)}${extension}`;
}

export async function saveCharacterImage(user, characterId, buffer, requestedId = null) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Image is empty');
  const id = await assertCharacterExists(user, characterId);
  const type = detectImageType(buffer);
  if (!type) throw new Error('Image must be a PNG, JPEG, or WebP file');
  const imageId = requestedId ? normalizeImageId(requestedId) : randomUUID();
  const directory = characterDirectory(user, id);
  await fs.mkdir(directory, { recursive: true });

  for (const extension of IMAGE_EXTENSIONS) {
    if (extension === type.extension) continue;
    await fs.unlink(path.join(directory, `${imageId}${extension}`)).catch(() => {});
  }

  await writeAtomicBuffer(path.join(directory, `${imageId}${type.extension}`), buffer);
  return {
    id: imageId,
    url: imageUrl(id, imageId, type.extension),
    mime: type.contentType,
    size: buffer.length
  };
}

export async function readCharacterImage(user, characterId, fileName) {
  const match = String(fileName ?? '').match(IMAGE_FILE);
  if (!match) throw new Error('Image not found');
  const id = await assertCharacterExists(user, characterId);
  const target = path.join(characterDirectory(user, id), `${match[1].toLowerCase()}${path.extname(match[0]).toLowerCase()}`);

  let data;
  let stats;
  try {
    stats = await fs.stat(target);
    if (!stats.isFile()) throw new Error('Image not found');
    data = await fs.readFile(target);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Image not found');
    throw error;
  }

  return {
    data,
    contentType: IMAGE_TYPES.get(path.extname(target).toLowerCase()) || 'application/octet-stream',
    etag: `"${Math.floor(stats.mtimeMs).toString(36)}-${stats.size.toString(36)}"`
  };
}

export async function deleteCharacterImage(user, characterId, name) {
  const id = await assertCharacterExists(user, characterId);
  const imageId = normalizeImageId(path.parse(String(name ?? '')).name);
  const directory = characterDirectory(user, id);
  let deleted = false;
  for (const extension of IMAGE_EXTENSIONS) {
    try {
      await fs.unlink(path.join(directory, `${imageId}${extension}`));
      deleted = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { deleted: imageId, found: deleted };
}
