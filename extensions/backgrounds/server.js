import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetDownloadsDisabled } from '../../lib/asset-cache.js';
import { ensureBundledArchives, listBundledImages, readBundledImage } from './bundled.js';
import { NON_SCENE_BACKGROUNDS, labelFor, normalizeText } from './metadata.js';
import { createSynonymIndex, expandText } from './synonyms.js';
import { StaticModel, similarity } from './vendor/mini-semantic-search/model.js';

const SYNONYMS_FILE = fileURLToPath(new URL('./synonyms.json', import.meta.url));
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const MAX_SCENE_LENGTH = 1000;
const MATCH_THRESHOLD = 0.45;
const EXPANSION_THRESHOLD = 0.55;
const IMAGE_TYPES = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.avif', 'image/avif']
]);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function imageMime(name) {
  return IMAGE_TYPES.get(path.extname(name).toLowerCase()) || '';
}

function detectBackgroundType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return '';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  const header = buffer.toString('ascii', 0, 6);
  if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  if (buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return '';
}

function normalizeName(value) {
  let name = String(value ?? '').normalize('NFKC').trim();
  if (!name) throw httpError(400, 'Image name is required');
  if (/[\\/]/.test(name)) throw httpError(400, 'Invalid image name');
  name = name
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .slice(0, 120)
    .replace(/[. ]+$/g, '');
  if (!name) throw httpError(400, 'Invalid image name');
  if (!imageMime(name)) throw httpError(400, 'Unsupported image type');
  return name;
}

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw httpError(400, 'Invalid image name');
  }
}

function userRoot(context) {
  return path.join(context.dataDir, 'backgrounds');
}

function imageUrl(base, name, modifiedMs) {
  return `${base}/${encodeURIComponent(name)}?v=${Math.floor(modifiedMs)}`;
}

async function listImages(directory, source, base) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const images = [];
  for (const entry of entries) {
    if (!entry.isFile() || !imageMime(entry.name)) continue;
    const target = path.join(directory, entry.name);
    try {
      const stats = await fs.stat(target);
      if (!stats.isFile()) continue;
      images.push({
        name: entry.name,
        source,
        url: imageUrl(base, entry.name, stats.mtimeMs),
        size: stats.size,
        modifiedAt: stats.mtime.toISOString()
      });
    } catch {}
  }
  return images;
}

async function serveImage(context, name) {
  const target = path.join(userRoot(context), name);
  let data;
  try {
    const stats = await fs.stat(target);
    if (!stats.isFile()) throw httpError(404, 'Image not found');
    data = await fs.readFile(target);
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Image not found');
    throw error;
  }

  return {
    status: 200,
    body: data,
    headers: {
      'Content-Type': imageMime(name),
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    }
  };
}

async function serveBundledImage(context, name) {
  const data = await readBundledImage(name, context.bundledOptions || {});
  if (!data) throw httpError(404, 'Image not found');
  return {
    status: 200,
    body: data,
    headers: {
      'Content-Type': imageMime(name),
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    }
  };
}

async function uploadImage(context) {
  const name = normalizeName(context.query.get('name'));
  const body = await context.readBody(MAX_UPLOAD_BYTES);
  if (body.length === 0) throw httpError(400, 'Image is empty');
  const type = detectBackgroundType(body);
  if (!type) throw httpError(400, 'Image must be a PNG, JPEG, WebP, GIF, or AVIF file');
  if (type !== imageMime(name)) throw httpError(400, 'Image content does not match the file extension');

  const directory = userRoot(context);
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, name);
  await fs.writeFile(target, body);
  const stats = await fs.stat(target);

  return {
    image: {
      name,
      source: 'user',
      url: imageUrl(userBase(context), name, stats.mtimeMs),
      size: stats.size,
      modifiedAt: stats.mtime.toISOString()
    }
  };
}

function userBase(context) {
  return `/api/extensions/${context.extension.id}/images`;
}

async function deleteImage(context, name) {
  const target = path.join(userRoot(context), name);
  try {
    await fs.unlink(target);
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Image not found');
    throw error;
  }
  return { deleted: name };
}

async function bundledImages(context) {
  const base = `/api/extensions/${context.extension.id}/bundled`;
  try {
    const catalog = await listBundledImages(context.bundledOptions || {});
    return {
      images: catalog.images.map(image => ({
        name: image.name,
        source: 'bundled',
        url: imageUrl(base, image.name, image.modifiedMs),
        size: image.size,
        modifiedAt: new Date(image.modifiedMs).toISOString()
      })),
      pending: catalog.pending
    };
  } catch (error) {
    if (!assetDownloadsDisabled()) console.error(`Failed to prepare bundled backgrounds: ${error.message}`);
    return { images: [], pending: false };
  }
}

async function allImages(context) {
  const bundled = await bundledImages(context);
  const user = await listImages(userRoot(context), 'user', userBase(context));
  return { images: [...bundled.images, ...user], pending: bundled.pending };
}

