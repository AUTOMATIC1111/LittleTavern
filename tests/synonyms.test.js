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

test('accepts object-shaped generated groups', () => {
  const index = createSynonymIndex({
    'historic inns and taverns': ['tavern', 'inn'],
    forest: ['forest', 'woods']
  });
  assert.match(expandText('a cozy inn', index), /tavern/);
  assert.match(expandText('a forest', index), /woods/);
});

test('ignores invalid groups and returns text unchanged without a match', () => {
  const index = createSynonymIndex([
    ['tavern'],
    ['one', 'two', 'three', 'four words'],
    ['forest', 'woods']
  ]);
  assert.equal(expandText('a quiet street', index), 'a quiet street');
});

test('matches plural text against singular synonym terms', () => {
  const index = createSynonymIndex([['barrel', 'cask', 'keg']]);
  assert.match(expandText('oak barrels', index), /cask/);
  assert.match(expandText('casks', index), /keg/);
  assert.match(expandText('barrel', index), /keg/);
});

test('matches plural multi-word synonyms stored in singular form', () => {
  const index = createSynonymIndex([['wooden barrel', 'oak cask']]);
  assert.match(expandText('wooden barrels', index), /oak cask/);
  assert.match(expandText('oak casks', index), /wooden barrel/);
});

test('uses inflection word lists supplied with the generated data', () => {
  const index = createSynonymIndex([['shelf', 'bookcase']], {
    irregularPlurals: { shelves: 'shelf' }
  });
  assert.match(expandText('shelves', index), /bookcase/);
  assert.match(expandText('shelf', index), /bookcase/);
});

test('does not merge a generated plural into a distinct existing term', () => {
  const index = createSynonymIndex([
    ['wood', 'timber'],
    ['woods', 'forest']
  ]);
  const woods = expandText('the woods', index);
  assert.match(woods, /forest/);
  assert.doesNotMatch(woods, /timber/);

  const wood = expandText('a wood cabin', index);
  assert.match(wood, /timber/);
  assert.doesNotMatch(wood, /forest/);
});

test('folds accents and handles regular plurals without corrupting stems', () => {
  const index = createSynonymIndex([
    ['cafe', 'bistro'],
    ['valve', 'cask']
  ]);
  assert.match(expandText('café', index), /bistro/);
  assert.match(expandText('valves', index), /cask/);
});
