import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../public/api.js';
import { reasoningState } from '../public/extension-core/reasoning.js';
import { resetExtensionState } from './support/reset.js';

test('streams reasoning through the shared panel and respects dismiss', () => {
  resetExtensionState();
  try {
    const panel = api.ui.reasoning.start({ title: 'Suggestions' });
    assert.equal(api.ui.reasoning.active(), true);
    assert.equal(reasoningState.title, 'Suggestions');

    panel.append('First');
    panel.append(' thought');
    assert.equal(reasoningState.text, 'First thought');
    assert.equal(reasoningState.open, true);

    panel.textStarted();
    assert.equal(reasoningState.open, false);

    let dismissed = false;
    const next = api.ui.reasoning.start({
      title: 'Reasoning',
      onDismiss: () => {
        dismissed = true;
      }
    });
    next.append('More');
    assert.equal(reasoningState.text, 'More');
    assert.equal(next.dismissed(), false);

    next.dismiss();
    assert.equal(dismissed, true);
    assert.equal(next.dismissed(), true);
    assert.equal(reasoningState.text, '');

    panel.append('stale');
    assert.equal(reasoningState.text, '');
  } finally {
    resetExtensionState();
  }
});

test('keeps reasoning open when the mode is always', () => {
  resetExtensionState();
  try {
    const panel = api.ui.reasoning.start({ mode: 'always' });
    panel.append('Reasoning');
    panel.textStarted();
    assert.equal(reasoningState.open, true);
    panel.cancel();
    assert.equal(api.ui.reasoning.active(), false);
  } finally {
    resetExtensionState();
  }
});
