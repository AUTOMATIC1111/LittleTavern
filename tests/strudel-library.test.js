import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchModule } from '../extensions/strudel/library.js';

const CORE = '@strudel/core@1.2.6/dist/index.mjs';
const SOURCE = `    latency: i = 0.1,
      e,
      // duration of each cycle
      0.1,
      0.1,
      a,`;

test('raises the core scheduler clock lookahead', () => {
  const patched = patchModule(CORE, SOURCE);
  assert.match(patched, /0\.1,\n      0\.6,\n      a,/);
});

test('raises the core scheduler latency', () => {
  const patched = patchModule(CORE, SOURCE);
  assert.match(patched, /latency: i = 0\.5,/);
});

test('leaves other modules untouched', () => {
  const source = 'export const value = 1;';
  assert.equal(patchModule('@strudel/webaudio@1.3.0/dist/index.mjs', source), source);
});

test('fails loudly when the pinned core source changes', () => {
  assert.throws(() => patchModule(CORE, 'export const value = 1;'), /patch target/);
});
