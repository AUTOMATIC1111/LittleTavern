import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  declareExtensionShortcuts,
  extensionShortcuts,
  registerShortcutHandler,
  shortcutHandlers
} from '../public/extension-core/registry.js';
import { resetExtensionState } from './support/reset.js';

function demoExtension(overrides = {}) {
  return {
    id: 'demo',
    name: 'Demo',
    enabled: true,
    shortcuts: [
      { id: 'undo', label: 'Undo', description: 'Steps back.', category: 'Chat', defaultBinding: 'mod+shift+z' },
      { id: 'redo', label: 'Redo', description: '', defaultBinding: '' }
    ],
    ...overrides
  };
}

test('declares shortcut commands from extension manifests', () => {
  try {
    declareExtensionShortcuts([
      demoExtension(),
      demoExtension({ id: 'off', name: 'Off', enabled: false, shortcuts: [{ id: 'go', label: 'Go', description: '', defaultBinding: '' }] }),
      { id: 'empty', name: 'Empty', enabled: true },
      null
    ]);

    assert.deepEqual(extensionShortcuts.map(shortcut => shortcut.id), ['demo.undo', 'demo.redo', 'off.go']);
    assert.deepEqual(extensionShortcuts[0], {
      id: 'demo.undo',
      label: 'Undo',
      group: 'Chat',
      extensionName: 'Demo',
      description: 'Steps back.',
      defaultBinding: 'mod+shift+z',
      extensionId: 'demo',
      category: 'Chat',
      enabled: true
    });
    assert.equal(extensionShortcuts[2].enabled, false);
    assert.equal(extensionShortcuts[2].group, 'Off');
  } finally {
    resetExtensionState();
  }
});

test('redeclaring shortcuts replaces the previous manifest list', () => {
  try {
    declareExtensionShortcuts([demoExtension()]);
    declareExtensionShortcuts([]);
    assert.equal(extensionShortcuts.length, 0);
  } finally {
    resetExtensionState();
  }
});

test('registers handlers only for declared shortcuts', () => {
  try {
    declareExtensionShortcuts([demoExtension()]);
    const run = () => {};
    assert.throws(() => registerShortcutHandler('demo.missing', { run }), /not declared/);
    assert.throws(() => registerShortcutHandler('demo.undo', null), /must be an object/);
    assert.throws(() => registerShortcutHandler('demo.undo', { run: 'nope' }), /run must be a function/);
    assert.throws(() => registerShortcutHandler('demo.undo', { run, when: true }), /when must be a function/);
    assert.throws(() => registerShortcutHandler('', { run }), /id is required/);

    const dispose = registerShortcutHandler('demo.undo', { run, when: () => true });
    assert.throws(() => registerShortcutHandler('demo.undo', { run }), /Duplicate shortcut handler/);
    assert.equal(shortcutHandlers.get('demo.undo').run, run);
    assert.equal(shortcutHandlers.get('demo.undo').when(), true);

    dispose();
    assert.equal(shortcutHandlers.has('demo.undo'), false);
    dispose();
    assert.equal(shortcutHandlers.has('demo.undo'), false);
  } finally {
    resetExtensionState();
  }
});

test('a stale disposer leaves a newer handler in place', () => {
  try {
    declareExtensionShortcuts([demoExtension()]);
    const first = registerShortcutHandler('demo.undo', { run: () => {} });
    first();
    const second = registerShortcutHandler('demo.undo', { run: () => {} });
    first();
    assert.equal(shortcutHandlers.has('demo.undo'), true);
    second();
    assert.equal(shortcutHandlers.has('demo.undo'), false);
  } finally {
    resetExtensionState();
  }
});
