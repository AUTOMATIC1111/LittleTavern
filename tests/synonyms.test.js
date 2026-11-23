import test from 'node:test';
import assert from 'node:assert/strict';
import { createSynonymIndex, expandText } from '../extensions/backgrounds/synonyms.js';

test('expands words through overlapping synonym groups', () => {
  const index = createSynonymIndex([
    ['tavern', 'inn'],
    ['tavern', 'bar', 'pub', 'saloon'],
    ['forest', 'woods', 'woodland']
  ]);
  const expanded = expandText('a cozy inn at night', index);
  assert.match(expanded, /tavern/);
  assert.doesNotMatch(expanded, /woods/);

  const tavern = expandText('a tavern', index);
  assert.match(tavern, /inn/);
  assert.match(tavern, /bar/);
  assert.match(tavern, /pub/);
  assert.match(tavern, /saloon/);
});

test('matches whole words instead of substrings', () => {
  const index = createSynonymIndex([['bar', 'pub']]);
  assert.equal(expandText('a barn in a field', index), 'a barn in a field');
});

test('prefers the longest matching phrase', () => {
  const index = createSynonymIndex([
    ['lake house', 'cabin'],
    ['lake', 'pond']
  ]);
  const expanded = expandText('a lake house at dusk', index);
  assert.match(expanded, /cabin/);
  assert.doesNotMatch(expanded, /pond/);
});

test('normalizes hyphens and case in groups and text', () => {
  const index = createSynonymIndex([['Post-Apocalyptic', 'postapocalyptic', 'postapoc']]);
  const expanded = expandText('a POST-APOCALYPTIC city', index);
  assert.match(expanded, /postapocalyptic/);
  assert.match(expanded, /postapoc/);
});

test('ignores invalid groups and returns text unchanged without a match', () => {
  const index = createSynonymIndex([
    ['tavern'],
    ['one', 'two', 'three', 'four words'],
    ['forest', 'woods']
  ]);
  assert.equal(expandText('a quiet street', index), 'a quiet street');
});
