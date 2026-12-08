import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assetEtag, removeFile } from './assets.js';
import { writeAtomicBuffer } from './atomic.js';
import { httpError } from './errors.js';
import { detectImageType } from './image-utils.js';
import { charactersRoot } from './paths.js';
import { sanitizeSegment } from './storage.js';

const IMAGE_ID = /^[a-z0-9][a-z0-9-]{7,63}$/i;
const IMAGE_FILE = /^([a-z0-9][a-z0-9-]{7,63})\.(png|jpg|webp)$/i;
const IMAGE_REFERENCE = /\/images\/([a-z0-9][a-z0-9-]{7,63})\.(?:png|jpg|webp)/gi;
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.webp'];
const IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

function characterDirectory(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  return path.join(charactersRoot(user), id, 'images');
}

function normalizeImageId(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (!IMAGE_ID.test(id)) throw httpError(400, 'Invalid image id');
  return id;
}

async function assertCharacterExists(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  try {
    await fs.access(path.join(charactersRoot(user), id));
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Character not found');
    throw error;
  }
  return id;
}

function imagePath(imageId, extension) {
  return `/images/${encodeURIComponent(imageId)}${extension}`;
}

export async function saveCharacterImage(user, characterId, buffer, requestedId = null) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw httpError(400, 'Image is empty');
  const id = await assertCharacterExists(user, characterId);
  const type = detectImageType(buffer);
  if (!type) throw httpError(400, 'Image must be a PNG, JPEG, or WebP file');
  const imageId = requestedId ? normalizeImageId(requestedId) : randomUUID();
  const directory = characterDirectory(user, id);
  await fs.mkdir(directory, { recursive: true });

  for (const extension of IMAGE_EXTENSIONS) {
    if (extension === type.extension) continue;
    await removeFile(path.join(directory, `${imageId}${extension}`));
  }

  await writeAtomicBuffer(path.join(directory, `${imageId}${type.extension}`), buffer);
  return {
    id: imageId,
    path: imagePath(imageId, type.extension),
    mime: type.contentType,
    size: buffer.length
  };
}

export async function readCharacterImage(user, characterId, fileName) {
  const match = String(fileName ?? '').match(IMAGE_FILE);
  if (!match) throw httpError(404, 'Image not found');
  const id = await assertCharacterExists(user, characterId);
  const target = path.join(characterDirectory(user, id), `${match[1].toLowerCase()}${path.extname(match[0]).toLowerCase()}`);

  let data;
  let stats;
  try {
    stats = await fs.stat(target);
    if (!stats.isFile()) throw httpError(404, 'Image not found');
    data = await fs.readFile(target);
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Image not found');
    throw error;
  }

  return {
    data,
    contentType: IMAGE_TYPES.get(path.extname(target).toLowerCase()) || 'application/octet-stream',
    etag: assetEtag(stats)
  };
}

export function imageIdsInText(text) {
  const ids = new Set();
  for (const match of String(text ?? '').matchAll(IMAGE_REFERENCE)) ids.add(match[1].toLowerCase());
  return ids;
}

async function* chatTexts(user, characterId) {
  for (const folder of ['chats', 'archived-chats']) {
    const directory = path.join(charactersRoot(user), characterId, folder);
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) continue;
      try {
        yield await fs.readFile(path.join(directory, entry.name), 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
}

function confirmedImageIds(text, candidates) {
  const ids = new Set();
  for (const line of text.split('\n')) {
    if (!candidates.some(id => line.includes(id))) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const images = record?.extra?.images;
    if (!Array.isArray(images)) continue;
    for (const image of images) {
      if (image && typeof image.id === 'string') ids.add(image.id.toLowerCase());
    }
  }
  return ids;
}

async function referencedImageIds(user, characterId, candidates) {
  const referenced = new Set();
  let pending = [...candidates];
  if (pending.length === 0) return referenced;
  for await (const text of chatTexts(user, characterId)) {
    const hits = pending.filter(id => text.includes(id));
    if (hits.length === 0) continue;
    const confirmed = confirmedImageIds(text, hits);
    for (const id of hits) {
      if (confirmed.has(id)) referenced.add(id);
    }
    pending = pending.filter(id => !referenced.has(id));
    if (pending.length === 0) break;
  }
  return referenced;
}

async function allReferencedImageIds(user, characterId) {
  const ids = new Set();
  for await (const text of chatTexts(user, characterId)) {
    for (const id of imageIdsInText(text)) ids.add(id);
  }
  return ids;
}

export async function pruneCharacterImages(user, characterId, imageIds) {
  const id = sanitizeSegment(characterId, 'Character id');
  const candidates = [...new Set([...imageIds].map(value => String(value).toLowerCase()))];
  if (candidates.length === 0) return { deleted: [] };
  const directory = characterDirectory(user, id);
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { deleted: [] };
    throw error;
  }
  const files = new Map();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = entry.name.match(IMAGE_FILE);
    if (match) files.set(match[1].toLowerCase(), entry.name);
  }
  const present = candidates.filter(imageId => files.has(imageId));
  if (present.length === 0) return { deleted: [] };
  const referenced = await referencedImageIds(user, id, present);
  const deleted = [];
  for (const imageId of present) {
    if (referenced.has(imageId)) continue;
    try {
      await fs.unlink(path.join(directory, files.get(imageId)));
      deleted.push(imageId);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { deleted };
}

export async function deleteCharacterImage(user, characterId, name) {
  const id = await assertCharacterExists(user, characterId);
  const imageId = normalizeImageId(path.parse(String(name ?? '')).name);
  const referenced = await allReferencedImageIds(user, id);
  if (referenced.has(imageId)) {
    return { deleted: imageId, found: true, kept: true };
  }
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
  return { deleted: imageId, found: deleted, kept: false };
}
