import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cachedExtensionAsset, ensureExtensionAsset, normalizeAssetDeclarations } from '../../lib/asset-cache.js';
import { readZipEntries, readZipEntry } from '../../lib/zip.js';

const MANIFEST_FILE = fileURLToPath(new URL('./manifest.json', import.meta.url));
const LOCAL_ROOT = fileURLToPath(new URL('./backgrounds/', import.meta.url));
const IMAGE_FILE = /\.(?:jpe?g|png|webp|gif|avif)$/i;
const BUNDLED_ASSETS = ['backgrounds-1.zip', 'backgrounds-2.zip'];

let declarationsPromise = null;

async function assetDeclarations() {
  if (!declarationsPromise) {
    declarationsPromise = fs.readFile(MANIFEST_FILE, 'utf8')
      .then(text => normalizeAssetDeclarations(JSON.parse(text).assets))
      .catch(error => {
        declarationsPromise = null;
        throw error;
      });
  }
  return declarationsPromise;
}

function archiveAssets(options) {
  return options.archives ?? BUNDLED_ASSETS;
}

async function archiveFile(asset, options) {
  const declarations = options.assets ?? await assetDeclarations();
  return ensureExtensionAsset('backgrounds', asset, declarations[asset], {
    cacheRoot: options.cacheRoot,
    fetch: options.fetch
  });
}

async function readCachedArchive(asset, options) {
  const declarations = options.assets ?? await assetDeclarations();
  const declaration = declarations[asset];
  if (!declaration) throw new Error(`Unknown asset: ${asset}`);
  const file = await cachedExtensionAsset('backgrounds', asset, declaration, { cacheRoot: options.cacheRoot });
  if (!file) return null;
  const entries = await readZipEntries(file);
  const stats = await fs.stat(file);
  return { file, entries, modifiedMs: stats.mtimeMs };
}

function bundledRoot(options) {
  return options.bundledRoot ?? LOCAL_ROOT;
}

function localImageName(name) {
  if (typeof name !== 'string' || !name || !IMAGE_FILE.test(name)) return false;
  return name === path.basename(name) && !/[/\\\0]/.test(name);
}

function localImagePath(name, options) {
  if (!localImageName(name)) return null;
  const root = path.resolve(bundledRoot(options));
  const file = path.resolve(root, name);
  return file === path.join(root, name) ? file : null;
}

async function listLocalImages(options) {
  let entries;
  try {
    entries = await fs.readdir(bundledRoot(options), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const images = [];
  for (const entry of entries) {
    if (!entry.isFile() || !IMAGE_FILE.test(entry.name)) continue;
    try {
      const stats = await fs.stat(path.join(bundledRoot(options), entry.name));
      if (!stats.isFile()) continue;
      images.push({ name: entry.name, size: stats.size, modifiedMs: stats.mtimeMs });
    } catch {}
  }
  return images.sort((left, right) => left.name.localeCompare(right.name));
}

async function readLocalImage(name, options) {
  const file = localImagePath(name, options);
  if (!file) return null;
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function ensureBundledArchives(options = {}) {
  const results = await Promise.allSettled(archiveAssets(options).map(asset => archiveFile(asset, options)));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

export async function listBundledImages(options = {}) {
  const images = await listLocalImages(options);
  const seen = new Set(images.map(image => image.name));
  const archives = archiveAssets(options);
  const results = await Promise.allSettled(archives.map(asset => readCachedArchive(asset, options)));
  let pending = false;
  for (let index = 0; index < archives.length; index += 1) {
    const result = results[index];
    if (result.status === 'fulfilled' && result.value) {
      for (const entry of result.value.entries) {
        if (!localImageName(entry.name) || seen.has(entry.name)) continue;
        seen.add(entry.name);
        images.push({ name: entry.name, size: entry.size, modifiedMs: result.value.modifiedMs });
      }
      continue;
    }
    pending = true;
    archiveFile(archives[index], options).catch(() => {});
  }
  return { images, pending };
}

export async function readBundledImage(name, options = {}) {
  const local = await readLocalImage(name, options);
  if (local) return local;
  if (!localImageName(name)) return null;
  for (const asset of archiveAssets(options)) {
    try {
      const archive = await readCachedArchive(asset, options);
      if (!archive) continue;
      const entry = archive.entries.find(candidate => candidate.name === name);
      if (entry) return await readZipEntry(archive.file, entry);
    } catch {
    }
  }
  return null;
}
