import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

export function startup() {
  warmStrudelLibrary().catch(() => {});
}

export default async function handle({ method, path: routePath, dataDir, readJson }) {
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
