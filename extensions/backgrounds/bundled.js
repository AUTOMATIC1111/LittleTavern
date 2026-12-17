import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ensureExtensionAsset, normalizeAssetDeclarations } from '../../lib/asset-cache.js';
import { readZipEntries, readZipEntry } from '../../lib/zip.js';

const MANIFEST_FILE = fileURLToPath(new URL('./manifest.json', import.meta.url));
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

async function readArchive(asset, options) {
  const file = await archiveFile(asset, options);
  const entries = await readZipEntries(file);
  const stats = await fs.stat(file);
  return { file, entries, modifiedMs: stats.mtimeMs };
}

export async function ensureBundledArchives(options = {}) {
  await Promise.all(archiveAssets(options).map(asset => archiveFile(asset, options)));
}

export async function listBundledImages(options = {}) {
  const archives = await Promise.all(archiveAssets(options).map(asset => readArchive(asset, options)));
  const images = [];
  for (const archive of archives) {
    for (const entry of archive.entries) {
      if (!IMAGE_FILE.test(entry.name)) continue;
      images.push({ name: entry.name, size: entry.size, modifiedMs: archive.modifiedMs });
    }
  }
  return images;
}

export async function readBundledImage(name, options = {}) {
  if (typeof name !== 'string' || !name || !IMAGE_FILE.test(name)) return null;
  for (const asset of archiveAssets(options)) {
    const archive = await readArchive(asset, options);
    const entry = archive.entries.find(candidate => candidate.name === name);
    if (entry) return readZipEntry(archive.file, entry);
  }
  return null;
}
