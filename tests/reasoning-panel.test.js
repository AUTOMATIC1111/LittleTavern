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

test('streams visible output separately from reasoning', () => {
  resetExtensionState();
  try {
    const panel = api.ui.reasoning.start({ title: 'Image prompt' });
    panel.append('Thinking about the scene');
    panel.appendOutput('A moonlit forest');
    assert.equal(reasoningState.text, 'Thinking about the scene');
    assert.equal(reasoningState.output, 'A moonlit forest');

    panel.dismiss();
    assert.equal(reasoningState.text, '');
    assert.equal(reasoningState.output, '');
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

test('shows a status badge and closes the panel when work finishes', () => {
  resetExtensionState();
  try {
    const panel = api.ui.reasoning.start({ title: 'Image prompt' });
    panel.append('A moonlit forest');
    panel.status('Generating image...');
    assert.equal(reasoningState.status, 'Generating image...');
    assert.equal(reasoningState.open, true);
    panel.finish();
    assert.equal(reasoningState.status, '');
    assert.equal(reasoningState.open, false);
    assert.equal(reasoningState.text, 'A moonlit forest');
  } finally {
    resetExtensionState();
  }
});

test('keeps the panel open with an error until it is dismissed', () => {
  resetExtensionState();
  try {
    const panel = api.ui.reasoning.start({ title: 'Image prompt', mode: 'hidden' });
    panel.append('A moonlit forest');
    panel.status('Generating image...');
    assert.equal(reasoningState.open, false);
    panel.fail('Image generation failed.');
    assert.equal(reasoningState.status, '');
    assert.equal(reasoningState.error, 'Image generation failed.');
    assert.equal(reasoningState.open, true);
    panel.finish();
    assert.equal(reasoningState.open, true);
    panel.dismiss();
    assert.equal(reasoningState.error, '');
    assert.equal(reasoningState.open, false);
  } finally {
    resetExtensionState();
  }
});
