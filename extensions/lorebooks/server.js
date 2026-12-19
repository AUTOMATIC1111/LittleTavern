import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from '../../lib/atomic.js';
import { getCharacterCard, getCharacterMeta, updateCharacterLorebook } from '../../lib/characters.js';
import { httpError } from '../../lib/errors.js';
import { serializeByKey } from '../../lib/serialize.js';
import {
  exportSillyTavernLorebook,
  importSillyTavernLorebook,
  lorebookNameFromFileName,
  normalizeLorebookForLibrary
} from '../../public/lorebook.js';

const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const MAX_LIBRARY_SIZE = 16 * 1024 * 1024;

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function libraryFile(context) {
  if (!context.user || !context.dataDir) throw httpError(500, 'Lorebook storage is unavailable');
  return path.join(context.dataDir, 'library.json');
}

async function readLibrary(file) {
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw httpError(500, 'Lorebook library is corrupt');
  }
  if (!plainObject(parsed) || !Array.isArray(parsed.books)) {
    throw httpError(500, 'Lorebook library is corrupt');
  }
  return parsed.books.filter(book => plainObject(book) && typeof book.id === 'string' && BOOK_ID.test(book.id));
}

async function writeLibrary(file, books) {
  await writeAtomicFile(file, `${JSON.stringify({ version: 1, books }, null, 2)}\n`);
}

function withLibrary(file, task) {
  return serializeByKey(file, async () => {
    const books = await readLibrary(file);
    return task(books, async () => writeLibrary(file, books));
  });
}

function normalizeBook(value, fallbackName = '') {
  try {
    return normalizeLorebookForLibrary(value, fallbackName);
  } catch (error) {
    throw httpError(400, error.message || 'Invalid lorebook');
  }
}

function bookRecord(normalized, existing = null) {
  const now = new Date().toISOString();
  return {
    id: existing?.id || `lorebook-${randomUUID()}`,
    name: normalized.name,
    description: normalized.description,
    scanDepth: normalized.scanDepth,
    tokenBudget: normalized.tokenBudget,
    recursiveScanning: normalized.recursiveScanning,
    enabled: existing ? normalized.enabled !== false : false,
    entries: normalized.entries,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
}

function bookId(value) {
  const id = String(value ?? '').trim();
  if (!BOOK_ID.test(id)) throw httpError(404, 'Lorebook not found');
  return id;
}

function findBook(books, id) {
  const index = books.findIndex(book => book.id === id);
  if (index === -1) throw httpError(404, 'Lorebook not found');
  return index;
}

function characterIdValue(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id) throw httpError(400, 'Character id is required');
  return id;
}

async function setCharacterBook(context, books, id, body) {
  const book = books[findBook(books, id)];
  const characterId = characterIdValue(body?.characterId);
  const meta = await getCharacterMeta(context.user, characterId);
  if (!meta) throw httpError(404, 'Character not found');
  const character = await updateCharacterLorebook(context.user, characterId, book);
  return { character };
}

function exportHeaders(name) {
  const base = String(name || 'lorebook')
    .trim()
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .slice(0, 80) || 'lorebook';
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${base}.json"; filename*=UTF-8''${encodeURIComponent(base)}.json`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
}

export default async function handle(context) {
  const routePath = context.path.replace(/\/+$/, '') || '/';
  const segments = routePath.split('/').filter(Boolean);
  const method = context.method;
  const file = libraryFile(context);

  if (segments.length === 1 && segments[0] === 'books') {
    if (method === 'GET') {
      const books = await withLibrary(file, async (list) => list);
      return { json: { books } };
    }
    if (method === 'POST') {
      const body = await context.readJson(MAX_LIBRARY_SIZE);
      const input = plainObject(body?.book) ? body.book : body;
      const result = await withLibrary(file, async (books, save) => {
        const record = bookRecord(normalizeBook(input));
        books.push(record);
        await save();
        return record;
      });
      return { status: 201, json: { book: result } };
    }
    throw httpError(405, 'Method not allowed');
  }

  if (segments.length === 1 && segments[0] === 'import') {
    if (method !== 'POST') throw httpError(405, 'Method not allowed');
    const body = await context.readJson(MAX_LIBRARY_SIZE);
    let input;
    if (typeof body?.text === 'string') input = body.text;
    else if (body?.data !== undefined) input = body.data;
    else if (body?.book !== undefined) input = body.book;
    else throw httpError(400, 'Lorebook file content is required');
    const fileName = typeof body?.fileName === 'string' ? body.fileName : '';
    let imported;
    try {
      imported = importSillyTavernLorebook(input, fileName);
    } catch (error) {
      throw httpError(400, error.message || 'Invalid lorebook file');
    }
    if (!imported.name) imported.name = lorebookNameFromFileName(fileName) || 'Imported lorebook';
    const result = await withLibrary(file, async (books, save) => {
      const record = bookRecord(imported);
      books.push(record);
      await save();
      return record;
    });
    return { status: 201, json: { book: result } };
  }

  if (segments.length === 1 && segments[0] === 'from-character') {
    if (method !== 'POST') throw httpError(405, 'Method not allowed');
    const body = await context.readJson(MAX_LIBRARY_SIZE);
    const characterId = characterIdValue(body?.characterId);
    const meta = await getCharacterMeta(context.user, characterId);
    if (!meta) throw httpError(404, 'Character not found');
    const card = await getCharacterCard(context.user, characterId);
    if (!card.lorebook) throw httpError(400, 'Character has no lorebook');
    const normalized = normalizeBook(card.lorebook, `${card.name} lorebook`);
    if (!normalized.name) normalized.name = `${card.name} lorebook`;
    const result = await withLibrary(file, async (books, save) => {
      const record = bookRecord(normalized);
      books.push(record);
      await save();
      return record;
    });
    return { status: 201, json: { book: result, character: { id: card.id, name: card.name } } };
  }

  if (segments[0] !== 'books' || segments.length < 2) throw httpError(404, 'Not found');
  const id = bookId(segments[1]);

  if (segments.length === 2) {
    if (method === 'PUT') {
      const body = await context.readJson(MAX_LIBRARY_SIZE);
      const input = plainObject(body?.book) ? body.book : body;
      const normalized = normalizeBook(input);
      const result = await withLibrary(file, async (books, save) => {
        const index = findBook(books, id);
        const record = bookRecord(normalized, books[index]);
        books[index] = record;
        await save();
        return record;
      });
      return { json: { book: result } };
    }
    if (method === 'DELETE') {
      await withLibrary(file, async (books, save) => {
        const index = findBook(books, id);
        books.splice(index, 1);
        await save();
      });
      return { json: { deleted: id } };
    }
    throw httpError(405, 'Method not allowed');
  }

  if (segments.length === 3 && segments[2] === 'export') {
    if (method !== 'GET' && method !== 'HEAD') throw httpError(405, 'Method not allowed');
    const book = await withLibrary(file, async (books) => books[findBook(books, id)]);
    const exported = exportSillyTavernLorebook(book, book.name || 'Lorebook');
    return {
      body: `${JSON.stringify(exported, null, 2)}\n`,
      headers: exportHeaders(exported.name)
    };
  }

  if (segments.length === 3 && segments[2] === 'send') {
    if (method !== 'POST') throw httpError(405, 'Method not allowed');
    const body = await context.readJson(MAX_LIBRARY_SIZE);
    const result = await withLibrary(file, async (books) => setCharacterBook(context, books, id, body));
    return { json: result };
  }

  throw httpError(404, 'Not found');
}
