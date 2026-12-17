import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, readZipEntry } from '../../lib/zip.js';
import { CARDS } from './deck.js';

export const CARDS_ROOT = fileURLToPath(new URL('./cards/', import.meta.url));
const CARD_FILES = new Set(CARDS.map(card => card.file));

function labelFor(name) {
  return name.toLowerCase() === 'default' ? 'Default' : name;
}

function sourceId(value) {
  if (typeof value !== 'string' || !value || value.startsWith('.')) return '';
  if (value.includes('/') || value.includes('\\') || value.includes('\0')) return '';
  return value;
}

function zipEntriesByName(entries) {
  const map = new Map();
  for (const entry of entries) {
    if (typeof entry.name !== 'string' || entry.name.includes('\\') || entry.name.endsWith('/')) continue;
    const base = path.posix.basename(entry.name);
    if (!CARD_FILES.has(base)) continue;
    const existing = map.get(base);
    if (!existing || entry.name.length < existing.name.length) map.set(base, entry);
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
  return entries.some(entry => entry.isFile() && CARD_FILES.has(entry.name));
}

export async function listCardSources(options = {}) {
  const root = path.resolve(options.root ?? CARDS_ROOT);
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const sources = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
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
      if (zipEntriesByName(entriesInZip).size > 0) {
        sources.push({ id: entry.name, name: labelFor(entry.name.replace(/\.zip$/i, '')) });
      }
    }
  }
  return sources.sort((left, right) => {
    if (left.id === right.id) return 0;
    if (left.id === 'default') return -1;
    if (right.id === 'default') return 1;
    return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
  });
}

export async function readCardImage(selectedSource, fileName, options = {}) {
  const id = sourceId(selectedSource);
  if (!id || !CARD_FILES.has(fileName)) return null;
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
  if (stats.isDirectory()) {
    try {
      return await fs.readFile(path.join(target, fileName));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  if (!stats.isFile() || !id.toLowerCase().endsWith('.zip')) return null;
  let entries;
  try {
    entries = await readZipEntries(target);
  } catch {
    return null;
  }
  const entry = zipEntriesByName(entries).get(fileName);
  if (!entry) return null;
  return readZipEntry(target, entry);
}
