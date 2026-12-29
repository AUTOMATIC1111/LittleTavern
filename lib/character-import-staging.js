import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveCharacterCardAssetManifest, reserveCharacterCardAssetUri } from './character-images.js';
import { httpError } from './errors.js';
import { detectImageType } from './image-utils.js';
import { charactersRoot, sanitizeSegment } from './paths.js';
import { isCanonicalAssetUri } from '../public/asset-uri.js';

const MAX_STAGED_ASSETS = 20000;
const MAX_STAGED_BYTES = 2048 * 1024 * 1024;

function assetName(sourceUri, name, uri) {
  const trimmed = String(name ?? '').trim();
  if (trimmed) return trimmed;
  const value = String(sourceUri ?? '').trim();
  const raw = value.startsWith('embeded://') ? value.slice('embeded://'.length).split('/').pop() : '';
  if (raw) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return uri;
}

export async function createCharacterImportStaging() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-assets-'));
  const usedUris = new Set();
  const records = [];
  const files = new Map();
  let totalBytes = 0;

  function reserveAssetUri(meta = {}) {
    return reserveCharacterCardAssetUri(meta, usedUris);
  }

  async function stageAsset(meta = {}) {
    if (!Buffer.isBuffer(meta.data) || meta.data.length === 0) return null;
    const type = detectImageType(meta.data);
    if (!type) return null;
    if (records.length >= MAX_STAGED_ASSETS) throw httpError(413, 'Card media is too large');
    if (totalBytes + meta.data.length > MAX_STAGED_BYTES) throw httpError(413, 'Card media is too large');
    const requestedUri = typeof meta.uri === 'string' && meta.uri ? meta.uri : '';
    let uri = requestedUri && isCanonicalAssetUri(requestedUri)
      && !records.some(record => record.uri === requestedUri)
      ? requestedUri
      : '';
    let name = assetName(meta.sourceUri, meta.name, uri);
    if (!uri) {
      const reserved = reserveAssetUri({ name, sourceUri: meta.sourceUri });
      uri = reserved.uri;
      name = reserved.name;
    }
    const id = randomUUID();
    const fileName = `${id}${type.extension}`;
    const stagedPath = path.join(directory, fileName);
    await fs.writeFile(stagedPath, meta.data, { flag: 'wx' });
    usedUris.add(uri);
    totalBytes += meta.data.length;
    files.set(fileName, stagedPath);
    const record = {
      id,
      uri,
      name,
      path: `/images/${fileName}`,
      mime: type.contentType
    };
    records.push(record);
    return record;
  }

  async function commit(user, characterId) {
    if (records.length === 0) return [];
    const id = sanitizeSegment(characterId, 'Character id');
    const imagesDirectory = path.join(charactersRoot(user), id, 'images');
    await fs.mkdir(imagesDirectory, { recursive: true });
    for (const [fileName, stagedPath] of files) {
      await fs.copyFile(stagedPath, path.join(imagesDirectory, fileName));
    }
    await saveCharacterCardAssetManifest(user, id, records);
    return records;
  }

  async function cleanup() {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }

  return { reserveAssetUri, stageAsset, commit, cleanup };
}
