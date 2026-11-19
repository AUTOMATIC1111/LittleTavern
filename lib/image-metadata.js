import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomicFile } from './atomic.js';

const STORAGE_ROOT = process.env.TAVERN_STORAGE
  ? path.resolve(process.env.TAVERN_STORAGE)
  : fileURLToPath(new URL('../storage/', import.meta.url));
const INDEX_FILE = path.join(STORAGE_ROOT, 'image-metadata.json');
const MAX_URL_LENGTH = 4096;
const MAX_DIMENSION = 100000;
const IMAGE_LINK = /!\[[^\]]*\]\(([^)]*)\)/g;
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

function decodeHtmlEntities(value) {
  return String(value ?? '').replace(/&(amp|lt|gt|quot|#039);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    return "'";
  });
}

let indexCache = null;
let indexLoad = null;
let writeQueue = Promise.resolve();

export function normalizeImageUrl(value) {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (!url || url.length > MAX_URL_LENGTH) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (/^\/\//.test(url)) return `https:${url}`;
  return '';
}

function validDimension(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_DIMENSION;
}

function normalizeMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const width = value.width;
  const height = value.height;
  if (!validDimension(width) || !validDimension(height)) return null;
  return { width, height };
}

function normalizeIndex(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value.images && typeof value.images === 'object' && !Array.isArray(value.images)
    ? value.images
    : value;
  const index = {};
  for (const [rawUrl, rawMetadata] of Object.entries(source)) {
    const url = normalizeImageUrl(rawUrl);
    if (!url) continue;
    const metadata = normalizeMetadata(rawMetadata);
    if (metadata) index[url] = metadata;
  }
  return index;
}

async function readIndex() {
  await fs.mkdir(STORAGE_ROOT, { recursive: true });
  let raw;
  try {
    raw = await fs.readFile(INDEX_FILE, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid storage/image-metadata.json: ${error.message}`);
  }
  return normalizeIndex(parsed);
}

async function ensureIndex() {
  if (indexCache) return indexCache;
  if (!indexLoad) {
    indexLoad = readIndex().then(index => {
      indexCache = index;
      return index;
    }).finally(() => {
      indexLoad = null;
    });
  }
  return indexLoad;
}

function enqueueWrite() {
  const content = `${JSON.stringify({ images: indexCache }, null, 2)}\n`;
  const run = writeQueue.then(
    () => writeAtomicFile(INDEX_FILE, content),
    () => writeAtomicFile(INDEX_FILE, content)
  );
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

export async function rememberImageMetadata(url, metadata) {
  const key = normalizeImageUrl(url);
  const normalized = normalizeMetadata(metadata);
  if (!key || !normalized) return null;
  const index = await ensureIndex();
  if (index[key]) return index[key];
  index[key] = normalized;
  await enqueueWrite();
  return normalized;
}

export async function rememberImageMetadataBatch(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return {};
  const index = await ensureIndex();
  const added = {};
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const key = normalizeImageUrl(entry.url);
    const normalized = normalizeMetadata(entry);
    if (!key || !normalized || index[key]) continue;
    index[key] = normalized;
    added[key] = normalized;
  }
  if (Object.keys(added).length > 0) await enqueueWrite();
  return added;
}

export async function imageMetadataForUrls(urls) {
  const index = await ensureIndex();
  const metadata = {};
  for (const rawUrl of urls) {
    const key = normalizeImageUrl(rawUrl);
    if (!key || !index[key]) continue;
    metadata[key] = { ...index[key] };
  }
  return metadata;
}

export function collectImageUrls(value) {
  const urls = new Set();
  const seen = new WeakSet();

  function visit(current, depth) {
    if (depth > 12 || current === null || current === undefined) return;
    if (typeof current === 'string') {
      for (const match of current.matchAll(IMAGE_LINK)) {
        const target = match[1].trim().split(/\s+/)[0];
        const url = normalizeImageUrl(decodeHtmlEntities(target));
        if (url) urls.add(url);
      }
      for (const match of current.matchAll(HTML_IMAGE)) {
        const url = normalizeImageUrl(decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? ''));
        if (url) urls.add(url);
      }
      return;
    }
    if (typeof current !== 'object') return;
    if (seen.has(current)) return;
    seen.add(current);
    if (Array.isArray(current)) {
      for (const item of current) visit(item, depth + 1);
      return;
    }
    for (const item of Object.values(current)) visit(item, depth + 1);
  }

  visit(value, 0);
  return [...urls];
}

export async function imageMetadataForChat(messages) {
  return imageMetadataForUrls(collectImageUrls(messages));
}
