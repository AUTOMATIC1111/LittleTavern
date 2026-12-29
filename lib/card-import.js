import { isPlainObject } from './objects.js';
import { normalizeDepthPrompt } from '../public/author-note.js';
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STRING_FIELDS = [
  'description',
  'personality',
  'scenario',
  'first_mes',
  'mes_example',
  'creator_notes',
  'system_prompt',
  'post_history_instructions',
  'creator',
  'character_version'
];

export class CardImportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CardImportError';
    this.status = 400;
  }
}

export function isPng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
}

function readChunks(buffer) {
  if (!isPng(buffer)) throw new CardImportError('File is not a PNG image');

  const chunks = [];
  let offset = 8;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buffer.length) throw new CardImportError('PNG file is truncated');

    chunks.push({ type, data: buffer.subarray(start, end) });
    offset = end + 4;
    if (type === 'IEND') break;
  }

  return chunks;
}

function decodeTextChunk(chunk) {
  if (chunk.type === 'tEXt') {
    const separator = chunk.data.indexOf(0);
    if (separator < 0) return null;
    return {
      keyword: chunk.data.toString('latin1', 0, separator),
      text: chunk.data.toString('latin1', separator + 1)
    };
  }

  if (chunk.type === 'zTXt') {
    const separator = chunk.data.indexOf(0);
    if (separator < 0) return null;
    if (chunk.data[separator + 1] !== 0) return null;
    try {
      return {
        keyword: chunk.data.toString('latin1', 0, separator),
        text: zlib.inflateSync(chunk.data.subarray(separator + 2)).toString('latin1')
      };
    } catch {
      return null;
    }
  }

  if (chunk.type === 'iTXt') {
    const keywordEnd = chunk.data.indexOf(0);
    if (keywordEnd < 0) return null;

    const keyword = chunk.data.toString('latin1', 0, keywordEnd);
    const compressed = chunk.data[keywordEnd + 1] === 1;
    const method = chunk.data[keywordEnd + 2];
    let position = keywordEnd + 3;

    const languageEnd = chunk.data.indexOf(0, position);
    if (languageEnd < 0) return null;
    position = languageEnd + 1;

    const translatedEnd = chunk.data.indexOf(0, position);
    if (translatedEnd < 0) return null;
    position = translatedEnd + 1;

    let text = chunk.data.subarray(position);
    if (compressed) {
      if (method !== 0) return null;
      try {
        text = zlib.inflateSync(text);
      } catch {
        return null;
      }
    }

    return { keyword, text: text.toString('utf8') };
  }

  return null;
}

function parseChunkValue(text) {
  const compact = String(text ?? '').replace(/\s+/g, '');
  if (!compact) return null;

  try {
    const decoded = Buffer.from(compact, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (isPlainObject(parsed)) return parsed;
  } catch {}

  if (text.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (isPlainObject(parsed)) return parsed;
    } catch {}
  }

  return null;
}

function cardData(card) {
  return isPlainObject(card.data) ? card.data : card;
}

function scoreCard(card) {
  const spec = String(card.spec ?? '');
  const data = cardData(card);
  let score = 0;

  if (spec === 'chara_card_v3') score += 50;
  else if (spec === 'chara_card_v2') score += 40;
  else if (isPlainObject(card.data)) score += 20;
  else score += 10;

  const book = data.character_book;
  if (isPlainObject(book) && Array.isArray(book.entries)) score += 5;
  else if (isPlainObject(book)) score += 2;

  if (typeof data.name === 'string' && data.name.trim()) score += 1;
  return score;
}

export function extractCharacterCard(buffer) {
  const chunks = readChunks(buffer);
  const candidates = [];

  for (const chunk of chunks) {
    const decoded = decodeTextChunk(chunk);
    if (!decoded) continue;

    const keyword = decoded.keyword.toLowerCase();
    if (keyword !== 'chara' && keyword !== 'ccv3') continue;

    const card = parseChunkValue(decoded.text);
    if (!card) continue;

    const keywordBonus = keyword === 'ccv3' ? 30 : 0;
    candidates.push({
      card,
      score: scoreCard(card) + keywordBonus,
      order: candidates.length
    });
  }

  if (candidates.length === 0) throw new CardImportError('No character card data found in this PNG');

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates[0].card;
}

export function parseJsonCharacterCard(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''));
  } catch {
    throw new CardImportError('Invalid JSON card file');
  }
  if (!isPlainObject(parsed)) throw new CardImportError('Invalid JSON card file');
  return parsed;
}

export function dropDisabledCharacterBookEntries(card) {
  if (!isPlainObject(card)) return card;
  const source = isPlainObject(card.data) ? card.data : card;
  const book = source.character_book;
  if (!isPlainObject(book)) return card;
  let entries;
  if (Array.isArray(book.entries)) {
    entries = book.entries.filter(entry => !isPlainObject(entry) || entry.enabled !== false);
  } else if (isPlainObject(book.entries)) {
    entries = Object.fromEntries(Object.entries(book.entries).filter(([, entry]) => !isPlainObject(entry) || entry.enabled !== false));
  } else {
    return card;
  }
  const nextBook = { ...book, entries };
  return isPlainObject(card.data)
    ? { ...card, data: { ...card.data, character_book: nextBook } }
    : { ...card, character_book: nextBook };
}

export function normalizeCharacterCard(raw, fallbackName = 'Imported character') {
  if (!isPlainObject(raw)) throw new CardImportError('Invalid character card');

  const source = isPlainObject(raw.data) ? raw.data : raw;
  const data = { ...source };
  const fallback = String(fallbackName ?? '').trim() || 'Imported character';

  const name = typeof data.name === 'string' ? data.name.trim() : '';
  data.name = (name || fallback).slice(0, 100);

  for (const key of STRING_FIELDS) {
    if (typeof data[key] !== 'string') data[key] = data[key] == null ? '' : String(data[key]);
  }

  if (!Array.isArray(data.alternate_greetings)) {
    data.alternate_greetings = Array.isArray(raw.alternate_greetings) ? raw.alternate_greetings : [];
  }
  if (!Array.isArray(data.tags)) data.tags = Array.isArray(raw.tags) ? raw.tags : [];
  if (!isPlainObject(data.extensions)) data.extensions = {};
  if (!isPlainObject(data.character_book) && isPlainObject(raw.character_book)) {
    data.character_book = raw.character_book;
  }
  if (!isPlainObject(data.character_book)) data.character_book = null;
  if (isPlainObject(data.extensions.depth_prompt)) {
    data.extensions = {
      ...data.extensions,
      depth_prompt: normalizeDepthPrompt(data.extensions.depth_prompt)
    };
  }

  if (raw.spec === 'chara_card_v2' || raw.spec === 'chara_card_v3') {
    return { ...raw, data };
  }

  return { spec: 'chara_card_v2', spec_version: '2.0', data };
}
