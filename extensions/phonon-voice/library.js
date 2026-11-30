import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { CACHE_ROOT, assetDownloadsDisabled, isHttpsUrl } from '../../lib/asset-cache.js';
import { extractPackage } from './archive.js';

const EXTENSION_DIR = fileURLToPath(new URL('.', import.meta.url));
const MANIFEST_FILE = path.join(EXTENSION_DIR, 'manifest.json');
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const PACKAGE_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const CONTENT_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const state = {
  installing: false,
  failed: false,
  error: '',
  downloaded: 0,
  total: 0
};

let installPromise = null;

function cacheDirectory(options) {
  return path.join(options.cacheRoot ?? CACHE_ROOT, 'phonon-voice');
}

function libraryDirectory(options) {
  return path.join(cacheDirectory(options), 'library');
}

function downloadDirectory(options) {
  return path.join(cacheDirectory(options), 'downloads');
}

function markerFile(options) {
  return path.join(cacheDirectory(options), 'library.json');
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function readRuntime(options) {
  if (options.runtime) return validateRuntime(options.runtime);

  const manifest = await readJson(MANIFEST_FILE);
  const runtime = manifest?.runtime;
  if (!runtime) throw new Error('The extension runtime declaration is missing');
  return validateRuntime(runtime);
}

function validateRuntime(runtime) {
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) {
    throw new Error('The extension runtime declaration is invalid');
  }
  if (typeof runtime.package !== 'string' || !PACKAGE_NAME.test(runtime.package)) {
    throw new Error('The extension runtime package name is invalid');
  }
  if (typeof runtime.version !== 'string' || !VERSION.test(runtime.version)) {
    throw new Error('The extension runtime version is invalid');
  }
  if (typeof runtime.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(runtime.integrity)) {
    throw new Error('The extension runtime integrity is invalid');
  }
  if (!Number.isSafeInteger(runtime.bytes) || runtime.bytes <= 0 || runtime.bytes > MAX_DOWNLOAD_BYTES) {
    throw new Error('The extension runtime size is invalid');
  }
  const url = `https://registry.npmjs.org/${runtime.package}/-/${runtime.package}-${runtime.version}.tgz`;
  if (!isHttpsUrl(url)) throw new Error('The extension runtime URL is invalid');
  return {
    package: runtime.package,
    version: runtime.version,
    integrity: runtime.integrity,
    bytes: runtime.bytes,
    url
  };
}

async function installedVersion(options) {
  const marker = await readJson(markerFile(options));
  if (!marker || typeof marker.version !== 'string') return '';
  const packageJson = await readJson(path.join(libraryDirectory(options), 'package.json'));
  if (!packageJson || packageJson.version !== marker.version) return '';
  try {
    await fs.access(path.join(libraryDirectory(options), 'index.js'));
  } catch {
    return '';
  }
  return marker.version;
}

export async function libraryStatus(options = {}) {
  const runtime = await readRuntime(options).catch(() => null);
  const installed = runtime ? await installedVersion(options) : '';
  return {
    installed: Boolean(runtime && installed === runtime.version),
    version: runtime?.version || '',
    package: runtime?.package || '',
    bytes: runtime?.bytes || 0,
    installing: state.installing,
    failed: state.failed,
    error: state.error,
    downloaded: state.downloaded,
    total: state.total,
    progress: state.total > 0 ? Math.min(1, state.downloaded / state.total) : 0
  };
}

