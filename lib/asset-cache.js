import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

export const CACHE_ROOT = process.env.TAVERN_CACHE
  ? path.resolve(process.env.TAVERN_CACHE)
  : fileURLToPath(new URL('../cache/', import.meta.url));

const MAX_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_FONT_BYTES = 32 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const RETRY_AFTER_MS = 60_000;
const EXTENSION_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ASSET_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FONT_FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function assetDownloadsDisabled() {
  return process.env.TAVERN_NO_ASSET_DOWNLOADS === '1';
}

const inFlight = new Map();
const failures = new Map();
const verified = new Map();
const verifiedFonts = new Map();

let fontDownloadHold = null;
let fontDownloadCount = 0;
let fontDownloadIdle = null;

function releaseFontDownloadWaiters() {
  const resolve = fontDownloadIdle;
  fontDownloadIdle = null;
  resolve?.();
}

export function isHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function assetError(message, status = 503) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function normalizeAssetDeclarations(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const assets = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!ASSET_NAME.test(name)) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const url = typeof entry.url === 'string' ? entry.url : '';
    const sha256 = typeof entry.sha256 === 'string' ? entry.sha256.toLowerCase() : '';
    const bytes = Number.isSafeInteger(entry.bytes) ? entry.bytes : 0;
    if (!isHttpsUrl(url) || !SHA256.test(sha256) || bytes <= 0 || bytes > MAX_ASSET_BYTES) continue;
    assets[name] = { url, sha256, bytes, prefetch: entry.prefetch !== false };
  }
  return assets;
}

export function extensionAssetPath(id, name, declaration, cacheRoot = CACHE_ROOT) {
  if (!EXTENSION_ID.test(id)) throw new Error('Invalid extension id');
  if (!ASSET_NAME.test(name)) throw new Error('Invalid asset name');
  return path.join(cacheRoot, 'extensions', id, declaration.sha256, name);
}

export function fontAssetPath(declaration, cacheRoot = CACHE_ROOT) {
  if (!FONT_FILE_NAME.test(declaration?.fileName) || !ASSET_NAME.test(declaration?.extension)) {
    throw new Error('Invalid font declaration');
  }
  return path.join(cacheRoot, 'fonts', declaration.fileName);
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function isVerified(file, declaration) {
  let stats;
  try {
    stats = await fs.stat(file);
  } catch {
    return false;
  }
  if (!stats.isFile() || stats.size !== declaration.bytes) return false;
  const cached = verified.get(file);
  if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return true;
  if (await hashFile(file) !== declaration.sha256) {
    await fs.unlink(file).catch(() => {});
    return false;
  }
  verified.set(file, { size: stats.size, mtimeMs: stats.mtimeMs });
  return true;
}

async function downloadAsset(file, declaration, fetchImpl) {
  if (!isHttpsUrl(declaration.url)) throw new Error('download URL must use HTTPS');
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.tmp-${randomUUID()}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await fetchImpl(declaration.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'accept-encoding': 'identity',
        'user-agent': 'LittleTavern'
      }
    });
    if (!response.ok || !response.body) throw new Error(`download failed with HTTP ${response.status}`);
    if (response.url && !isHttpsUrl(response.url)) throw new Error('download redirected to a non-HTTPS URL');
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk, encoding, callback) {
        size += chunk.length;
        if (size > declaration.bytes) {
          callback(new Error('download exceeds the declared size'));
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(temporary, { flags: 'wx' }));
    if (size !== declaration.bytes) throw new Error('download size does not match the declaration');
    if (hash.digest('hex') !== declaration.sha256) throw new Error('download checksum does not match');
    try {
      await fs.rename(temporary, file);
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
      if (!(await isVerified(file, declaration))) throw error;
      await fs.unlink(temporary).catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    await fs.unlink(temporary).catch(() => {});
  }
}

async function ensureCachedFile(file, declaration, options, label) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (await isVerified(file, declaration)) return file;

  const existing = inFlight.get(file);
  if (existing) return existing;

  if (assetDownloadsDisabled() && !options.fetch) throw assetError('Asset downloads are disabled', 503);

  const failure = failures.get(file);
  if (failure && failure.until > Date.now()) throw failure.error;

  const task = (async () => {
    try {
      console.log(`Downloading ${label}`);
      await downloadAsset(file, declaration, fetchImpl);
      verified.set(file, { size: declaration.bytes, mtimeMs: (await fs.stat(file)).mtimeMs });
      failures.delete(file);
      console.log(`Downloaded ${label}`);
      return file;
    } catch (error) {
      const wrapped = assetError(`Failed to download ${label}: ${error.message}`);
      failures.set(file, { error: wrapped, until: Date.now() + RETRY_AFTER_MS });
      throw wrapped;
    } finally {
      inFlight.delete(file);
    }
  })();
  inFlight.set(file, task);
  return task;
}

const FONT_SIGNATURES = {
  woff2: 'wOF2',
  woff: 'wOFF',
  ttf: '\u0000\u0001\u0000\u0000',
  otf: 'OTTO'
};

