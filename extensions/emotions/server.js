import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicBuffer, writeAtomicFile } from '../../lib/atomic.js';
import { resizeAvatarInfo } from '../../lib/avatar-resize.js';
import { decodeImageData, detectImageType } from '../../lib/image-utils.js';
import { isPlainObject } from '../../lib/objects.js';
import { charactersRoot } from '../../lib/paths.js';
import { sanitizeSegment } from '../../lib/storage.js';
import { EMOTION_LABEL, normalizeEmotionLabel } from './config.js';

const META_FILE = 'emotions.json';
const BASE_PREFIX = '.base';
const IMAGE_EXTENSIONS = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);
const MAX_PROMPT = 8000;
const MAX_PROFILE = 160;
const MAX_BODY = 32 * 1024 * 1024;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normalizeCharacterId(value) {
  return sanitizeSegment(value, 'Character id');
}

function normalizePrompt(value) {
  return String(value ?? '').trim().slice(0, MAX_PROMPT);
}

function normalizeProfile(value) {
  return String(value ?? '').trim().slice(0, MAX_PROFILE);
}

function normalizeSeed(value) {
  return Number.isInteger(value) ? value : null;
}

function safeImageFile(value) {
  const file = String(value ?? '');
  if (!file || path.basename(file) !== file) return '';
  return IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()) ? file : '';
}

async function characterDirectory(user, characterId) {
  const id = normalizeCharacterId(characterId);
  const characterDir = path.join(charactersRoot(user), id);
  let stats;
  try {
    stats = await fs.stat(characterDir);
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Character not found');
    throw error;
  }
  if (!stats.isDirectory()) throw httpError(404, 'Character not found');
  return { id, directory: path.join(characterDir, 'emotions') };
}

function emptyMeta() {
  return {
    base: null,
    images: {}
  };
}

async function readMeta(directory) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(path.join(directory, META_FILE), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return emptyMeta();
    if (error instanceof SyntaxError) return emptyMeta();
    throw error;
  }
  if (!isPlainObject(parsed)) return emptyMeta();
  const meta = emptyMeta();
  if (isPlainObject(parsed.base)) {
    meta.base = {
      prompt: normalizePrompt(parsed.base.prompt),
      seed: normalizeSeed(parsed.base.seed),
      profile: normalizeProfile(parsed.base.profile),
      width: Number.isInteger(parsed.base.width) ? parsed.base.width : null,
      height: Number.isInteger(parsed.base.height) ? parsed.base.height : null,
      createdAt: typeof parsed.base.createdAt === 'string' ? parsed.base.createdAt : ''
    };
  }
  if (isPlainObject(parsed.images)) {
    for (const [key, value] of Object.entries(parsed.images)) {
      const label = normalizeEmotionLabel(key);
      if (!label || !isPlainObject(value)) continue;
      const file = safeImageFile(value.file);
      if (!file) continue;
      meta.images[label] = {
        file,
        mime: typeof value.mime === 'string' ? value.mime : '',
        width: Number.isInteger(value.width) ? value.width : null,
        height: Number.isInteger(value.height) ? value.height : null,
        seed: normalizeSeed(value.seed),
        prompt: normalizePrompt(value.prompt),
        profile: normalizeProfile(value.profile),
        createdAt: typeof value.createdAt === 'string' ? value.createdAt : ''
      };
    }
  }
  return meta;
}

async function writeMeta(directory, meta) {
  await fs.mkdir(directory, { recursive: true });
  await writeAtomicFile(path.join(directory, META_FILE), `${JSON.stringify(meta, null, 2)}\n`);
}

function imageUrl(characterId, label, mtimeMs) {
  return `/api/extensions/emotions/image?character=${encodeURIComponent(characterId)}&label=${encodeURIComponent(label)}&v=${Math.floor(mtimeMs || 0)}`;
}

function publicImage(characterId, label, entry) {
  return {
    label,
    url: imageUrl(characterId, label, entry.mtimeMs),
    mime: entry.mime || '',
    width: Number.isInteger(entry.width) ? entry.width : null,
    height: Number.isInteger(entry.height) ? entry.height : null,
    seed: normalizeSeed(entry.seed),
    prompt: normalizePrompt(entry.prompt),
    profile: normalizeProfile(entry.profile),
    createdAt: entry.createdAt || ''
  };
}