async function downloadTarball(runtime, file, options) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true });
  await fs.unlink(file).catch(() => {});
  const temporary = `${file}.part`;
  await fs.unlink(temporary).catch(() => {});

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  timer.unref?.();

  try {
    const response = await fetchImpl(runtime.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'accept-encoding': 'identity',
        'user-agent': 'LittleTavern'
      }
    });
    if (!response.ok || !response.body) throw new Error(`Engine download failed with HTTP ${response.status}`);

    const hash = createHash('sha512');
    let downloaded = 0;
    state.downloaded = 0;
    state.total = runtime.bytes;

    const meter = new Transform({
      transform(chunk, encoding, callback) {
        downloaded += chunk.length;
        if (downloaded > runtime.bytes) {
          callback(new Error('Engine download exceeds the declared size'));
          return;
        }
        hash.update(chunk);
        state.downloaded = downloaded;
        callback(null, chunk);
      }
    });

    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(temporary, { flags: 'wx' }));
    if (downloaded !== runtime.bytes) throw new Error('Engine download size does not match the declaration');
    const integrity = `sha512-${hash.digest('base64')}`;
    if (integrity !== runtime.integrity) throw new Error('Engine download integrity check failed');
    await fs.rename(temporary, file);
    return file;
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function runInstall(options) {
  if (assetDownloadsDisabled() && !options.fetch) {
    throw new Error('Engine downloads are disabled');
  }

  const runtime = await readRuntime(options);
  if (await installedVersion(options) === runtime.version) return libraryStatus(options);

  state.installing = true;
  state.failed = false;
  state.error = '';
  state.downloaded = 0;
  state.total = runtime.bytes;

  const cache = cacheDirectory(options);
  const library = libraryDirectory(options);
  const temporary = path.join(cache, `library-${randomUUID()}`);
  const tarball = path.join(downloadDirectory(options), `${runtime.package}-${runtime.version}.tgz`);

  try {
    await fs.mkdir(cache, { recursive: true });
    await downloadTarball(runtime, tarball, options);
    const buffer = await fs.readFile(tarball);
    await fs.rm(temporary, { recursive: true, force: true });
    await extractPackage(buffer, temporary);
    await fs.rm(library, { recursive: true, force: true });
    await fs.rename(temporary, library);
    await fs.writeFile(markerFile(options), JSON.stringify({
      version: runtime.version,
      package: runtime.package,
      installedAt: new Date().toISOString()
    }));
    await fs.unlink(tarball).catch(() => {});
  } catch (error) {
    await fs.rm(temporary, { recursive: true, force: true });
    state.failed = true;
    state.error = error.message || 'Engine install failed';
    throw error;
  } finally {
    state.installing = false;
  }

  return libraryStatus(options);
}

export function installLibrary(options = {}) {
  if (installPromise) return installPromise;
  state.failed = false;
  state.error = '';
  installPromise = runInstall(options).finally(() => {
    installPromise = null;
  });
  return installPromise;
}

export async function clearLibrary(options = {}) {
  await fs.rm(libraryDirectory(options), { recursive: true, force: true });
  await fs.rm(markerFile(options), { force: true });
  state.failed = false;
  state.error = '';
  state.downloaded = 0;
  state.total = 0;
  return libraryStatus(options);
}

function contentType(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function etagFor(stats) {
  return `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
}

export async function readLibraryFile(relative, options = {}) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0') || relative.includes('\\')) {
    throw Object.assign(new Error('Not found'), { status: 404 });
  }
  const normalized = path.posix.normalize(relative);
  if (normalized.startsWith('../') || normalized.startsWith('/') || normalized === '..') {
    throw Object.assign(new Error('Not found'), { status: 404 });
  }
  const root = libraryDirectory(options);
  const target = path.resolve(root, ...normalized.split('/'));
  const inside = path.relative(root, target);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
    throw Object.assign(new Error('Not found'), { status: 404 });
  }

  let stats;
  try {
    stats = await fs.stat(target);
  } catch {
    throw Object.assign(new Error('Not found'), { status: 404 });
  }
  if (!stats.isFile()) throw Object.assign(new Error('Not found'), { status: 404 });
  if (stats.size > MAX_FILE_BYTES) throw Object.assign(new Error('File is too large'), { status: 404 });

  return {
    data: await fs.readFile(target),
    contentType: contentType(target),
    etag: etagFor(stats),
    lastModified: stats.mtime.toUTCString(),
    size: stats.size
  };
}

export async function cleanupLibraryDownloads(options = {}) {
  const directory = cacheDirectory(options);
  let entries = [];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(entries
    .filter(entry => entry.name.startsWith('library-'))
    .map(entry => fs.rm(path.join(directory, entry.name), { recursive: true, force: true }).catch(() => {})));
  await fs.rm(downloadDirectory(options), { recursive: true, force: true }).catch(() => {});
}

export function resetLibraryState() {
  state.installing = false;
  state.failed = false;
  state.error = '';
  state.downloaded = 0;
  state.total = 0;
}
