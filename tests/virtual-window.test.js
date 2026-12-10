import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOffsets, estimateMessageHeight, findWindow, messageContentLength } from '../public/virtual-window.js';

test('buildOffsets starts at zero and accumulates heights', () => {
  assert.deepEqual(buildOffsets([]), [0]);
  assert.deepEqual(buildOffsets([100, 200, 300]), [0, 100, 300, 600]);
  assert.deepEqual(buildOffsets([0, 50]), [0, 0, 50]);
});

test('findWindow handles an empty list', () => {
  assert.deepEqual(findWindow([0], 0, 800, 1000), { start: 0, end: 0, top: 0, bottom: 0, total: 0 });
});

test('findWindow returns the whole list when it fits', () => {
  const offsets = buildOffsets([100, 200, 300]);
  const result = findWindow(offsets, 0, 800, 0);
  assert.equal(result.start, 0);
  assert.equal(result.end, 3);
  assert.equal(result.top, 0);
  assert.equal(result.bottom, 0);
  assert.equal(result.total, 600);
});

test('findWindow bounds the window with overscan', () => {
  const offsets = buildOffsets([100, 200, 300, 400, 500]);
  const result = findWindow(offsets, 700, 200, 0);
  assert.deepEqual([result.start, result.end], [3, 4]);
  assert.equal(result.top, 600);
  assert.equal(result.bottom, 500);
  const wide = findWindow(offsets, 700, 200, 150);
  assert.deepEqual([wide.start, wide.end], [2, 5]);
  assert.equal(wide.top, 300);
  assert.equal(wide.bottom, 0);
});

test('findWindow clamps scrolling past the end', () => {
  const offsets = buildOffsets([100, 200, 300]);
  const result = findWindow(offsets, 5000, 200, 100);
  assert.deepEqual([result.start, result.end], [2, 3]);
  assert.equal(result.bottom, 0);
});

test('findWindow always includes at least one item', () => {
  const offsets = buildOffsets([100]);
  const result = findWindow(offsets, 0, 0, 0);
  assert.deepEqual([result.start, result.end], [0, 1]);
});

test('window spacers plus rendered heights equal the total', () => {
  const heights = [80, 640, 120, 900, 300];
  const offsets = buildOffsets(heights);
  const window = findWindow(offsets, 700, 300, 100);
  const rendered = heights.slice(window.start, window.end).reduce((sum, height) => sum + height, 0);
  assert.equal(window.top + rendered + window.bottom, window.total);
});

test('messageContentLength includes parts and reasoning', () => {
  const message = {
    mes: 'text',
    extra: {
      reasoning: 'reasoning',
      parts: [
        { type: 'text', text: 'part' },
        { type: 'reasoning', text: 'thought' },
        { type: 'tool', result: 'result', display: 'display', error: 'error' }
      ]
    }
  };
  assert.equal(messageContentLength(message), 4 + 9 + 4 + 7 + 6 + 7 + 5);
  assert.equal(messageContentLength(null), 0);
});

test('estimateMessageHeight grows with text and images and stays bounded', () => {
  const short = estimateMessageHeight({ mes: 'short' });
  const long = estimateMessageHeight({ mes: 'x'.repeat(2000) });
  const images = estimateMessageHeight({ mes: 'x', extra: { images: [{}, {}] } });
  assert.ok(long > short);
  assert.ok(images > short);
  assert.ok(short >= 90);
  assert.ok(estimateMessageHeight({ mes: 'x'.repeat(500000) }) <= 6000);
});