async function findBaseFile(directory) {
  for (const [extension, mime] of IMAGE_EXTENSIONS) {
    const file = `${BASE_PREFIX}${extension}`;
    try {
      const stats = await fs.stat(path.join(directory, file));
      if (stats.isFile()) return { file, mime, mtimeMs: stats.mtimeMs };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

function baseUrl(characterId, mtimeMs) {
  return `/api/extensions/emotions/base?character=${encodeURIComponent(characterId)}&v=${Math.floor(mtimeMs || 0)}`;
}

async function statePayload(characterId, directory, meta) {
  const base = await findBaseFile(directory);
  return {
    state: {
      base: meta.base
        ? { ...meta.base, url: base ? baseUrl(characterId, base.mtimeMs) : null }
        : null
    },
    images: await listImages(characterId, directory, meta)
  };
}

async function listImages(characterId, directory, meta) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const images = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const extension = path.extname(entry.name).toLowerCase();
    const mime = IMAGE_EXTENSIONS.get(extension);
    if (!mime) continue;
    const label = normalizeEmotionLabel(path.basename(entry.name, extension));
    if (!label) continue;
    let stats;
    try {
      stats = await fs.stat(path.join(directory, entry.name));
    } catch {
      continue;
    }
    const stored = meta.images[label] || {};
    images.push(publicImage(characterId, label, {
      ...stored,
      file: entry.name,
      mime: stored.mime || mime,
      mtimeMs: stats.mtimeMs
    }));
  }
  return images.sort((left, right) => left.label.localeCompare(right.label));
}

async function stateResponse(user, characterId) {
  const { id, directory } = await characterDirectory(user, characterId);
  const meta = await readMeta(directory);
  return statePayload(id, directory, meta);
}

function normalizeBase(value) {
  if (!isPlainObject(value)) return null;
  return {
    prompt: normalizePrompt(value.prompt),
    seed: normalizeSeed(value.seed),
    profile: normalizeProfile(value.profile),
    width: Number.isInteger(value.width) ? value.width : null,
    height: Number.isInteger(value.height) ? value.height : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : ''
  };
}

async function saveState(context) {
  const body = await context.readJson(MAX_BODY);
  if (!isPlainObject(body)) throw httpError(400, 'Request body must be an object');
  const { id, directory } = await characterDirectory(context.user, body.character);
  const meta = await readMeta(directory);
  if (body.base !== undefined) meta.base = normalizeBase(body.base);
  await writeMeta(directory, meta);
  return statePayload(id, directory, meta);
}

async function saveBase(context) {
  const body = await context.readJson(MAX_BODY);
  if (!isPlainObject(body)) throw httpError(400, 'Request body must be an object');
  const source = decodeImageData(body.data);
  if (!source || source.length === 0) throw httpError(400, 'Image data is required');
  const { id, directory } = await characterDirectory(context.user, body.character);
  const resized = await resizeAvatarInfo(source);
  const type = detectImageType(resized.buffer);
  if (!type) throw httpError(400, 'Image must be a PNG, JPEG, or WebP file');
  await fs.mkdir(directory, { recursive: true });

  const file = `${BASE_PREFIX}${type.extension}`;
  await writeAtomicBuffer(path.join(directory, file), resized.buffer);

  let existing = [];
  try {
    existing = await fs.readdir(directory);
  } catch {}
  for (const name of existing) {
    if (name === file) continue;
    if (!name.startsWith(BASE_PREFIX)) continue;
    if (!IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase())) continue;
    await fs.unlink(path.join(directory, name)).catch(() => {});
  }

  const meta = await readMeta(directory);
  meta.base = {
    prompt: normalizePrompt(body.prompt),
    seed: normalizeSeed(body.seed),
    profile: normalizeProfile(body.profile),
    width: resized.width ?? (Number.isInteger(body.width) ? body.width : null),
    height: resized.height ?? (Number.isInteger(body.height) ? body.height : null),
    createdAt: typeof body.createdAt === 'string' ? body.createdAt : new Date().toISOString()
  };
  await writeMeta(directory, meta);
  return statePayload(id, directory, meta);
}

async function serveBase(context) {
  const { directory } = await characterDirectory(context.user, context.query.get('character'));
  const base = await findBaseFile(directory);
  if (!base) throw httpError(404, 'Base image not found');
  const data = await fs.readFile(path.join(directory, base.file));
  return {
    status: 200,
    body: data,
    headers: {
      'Content-Type': base.mime,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    }
  };
}

