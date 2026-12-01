import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchModule } from '../extensions/strudel/library.js';

const CORE = '@strudel/core@1.2.6/dist/index.mjs';
const SOURCE = `    latency: i = 0.1,
      e,
      // duration of each cycle
      0.1,
      0.1,
      a,
  console.log(\`%c\${t}\`, "background-color: black;color:white;border-radius:15px")
  console.log("stateful")
  console.log("skip query: too late")`;

test('raises the core scheduler clock lookahead', () => {
  const patched = patchModule(CORE, SOURCE);
  assert.match(patched, /0\.1,\n      0\.6,\n      a,/);
});

test('raises the core scheduler latency', () => {
  const patched = patchModule(CORE, SOURCE);
  assert.match(patched, /latency: i = 0\.5,/);
});

test('filters routine library logs from the core logger', () => {
  const patched = patchModule(CORE, SOURCE);
  assert.match(patched, /e === "error" \|\| e === "warning"/);
  assert.match(patched, /cyclist\|eval\|superdough\|sampler\|wavetable\|webaudio/);
});

test('silences stateful and late query debug logs', () => {
  const patched = patchModule(CORE, SOURCE);
  assert.doesNotMatch(patched, /console\.log\("stateful"\)/);
  assert.doesNotMatch(patched, /console\.log\("skip query: too late"\)/);
});

test('leaves other modules untouched', () => {
  const source = 'export const value = 1;';
  assert.equal(patchModule('@strudel/mini@1.2.6/dist/index.mjs', source), source);
});

test('fails loudly when the pinned core source changes', () => {
  assert.throws(() => patchModule(CORE, 'export const value = 1;'), /patch target/);
});
