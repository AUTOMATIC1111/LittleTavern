import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOffsets, estimateMessageHeight, findWindow, messageContentLength } from '../public/virtual-window.js';
import { imageFixture, messageFixture, reasoningSegment, roundFixture, textSegment, toolFixture } from './support/message-fixtures.js';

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

test('findWindow expands a small range to the item floor', () => {
  const offsets = buildOffsets(Array.from({ length: 200 }, () => 100));
  const result = findWindow(offsets, 5000, 300, 0, 20);
  assert.deepEqual([result.start, result.end], [42, 62]);
  assert.equal(result.end - result.start, 20);
  assert.equal(result.top, 4200);
  assert.equal(result.bottom, 20000 - 6200);
});

test('findWindow clamps the floor at the start of the list', () => {
  const offsets = buildOffsets(Array.from({ length: 200 }, () => 100));
  const result = findWindow(offsets, 0, 300, 0, 20);
  assert.deepEqual([result.start, result.end], [0, 20]);
  assert.equal(result.top, 0);
});

test('findWindow clamps the floor at the end of the list', () => {
  const offsets = buildOffsets(Array.from({ length: 200 }, () => 100));
  const result = findWindow(offsets, 19700, 300, 0, 20);
  assert.deepEqual([result.start, result.end], [180, 200]);
  assert.equal(result.bottom, 0);
});

test('findWindow caps the floor height and keeps the closest messages', () => {
  const offsets = buildOffsets(Array.from({ length: 200 }, () => 1000));
  const capped = findWindow(offsets, 20000, 400, 0, 20, 10000);
  assert.ok(capped.start <= 20, `start ${capped.start}`);
  assert.ok(capped.end >= 21, `end ${capped.end}`);
  assert.ok(capped.end - capped.start < 20);
  assert.ok(offsets[capped.end] - offsets[capped.start] <= 10000);
  assert.equal(capped.end - capped.start, 10);
});

test('findWindow never caps below the viewport window', () => {
  const offsets = buildOffsets(Array.from({ length: 10 }, () => 5000));
  const result = findWindow(offsets, 0, 100, 0, 5, 1000);
  assert.deepEqual([result.start, result.end], [0, 1]);
});

test('findWindow does not cap a chat that fits inside the floor', () => {
  const offsets = buildOffsets(Array.from({ length: 60 }, () => 1000));
  const result = findWindow(offsets, 0, 400, 0, 120, 10000);
  assert.deepEqual([result.start, result.end], [0, 60]);
});

test('findWindow leaves an already larger viewport range alone', () => {
  const offsets = buildOffsets(Array.from({ length: 200 }, () => 100));
  const plain = findWindow(offsets, 5000, 3000, 1000);
  const floored = findWindow(offsets, 5000, 3000, 1000, 20);
  assert.deepEqual(floored, plain);
  assert.ok(plain.end - plain.start > 20);
});

test('findWindow never mounts more items than the list holds', () => {
  const offsets = buildOffsets([100, 100, 100]);
  const result = findWindow(offsets, 0, 100, 0, 120);
  assert.deepEqual([result.start, result.end], [0, 3]);
  assert.equal(result.top, 0);
  assert.equal(result.bottom, 0);
});

test('findWindow returns an empty range for an empty list even with a floor', () => {
  assert.deepEqual(findWindow([0], 0, 800, 1000, 120), { start: 0, end: 0, top: 0, bottom: 0, total: 0 });
});

test('window spacers plus rendered heights equal the total', () => {
  const heights = [80, 640, 120, 900, 300];
  const offsets = buildOffsets(heights);
  const window = findWindow(offsets, 700, 300, 100);
  const rendered = heights.slice(window.start, window.end).reduce((sum, height) => sum + height, 0);
  assert.equal(window.top + rendered + window.bottom, window.total);
});

test('messageContentLength includes parts and reasoning', () => {
  const message = messageFixture({
    swipes: [{
      rounds: [roundFixture({
        segments: [textSegment('text'), reasoningSegment('reasoning')],
        tools: [toolFixture({ name: 'tool', arguments: 'args', result: 'result', display: 'display', error: 'error' })]
      })]
    }]
  });
  assert.equal(messageContentLength(message), 4 + 9 + 4 + 6 + 7 + 5);
  assert.equal(messageContentLength(null), 0);
});

test('messageContentLength excludes display-stripped tags and deduplicates referenced images', () => {
  const raw = 'Hello <emotion>joy</emotion> world';
  const message = messageFixture({
    swipes: [{
      rounds: [{
        segments: [textSegment(raw, { id: 'seg_hidden' })],
        inlineExecutions: [{
          id: 'ie_em',
          name: 'emotion',
          anchor: { start: { segmentId: 'seg_hidden', offset: 6 }, end: { segmentId: 'seg_hidden', offset: 28 } },
          stripFromDisplay: true
        }]
      }]
    }]
  });
  assert.equal(messageContentLength(message), 'Hello  world'.length);

  const image = imageFixture({ id: 'img_shared_window' });
  const imagesOnly = messageFixture({
    swipes: [{
      rounds: [{ segments: [textSegment('x', { id: 'seg_img' })] }],
      images: [image, imageFixture({ id: 'img_second_window' })]
    }]
  });
  const withReference = messageFixture({
    swipes: [{
      rounds: [{
        segments: [textSegment('x', { id: 'seg_img_ref' })],
        tools: [toolFixture({ name: 'lookup', imageIds: ['img_shared_window'] })]
      }],
      images: [image, imageFixture({ id: 'img_second_window' })]
    }]
  });
  assert.equal(estimateMessageHeight(withReference), estimateMessageHeight(imagesOnly));
});

test('estimateMessageHeight grows with text and images and stays bounded', () => {
  const short = estimateMessageHeight(messageFixture({ swipes: [{ rounds: [{ segments: [textSegment('short')] }] }] }));
  const long = estimateMessageHeight(messageFixture({ swipes: [{ rounds: [{ segments: [textSegment('x'.repeat(2000))] }] }] }));
  const images = estimateMessageHeight(messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('x')] }], images: [imageFixture(), imageFixture()] }]
  }));
  assert.ok(long > short);
  assert.ok(images > short);
  assert.ok(short >= 90);
  assert.ok(estimateMessageHeight(messageFixture({ swipes: [{ rounds: [{ segments: [textSegment('x'.repeat(500000))] }] }] })) <= 6000);
});