async function saveImage(context) {
  const body = await context.readJson(MAX_BODY);
  if (!isPlainObject(body)) throw httpError(400, 'Request body must be an object');
  const label = normalizeEmotionLabel(body.label);
  if (!label || !EMOTION_LABEL.test(label)) throw httpError(400, 'Invalid emotion label');
  const source = decodeImageData(body.data);
  if (!source || source.length === 0) throw httpError(400, 'Image data is required');
  const { id, directory } = await characterDirectory(context.user, body.character);
  const resized = await resizeAvatarInfo(source);
  const type = detectImageType(resized.buffer);
  if (!type) throw httpError(400, 'Image must be a PNG, JPEG, or WebP file');
  await fs.mkdir(directory, { recursive: true });

  const file = `${label}${type.extension}`;
  const target = path.join(directory, file);
  await writeAtomicBuffer(target, resized.buffer);

  let existing = [];
  try {
    existing = await fs.readdir(directory);
  } catch {}
  for (const name of existing) {
    if (name === file) continue;
    const extension = path.extname(name).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) continue;
    if (normalizeEmotionLabel(path.basename(name, extension)) !== label) continue;
    await fs.unlink(path.join(directory, name)).catch(() => {});
  }

  const stats = await fs.stat(target);
  const meta = await readMeta(directory);
  meta.images[label] = {
    file,
    mime: type.contentType,
    width: resized.width ?? (Number.isInteger(body.width) ? body.width : null),
    height: resized.height ?? (Number.isInteger(body.height) ? body.height : null),
    seed: normalizeSeed(body.seed),
    prompt: normalizePrompt(body.prompt),
    profile: normalizeProfile(body.profile),
    createdAt: typeof body.createdAt === 'string' ? body.createdAt : new Date().toISOString()
  };
  await writeMeta(directory, meta);
  return {
    image: publicImage(id, label, {
      ...meta.images[label],
      mtimeMs: stats.mtimeMs
    })
  };
}

async function serveImage(context) {
  const { directory } = await characterDirectory(context.user, context.query.get('character'));
  const label = normalizeEmotionLabel(context.query.get('label'));
  if (!label) throw httpError(400, 'Invalid emotion label');
  const meta = await readMeta(directory);
  const candidates = [];
  const stored = meta.images[label];
  const storedFile = stored ? safeImageFile(stored.file) : '';
  if (storedFile) candidates.push(storedFile);
  for (const extension of IMAGE_EXTENSIONS.keys()) candidates.push(`${label}${extension}`);
  for (const file of candidates) {
    const target = path.join(directory, file);
    let data;
    try {
      data = await fs.readFile(target);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const extension = path.extname(file).toLowerCase();
    const mime = IMAGE_EXTENSIONS.get(extension) || detectImageType(data)?.contentType || 'application/octet-stream';
    return {
      status: 200,
      body: data,
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      }
    };
  }
  throw httpError(404, 'Emotion image not found');
}

async function deleteImage(context) {
  const { id, directory } = await characterDirectory(context.user, context.query.get('character'));
  const label = normalizeEmotionLabel(context.query.get('label'));
  if (!label) throw httpError(400, 'Invalid emotion label');
  const meta = await readMeta(directory);
  const hadMeta = Object.prototype.hasOwnProperty.call(meta.images, label);
  let entries = [];
  try {
    entries = await fs.readdir(directory);
  } catch {}
  let deleted = 0;
  for (const file of entries) {
    const extension = path.extname(file).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) continue;
    if (normalizeEmotionLabel(path.basename(file, extension)) !== label) continue;
    await fs.unlink(path.join(directory, file)).catch(() => {});
    deleted += 1;
  }
  delete meta.images[label];
  if (deleted > 0 || hadMeta) await writeMeta(directory, meta);
  return { deleted: label, files: deleted, character: id };
}

export default async function handle(context) {
  const route = String(context.path || '/');
  if (route === '/state' && context.method === 'GET') {
    return stateResponse(context.user, context.query.get('character'));
  }
  if (route === '/state' && context.method === 'PUT') {
    return saveState(context);
  }
  if (route === '/base' && context.method === 'GET') {
    return serveBase(context);
  }
  if (route === '/base' && context.method === 'POST') {
    return saveBase(context);
  }
  if (route === '/image' && context.method === 'GET') {
    return serveImage(context);
  }
  if (route === '/image' && context.method === 'POST') {
    return saveImage(context);
  }
  if (route === '/image' && context.method === 'DELETE') {
    return deleteImage(context);
  }
  return null;
}
