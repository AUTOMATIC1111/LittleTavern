import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assetEtag, removeFile } from './assets.js';
import { writeAtomicBuffer, writeAtomicFile } from './atomic.js';
import { httpError } from './errors.js';
import { detectImageType } from './image-utils.js';
import { charactersRoot, sanitizeSegment } from './paths.js';

import { imageIdsInV2Message } from '../public/image-references.js';
import { createGreetingAssetUri, isCanonicalAssetUri } from '../public/asset-uri.js';
import { greetingImageIds as collectGreetingImageIds, greetingImageSource } from '../public/greetings.js';

const IMAGE_ID = /^[a-z0-9][a-z0-9-]{7,63}$/i;
const IMAGE_FILE = /^([a-z0-9][a-z0-9-]{7,63})\.(png|jpg|webp)$/i;
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.webp'];
const IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

function characterRootDirectory(user, characterId) {
  const id = sanitizeSegment(characterId, 'Character id');
  return path.join(charactersRoot(user), id);
}

function characterDirectory(user, characterId) {
  return path.join(characterRootDirectory(user, characterId), 'images');
}

function imageIndexPath(user, characterId) {
  return path.join(characterRootDirectory(user, characterId), 'images.json');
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

function assetNameFromUri(sourceUri, name) {
  const trimmed = String(name ?? '').trim();
  if (trimmed) return trimmed;
  const raw = String(sourceUri ?? '').startsWith('embeded://')
    ? String(sourceUri).slice('embeded://'.length).split('/').pop()
    : '';
  try {
    return decodeURIComponent(raw || '');
  } catch {
    return raw || '';
  }
}

function canonicalCardAssetUri(sourceUri, name, mime, usedUris) {
  const value = String(sourceUri ?? '');
  if (isCanonicalAssetUri(value) && !usedUris.has(value)) return value;
  const raw = value.startsWith('embeded://')
    ? value.slice('embeded://'.length).split('/').pop()
    : '';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {}
  return createGreetingAssetUri(decoded || String(name ?? '') || 'image', usedUris, mime);
}

export function reserveCharacterCardAssetUri(meta = {}, usedUris = new Set()) {
  const name = assetNameFromUri(meta.sourceUri, meta.name);
  const uri = canonicalCardAssetUri(meta.sourceUri, name, 'image/png', usedUris);
  usedUris.add(uri);
  return { name, uri };
}

export async function writeCharacterCardAsset(user, characterId, buffer, meta = {}, usedUris = new Set()) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  const type = detectImageType(buffer);
  if (!type) return null;
  const id = sanitizeSegment(characterId, 'Character id');
  const directory = characterDirectory(user, id);
  await fs.mkdir(directory, { recursive: true });
  const name = assetNameFromUri(meta.sourceUri, meta.name);
  const uri = typeof meta.uri === 'string' && meta.uri
    ? meta.uri
    : canonicalCardAssetUri(meta.sourceUri, name, type.contentType, usedUris);
  const imageId = randomUUID();
  const fileName = `${imageId}${type.extension}`;
  await fs.writeFile(path.join(directory, fileName), buffer, { flag: 'wx' });
  usedUris.add(uri);
  return {
    id: imageId,
    uri,
    name,
    path: `/images/${fileName}`,
    mime: type.contentType
  };
}

export async function saveCharacterCardAssetManifest(user, characterId, records) {
  const list = Array.isArray(records) ? records.filter(item => isPlainRecord(item)) : [];
  if (list.length === 0) return;
  await writeAtomicFile(imageIndexPath(user, characterId), `${JSON.stringify({ version: 1, assets: list })}\n`);
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function loadCharacterCardAssets(user, characterId) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(imageIndexPath(user, characterId), 'utf8'));
  } catch {
    return [];
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.assets)) return [];
  const records = [];
  const seen = new Set();
  for (const item of parsed.assets) {
    if (!isPlainRecord(item)) continue;
    const uri = String(item.uri ?? '');
    const imagePath = String(item.path ?? '');
    const match = /^\/images\/([a-z0-9][a-z0-9-]{7,63})\.(png|jpg|webp)$/i.exec(imagePath);
    if (!match || !isCanonicalAssetUri(uri) || seen.has(uri)) continue;
    seen.add(uri);
    const extension = `.${match[2].toLowerCase()}`;
    records.push({
      id: typeof item.id === 'string' ? item.id : match[1],
      uri,
      name: String(item.name ?? ''),
      path: imagePath,
      mime: IMAGE_TYPES.get(extension) || 'application/octet-stream'
    });
  }
  return records;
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

export function imageIdsInChatText(text) {
  const ids = new Set();
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    for (const id of imageIdsInV2Message(record)) ids.add(id);
  }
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

async function greetingImageIds(user, characterId) {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(charactersRoot(user), characterId, 'card.json'), 'utf8'));
    const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    return collectGreetingImageIds(greetingImageSource(data));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return new Set();
}

async function referencedImageIds(user, characterId, candidates) {
  const referenced = new Set();
  const pending = new Set(candidates.map(id => id.toLowerCase()));
  if (pending.size === 0) return referenced;
  for (const id of await greetingImageIds(user, characterId)) {
    if (!pending.has(id)) continue;
    referenced.add(id);
    pending.delete(id);
  }
  if (pending.size === 0) return referenced;
  for (const asset of await loadCharacterCardAssets(user, characterId)) {
    const id = asset.id.toLowerCase();
    if (!pending.has(id)) continue;
    referenced.add(id);
    pending.delete(id);
  }
  if (pending.size === 0) return referenced;
  for await (const text of chatTexts(user, characterId)) {
    let hasCandidate = false;
    for (const id of pending) {
      if (text.includes(id)) {
        hasCandidate = true;
        break;
      }
    }
    if (!hasCandidate) continue;
    for (const id of imageIdsInChatText(text)) {
      const lower = id.toLowerCase();
      if (pending.has(lower)) {
        referenced.add(lower);
        pending.delete(lower);
      }
    }
    if (pending.size === 0) break;
  }
  return referenced;
}

async function allReferencedImageIds(user, characterId) {
  const ids = await greetingImageIds(user, characterId);
  for (const asset of await loadCharacterCardAssets(user, characterId)) ids.add(asset.id.toLowerCase());
  for await (const text of chatTexts(user, characterId)) {
    for (const id of imageIdsInChatText(text)) ids.add(id.toLowerCase());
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
  if (referenced.has(imageId.toLowerCase())) {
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
