import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { DEFAULT_SHORTCUT_BINDINGS, SHORTCUT_COMMANDS } from '../public/shortcuts.js';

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
    { name: 'Char', is_user: false, mes: 'one', swipes: ['one'] },
    { name: 'You', is_user: true, mes: 'two' },
    { name: 'Char', is_user: false, mes: 'three', swipes: ['three', 'other'] }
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
    app.settingsDraft = { shortcuts: { ...DEFAULT_SHORTCUT_BINDINGS } };
    app.settingsBaseline = { shortcuts: { ...DEFAULT_SHORTCUT_BINDINGS } };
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
    assert.match(app.shortcutConflictText(other), /Also used by/);
    assert.deepEqual(app.shortcutGroups().map(group => group.label), ['Chat', 'Navigation', 'Search']);
  } finally {
    await harness.dispose();
  }
});
