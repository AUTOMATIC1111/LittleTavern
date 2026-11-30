import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closestMatch, editDistance } from '../public/fuzzy.js';

test('computes damerau levenshtein distance', () => {
  assert.equal(editDistance('kitten', 'sitting'), 3);
  assert.equal(editDistance('tavern', 'tavren'), 1);
  assert.equal(editDistance('same', 'same'), 0);
  assert.equal(editDistance('', 'abc'), 3);
  assert.equal(editDistance('abc', ''), 3);
});

test('returns the closest candidate within its threshold', () => {
  const candidates = [
    { key: 'sadtrombone', value: 'Sad trombone' },
    { key: 'dramaticreveal', value: 'Dramatic reveal' }
  ];
  const match = closestMatch('sadtrombon', candidates, {
    maxDistance: length => (length <= 8 ? 2 : 3)
  });
  assert.equal(match.value, 'Sad trombone');
  assert.equal(match.distance, 1);
  assert.equal(closestMatch('totallydifferent', candidates, { maxDistance: 2 }), null);
});

test('keeps the first best candidate when ties are allowed', () => {
  const candidates = [
    { key: 'cat', value: 'Cat' },
    { key: 'bat', value: 'Bat' }
  ];
  const match = closestMatch('hat', candidates, { maxDistance: 1 });
  assert.equal(match.value, 'Cat');
});

test('rejects ties between different identities when uniqueness is required', () => {
  const candidates = [
    { key: 'cat', value: 'Cat' },
    { key: 'bat', value: 'Bat' }
  ];
  assert.equal(closestMatch('hat', candidates, { maxDistance: 1, unique: true }), null);
});

test('does not treat two aliases of one identity as a tie', () => {
  const candidates = [
    { key: 'cat', value: 'cat' },
    { key: 'kat', value: 'cat' }
  ];
  const match = closestMatch('hat', candidates, { maxDistance: 1, unique: true });
  assert.equal(match.value, 'cat');
});

test('uses the identity option for tie checks', () => {
  const first = { id: 'a', names: ['cat', 'kat'] };
  const second = { id: 'b', names: ['bat'] };
  const candidates = [
    { key: 'cat', value: first },
    { key: 'kat', value: first },
    { key: 'bat', value: second }
  ];
  assert.equal(
    closestMatch('hat', candidates, { maxDistance: 1, unique: true, identity: entry => entry.value.id }),
    null
  );
});

test('ignores empty candidate keys', () => {
  const candidates = [
    { key: '', value: 'Empty' },
    { key: 'cat', value: 'Cat' }
  ];
  assert.equal(closestMatch('cat', candidates).value, 'Cat');
});
