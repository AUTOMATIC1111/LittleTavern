import fs from 'node:fs/promises';
import path from 'node:path';
import { readZipEntries } from '../../lib/zip.js';

export const MIN_PASSAGE_WORDS = 12;
export const MIN_TOTAL_WORDS = 40;
export const MAX_TOTAL_WORDS = 2000;
export const MAX_PASSAGE_WORDS = 2000;
export const MAX_PASSAGE_COUNT = 8;
export const MAX_BOOKS_PER_AUTHOR = 50;
export const MAX_SKIP_PERCENT = 50;
const SAMPLE_ATTEMPTS = 8;
const WINDOW_BYTES_PER_WORD = 32;
const WINDOW_EXTRA_BYTES = 1024;

export function wordCount(text) {
  const trimmed = String(text ?? '').trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function normalizeTotalWords(value) {
  return clampInteger(value, MIN_TOTAL_WORDS, MAX_TOTAL_WORDS, MIN_TOTAL_WORDS);
}

export function normalizePassageCount(value) {
  return clampInteger(value, 0, MAX_PASSAGE_COUNT, 1);
}

export function normalizeBooksPerAuthor(value) {
  if (value === '' || value === null || value === undefined) return 0;
  return clampInteger(value, 0, MAX_BOOKS_PER_AUTHOR, 0);
}

export function normalizeSkipPercent(value) {
  return clampInteger(value, 0, MAX_SKIP_PERCENT, 5);
}

export function passageWords(totalWords, count) {
  const passages = normalizePassageCount(count);
  if (passages === 0) return 0;
  const words = Math.round(normalizeTotalWords(totalWords) / passages);
  return Math.min(MAX_PASSAGE_WORDS, Math.max(MIN_PASSAGE_WORDS, words));
}

export function takeWords(text, count) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const target = Math.max(1, Math.round(Number(count) || 1));
  const words = /\S+/g;
  let match;
  let seen = 0;
  let end = 0;
  while ((match = words.exec(source))) {
    seen += 1;
    end = match.index + match[0].length;
    if (seen >= target) break;
  }
  if (seen === 0) return '';
  return source.slice(0, end).replace(/\uFFFD+$/, '').trim();
}

export function passageStart(buffer, position) {
  const lineBreak = buffer.lastIndexOf(0x0a, position);
  return lineBreak === -1 ? 0 : lineBreak + 1;
}

export function samplePassage(buffer, words, skipPercent = 0) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  const target = Math.min(MAX_PASSAGE_WORDS, Math.max(MIN_PASSAGE_WORDS, Math.round(Number(words) || 0)));
  const skip = normalizeSkipPercent(skipPercent);
  const margin = Math.floor((buffer.length * skip) / 100);
  const min = margin;
  const max = Math.max(min + 1, buffer.length - margin);

  for (let attempt = 0; attempt < SAMPLE_ATTEMPTS; attempt += 1) {
    const position = min + Math.floor(Math.random() * (max - min));
    const start = passageStart(buffer, position);
    if (start >= buffer.length) continue;
    const end = Math.min(buffer.length, start + target * WINDOW_BYTES_PER_WORD + WINDOW_EXTRA_BYTES);
    const text = takeWords(buffer.subarray(start, end).toString('utf8'), target);
    if (wordCount(text) >= MIN_PASSAGE_WORDS) return { text, start };
  }
  return null;
}

function zipBookEntry(entry, archive) {
  if (typeof entry.name !== 'string' || entry.name.includes('\\') || entry.name.includes('\0')) return null;
  const parts = entry.name.split('/');
  if (parts.length !== 2) return null;
  const [author, fileName] = parts;
  if (!author || !fileName || author.startsWith('.') || author === '..' || fileName === '..') return null;
  if (!fileName.toLowerCase().endsWith('.txt')) return null;
  return {
    author,
    book: {
      title: fileName.replace(/\.txt$/i, ''),
      archive,
      entry
    }
  };
}

async function scanArchive(archive, addBook) {
  let zipEntries;
  try {
    zipEntries = await readZipEntries(archive);
  } catch (error) {
    console.warn(`Skipping books archive ${path.basename(archive)}: ${error.message}`);
    return;
  }
  for (const zipEntry of zipEntries) {
    const parsed = zipBookEntry(zipEntry, archive);
    if (parsed) addBook(parsed.author, parsed.book);
  }
}

export async function scanBooks(root, options = {}) {
  const archive = typeof options?.archive === 'string' && options.archive
    ? path.resolve(options.archive)
    : '';
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' && archive) {
      entries = [];
    } else if (error.code === 'ENOENT') {
      const missing = new Error(`Books directory not found: ${root}`);
      missing.status = 404;
      throw missing;
    } else {
      throw error;
    }
  }
  const authors = new Map();
  const addBook = (author, book) => {
    if (!authors.has(author)) authors.set(author, []);
    authors.get(author).push(book);
  };
  const localArchives = new Set();
  await Promise.all(entries.map(async entry => {
    if (entry.name.startsWith('.')) return;
    if (entry.isDirectory()) {
      const authorRoot = path.join(root, entry.name);
      let files;
      try {
        files = await fs.readdir(authorRoot, { withFileTypes: true });
      } catch {
        return;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.toLowerCase().endsWith('.txt')) continue;
        addBook(entry.name, {
          title: file.name.replace(/\.txt$/i, ''),
          path: path.join(authorRoot, file.name)
        });
      }
      return;
    }
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) return;
    localArchives.add(entry.name.toLowerCase());
    await scanArchive(path.join(root, entry.name), addBook);
  }));
  if (archive && !localArchives.has(path.basename(archive).toLowerCase())) {
    await scanArchive(archive, addBook);
  }
  const sourceKey = book => (book.archive ? `${book.archive}\u0000${book.entry.name}` : book.path);
  return [...authors.entries()]
    .map(([name, books]) => ({
      name,
      books: books.sort((left, right) => (
        left.title.localeCompare(right.title) || sourceKey(left).localeCompare(sourceKey(right))
      ))
    }))
    .filter(author => author.books.length > 0)
    .sort((left, right) => left.name.localeCompare(right.name));
}


export function shuffle(values) {
  const list = values.slice();
  for (let index = list.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [list[index], list[swap]] = [list[swap], list[index]];
  }
  return list;
}

export function pickBooks(books, limit) {
  const list = Array.isArray(books) ? books : [];
  if (list.length === 0) return [];
  const wanted = normalizeBooksPerAuthor(limit);
  if (wanted === 0 || wanted >= list.length) return list;
  return shuffle(list).slice(0, wanted);
}

export function createBookPicker(books) {
  const source = Array.isArray(books) ? books : [];
  let queue = [];
  return () => {
    if (source.length === 0) return null;
    if (queue.length === 0) queue = shuffle(source);
    return queue.pop();
  };
}
