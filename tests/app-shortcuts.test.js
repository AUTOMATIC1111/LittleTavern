import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { DEFAULT_SHORTCUT_BINDINGS, SHORTCUT_COMMANDS } from '../public/shortcuts.js';
import { declareExtensionShortcuts, registerShortcutHandler } from '../public/extension-core/registry.js';
import {
  messageFixture,
  roundFixture,
  swipeFixture,
  textSegment,
  textMessageFixture
} from './support/message-fixtures.js';

function keyEvent(init = {}) {
  return {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...init
  };
}

function readyHarness() {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.selectedCharacter = { id: 'char-1', name: 'Char' };
  app.selectedChat = { name: 'chat' };
  app.messages = [
    textMessageFixture('one', { speaker: { name: 'Char' } }),
    textMessageFixture('two', { name: 'You', role: 'user' }),
    messageFixture({
      swipes: [
        swipeFixture({ speaker: { name: 'Char' }, rounds: [roundFixture({ segments: [textSegment('three')] })] }),
        swipeFixture({ speaker: { name: 'Char' }, rounds: [roundFixture({ segments: [textSegment('other')] })] })
      ]
    })
  ];
  return harness;
}

test('dispatches a chat shortcut from a key event', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    const generated = [];
    app.generateSwipe = async index => generated.push(index);
    const event = keyEvent({ ctrlKey: true, shiftKey: true });
    app.handleKeydown(event);
    assert.deepEqual(generated, [2]);
    assert.equal(event.defaultPrevented, true);
  } finally {
    await harness.dispose();
  }
});

test('ignores shortcuts while typing in an input', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    const generated = [];
    app.generateSwipe = async index => generated.push(index);
    const event = keyEvent({ ctrlKey: true, shiftKey: true, target: { tagName: 'INPUT' } });
    app.handleKeydown(event);
    assert.deepEqual(generated, []);
    assert.equal(event.defaultPrevented, false);

    const editor = keyEvent({ ctrlKey: true, shiftKey: true, target: { tagName: 'DIV', isContentEditable: true } });
    app.handleKeydown(editor);
    assert.deepEqual(generated, []);
  } finally {
    await harness.dispose();
  }
});

test('refuses reserved and unavailable shortcuts', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    let toggled = 0;
    app.toggleChats = () => { toggled += 1; };
    app.uiSettings.shortcuts = { ...DEFAULT_SHORTCUT_BINDINGS, 'nav.chats': 'mod+w' };
    const reserved = keyEvent({ key: 'w', code: 'KeyW', ctrlKey: true });
    app.handleKeydown(reserved);
    assert.equal(toggled, 0);
    assert.equal(reserved.defaultPrevented, false);

    app.uiSettings.shortcuts = { ...DEFAULT_SHORTCUT_BINDINGS };
    app.selectedChat = { name: 'chat', archived: true };
    const generated = [];
    app.generateSwipe = async index => generated.push(index);
    const archived = keyEvent({ ctrlKey: true, shiftKey: true });
    app.handleKeydown(archived);
    assert.deepEqual(generated, []);
  } finally {
    await harness.dispose();
  }
});

test('selects messages and focuses the composer', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    app.handleKeydown(keyEvent({ key: 'ArrowDown', code: 'ArrowDown', ctrlKey: true, shiftKey: true }));
    assert.equal(app.selectedMessageIndex, 0);
    app.handleKeydown(keyEvent({ key: 'ArrowDown', code: 'ArrowDown', ctrlKey: true, shiftKey: true }));
    assert.equal(app.selectedMessageIndex, 1);
    app.handleKeydown(keyEvent({ key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true, shiftKey: true }));
    assert.equal(app.selectedMessageIndex, 0);

    app.activeTab = 'settings';
    let focused = false;
    app.selectTab = async tab => { app.activeTab = tab; };
    app.$refs.composerInput = { focus() { focused = true; } };
    app.handleKeydown(keyEvent({ key: '/', code: 'Slash', keyCode: 191 }));
    await harness.settle();
    assert.equal(app.activeTab, 'chat');
    assert.equal(focused, true);
  } finally {
    await harness.dispose();
  }
});

