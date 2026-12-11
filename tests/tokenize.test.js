import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approximateTokenCount, approximateTokens, approximateTokenWeight, NOT_DISPLAYABLE } from '../public/tokenize.js';

test('splits ASCII prose into one piece per pretoken', () => {
  assert.deepEqual(approximateTokens('Hello world.'), ['Hello', ' world', '.']);
});

test('returns a count with a symmetric uncertainty band', () => {
  const result = approximateTokenCount('The quick brown fox jumps over the lazy dog.');
  assert.ok(result.count > 5 && result.count < 20);
  assert.equal(result.minimum, result.count - result.uncertainty);
  assert.equal(result.maximum, result.count + result.uncertainty);
});

test('does not undercount scripts that pack few characters per token', () => {
  const result = approximateTokenCount('这是一个中文段落。');
  assert.ok(result.count >= 6);
  assert.ok(result.count > 3 * 1.35);
});

test('keeps a wide character as its own displayed piece', () => {
  const pieces = approximateTokens('日本語');
  assert.ok(pieces.length >= 2);
  assert.equal(pieces[pieces.length - 1], '日本語');
  assert.ok(pieces.slice(0, -1).every(piece => piece === NOT_DISPLAYABLE));
});

test('falls back to the total uncertainty for unknown categories', () => {
  assert.deepEqual(approximateTokenCount('abc', 'not-a-corpus'), approximateTokenCount('abc'));
});

test('measures one pretoken on request', () => {
  assert.equal(approximateTokenWeight('Hy'), 1);
  assert.ok(approximateTokenWeight('supercalifragilisticexpialidocious') >= 3);
});

test('rejects a non-string category', () => {
  assert.throws(() => approximateTokenCount('abc', 5), TypeError);
});
