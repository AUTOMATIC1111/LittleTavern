import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestBackgroundName } from '../public/components/image-tab.js';

test('falls back to background when the prompt is empty', () => {
  assert.equal(suggestBackgroundName(''), 'background');
  assert.equal(suggestBackgroundName('   '), 'background');
  assert.equal(suggestBackgroundName(null), 'background');
});

test('uses the first six words when there is no punctuation', () => {
  assert.equal(
    suggestBackgroundName('a cozy tavern interior with warm candlelight and smoke'),
    'a cozy tavern interior with warm'
  );
});

test('stops at punctuation on the sixth word and keeps inner commas', () => {
  assert.equal(
    suggestBackgroundName('a cozy tavern interior, warm candlelight, wooden beams and a bar'),
    'a cozy tavern interior, warm candlelight'
  );
});

test('extends up to two words to reach punctuation', () => {
  assert.equal(
    suggestBackgroundName('a cozy tavern interior with warm candlelight, wooden beams'),
    'a cozy tavern interior with warm candlelight'
  );
  assert.equal(
    suggestBackgroundName('a cozy tavern interior with warm candle beams, and smoke'),
    'a cozy tavern interior with warm candle beams'
  );
});

test('falls back to punctuation before the sixth word', () => {
  assert.equal(
    suggestBackgroundName('a cozy tavern interior, warm candlelight and beams'),
    'a cozy tavern interior'
  );
});

test('handles semicolons and punctuation followed by closing quotes', () => {
  assert.equal(
    suggestBackgroundName('a dark forest clearing; tall trees and fog'),
    'a dark forest clearing'
  );
  assert.equal(
    suggestBackgroundName('a tavern at night "closed," with warm light'),
    'a tavern at night "closed"'
  );
});

test('keeps short prompts with punctuation intact', () => {
  assert.equal(suggestBackgroundName('A lonely lighthouse.'), 'A lonely lighthouse');
  assert.equal(suggestBackgroundName('Tavern, warm and cozy'), 'Tavern');
});
