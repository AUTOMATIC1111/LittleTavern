import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createResampledImageUrl, resampleRgba } from '../packaging/extensions/desktop/image-resample.js';

test('returns a copy when no downscale is needed', () => {
  const source = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const result = resampleRgba(source, 2, 2, 2, 2);
  assert.deepEqual(result, source);
  assert.notEqual(result, source);
});

test('averages source pixels into destination area when downscaling far', () => {
  const source = new Uint8ClampedArray(8 * 4);
  for (let x = 0; x < 8; x += 1) {
    const value = x % 2 === 0 ? 0 : 255;
    const offset = x * 4;
    source[offset] = value;
    source[offset + 1] = value;
    source[offset + 2] = value;
    source[offset + 3] = 255;
  }
  const result = resampleRgba(source, 8, 1, 2, 1);
  assert.equal(result.length, 2 * 4);
  assert.ok(Math.abs(result[0] - 128) <= 1);
  assert.ok(Math.abs(result[4] - 128) <= 1);
  assert.equal(result[3], 255);
  assert.equal(result[7], 255);
});

test('preserves sharp detail with a Lanczos kernel at moderate downscale', () => {
  const source = new Uint8ClampedArray(4 * 4 * 4);
  const values = [0, 60, 180, 255];
  for (let x = 0; x < 4; x += 1) {
    for (let y = 0; y < 4; y += 1) {
      const offset = (y * 4 + x) * 4;
      source[offset] = values[x];
      source[offset + 1] = values[x];
      source[offset + 2] = values[x];
      source[offset + 3] = 255;
    }
  }
  const result = resampleRgba(source, 4, 4, 3, 3);
  assert.equal(result.length, 3 * 3 * 4);
  assert.ok(result[0] < result[4]);
  assert.ok(result[4] < result[8]);
  assert.equal(result[3], 255);
});

test('resamples to requested dimensions when target is larger', () => {
  const source = new Uint8ClampedArray([255, 0, 0, 255]);
  const result = resampleRgba(source, 1, 1, 2, 2);
  assert.equal(result.length, 2 * 2 * 4);
  assert.deepEqual([...result.slice(0, 4)], [255, 0, 0, 255]);
});

test('keeps transparent pixels valid when downscaling', () => {
  const source = new Uint8ClampedArray([
    255, 0, 0, 255,
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 255, 255
  ]);
  const result = resampleRgba(source, 2, 2, 1, 1);
  assert.equal(result.length, 4);
  assert.ok(result[3] > 0 && result[3] <= 255);
  assert.ok(result[0] >= 0 && result[0] <= 255);
  assert.ok(result[2] >= 0 && result[2] <= 255);
});

test('returns no browser image url when the browser primitives are unavailable', async () => {
  assert.equal(await createResampledImageUrl('/api/characters/iris/avatar?v=1', 64), null);
});
