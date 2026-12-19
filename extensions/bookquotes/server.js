import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetDownloadsDisabled } from '../../lib/asset-cache.js';
import { readZipEntry } from '../../lib/zip.js';
import {
  createBookPicker,
  normalizeBooksPerAuthor,
  normalizePassageCount,
  normalizeSkipPercent,
  normalizeTotalWords,
  passageWords,
  pickBooks,
  samplePassage,
  scanBooks,
  shuffle
} from './books.js';

const BOOKS_ROOT = process.env.TAVERN_BOOKQUOTES_BOOKS
  ? path.resolve(process.env.TAVERN_BOOKQUOTES_BOOKS)
  : fileURLToPath(new URL('./books/', import.meta.url));
const ASSET_NAME = 'books.zip';
const SCAN_TTL_MS = 10000;
const BOOK_CACHE_LIMIT = 24;
const BOOK_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_SAMPLE_ATTEMPTS = 24;

const scanCache = new Map();
const scanRequests = new Map();
const scanGeneration = new Map();
const bookCache = new Map();
let bookCacheBytes = 0;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function scanKey(root, options) {
  return `${root}\u0000${typeof options?.archive === 'string' ? options.archive : ''}`;
}

async function booksOptions(context) {
  const options = { ...(context.booksOptions || {}) };
  if (typeof context.asset !== 'function' || options.archive) return options;
  try {
    options.archive = await context.asset(ASSET_NAME);
  } catch (error) {
    if (!assetDownloadsDisabled()) console.error(`Failed to prepare books: ${error.message}`);
  }
  return options;
}

async function authorsFor(root, refresh, options) {
  const key = scanKey(root, options);
  const cached = scanCache.get(key);
  if (!refresh && cached && Date.now() - cached.at < SCAN_TTL_MS) return cached.authors;
  if (!refresh && scanRequests.has(key)) return scanRequests.get(key);
  const generation = (scanGeneration.get(key) || 0) + 1;
  scanGeneration.set(key, generation);
  const request = scanBooks(root, options).then(authors => {
    if (scanGeneration.get(key) === generation) {
      scanCache.set(key, { at: Date.now(), authors });
    }
    return authors;
  });
  scanRequests.set(key, request);
  try {
    return await request;
  } finally {
    if (scanRequests.get(key) === request) scanRequests.delete(key);
  }
}

function bookKey(book) {
  return book.archive ? `${book.archive}\u0000${book.entry.name}` : book.path;
}

function forgetBook(key) {
  const cached = bookCache.get(key);
  if (!cached) return;
  bookCacheBytes -= cached.buffer.length;
  bookCache.delete(key);
}

async function bookBuffer(book) {
  const key = bookKey(book);
  const stamp = book.archive || book.path;
  let stats;
  try {
    stats = await fs.stat(stamp);
  } catch {
    return null;
  }
  const cached = bookCache.get(key);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    bookCache.delete(key);
    bookCache.set(key, cached);
    return cached.buffer;
  }
  if (cached) forgetBook(key);
  let buffer;
  try {
    buffer = book.archive ? await readZipEntry(book.archive, book.entry) : await fs.readFile(book.path);
  } catch {
    return null;
  }
  if (buffer.length <= BOOK_CACHE_BYTES) {
    while (bookCache.size >= BOOK_CACHE_LIMIT
      || (bookCache.size > 0 && bookCacheBytes + buffer.length > BOOK_CACHE_BYTES)) {
      forgetBook(bookCache.keys().next().value);
    }
    bookCache.set(key, { mtimeMs: stats.mtimeMs, size: stats.size, buffer });
    bookCacheBytes += buffer.length;
  }
  return buffer;
}

async function sampleBook(book, words, skipPercent) {
  const buffer = await bookBuffer(book);
  if (!buffer) return null;
  return samplePassage(buffer, words, skipPercent);
}

function normalizeAuthors(value, available) {
  if (!Array.isArray(value)) return [];
  const known = new Set(available.map(author => author.name));
  const result = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string' || !known.has(entry) || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function selectedBookGroups(authors, selected, booksPerAuthor) {
  const groups = [];
  for (const author of authors) {
    if (!selected.includes(author.name)) continue;
    const books = pickBooks(author.books, booksPerAuthor);
    if (books.length > 0) groups.push({ author: author.name, nextBook: createBookPicker(books) });
  }
  return groups;
}

async function buildSelection(groups, count, words, skipPercent) {
  const passages = [];
  const seen = new Set();
  let cursor = Math.floor(Math.random() * groups.length);
  const attempts = Math.max(count * 3, MAX_SAMPLE_ATTEMPTS);
  for (let attempt = 0; attempt < attempts && passages.length < count; attempt += 1) {
    const group = groups[cursor % groups.length];
    cursor += 1;
    const book = group.nextBook();
    if (!book) continue;
    const sample = await sampleBook(book, words, skipPercent);
    if (!sample) continue;
    const key = `${bookKey(book)}\u0000${sample.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    passages.push({ author: group.author, title: book.title, text: sample.text });
  }
  return shuffle(passages);
}

async function handle(context) {
  const { method, path: routePath, query, readJson } = context;
  const root = BOOKS_ROOT;

  if (method === 'GET' && routePath === '/authors') {
    const options = await booksOptions(context);
    const authors = await authorsFor(root, query.get('refresh') === '1', options);
    return {
      json: {
        root,
        authors: authors.map(author => ({ name: author.name, books: author.books.length }))
      }
    };
  }

  if (method === 'POST' && routePath === '/passages') {
    const body = await readJson(1024 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw httpError(400, 'Expected a JSON object');
    }
    const options = await booksOptions(context);
    const authors = await authorsFor(root, false, options);
    const selected = normalizeAuthors(body.authors, authors);
    if (selected.length === 0) throw httpError(400, 'Select at least one author');
    const count = normalizePassageCount(body.count);
    if (count === 0) return { json: { root, passages: [] } };
    const words = passageWords(normalizeTotalWords(body.words), count);
    const groups = selectedBookGroups(
      authors,
      selected,
      normalizeBooksPerAuthor(body.booksPerAuthor)
    );
    if (groups.length === 0) throw httpError(404, 'No books found for the selected authors');
    const passages = await buildSelection(
      groups,
      count,
      words,
      normalizeSkipPercent(body.skipPercent)
    );
    if (passages.length === 0) throw httpError(404, 'No passages found for the selected authors');
    return { json: { root, passages } };
  }

  if (method === 'POST' && routePath === '/refresh') {
    scanCache.clear();
    scanRequests.clear();
    bookCache.clear();
    bookCacheBytes = 0;
    return { json: { ok: true } };
  }

  return undefined;
}

export default handle;