let synonymIndexPromise = null;

function synonymIndex() {
  if (!synonymIndexPromise) {
    synonymIndexPromise = fs.readFile(SYNONYMS_FILE, 'utf8')
      .then(text => {
        const data = JSON.parse(text);
        if (Array.isArray(data)) return createSynonymIndex(data);
        const groups = Array.isArray(data.groups) ? data.groups : Object.values(data.groups || {});
        return createSynonymIndex(groups, data.words);
      })
      .catch(error => {
        console.error('Failed to load background synonyms', error);
        return createSynonymIndex([]);
      });
  }
  return synonymIndexPromise;
}

let matcherPromise = null;

function matcher(context) {
  if (!matcherPromise) {
    matcherPromise = (async () => {
      if (typeof context.asset !== 'function') throw httpError(503, 'Semantic matching is unavailable');
      const file = await context.asset('embeddings');
      return { model: StaticModel.fromBytes(await fs.readFile(file)), vectors: new Map() };
    })().catch(error => {
      matcherPromise = null;
      throw error;
    });
  }
  return matcherPromise;
}

function imageKey(image) {
  return `${image.source}:${image.name}`;
}

function contentWords(value) {
  return normalizeText(value).split(' ').filter(word => word.length >= 4);
}

function lexicalSupport(sceneWords, label) {
  const labelWords = contentWords(label);
  let matches = 0;
  for (const word of sceneWords) {
    if (labelWords.some(candidate => candidate.startsWith(word) || word.startsWith(candidate))) matches += 1;
  }
  return { matches, bonus: Math.min(0.08, matches * 0.04) };
}

async function matchBackground(context) {
  const body = await context.readJson(16 * 1024);
  const scene = String(body?.scene ?? '').trim();
  if (!scene) throw httpError(400, 'Scene is required');
  if (scene.length > MAX_SCENE_LENGTH) throw httpError(400, 'Scene is too long');

  const candidates = (await allImages(context)).images.filter(image => !NON_SCENE_BACKGROUNDS.has(image.name));
  if (!candidates.length) return { image: null };

  const { model, vectors } = await matcher(context);
  const index = await synonymIndex();
  const sceneWords = contentWords(scene);
  const baseQuery = model.embed(scene);
  const expandedQuery = model.embed(expandText(scene, index));
  let best = null;
  let bestScore = -Infinity;

  for (const image of candidates) {
    const key = imageKey(image);
    const label = labelFor(image.name);
    const expanded = expandText(label, index);
    const cached = vectors.get(key);
    let entry = cached && cached.label === label && cached.expanded === expanded ? cached : null;
    if (!entry) {
      entry = { label, expanded, base: model.embed(label), vector: model.embed(expanded) };
      vectors.set(key, entry);
    }
    const baseScore = similarity(baseQuery, entry.base);
    const expandedScore = 0.4 * baseScore + 0.6 * similarity(expandedQuery, entry.vector);
    const support = lexicalSupport(sceneWords, label);
    const score = Math.max(baseScore, expandedScore) + support.bonus;
    const threshold = support.matches > 0 ? MATCH_THRESHOLD : EXPANSION_THRESHOLD;
    if (score < threshold) continue;
    if (score > bestScore) {
      bestScore = score;
      best = image;
    }
  }

  if (!best) return { image: null };
  return {
    image: { source: best.source, file: best.name },
    score: Number(bestScore.toFixed(4))
  };
}

export function startup() {
  ensureBundledArchives().catch(error => {
    if (!assetDownloadsDisabled()) console.error(`Failed to prepare bundled backgrounds: ${error.message}`);
  });
}

export default async function handle(context) {
  if (context.path === '/match' || context.path === '/match/') {
    if (context.method === 'POST') return matchBackground(context);
    throw httpError(405, 'Method not allowed');
  }

  if (context.path.startsWith('/bundled/')) {
    const encoded = context.path.slice('/bundled/'.length);
    if (!encoded) throw httpError(404, 'Image not found');
    const name = normalizeName(decodeSegment(encoded));
    if (context.method === 'GET') return serveBundledImage(context, name);
    throw httpError(405, 'Method not allowed');
  }

  if (context.path === '/images' || context.path === '/images/') {
    if (context.method === 'GET') {
      const catalog = await allImages(context);
      return {
        images: catalog.images.sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name)),
        pending: catalog.pending
      };
    }
    if (context.method === 'POST') return uploadImage(context);
    throw httpError(405, 'Method not allowed');
  }

  if (context.path.startsWith('/images/')) {
    const encoded = context.path.slice('/images/'.length);
    if (!encoded) throw httpError(404, 'Image not found');
    const name = normalizeName(decodeSegment(encoded));
    if (context.method === 'GET') return serveImage(context, name);
    if (context.method === 'DELETE') return deleteImage(context, name);
    throw httpError(405, 'Method not allowed');
  }

  return null;
}
