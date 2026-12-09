import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extensionsComputed, extensionsMethods } from '../public/app/extensions.js';

function state(overrides = {}) {
  return {
    extensionsList: [
      { id: 'alpha', enabled: true },
      { id: 'beta', enabled: false }
    ],
    extensionsDraft: { alpha: true, beta: false },
    extensionsError: 'old error',
    ...overrides
  };
}

test('extensionChanged compares booleans and tolerates missing draft entries', () => {
  const current = state();
  assert.equal(extensionsMethods.extensionChanged.call(current, current.extensionsList[0]), false);
  assert.equal(extensionsMethods.extensionChanged.call(current, current.extensionsList[1]), false);

  current.extensionsDraft = { alpha: false, beta: false };
  assert.equal(extensionsMethods.extensionChanged.call(current, current.extensionsList[0]), true);
  assert.equal(extensionsMethods.extensionChanged.call(current, current.extensionsList[1]), false);

  const missing = state({ extensionsDraft: {} });
  assert.equal(extensionsMethods.extensionChanged.call(missing, missing.extensionsList[0]), false);
  assert.equal(extensionsMethods.extensionChanged.call(missing, missing.extensionsList[1]), false);
});

test('hasExtensionChanges compares booleans and treats a missing draft entry as disabled', () => {
  assert.equal(extensionsComputed.hasExtensionChanges.call(state()), false);
  assert.equal(extensionsComputed.hasExtensionChanges.call(state({ extensionsDraft: { alpha: false, beta: true } })), true);
  assert.equal(extensionsComputed.hasExtensionChanges.call(state({ extensionsDraft: {}, extensionsList: [{ id: 'alpha', enabled: false }] })), false);
});

test('revertExtensions rebuilds the draft from loaded state', () => {
  const current = state({ extensionsDraft: { alpha: false, beta: true } });
  assert.equal(extensionsComputed.hasExtensionChanges.call(current), true);

  extensionsMethods.revertExtensions.call(current);

  assert.deepEqual(current.extensionsDraft, { alpha: true, beta: false });
  assert.equal(current.extensionsError, '');
  assert.equal(extensionsComputed.hasExtensionChanges.call(current), false);
});
