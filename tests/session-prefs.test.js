import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLegacyUiSettings,
  characterListStorageKey,
  clearLastChat,
  clearLegacyUiSettings,
  lastChatStorageKey,
  panelStorageKey,
  readCharacterListPrefs,
  readLastChat,
  readLegacyUiSettings,
  readPanelState,
  uiSettingsStorageKey,
  writeCharacterListPrefs,
  writeLastChat,
  writePanelState
} from '../public/session-prefs.js';

class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

const user = { id: 'u1' };

test('builds per-user storage keys', () => {
  assert.equal(panelStorageKey(user), 'little-tavern:panels:u1');
  assert.equal(characterListStorageKey(user), 'little-tavern:characters:u1');
  assert.equal(lastChatStorageKey(user), 'little-tavern:last-chat:u1');
  assert.equal(uiSettingsStorageKey(user), 'little-tavern:ui:u1');
  assert.equal(panelStorageKey(null), '');
});

test('round-trips panel state and character list preferences', () => {
  const storage = new MemoryStorage();
  assert.equal(readPanelState(storage, user), null);
  writePanelState(storage, user, { chat: false, sidebarTab: 'characters' });
  assert.deepEqual(readPanelState(storage, user), { chat: false, sidebarTab: 'characters' });

  writeCharacterListPrefs(storage, user, 'random');
  assert.deepEqual(readCharacterListPrefs(storage, user), { sort: 'random' });
});

test('ignores malformed stored preferences', () => {
  const storage = new MemoryStorage();
  storage.setItem('little-tavern:panels:u1', '{');
  storage.setItem('little-tavern:characters:u1', 'null');
  assert.equal(readPanelState(storage, user), null);
  assert.equal(readCharacterListPrefs(storage, user), null);
});

test('reads, writes, and clears the last chat', () => {
  const storage = new MemoryStorage();
  assert.equal(readLastChat(storage, user), null);
  writeLastChat(storage, user, 'iris', 'tavern');
  assert.deepEqual(readLastChat(storage, user), { characterId: 'iris', name: 'tavern' });

  storage.setItem('little-tavern:last-chat:u1', JSON.stringify({ characterId: 'iris' }));
  assert.equal(readLastChat(storage, user), null);

  writeLastChat(storage, user, 'iris', 'tavern');
  clearLastChat(storage, user);
  assert.equal(storage.getItem('little-tavern:last-chat:u1'), null);
});

test('applies legacy UI settings with clamping', () => {
  const storage = new MemoryStorage();
  const legacy = {
    blur: false,
    blurStrength: 99,
    fontScale: 0.1,
    autoLoadLastChat: false,
    allowImages: false,
    hideMessageButtons: false,
    customCss: 'body {}',
    quoteColor: '#fff',
    italicColor: '#000',
    ignored: true
  };
  storage.setItem('little-tavern:ui:u1', JSON.stringify(legacy));
  assert.deepEqual(readLegacyUiSettings(storage, user), legacy);

  const applied = applyLegacyUiSettings({ blur: true, blurStrength: 12, fontScale: 1 }, legacy);
  assert.equal(applied.blur, false);
  assert.equal(applied.blurStrength, 30);
  assert.equal(applied.fontScale, 0.8);
  assert.equal(applied.autoLoadLastChat, false);
  assert.equal(applied.customCss, 'body {}');
  assert.equal('ignored' in applied, false);

  clearLegacyUiSettings(storage, user);
  assert.equal(storage.getItem('little-tavern:ui:u1'), null);
});