test('edits shortcut drafts without applying them', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    app.coreSettingsController.replaceAll({ ...app.uiSettings, shortcuts: { ...DEFAULT_SHORTCUT_BINDINGS } });
    const command = SHORTCUT_COMMANDS.find(item => item.id === 'nav.chats');
    app.setShortcutBinding(command, 'Ctrl+Shift+L');
    assert.equal(app.settingsDraft.shortcuts['nav.chats'], 'mod+shift+l');
    app.setShortcutBinding(command, 'mod+w');
    assert.equal(app.settingsDraft.shortcuts['nav.chats'], 'mod+shift+l');
    app.setShortcutBinding(command, '');
    assert.equal(app.settingsDraft.shortcuts['nav.chats'], '');
    app.resetShortcutBinding(command);
    assert.equal(app.settingsDraft.shortcuts['nav.chats'], DEFAULT_SHORTCUT_BINDINGS['nav.chats']);
    app.resetAllShortcuts();
    assert.deepEqual(app.settingsDraft.shortcuts, { ...DEFAULT_SHORTCUT_BINDINGS });

    app.settingsDraft.shortcuts['nav.characters'] = app.shortcutBinding(command);
    const other = SHORTCUT_COMMANDS.find(item => item.id === 'nav.characters');
    assert.match(app.shortcutConflictText(other), /also used by/i);
    assert.equal(app.shortcutConflictState(command), 'win');
    assert.equal(app.shortcutConflictState(other), 'lose');
    assert.match(app.shortcutConflictTooltip(other), /first shortcut/);
    assert.equal(app.shortcutConflictTooltip(command), '');
    assert.deepEqual(app.shortcutGroups().map(group => group.label), ['Chat', 'Navigation', 'Search']);
  } finally {
    await harness.dispose();
  }
});

test('runs the first command when two shortcuts share a key', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    const calls = [];
    app.toggleChats = () => calls.push('chats');
    app.toggleCharacters = () => calls.push('characters');
    app.uiSettings.shortcuts = {
      ...app.uiSettings.shortcuts,
      'nav.chats': 'mod+alt+digit2',
      'nav.characters': 'mod+alt+digit2'
    };

    const event = keyEvent({ key: '2', code: 'Digit2', ctrlKey: true, altKey: true });
    app.handleKeydown(event);
    assert.deepEqual(calls, ['chats']);
    assert.equal(event.defaultPrevented, true);
  } finally {
    await harness.dispose();
  }
});

test('stops generation from anywhere, including the composer', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    let stopped = 0;
    app.stopGeneration = () => { stopped += 1; };

    app.isGenerating = false;
    const idle = keyEvent({ key: '.', code: 'Period', ctrlKey: true });
    app.handleKeydown(idle);
    assert.equal(stopped, 0);
    assert.equal(idle.defaultPrevented, false);

    app.isGenerating = true;
    const streaming = keyEvent({ key: '.', code: 'Period', ctrlKey: true });
    app.handleKeydown(streaming);
    assert.equal(stopped, 1);
    assert.equal(streaming.defaultPrevented, true);

    const composer = keyEvent({ key: '.', code: 'Period', ctrlKey: true, target: { tagName: 'TEXTAREA' } });
    app.handleKeydown(composer);
    assert.equal(stopped, 2);
    assert.equal(composer.defaultPrevented, true);
  } finally {
    await harness.dispose();
  }
});

