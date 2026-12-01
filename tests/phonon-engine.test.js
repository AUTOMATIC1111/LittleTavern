import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvedDevice } from '../extensions/phonon-voice/engine.js';

function withUserAgent(agent, run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: agent }, configurable: true });
  try {
    run();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete globalThis.navigator;
  }
}

test('auto keeps the CPU in Firefox', () => {
  withUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0', () => {
    assert.equal(resolvedDevice('auto'), 'cpu');
    assert.equal(resolvedDevice('webgpu'), 'webgpu');
    assert.equal(resolvedDevice('cpu'), 'cpu');
  });
});

test('auto keeps WebGPU in other browsers', () => {
  withUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', () => {
    assert.equal(resolvedDevice('auto'), 'auto');
  });
  withUserAgent('', () => {
    assert.equal(resolvedDevice('auto'), 'auto');
  });
});