async function hasFontSignature(file, extension) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buffer, 0, 4, 0);
    if (bytesRead < 4) return false;
    if (extension === 'ttf') {
      const text = buffer.toString('latin1');
      return text === FONT_SIGNATURES.ttf || text === 'true' || text === 'ttcf';
    }
    return buffer.toString('latin1') === FONT_SIGNATURES[extension];
  } catch {
    return false;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function downloadFont(file, declaration, fetchImpl) {
  if (!isHttpsUrl(declaration.url)) throw new Error('download URL must use HTTPS');
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.tmp-${randomUUID()}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await fetchImpl(declaration.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'accept-encoding': 'identity',
        'user-agent': 'LittleTavern'
      }
    });
    if (!response.ok || !response.body) throw new Error(`download failed with HTTP ${response.status}`);
    if (response.url && !isHttpsUrl(response.url)) throw new Error('download redirected to a non-HTTPS URL');
    let size = 0;
    const meter = new Transform({
      transform(chunk, encoding, callback) {
        size += chunk.length;
        if (size > MAX_FONT_BYTES) {
          callback(new Error('font exceeds the size limit'));
          return;
        }
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(temporary, { flags: 'wx' }));
    if (size === 0) throw new Error('font file is empty');
    if (!(await hasFontSignature(temporary, declaration.extension))) {
      throw new Error('downloaded file does not look like a font');
    }
    try {
      await fs.rename(temporary, file);
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
      await fs.unlink(temporary).catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    await fs.unlink(temporary).catch(() => {});
  }
}

export async function ensureExtensionAsset(id, name, declaration, options = {}) {
  if (!declaration) throw assetError(`Unknown asset: ${name}`, 404);
  const cacheRoot = options.cacheRoot ?? CACHE_ROOT;
  const file = extensionAssetPath(id, name, declaration, cacheRoot);
  return ensureCachedFile(file, declaration, options, `asset ${id}/${name}`);
}

async function ensureFontFile(file, declaration, options, label) {
  if (fontDownloadHold) await fontDownloadHold;
  fontDownloadCount += 1;
  try {
    return await loadFontFile(file, declaration, options, label);
  } finally {
    fontDownloadCount -= 1;
    if (fontDownloadCount === 0) releaseFontDownloadWaiters();
  }
}

async function loadFontFile(file, declaration, options, label) {
  try {
    const stats = await fs.stat(file);
    if (stats.isFile() && stats.size > 0 && stats.size <= MAX_FONT_BYTES) {
      const cached = verifiedFonts.get(file);
      if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return file;
      if (await hasFontSignature(file, declaration.extension)) {
        verifiedFonts.set(file, { size: stats.size, mtimeMs: stats.mtimeMs });
        return file;
      }
    }
    await fs.unlink(file).catch(() => {});
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const fetchImpl = options.fetch ?? globalThis.fetch;
  const existing = inFlight.get(file);
  if (existing) return existing;

  if (assetDownloadsDisabled() && !options.fetch) throw assetError('Asset downloads are disabled', 503);

  const failure = failures.get(file);
  if (failure && failure.until > Date.now()) throw failure.error;

  const task = (async () => {
    try {
      console.log(`Downloading ${label}`);
      await downloadFont(file, declaration, fetchImpl);
      const stats = await fs.stat(file);
      verifiedFonts.set(file, { size: stats.size, mtimeMs: stats.mtimeMs });
      failures.delete(file);
      console.log(`Downloaded ${label}`);
      return file;
    } catch (error) {
      const wrapped = assetError(`Failed to download ${label}: ${error.message}`);
      failures.set(file, { error: wrapped, until: Date.now() + RETRY_AFTER_MS });
      throw wrapped;
    } finally {
      inFlight.delete(file);
    }
  })();
  inFlight.set(file, task);
  return task;
}

export async function holdFontDownloads() {
  let release;
  fontDownloadHold = new Promise(resolve => {
    release = resolve;
  });
  while (fontDownloadCount > 0) {
    await new Promise(resolve => {
      fontDownloadIdle = resolve;
    });
  }
  return () => {
    fontDownloadHold = null;
    release();
  };
}

export function clearFontAssetState(cacheRoot = CACHE_ROOT) {
  const root = path.join(cacheRoot, 'fonts');
  const prefix = `${root}${path.sep}`;
  for (const key of failures.keys()) {
    if (key.startsWith(prefix)) failures.delete(key);
  }
  for (const key of verifiedFonts.keys()) {
    if (key.startsWith(prefix)) verifiedFonts.delete(key);
  }
}

export async function ensureFontAsset(declaration, options = {}) {
  if (!declaration) throw assetError('Unknown font', 404);
  const cacheRoot = options.cacheRoot ?? CACHE_ROOT;
  const file = fontAssetPath(declaration, cacheRoot);
  return ensureFontFile(file, declaration, options, `font ${declaration.family} ${declaration.weight} ${declaration.style}`);
}

export function prefetchExtensionAssets(manifest, options = {}) {
  if (assetDownloadsDisabled()) return;
  for (const [name, declaration] of Object.entries(manifest.assets || {})) {
    if (!declaration.prefetch) continue;
    ensureExtensionAsset(manifest.id, name, declaration, options).catch(error => {
      console.error(error.message);
    });
  }
}
