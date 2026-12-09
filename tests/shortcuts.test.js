import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_COMMANDS,
  bindingFromEvent,
  extensionShortcutCommands,
  formatBindingParts,
  isReservedBinding,
  isValidShortcutMap,
  normalizeShortcutDeclarations,
  normalizeShortcuts,
  parseBinding,
  reservedReason,
  shortcutDefaultBindings
} from '../public/shortcuts.js';

test('parses and canonicalizes bindings per platform', () => {
  assert.equal(parseBinding('Ctrl+Shift+1', 'win'), 'mod+shift+digit1');
  assert.equal(parseBinding('Ctrl+Shift+1', 'mac'), 'ctrl+shift+digit1');
  assert.equal(parseBinding('Mod+Alt+ArrowLeft', 'win'), 'mod+alt+arrowleft');
  assert.equal(parseBinding('mod+shift+enter', 'mac'), 'mod+shift+enter');
  assert.equal(parseBinding('/', 'win'), 'slash');
  assert.equal(parseBinding('shift+?', 'win'), 'shift+slash');
  assert.equal(parseBinding('  Alt + Up  ', 'win'), 'alt+arrowup');
  assert.equal(parseBinding('CapsLock', 'win'), '');
  assert.equal(parseBinding('mod+ctrl+k', 'mac'), '');
  assert.equal(parseBinding('mod+ctrl+k', 'win'), 'mod+k');
  assert.equal(parseBinding('a+b', 'win'), '');
  assert.equal(parseBinding('hyper+k', 'win'), '');
  assert.equal(parseBinding('', 'win'), '');
  assert.equal(parseBinding('mod+', 'win'), '');
});

test('maps keyboard events to bindings', () => {
  const base = { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };
  assert.equal(bindingFromEvent({ ...base, key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true }, 'win'), 'mod+shift+enter');
  assert.equal(bindingFromEvent({ ...base, key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, shiftKey: true }, 'mac'), 'mod+shift+arrowleft');
  assert.equal(bindingFromEvent({ ...base, key: '!', code: 'Digit1', shiftKey: true }, 'win'), 'shift+digit1');
  assert.equal(bindingFromEvent({ ...base, key: 'Numpad3', code: 'Numpad3' }, 'win'), 'digit3');
  assert.equal(bindingFromEvent({ ...base, key: '/', code: 'Slash' }, 'win'), 'slash');
  assert.equal(bindingFromEvent({ ...base, key: 'Shift', code: 'ShiftLeft', shiftKey: true }, 'win'), '');
  assert.equal(bindingFromEvent({ ...base, key: 'k', code: 'KeyK', metaKey: true }, 'win'), '');
  assert.equal(bindingFromEvent({ ...base, key: 'a', code: 'KeyA' }, 'win'), 'a');
  assert.equal(bindingFromEvent({ ...base, key: 'a', code: 'KeyA', isComposing: true }, 'win'), '');
  assert.equal(bindingFromEvent({ ...base, key: '1', code: 'Digit1', ctrlKey: true, altKey: true, getModifierState: name => name === 'AltGraph' }, 'win'), 'mod+alt+digit1');
});

test('formats bindings for display', () => {
  assert.deepEqual(formatBindingParts('mod+shift+digit1', 'win'), ['Ctrl', 'Shift', '1']);
  assert.deepEqual(formatBindingParts('mod+alt+enter', 'mac'), ['Cmd', 'Option', 'Enter']);
  assert.deepEqual(formatBindingParts('ctrl+arrowup', 'mac'), ['Ctrl', 'Up']);
  assert.deepEqual(formatBindingParts('slash', 'win'), ['/']);
  assert.deepEqual(formatBindingParts('', 'win'), []);
});

test('refuses browser reserved combinations', () => {
  assert.equal(isReservedBinding('mod+w', 'win'), true);
  assert.equal(isReservedBinding('mod+w', 'mac'), true);
  assert.equal(isReservedBinding('mod+digit1', 'win'), true);
  assert.equal(isReservedBinding('mod+shift+digit1', 'win'), false);
  assert.equal(isReservedBinding('mod+shift+digit5', 'win'), false);
  assert.equal(isReservedBinding('mod+shift+digit5', 'mac'), true);
  assert.equal(isReservedBinding('f5', 'linux'), true);
  assert.equal(isReservedBinding('alt+arrowleft', 'win'), true);
  assert.equal(isReservedBinding('mod+shift+f', 'win'), false);
  assert.equal(isReservedBinding('mod+alt+digit1', 'mac'), false);
  assert.match(reservedReason('mod+w', 'win'), /tab/i);
});

