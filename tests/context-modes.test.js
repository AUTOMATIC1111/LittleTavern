import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextModeDisplayEntries } from '../public/context-modes.js';
import { contextModes, registerContextMode } from '../public/extension-core/registry.js';
import { scopeExtensionApi } from '../public/extension-core/loader.js';
import { resetExtensionState } from './support/reset.js';

test('disambiguates equal context mode labels by owner', () => {
  const entries = contextModeDisplayEntries([
    { id: 'imagegen-chat.inspect', owner: 'imagegen-chat', ownerName: 'Image gen - chat', mode: 'inspect', label: 'Image prompt' },
    { id: 'backgrounds.inspect', owner: 'backgrounds', ownerName: 'Backgrounds', mode: 'inspect', label: 'Image prompt' },
    { id: 'core.generation', owner: 'core', ownerName: 'Core', mode: 'generation', label: 'Reply' }
  ]);

  assert.deepEqual(entries.map(entry => entry.displayLabel), [
    'Image prompt (Image gen - chat)',
    'Image prompt (Backgrounds)',
    'Reply'
  ]);
});

test('disambiguates equal labels from the same owner by mode', () => {
  const entries = contextModeDisplayEntries([
    { id: 'test.one', owner: 'test', ownerName: 'Test', mode: 'one', label: 'Same' },
    { id: 'test.two', owner: 'test', ownerName: 'Test', mode: 'two', label: 'Same' }
  ]);

  assert.deepEqual(entries.map(entry => entry.displayLabel), [
    'Same (Test: one)',
    'Same (Test: two)'
  ]);
});

test('registers a context mode, returns it, and disposes it', async () => {
  try {
    const build = async () => ({ messages: [], requestType: 'chat' });
    const mode = registerContextMode({
      id: 'test.mode',
      owner: 'test',
      ownerName: 'Test',
      mode: 'mode',
      label: 'Mode',
      description: 'Test mode.',
      build
    });

    assert.equal(mode.id, 'test.mode');
    assert.equal(mode.mode, 'mode');
    assert.equal(mode.build, build);
    assert.equal(contextModes.length, 1);

    assert.throws(() => registerContextMode({
      id: 'test.mode',
      owner: 'test',
      ownerName: 'Test',
      mode: 'mode',
      label: 'Another'
    }), /Duplicate context mode id/);

    mode.dispose();
    assert.equal(contextModes.length, 0);

    const again = registerContextMode({
      id: 'test.mode',
      owner: 'test',
      ownerName: 'Test',
      mode: 'mode',
      label: 'Mode'
    });
    assert.equal(again.id, 'test.mode');
  } finally {
    resetExtensionState();
  }
});

test('scopes extension mode ids to the extension namespace', () => {
  try {
    const scoped = scopeExtensionApi({ context: {} }, { id: 'imagegen-chat', name: 'Image gen - chat' });
    const mode = scoped.context.registerMode({
      mode: 'inspect',
      label: 'Image prompt',
      description: 'Test mode.'
    });

    assert.equal(mode.id, 'imagegen-chat.inspect');
    assert.equal(mode.owner, 'imagegen-chat');
    assert.equal(mode.ownerName, 'Image gen - chat');
  } finally {
    resetExtensionState();
  }
});
