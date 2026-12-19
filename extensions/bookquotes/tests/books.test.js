import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from '../../../tests/support/zip.js';
import {
  MAX_BOOKS_PER_AUTHOR,
  MAX_PASSAGE_COUNT,
  MAX_PASSAGE_WORDS,
  MAX_SKIP_PERCENT,
  MAX_TOTAL_WORDS,
  MIN_PASSAGE_WORDS,
  MIN_TOTAL_WORDS,
  createBookPicker,
  normalizeBooksPerAuthor,
  normalizePassageCount,
  normalizeSkipPercent,
  normalizeTotalWords,
  passageStart,
  passageWords,
  pickBooks,
  samplePassage,
  scanBooks,
  takeWords,
  wordCount
} from '../books.js';

function prose(words, label = 'word') {
  return Array.from({ length: words }, (_, index) => `${label}${index}`).join(' ');
}

test('normalizes passage settings and the shared word budget', () => {
  assert.equal(normalizePassageCount(0), 0);
  assert.equal(normalizePassageCount(-5), 0);
  assert.equal(normalizePassageCount(99), MAX_PASSAGE_COUNT);
  assert.equal(normalizeTotalWords(1), MIN_TOTAL_WORDS);
  assert.equal(normalizeTotalWords(99999), MAX_TOTAL_WORDS);
  assert.equal(normalizeBooksPerAuthor(''), 0);
  assert.equal(normalizeBooksPerAuthor(999), MAX_BOOKS_PER_AUTHOR);
  assert.equal(normalizeSkipPercent(-5), 0);
  assert.equal(normalizeSkipPercent(99), MAX_SKIP_PERCENT);
  assert.equal(passageWords(360, 2), 180);
  assert.equal(passageWords(360, 0), 0);
  assert.equal(passageWords(40, 8), MIN_PASSAGE_WORDS);
  assert.equal(passageWords(2000, 1), MAX_PASSAGE_WORDS);
});

test('takes a word budget while keeping line breaks', () => {
  const text = 'One line here.\n\nSecond paragraph follows now.';
  assert.equal(takeWords(text, 3), 'One line here.');
  assert.match(takeWords(text, 6), /^One line here\.\n\nSecond paragraph/);
  assert.equal(takeWords('   ', 2), '');
});

test('finds the start of a passage at the previous line break', () => {
  const text = 'first line\nsecond line\nthird line';
  const buffer = Buffer.from(text);
  const position = buffer.indexOf('third');
  const start = passageStart(buffer, position);
  assert.equal(buffer.subarray(start, start + 10).toString('utf8'), 'third line');
  assert.equal(passageStart(buffer, 2), 0);
});

