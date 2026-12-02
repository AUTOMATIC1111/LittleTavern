import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { prepareChat } from './support/chat-fixture.js';
import { registerCharacterEditTab } from '../public/extension-core/registry.js';
import { resetExtensionState } from './support/reset.js';

test('character editor Revert is available for extension previews without Apply changes', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const calls = [];
  const dispose = registerCharacterEditTab({
    id: 'preview-test',
    label: 'Preview test',
    component: { template: '<div></div>' },
    dirty: () => false,
    revertable: () => true,
    revert: async () => calls.push('revert')
  });
  try {
    const app = prepareChat(harness);
    app.characterEditOriginal = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    app.characterEditForm = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    app.characterLorebookOriginal = { entries: [] };
    app.characterLorebook = { entries: [] };
    app.characterGreetingIndex = 0;
    assert.equal(app.characterEditDirty, false);
    assert.equal(app.characterEditRevertable, true);
    await app.revertCharacterEditor();
    assert.deepEqual(calls, ['revert']);
  } finally {
    dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('character editor dirty state and revert include extension tabs', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const calls = [];
  const dispose = registerCharacterEditTab({
    id: 'draft-test',
    label: 'Draft test',
    component: { template: '<div></div>' },
    dirty: () => true,
    apply: async () => calls.push('apply'),
    revert: async () => calls.push('revert')
  });
  try {
    const app = prepareChat(harness);
    app.characterEditOriginal = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    app.characterEditForm = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    app.characterLorebookOriginal = { entries: [] };
    app.characterLorebook = { entries: [] };
    app.characterGreetingIndex = 0;
    assert.equal(app.characterEditDirty, true);
    await app.revertCharacterEditor();
    assert.deepEqual(calls, ['revert']);
  } finally {
    dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('asks before a character switch discards unsaved editor changes', async () => {
  const env = createBrowserEnvironment({ confirmResult: false });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.characterEditOriginal = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    app.characterEditForm = { name: 'Iris changed', alternate_greetings: [], persona_fields: [] };
    app.characterLorebookOriginal = { entries: [] };
    app.characterLorebook = { entries: [] };
    app.characterGreetingIndex = 0;
    assert.equal(app.characterEditRevertable, true);
    assert.equal(app.confirmDiscardCharacterEdit(), false);
  } finally {
    await harness.dispose();
  }
});
