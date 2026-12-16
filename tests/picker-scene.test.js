import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arcYFromX, getRealTimePhase, moonPhaseShape } from '../public/picker-scene.js';

test('celestial arc maps zenith, rest position, and horizon', () => {
  assert.equal(arcYFromX(210), 26);
  assert.ok(Math.abs(arcYFromX(64) - 44) < 0.2);
  assert.ok(Math.abs(arcYFromX(0) - 124) < 1e-9);
});

test('real time phase maps local hours to day and night halves', () => {
  assert.ok(Math.abs(getRealTimePhase(new Date(2026, 0, 1, 18, 0, 0))) < 1e-9);
  assert.ok(Math.abs(getRealTimePhase(new Date(2026, 0, 1, 6, 0, 0)) - 1) < 1e-9);
  assert.ok(Math.abs(getRealTimePhase(new Date(2026, 0, 1, 12, 0, 0)) - 1.5) < 1e-9);
  assert.ok(Math.abs(getRealTimePhase(new Date(2026, 0, 1, 0, 0, 0)) - 0.5) < 1e-9);
});

test('moon phase shape reaches full illumination and keeps a new moon sliver', () => {
  const fullMoon = new Date(Date.UTC(2024, 0, 11, 11, 57, 0) + (29.53058867 * 86400000) / 2);
  const fullShape = moonPhaseShape(fullMoon);
  assert.equal(fullShape.tiltDeg, 0);
  assert.equal(fullShape.d, 'M 0 -12 A 12 12 0 1 0 0 12 A 12 12 0 1 0 0 -12 Z');
  assert.ok(fullShape.haloOpacity > 0.99);

  const newShape = moonPhaseShape(new Date(Date.UTC(2024, 0, 11, 11, 57, 0)));
  assert.equal(newShape.tiltDeg, 32);
  assert.ok(newShape.d.endsWith('Z'));
  assert.ok(Math.abs(newShape.haloOpacity - 0.34) < 1e-9);
});
