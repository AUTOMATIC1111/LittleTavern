import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  CardImportError,
  extractCharacterCard,
  normalizeCharacterCard,
  parseJsonCharacterCard
} from '../lib/card-import.js';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

function makeTextChunk(keyword, text) {
  return makeChunk('tEXt', Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0]),
    Buffer.from(text, 'latin1')
  ]));
}

function makeCompressedTextChunk(keyword, text) {
  return makeChunk('zTXt', Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0, 0]),
    zlib.deflateSync(Buffer.from(text, 'latin1'))
  ]));
}

function makeInternationalTextChunk(keyword, text, compressed) {
  const body = compressed ? zlib.deflateSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8');
  return makeChunk('iTXt', Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0, compressed ? 1 : 0, 0]),
    Buffer.from([0]),
    Buffer.from([0]),
    body
  ]));
}

function makePng(...chunks) {
  return Buffer.concat([SIGNATURE, ...chunks, makeChunk('IEND', Buffer.alloc(0))]);
}

function encodeCard(card) {
  return Buffer.from(JSON.stringify(card)).toString('base64');
}

test('extracts a v2 card and prefers the copy with a character book', () => {
  const cardWithBook = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Ivy',
      description: 'A fae.',
      character_book: { name: 'Ivy World', entries: [{ id: 1 }, { id: 2 }] }
    }
  };
  const cardWithoutBook = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Ivy', description: 'A fae.' }
  };
  const png = makePng(
    makeTextChunk('chara', encodeCard(cardWithBook)),
    makeTextChunk('chara', encodeCard(cardWithoutBook))
  );

  const card = extractCharacterCard(png);
  assert.equal(card.data.name, 'Ivy');
  assert.equal(card.data.character_book.entries.length, 2);
});

test('prefers a ccv3 chunk over chara', () => {
  const v2 = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Old Ivy' }
  };
  const v3 = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: { name: 'New Ivy' }
  };
  const png = makePng(
    makeTextChunk('chara', encodeCard(v2)),
    makeTextChunk('ccv3', encodeCard(v3))
  );

  assert.equal(extractCharacterCard(png).data.name, 'New Ivy');
});

test('reads compressed zTXt and iTXt card chunks', () => {
  const zCard = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Zed' } };
  const iCard = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'International' } };

  assert.equal(extractCharacterCard(makePng(makeCompressedTextChunk('chara', encodeCard(zCard)))).data.name, 'Zed');
  assert.equal(extractCharacterCard(makePng(makeInternationalTextChunk('ccv3', encodeCard(iCard), true))).data.name, 'International');
});

test('rejects PNG files without card data and non-PNG files', () => {
  assert.throws(() => extractCharacterCard(makePng()), CardImportError);
  assert.throws(() => extractCharacterCard(Buffer.from('not a png')), CardImportError);
  assert.throws(() => parseJsonCharacterCard('{broken'), CardImportError);
});

test('reads JSON cards with a BOM', () => {
  const card = parseJsonCharacterCard('\uFEFF{"spec":"chara_card_v2","data":{"name":"Bom"}}');
  assert.equal(card.data.name, 'Bom');
});

test('normalizes legacy and preserves modern card fields', () => {
  const legacy = normalizeCharacterCard({
    name: 'Legacy',
    description: 'Old style',
    character_book: { entries: [{ id: 1 }] }
  });
  assert.equal(legacy.spec, 'chara_card_v2');
  assert.equal(legacy.data.name, 'Legacy');
  assert.equal(legacy.data.description, 'Old style');
  assert.equal(legacy.data.character_book.entries.length, 1);

  const modern = normalizeCharacterCard({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    extra_top: 'keep',
    data: {
      name: 'Modern',
      extensions: { foo: 'bar' },
      alternate_greetings: ['Hi'],
      tags: ['fantasy'],
      character_book: { entries: [] }
    }
  });
  assert.equal(modern.extra_top, 'keep');
  assert.deepEqual(modern.data.extensions, { foo: 'bar' });
  assert.deepEqual(modern.data.alternate_greetings, ['Hi']);
  assert.deepEqual(modern.data.tags, ['fantasy']);
  assert.ok(Array.isArray(modern.data.character_book.entries));
});

test('normalizes a SillyTavern depth prompt extension', () => {
  const card = normalizeCharacterCard({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Depth',
      extensions: {
        keep: true,
        depth_prompt: { prompt: 'Stay tense.', depth: '6', role: 'assistant' }
      }
    }
  });

  assert.deepEqual(card.data.extensions, {
    keep: true,
    depth_prompt: { prompt: 'Stay tense.', depth: 6, role: 'assistant' }
  });
});
