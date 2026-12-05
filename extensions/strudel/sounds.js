import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from '../../lib/atomic.js';
import { parseTitle } from './title.js';

const SOUND_FILE = 'sounds.txt';
const TITLE_PREFIX = '///';
const MAX_TITLE = 90;
const MAX_CODE = 20000;
const MAX_SOUNDS = 200;

function normalizeText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

function fileTitle(file) {
  const name = path.basename(file, path.extname(file)).trim();
  return name || 'Untitled';
}

export function parseSoundText(text, fallbackTitle = 'Untitled') {
  const sounds = [];
  let title = null;
  let lines = [];

  const flush = () => {
    const code = lines.join('\n').trim();
    if (title === null && !code) {
      lines = [];
      return;
    }
    sounds.push({ title: title ?? fallbackTitle, code });
    lines = [];
  };

  for (const line of normalizeText(text).split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith(TITLE_PREFIX)) {
      flush();
      title = trimmed.slice(TITLE_PREFIX.length).trim() || 'Untitled';
      continue;
    }
    lines.push(line);
  }
  flush();
  return sounds;
}

function validateTitle(value) {
  const title = normalizeText(value).replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('Sound title is required');
  if (title.length > MAX_TITLE) throw new Error(`Sound title must be at most ${MAX_TITLE} characters`);
  return title;
}

function validateCode(value) {
  const code = normalizeText(value).trim();
  if (code.length > MAX_CODE) throw new Error(`Sound code must be at most ${MAX_CODE} characters`);
  for (const line of code.split('\n')) {
    if (line.trim().startsWith(TITLE_PREFIX)) {
      throw new Error(`Sound code cannot contain a line starting with ${TITLE_PREFIX}`);
    }
  }
  return code;
}

export function normalizeUserSounds(value) {
  if (!Array.isArray(value)) throw new Error('sounds must be an array');
  if (value.length > MAX_SOUNDS) throw new Error(`At most ${MAX_SOUNDS} sounds can be saved`);
  return value.map((sound, index) => {
    if (!sound || typeof sound !== 'object' || Array.isArray(sound)) {
      throw new Error(`Sound ${index + 1} must be an object`);
    }
    return {
      title: validateTitle(sound.title),
      code: validateCode(sound.code)
    };
  });
}

export function serializeUserSounds(sounds) {
  const normalized = normalizeUserSounds(sounds);
  if (!normalized.length) return '';
  return `${normalized.map(sound => `${TITLE_PREFIX} ${sound.title}\n${sound.code}\n`).join('\n')}\n`;
}

function slugTitle(title) {
  const slug = String(title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'sound';
}

export function uniqueSoundNames(titles) {
  const used = new Set();
  return titles.map(value => {
    const name = nextDisplayName(displaySoundTitle(value), used);
    used.add(name);
    return name;
  });
}

function nextDisplayName(base, used) {
  let name = base;
  let suffix = 2;
  while (used.has(name)) {
    name = `${base} (${suffix})`;
    suffix += 1;
  }
  return name;
}

function displayNameKey(value) {
  return displaySoundTitle(value).toLocaleLowerCase();
}

export function soundLoop(title) {
  return parseTitle(title).loop;
}

export function soundCategory(title) {
  return parseTitle(title).category;
}

export function displaySoundTitle(value) {
  return parseTitle(value).title;
}

function withUserIds(sounds) {
  const used = new Set();
  return sounds.map(sound => {
    const base = slugTitle(sound.title);
    let id = `user:${base}`;
    let suffix = 2;
    while (used.has(id)) {
      id = `user:${base}-${suffix}`;
      suffix += 1;
    }
    used.add(id);
    return {
      ...sound,
      id,
      source: 'user',
      loop: soundLoop(sound.title),
      category: soundCategory(sound.title)
    };
  });
}

async function collectSoundFiles(root, directory = root) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectSoundFiles(root, target));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.txt')) files.push(target);
  }
  return files.sort((a, b) => path.relative(root, a).localeCompare(path.relative(root, b)));
}

async function readSoundDirectory(root) {
  const files = await collectSoundFiles(root);
  const sounds = [];
  for (const file of files) {
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const relative = path.relative(root, file).split(path.sep).join('/');
    parseSoundText(text, fileTitle(relative)).forEach((sound, index) => {
      sounds.push({
        ...sound,
        id: `builtin:${relative}#${index}`,
        source: 'builtin',
        file: relative,
        loop: soundLoop(sound.title),
        category: soundCategory(sound.title)
      });
    });
  }
  return sounds;
}

export async function listBuiltInSounds(root) {
  const sounds = await readSoundDirectory(root);
  return sounds;
}

export async function listUserSounds(dataDir) {
  const file = path.join(dataDir, SOUND_FILE);
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return withUserIds(parseSoundText(text, 'Untitled'));
}

export async function saveUserSounds(dataDir, sounds) {
  const normalized = normalizeUserSounds(sounds);
  await writeAtomicFile(path.join(dataDir, SOUND_FILE), serializeUserSounds(normalized));
  return withUserIds(normalized);
}

export function mergeSoundLists(userSounds, builtInSounds) {
  const userNames = uniqueSoundNames(userSounds.map(sound => sound.title));
  const users = userSounds.map((sound, index) => ({
    ...sound,
    file: SOUND_FILE,
    name: userNames[index],
    loop: sound.loop === true || soundLoop(sound.title),
    category: soundCategory(sound.title)
  }));
  const used = new Set(users.map(sound => sound.name));
  const replaced = new Map();
  for (const sound of users) {
    const key = displayNameKey(sound.title);
    if (!replaced.has(key)) replaced.set(key, sound.name);
  }
  const builtins = builtInSounds.map(sound => {
    const loop = sound.loop === true || soundLoop(sound.title);
    const category = soundCategory(sound.title);
    const owner = replaced.get(displayNameKey(sound.title));
    if (owner !== undefined) {
      return { ...sound, name: owner, loop, category, suppressed: true };
    }
    const name = nextDisplayName(displaySoundTitle(sound.title), used);
    used.add(name);
    return { ...sound, name, loop, category };
  });
  return [...users, ...builtins];
}