test('default bindings are valid, unique, and free on every platform', () => {
  const seen = new Map();
  for (const command of SHORTCUT_COMMANDS) {
    if (!command.defaultBinding) {
      assert.equal(normalizeShortcuts(null, 'win')[command.id], '');
      continue;
    }
    for (const platform of ['win', 'linux', 'mac']) {
      const parsed = parseBinding(command.defaultBinding, platform);
      assert.ok(parsed, `${command.id} default does not parse on ${platform}`);
      assert.equal(isReservedBinding(parsed, platform), false, `${command.id} default is reserved on ${platform}`);
    }
    const parsed = parseBinding(command.defaultBinding, 'win');
    assert.equal(seen.has(parsed), false, `${command.id} shares a default`);
    seen.set(parsed, command.id);
  }
  assert.deepEqual(Object.keys(DEFAULT_SHORTCUT_BINDINGS), SHORTCUT_COMMANDS.map(command => command.id));
});

test('installed extension default bindings are valid, unique, and free', async () => {
  const { listExtensionShortcutCommands } = await import('../lib/extensions.js');
  const commands = await listExtensionShortcutCommands();
  const seen = new Map();
  for (const command of SHORTCUT_COMMANDS) {
    if (command.defaultBinding) seen.set(parseBinding(command.defaultBinding, 'win'), command.id);
  }
  for (const command of commands) {
    if (!command.defaultBinding) continue;
    for (const platform of ['win', 'linux', 'mac']) {
      const parsed = parseBinding(command.defaultBinding, platform);
      assert.ok(parsed, `${command.id} default does not parse on ${platform}`);
      assert.equal(isReservedBinding(parsed, platform), false, `${command.id} default is reserved on ${platform}`);
    }
    const parsed = parseBinding(command.defaultBinding, 'win');
    assert.equal(seen.has(parsed), false, `${command.id} shares a default`);
    seen.set(parsed, command.id);
  }
});

test('validates shortcut maps', () => {
  assert.equal(isValidShortcutMap({}, 'win'), true);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'mod+alt+digit1' }, 'win'), true);
  assert.equal(isValidShortcutMap({ 'nav.chats': '' }, 'win'), true);
  assert.equal(isValidShortcutMap(null, 'win'), false);
  assert.equal(isValidShortcutMap({ unknown: 'mod+k' }, 'win'), false);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'hyper+k' }, 'win'), false);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'mod+w' }, 'win'), false);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'mod+alt+digit1', 'nav.characters': 'ctrl+alt+1' }, 'win'), true);
  assert.equal(isValidShortcutMap({ 'nav.chats': 4 }, 'win'), false);
});

test('normalizes stored shortcut maps over defaults', () => {
  const defaults = normalizeShortcuts(null, 'win');
  assert.deepEqual(defaults, { ...DEFAULT_SHORTCUT_BINDINGS });

  const partial = normalizeShortcuts({ 'nav.chats': 'ctrl+shift+l' }, 'win');
  assert.equal(partial['nav.chats'], 'mod+shift+l');
  assert.equal(partial['nav.characters'], DEFAULT_SHORTCUT_BINDINGS['nav.characters']);

  assert.equal(normalizeShortcuts({ 'nav.chats': '' }, 'win')['nav.chats'], '');
  assert.equal(normalizeShortcuts({ 'nav.chats': 'mod+w' }, 'win')['nav.chats'], DEFAULT_SHORTCUT_BINDINGS['nav.chats']);
  assert.equal(normalizeShortcuts({ 'unknown': 'mod+k' }, 'win').unknown, undefined);

  const duplicate = normalizeShortcuts({
    'nav.chats': 'mod+alt+digit2',
    'nav.characters': 'mod+alt+digit2'
  }, 'win');
  assert.equal(duplicate['nav.chats'], 'mod+alt+digit2');
  assert.equal(duplicate['nav.characters'], 'mod+alt+digit2');
});