test('samples a passage that begins at a line break and stops at the word budget', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line${index} ${prose(30, `w${index}`)}`).join('\n');
  const buffer = Buffer.from(lines);
  const sample = samplePassage(buffer, 40, 0);
  assert.ok(sample);
  assert.ok(wordCount(sample.text) >= MIN_PASSAGE_WORDS);
  assert.ok(wordCount(sample.text) <= 40);
  assert.equal(sample.text.startsWith('line'), true);
  assert.equal(buffer[sample.start - 1], sample.start === 0 ? undefined : 0x0a);
});

test('keeps samples out of the skipped book edges', () => {
  const body = Array.from({ length: 40 }, (_, index) => `line${index} ${prose(20, `edge${index}`)}`).join('\n');
  const buffer = Buffer.from(`START\n${body}\nEND`);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const sample = samplePassage(buffer, 30, 40);
    if (!sample) continue;
    assert.doesNotMatch(sample.text, /^START/);
    assert.ok(wordCount(sample.text) >= MIN_PASSAGE_WORDS);
  }
});

test('collapses the start range to one middle position at half skip', () => {
  const body = Array.from({ length: 80 }, (_, index) => `line${index} ${prose(30, `half${index}`)}`).join('\n');
  const buffer = Buffer.from(`START\n${body}\nEND`);
  const middle = Math.floor(buffer.length / 2);
  const expectedStart = passageStart(buffer, middle);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const sample = samplePassage(buffer, 40, 50);
    assert.ok(sample);
    assert.equal(sample.start, expectedStart);
    assert.equal(wordCount(sample.text), 40);
  }
});

test('restricts each author to the requested number of books', () => {
  const books = ['a', 'b', 'c', 'd'].map(title => ({ title }));
  assert.equal(pickBooks(books, 2).length, 2);
  assert.equal(new Set(pickBooks(books, 5)).size, 4);
  assert.equal(pickBooks(books, 0).length, 4);
  assert.deepEqual(pickBooks([], 2), []);
});

test('draws distinct books before repeating any', () => {
  const picker = createBookPicker(['a', 'b', 'c']);
  const first = [picker(), picker(), picker()];
  assert.equal(new Set(first).size, 3);
  assert.ok(['a', 'b', 'c'].includes(picker()));
  assert.equal(createBookPicker([])(), null);
});

test('scans author folders for text books', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bookquotes-'));
  try {
    await fs.mkdir(path.join(root, 'Ursula K. Le Guin'), { recursive: true });
    await fs.writeFile(path.join(root, 'Ursula K. Le Guin', 'A Wizard of Earthsea.txt'), 'prose');
    await fs.writeFile(path.join(root, 'Ursula K. Le Guin', 'notes.md'), 'skip');
    await fs.mkdir(path.join(root, 'empty'), { recursive: true });
    const authors = await scanBooks(root);
    assert.deepEqual(authors.map(author => author.name), ['Ursula K. Le Guin']);
    assert.deepEqual(authors[0].books.map(book => book.title), ['A Wizard of Earthsea']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('scans the downloaded archive when the books directory is missing', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'bookquotes-asset-'));
  const root = path.join(base, 'books');
  const archive = path.join(base, 'books.zip');
  try {
    await fs.writeFile(archive, makeZip([
      { name: 'Jane Austen/Pride and Prejudice.txt', data: 'prose', deflate: true },
      { name: 'Charles Dickens/A Tale of Two Cities.txt', data: 'prose' }
    ]));
    const authors = await scanBooks(root, { archive });
    assert.deepEqual(authors.map(author => author.name), ['Charles Dickens', 'Jane Austen']);
    assert.deepEqual(authors[1].books.map(book => book.title), ['Pride and Prejudice']);
    assert.equal(authors[1].books[0].archive, archive);
    assert.equal(authors[1].books[0].entry.name, 'Jane Austen/Pride and Prejudice.txt');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('lets a local archive with the asset name take precedence', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'bookquotes-local-'));
  const root = path.join(base, 'books');
  const archive = path.join(base, 'cache', 'books.zip');
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(path.dirname(archive), { recursive: true });
    await fs.writeFile(path.join(root, 'books.zip'), makeZip([
      { name: 'Local Author/Own Book.txt', data: 'prose' }
    ]));
    await fs.writeFile(archive, makeZip([
      { name: 'Downloaded Author/Bundled Book.txt', data: 'prose' }
    ]));
    const authors = await scanBooks(root, { archive });
    assert.deepEqual(authors.map(author => author.name), ['Local Author']);
    assert.equal(authors[0].books[0].archive, path.join(root, 'books.zip'));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('serves authors and passages from the injected asset archive', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'bookquotes-server-'));
  const root = path.join(base, 'books');
  const archive = path.join(base, 'books.zip');
  const lines = Array.from({ length: 20 }, (_, index) => (
    `line${index} ${Array.from({ length: 20 }, (_, word) => `word${index}_${word}`).join(' ')}`
  ));
  const previous = process.env.TAVERN_BOOKQUOTES_BOOKS;
  process.env.TAVERN_BOOKQUOTES_BOOKS = root;
  try {
    await fs.writeFile(archive, makeZip([
      { name: 'Archive Author/Downloaded Book.txt', data: lines.join('\n') }
    ]));
    const moduleUrl = new URL('../server.js', import.meta.url);
    moduleUrl.search = `?asset=${Date.now()}`;
    const { default: handle } = await import(moduleUrl.href);
    const authors = await handle({
      method: 'GET',
      path: '/authors',
      query: new URLSearchParams(),
      booksOptions: { archive }
    });
    assert.equal(authors.json.root, root);
    assert.deepEqual(authors.json.authors, [{ name: 'Archive Author', books: 1 }]);
    const passages = await handle({
      method: 'POST',
      path: '/passages',
      booksOptions: { archive },
      readJson: async () => ({
        authors: ['Archive Author'],
        count: 1,
        words: 40,
        booksPerAuthor: 0,
        skipPercent: 0
      })
    });
    assert.equal(passages.json.passages.length, 1);
    assert.equal(passages.json.passages[0].title, 'Downloaded Book');
    assert.equal(passages.json.passages[0].author, 'Archive Author');
  } finally {
    if (previous === undefined) delete process.env.TAVERN_BOOKQUOTES_BOOKS;
    else process.env.TAVERN_BOOKQUOTES_BOOKS = previous;
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('scans zip archives for author book sources', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bookquotes-'));
  try {
    await fs.mkdir(path.join(root, 'Ursula K. Le Guin'), { recursive: true });
    await fs.writeFile(path.join(root, 'Ursula K. Le Guin', 'Folder Book.txt'), 'prose');
    await fs.writeFile(path.join(root, 'library.zip'), makeZip([
      { name: 'Terry Pratchett/Guards! Guards!.txt', data: 'prose', deflate: true },
      { name: 'Ursula K. Le Guin/A Wizard of Earthsea.txt', data: 'prose' },
      { name: 'notes.txt', data: 'skip' },
      { name: 'Terry Pratchett/extra/sub.txt', data: 'skip' }
    ]));
    const authors = await scanBooks(root);
    assert.deepEqual(authors.map(author => author.name), ['Terry Pratchett', 'Ursula K. Le Guin']);
    assert.deepEqual(authors[0].books.map(book => book.title), ['Guards! Guards!']);
    assert.equal(authors[0].books[0].archive, path.join(root, 'library.zip'));
    assert.deepEqual(authors[1].books.map(book => book.title), ['A Wizard of Earthsea', 'Folder Book']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
