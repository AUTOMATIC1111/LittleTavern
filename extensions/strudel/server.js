import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomicFile } from '../../lib/atomic.js';
import { CACHE_ROOT, assetDownloadsDisabled } from '../../lib/asset-cache.js';
import { serializeByKey } from '../../lib/serialize.js';
import { normalizeCardSoundConfig } from './card-config.js';
import {
  listBuiltInSounds,
  listUserSounds,
  mergeSoundLists,
  normalizeUserSounds,
  saveUserSounds
} from './sounds.js';
import {
  STRUDEL_VERSION,
  readStrudelLibraryFile,
  strudelLibraryStatus,
  warmStrudelLibrary
} from './library.js';

const SOUNDS_ROOT = path.join(fileURLToPath(new URL('./sounds/', import.meta.url)));
const CARD_SOUNDS_FILE = 'card-sounds.json';
const SOUNDFONT_ROOT = path.join(CACHE_ROOT, 'extensions', 'strudel', 'soundfonts');
const SOUNDFONT_UPSTREAM = 'https://felixroos.github.io/webaudiofontdata/sound';
const SOUNDFONT_NAME = /^[A-Za-z0-9_.-]+\.js$/;
const SOUNDFONT_TIMEOUT_MS = 30000;
const BODY_LIMIT = 1024 * 1024;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function soundsPayload(dataDir) {
  const [builtIn, user] = await Promise.all([listBuiltInSounds(SOUNDS_ROOT), listUserSounds(dataDir)]);
  return {
    sounds: mergeSoundLists(user, builtIn),
    version: STRUDEL_VERSION,
    library: await strudelLibraryStatus()
  };
}

async function readCardSoundConfig(dataDir) {
  const file = path.join(dataDir, CARD_SOUNDS_FILE);
  try {
    return normalizeCardSoundConfig(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return normalizeCardSoundConfig(null);
    throw error;
  }
}

async function saveCardSoundConfig(dataDir, value) {
  const config = normalizeCardSoundConfig(value);
  await writeAtomicFile(path.join(dataDir, CARD_SOUNDS_FILE), `${JSON.stringify(config, null, 2)}\n`);
  return config;
}

async function readSoundfont(name) {
  if (!SOUNDFONT_NAME.test(name)) throw httpError(404, 'Not found');
  const target = path.join(SOUNDFONT_ROOT, name);
  const cached = await fs.readFile(target, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (cached !== null) return cached;
  if (assetDownloadsDisabled()) throw httpError(503, 'Soundfont downloads are disabled');
  return serializeByKey(`soundfont:${name}`, async () => {
    const again = await fs.readFile(target, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (again !== null) return again;
    let response;
    try {
      response = await fetch(`${SOUNDFONT_UPSTREAM}/${name}`, {
        signal: AbortSignal.timeout(SOUNDFONT_TIMEOUT_MS),
        headers: { 'user-agent': 'LittleTavern' }
      });
    } catch (error) {
      throw httpError(502, `Soundfont download failed: ${error.message}`);
    }
    if (!response.ok) throw httpError(502, `Soundfont download failed with HTTP ${response.status}`);
    const text = await response.text();
    await writeAtomicFile(target, text);
    return text;
  });
}

export function startup() {
  warmStrudelLibrary().catch(() => {});
}

export default async function handle({ method, path: routePath, dataDir, readJson }) {
  if (routePath === '/setup' || routePath === '/setup/') {
    if (method !== 'GET') throw httpError(405, 'Method not allowed');
    const [cardSounds, sounds] = await Promise.all([readCardSoundConfig(dataDir), soundsPayload(dataDir)]);
    return { json: { cardSounds, sounds } };
  }

  if (routePath === '/card-sounds' || routePath === '/card-sounds/') {
    if (method === 'GET') {
      return { json: await readCardSoundConfig(dataDir) };
    }
    if (method === 'PUT') {
      const body = await readJson(BODY_LIMIT);
      return { json: await saveCardSoundConfig(dataDir, body) };
    }
    throw httpError(405, 'Method not allowed');
  }

  if (routePath === '/sounds' || routePath === '/sounds/') {
    if (method === 'GET') {
      return { json: await soundsPayload(dataDir) };
    }
    if (method === 'PUT') {
      const body = await readJson(BODY_LIMIT);
      const sounds = normalizeUserSounds(body?.sounds);
      await saveUserSounds(dataDir, sounds);
      return { json: await soundsPayload(dataDir) };
    }
    throw httpError(405, 'Method not allowed');
  }

  if (routePath.startsWith('/soundfonts/')) {
    if (method !== 'GET') throw httpError(405, 'Method not allowed');
    const text = await readSoundfont(routePath.slice('/soundfonts/'.length));
    return {
      body: text,
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=31536000, immutable'
      }
    };
  }

  if (routePath === '/library/status' || routePath === '/library/status/') {
    if (method !== 'GET') throw httpError(405, 'Method not allowed');
    return { json: await strudelLibraryStatus() };
  }

  if (routePath.startsWith('/library/')) {
    if (method !== 'GET') throw httpError(405, 'Method not allowed');
    const file = await readStrudelLibraryFile(routePath.slice('/library/'.length));
    return {
      body: file.data,
      headers: {
        'Content-Type': file.contentType,
        'Cache-Control': 'no-cache'
      }
    };
  }

  return false;
}
