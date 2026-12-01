import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aspectRatioList } from '../extensions/imagegen-chat/aspect-ratios.js';

test('normalizes offered aspect ratio lists', () => {
  assert.deepEqual(
    aspectRatioList('16:9, 4:3 , 16:9, 32:18, 1:1'),
    ['16:9', '4:3', '1:1']
  );
  assert.deepEqual(
    aspectRatioList('wide, 0:9, 1:64, abc, 2:3'),
    ['2:3']
  );
  assert.deepEqual(aspectRatioList(''), []);
  assert.deepEqual(aspectRatioList(undefined), []);
  assert.deepEqual(aspectRatioList(['16:9']), []);
});

test('caps the number of offered aspect ratios', () => {
  const input = Array.from({ length: 15 }, (_, index) => `${index + 1}:1`).join(', ');
  assert.equal(aspectRatioList(input).length, 12);
});
