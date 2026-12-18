import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moonPhaseShape, moonState, sunState, screenYFromSinAlt } from '../public/picker-scene.js';

test('sun arc uses seasonally varying altitude and daylight length at latitude 45', () => {
  const equinoxNoon = sunState(new Date(2026, 2, 20, 12, 0, 0));
  const summerNoon = sunState(new Date(2026, 5, 21, 12, 0, 0));
  const winterNoon = sunState(new Date(2026, 11, 21, 12, 0, 0));

  assert.equal(equinoxNoon.aboveHorizon, true);
  assert.ok(Math.abs(equinoxNoon.x - 210) < 0.01);
  assert.ok(Math.abs(equinoxNoon.dayLengthHours - 12) < 0.15);
  assert.ok(Math.abs(equinoxNoon.y - 39) < 1);
  assert.ok(summerNoon.y < equinoxNoon.y);
  assert.ok(winterNoon.y > equinoxNoon.y);
  assert.ok(winterNoon.y + 13.5 < 80);
  assert.ok(summerNoon.dayLengthHours > 15);
  assert.ok(winterNoon.dayLengthHours < 9);
  assert.equal(screenYFromSinAlt(0), 124);
});

test('sun arc is symmetric around noon and reaches near the horizon at both ends', () => {
  const equinoxNoon = sunState(new Date(2026, 2, 20, 12, 0, 0));
  const equinoxMorning = sunState(new Date(2026, 2, 20, 9, 0, 0));
  const equinoxEvening = sunState(new Date(2026, 2, 20, 15, 0, 0));

  assert.ok(equinoxMorning.x < equinoxNoon.x);
  assert.ok(equinoxEvening.x > equinoxNoon.x);
  assert.ok(Math.abs(equinoxMorning.y - equinoxEvening.y) < 0.01);

  const earlyMorning = sunState(new Date(2026, 2, 20, 6, 30, 0));
  const lateEvening = sunState(new Date(2026, 2, 20, 17, 30, 0));
  assert.ok(earlyMorning.aboveHorizon && lateEvening.aboveHorizon);
  assert.ok(earlyMorning.x < 30 && earlyMorning.y > 90);
  assert.ok(lateEvening.x > 390 && lateEvening.y > 90);

  assert.equal(sunState(new Date(2026, 2, 20, 0, 0, 0)).aboveHorizon, false);
});

test('moon uses its own hour angle and can be visible in daylight or hidden at night', () => {
  const newMoonNoon = moonState(new Date(2024, 0, 11, 12, 0, 0));
  assert.equal(newMoonNoon.aboveHorizon, true);
  assert.ok(newMoonNoon.cycle < 0.02 || newMoonNoon.cycle > 0.98);

  const fullMoonMidnight = moonState(new Date(2024, 0, 26, 0, 0, 0));
  assert.equal(fullMoonMidnight.aboveHorizon, true);
  assert.ok(Math.abs(fullMoonMidnight.cycle - 0.5) < 0.05);
  assert.ok(fullMoonMidnight.transitHours < 2 || fullMoonMidnight.transitHours > 22);
});

test('one full simulated day changes lunar phase shape and moon times', () => {
  const first = new Date(2024, 0, 20, 12, 0, 0);
  const next = new Date(2024, 0, 21, 12, 0, 0);
  const firstMoon = moonState(first);
  const nextMoon = moonState(next);
  const firstShape = moonPhaseShape(first);
  const nextShape = moonPhaseShape(next);
  const cycleAdvance = (nextMoon.cycle - firstMoon.cycle + 1) % 1;
  const transitShift = (nextMoon.transitHours - firstMoon.transitHours + 24) % 24;

  assert.ok(Math.abs(cycleAdvance - 1 / 29.53058867) < 0.002);
  assert.ok(transitShift > 0.75 && transitShift < 0.9);
  assert.notEqual(firstShape.d, nextShape.d);
  assert.notEqual(firstShape.haloOpacity, nextShape.haloOpacity);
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