test('dispatches chat management shortcuts', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    app.uiSettings.shortcuts = { ...app.uiSettings.shortcuts, 'chat.archive': 'mod+alt+a' };

    let started = 0;
    app.startNewChat = async () => { started += 1; };
    app.handleKeydown(keyEvent({ key: 'n', code: 'KeyN', ctrlKey: true, altKey: true }));
    assert.equal(started, 1);

    app.chats = [{ name: 'one' }, { name: 'two' }, { name: 'three' }];
    app.selectedChat = { name: 'two' };
    const opened = [];
    app.openChat = async chat => { opened.push(chat.name); return true; };

    app.handleKeydown(keyEvent({ key: 'ArrowDown', code: 'ArrowDown', altKey: true }));
    assert.deepEqual(opened, ['three']);
    app.handleKeydown(keyEvent({ key: 'ArrowUp', code: 'ArrowUp', altKey: true }));
    assert.deepEqual(opened, ['three', 'one']);

    app.selectedChat = { name: 'three' };
    const atEnd = keyEvent({ key: 'ArrowDown', code: 'ArrowDown', altKey: true });
    app.handleKeydown(atEnd);
    assert.deepEqual(opened, ['three', 'one']);
    assert.equal(atEnd.defaultPrevented, false);

    const archived = [];
    app.archiveChat = async chat => archived.push(chat.name);
    app.selectedChat = { name: 'two' };
    app.handleKeydown(keyEvent({ key: 'a', code: 'KeyA', ctrlKey: true, altKey: true }));
    assert.deepEqual(archived, ['two']);

    app.selectedChat = { name: 'New chat', draft: true };
    app.handleKeydown(keyEvent({ key: 'a', code: 'KeyA', ctrlKey: true, altKey: true }));
    assert.deepEqual(archived, ['two']);
  } finally {
    await harness.dispose();
  }
});

test('places categorized extension shortcuts in the shared category group', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    declareExtensionShortcuts([{
      id: 'demo',
      name: 'Demo',
      enabled: true,
      shortcuts: [{ id: 'ping', label: 'Ping', description: '', category: 'Chat', defaultBinding: '' }]
    }]);

    const groups = app.shortcutGroups();
    assert.deepEqual(groups.map(group => group.label), ['Chat', 'Navigation', 'Search']);
    const chat = groups[0];
    assert.equal(chat.commands.at(-1).id, 'demo.ping');
    assert.equal(chat.commands.at(-1).extensionName, 'Demo');
    assert.equal(chat.disabled, false);
  } finally {
    declareExtensionShortcuts([]);
    await harness.dispose();
  }
});

test('dispatches and gates manifest-declared extension shortcuts', async () => {
  const harness = readyHarness();
  try {
    const app = harness.app;
    declareExtensionShortcuts([
      {
        id: 'demo',
        name: 'Demo',
        enabled: true,
        shortcuts: [{ id: 'undo', label: 'Undo', description: 'Steps back.', defaultBinding: 'mod+shift+z' }]
      },
      {
        id: 'off',
        name: 'Off',
        enabled: false,
        shortcuts: [{ id: 'redo', label: 'Redo', description: '', defaultBinding: 'mod+shift+y' }]
      }
    ]);
    const runs = [];
    const disposeUndo = registerShortcutHandler('demo.undo', {
      run: event => runs.push(event.key),
      when: () => app.activeTab !== 'settings'
    });
    const disposeRedo = registerShortcutHandler('off.redo', { run: () => runs.push('redo') });

    app.uiSettings.shortcuts = {
      ...DEFAULT_SHORTCUT_BINDINGS,
      'demo.undo': 'mod+shift+z',
      'off.redo': 'mod+shift+y'
    };

    const undo = keyEvent({ key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    app.handleKeydown(undo);
    assert.deepEqual(runs, ['z']);
    assert.equal(undo.defaultPrevented, true);

    app.activeTab = 'settings';
    const gated = keyEvent({ key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    app.handleKeydown(gated);
    assert.deepEqual(runs, ['z']);
    assert.equal(gated.defaultPrevented, false);

    const disabled = keyEvent({ key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true });
    app.handleKeydown(disabled);
    assert.deepEqual(runs, ['z']);
    assert.equal(disabled.defaultPrevented, false);

    const groups = app.shortcutGroups();
    assert.deepEqual(groups.map(group => group.label), ['Chat', 'Navigation', 'Search', 'Demo', 'Off']);
    assert.equal(groups[3].disabled, false);
    assert.equal(groups[4].disabled, true);

    app.coreSettingsController.replaceAll(app.uiSettings);
    app.resetAllShortcuts();
    assert.equal(app.settingsDraft.shortcuts['demo.undo'], 'mod+shift+z');

    disposeUndo();
    disposeRedo();
    declareExtensionShortcuts([]);
  } finally {
    await harness.dispose();
  }
});