test('normalizes manifest shortcut declarations', () => {
  assert.deepEqual(normalizeShortcutDeclarations(null, 'win'), []);
  assert.deepEqual(normalizeShortcutDeclarations([
    { id: ' undo ', label: ' Undo ', description: ' Steps back. ', defaultBinding: 'Ctrl+Shift+Z' },
    { id: 'undo', label: 'Duplicate' },
    { id: 'redo', label: 'Redo' },
    { id: 'categorized', label: 'Categorized', category: ' Chat ' },
    { id: 'bad id', label: 'Bad id' },
    { id: 'broken', label: 'Broken', defaultBinding: 'hyper+k' },
    { id: 'missing-label', label: '' },
    { id: 'bad-binding', label: 'Bad binding', defaultBinding: 4 },
    'not a shortcut'
  ], 'win'), [
    { id: 'undo', label: 'Undo', description: 'Steps back.', defaultBinding: 'mod+shift+z' },
    { id: 'redo', label: 'Redo', description: '', defaultBinding: '' },
    { id: 'categorized', label: 'Categorized', description: '', defaultBinding: '', category: 'Chat' }
  ]);
  assert.equal(
    normalizeShortcutDeclarations([{ id: 'undo', label: 'Undo', defaultBinding: 'Ctrl+Z' }], 'mac')[0].defaultBinding,
    'ctrl+z'
  );
});

test('builds extension shortcut commands from manifests', () => {
  const commands = extensionShortcutCommands([
    {
      id: 'demo',
      name: 'Demo',
      shortcuts: [
        { id: 'undo', label: 'Undo', description: 'Steps back.', category: 'Chat', defaultBinding: 'mod+shift+z' },
        { id: 'redo', label: 'Redo', description: '', defaultBinding: '' }
      ]
    },
    { id: 'unnamed', shortcuts: [{ id: 'go', label: 'Go', description: '', defaultBinding: '' }] },
    { id: 'empty' },
    null
  ]);
  assert.deepEqual(commands, [
    {
      id: 'demo.undo',
      label: 'Undo',
      group: 'Chat',
      extensionName: 'Demo',
      description: 'Steps back.',
      defaultBinding: 'mod+shift+z',
      extensionId: 'demo',
      category: 'Chat'
    },
    {
      id: 'demo.redo',
      label: 'Redo',
      group: 'Demo',
      extensionName: 'Demo',
      description: '',
      defaultBinding: '',
      extensionId: 'demo'
    },
    {
      id: 'unnamed.go',
      label: 'Go',
      group: 'unnamed',
      extensionName: 'unnamed',
      description: '',
      defaultBinding: '',
      extensionId: 'unnamed'
    }
  ]);
  assert.deepEqual(shortcutDefaultBindings(commands), { 'demo.undo': 'mod+shift+z', 'demo.redo': '', 'unnamed.go': '' });
});

test('validates and normalizes maps over extension commands', () => {
  const commands = [
    ...SHORTCUT_COMMANDS,
    ...extensionShortcutCommands([
      { id: 'demo', name: 'Demo', shortcuts: [{ id: 'undo', label: 'Undo', description: '', defaultBinding: 'mod+shift+z' }] }
    ])
  ];
  assert.equal(isValidShortcutMap({ 'demo.undo': 'mod+shift+z' }, 'win', commands), true);
  assert.equal(isValidShortcutMap({ 'demo.undo': 'mod+w' }, 'win', commands), false);
  assert.equal(isValidShortcutMap({ 'demo.unknown': 'mod+shift+z' }, 'win', commands), false);
  assert.equal(
    isValidShortcutMap({ 'nav.chats': 'mod+alt+digit1', 'demo.undo': 'mod+alt+digit1' }, 'win', commands),
    true
  );
  assert.equal(normalizeShortcuts(null, 'win', commands)['demo.undo'], 'mod+shift+z');
  assert.equal(normalizeShortcuts({ 'demo.undo': 'Ctrl+Shift+Z' }, 'win', commands)['demo.undo'], 'mod+shift+z');
  assert.equal(normalizeShortcuts({ 'demo.undo': 'mod+w' }, 'win', commands)['demo.undo'], 'mod+shift+z');
  const shared = normalizeShortcuts({ 'demo.undo': DEFAULT_SHORTCUT_BINDINGS['nav.chats'] }, 'win', commands);
  assert.equal(shared['demo.undo'], DEFAULT_SHORTCUT_BINDINGS['nav.chats']);
});
