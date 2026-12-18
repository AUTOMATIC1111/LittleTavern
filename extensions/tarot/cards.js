import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, readZipEntry } from '../../lib/zip.js';
import { CARDS } from './deck.js';

export const CARDS_ROOT = fileURLToPath(new URL('./cards/', import.meta.url));
const DEFAULT_ARCHIVE_ID = 'default.zip';
const CARD_STEMS = new Set(CARDS.map(card => path.parse(card.file).name));
const CARD_EXTENSIONS = new Map([
  ['.png', 0],
  ['.webp', 1],
  ['.jpg', 2],
  ['.jpeg', 3]
]);

function labelFor(name) {
  return name.toLowerCase() === 'default' ? 'Default' : name;
}

function sourceId(value) {
  if (typeof value !== 'string' || !value || value.startsWith('.')) return '';
  if (value.includes('/') || value.includes('\\') || value.includes('\0')) return '';
  return value;
}

function cardStem(name) {
  if (typeof name !== 'string') return '';
  const extension = path.extname(name).toLowerCase();
  if (!CARD_EXTENSIONS.has(extension)) return '';
  const stem = name.slice(0, -extension.length);
  return CARD_STEMS.has(stem) ? stem : '';
}

function preferredCardPath(candidate, current) {
  const candidateRank = CARD_EXTENSIONS.get(path.posix.extname(candidate).toLowerCase());
  const currentRank = CARD_EXTENSIONS.get(path.posix.extname(current).toLowerCase());
  if (candidateRank !== currentRank) return candidateRank < currentRank;
  return candidate.length < current.length;
}

function zipEntriesByStem(entries) {
  const map = new Map();
  for (const entry of entries) {
    if (typeof entry.name !== 'string' || entry.name.includes('\\') || entry.name.endsWith('/')) continue;
    const base = path.posix.basename(entry.name);
    const stem = cardStem(base);
    if (!stem) continue;
    const existing = map.get(stem);
    if (!existing || preferredCardPath(entry.name, existing.name)) map.set(stem, entry);
  }
  return map;
}

async function directoryHasCards(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some(entry => entry.isFile() && cardStem(entry.name));
}

async function readZipCard(file, stem) {
  let entries;
  try {
    entries = await readZipEntries(file);
  } catch {
    return null;
  }
  const entry = zipEntriesByStem(entries).get(stem);
  if (!entry) return null;
  return readZipEntry(file, entry);
}

async function defaultArchiveSource(file) {
  if (!file) return null;
  let entries;
  try {
    entries = await readZipEntries(path.resolve(file));
  } catch {
    return null;
  }
  if (zipEntriesByStem(entries).size === 0) return null;
  return { id: DEFAULT_ARCHIVE_ID, name: labelFor('default') };
}

async function readDirectoryCard(directory, stem) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let match = '';
  for (const entry of entries) {
    if (!entry.isFile() || cardStem(entry.name) !== stem) continue;
    if (!match || preferredCardPath(entry.name, match)) match = entry.name;
  }
  if (!match) return null;
  try {
    return await fs.readFile(path.join(directory, match));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function listCardSources(options = {}) {
  const root = path.resolve(options.root ?? CARDS_ROOT);
  const archive = await defaultArchiveSource(options.archive);
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return archive ? [archive] : [];
    }
    throw error;
  }
  const sources = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (archive && (entry.name === 'default' || entry.name === DEFAULT_ARCHIVE_ID)) continue;
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (await directoryHasCards(target)) {
        sources.push({ id: entry.name, name: labelFor(entry.name) });
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.zip')) {
      let entriesInZip;
      try {
        entriesInZip = await readZipEntries(target);
      } catch {
        continue;
      }
      if (zipEntriesByStem(entriesInZip).size > 0) {
        sources.push({ id: entry.name, name: labelFor(entry.name.replace(/\.zip$/i, '')) });
      }
    }
  }
  if (archive) sources.push(archive);
  return sources.sort((left, right) => {
    if (left.id === right.id) return 0;
    const leftDefault = left.id === 'default' || left.id === DEFAULT_ARCHIVE_ID;
    const rightDefault = right.id === 'default' || right.id === DEFAULT_ARCHIVE_ID;
    if (leftDefault) return -1;
    if (rightDefault) return 1;
    return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
  });
}

export async function readCardImage(selectedSource, fileName, options = {}) {
  const id = sourceId(selectedSource);
  const stem = cardStem(fileName);
  if (!id || !stem) return null;
  if (id === DEFAULT_ARCHIVE_ID && options.archive) return readZipCard(path.resolve(options.archive), stem);
  const root = path.resolve(options.root ?? CARDS_ROOT);
  const target = path.resolve(root, id);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  let stats;
  try {
    stats = await fs.stat(target);
  } catch {
    return null;
  }
  if (stats.isDirectory()) return readDirectoryCard(target, stem);
  if (!stats.isFile() || !id.toLowerCase().endsWith('.zip')) return null;
  return readZipCard(target, stem);
}
