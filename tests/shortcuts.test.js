import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_COMMANDS,
  bindingFromEvent,
  formatBindingParts,
  isReservedBinding,
  isValidShortcutMap,
  normalizeShortcuts,
  parseBinding,
  reservedReason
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
    assert.ok(command.defaultBinding, `${command.id} needs a default`);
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

test('validates shortcut maps', () => {
  assert.equal(isValidShortcutMap({}, 'win'), true);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'mod+alt+digit1' }, 'win'), true);
  assert.equal(isValidShortcutMap({ 'nav.chats': '' }, 'win'), true);
  assert.equal(isValidShortcutMap(null, 'win'), false);
  assert.equal(isValidShortcutMap({ unknown: 'mod+k' }, 'win'), false);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'hyper+k' }, 'win'), false);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'mod+w' }, 'win'), false);
  assert.equal(isValidShortcutMap({ 'nav.chats': 'mod+alt+digit1', 'nav.characters': 'ctrl+alt+1' }, 'win'), false);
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
  assert.notEqual(duplicate['nav.characters'], 'mod+alt+digit2');
});
