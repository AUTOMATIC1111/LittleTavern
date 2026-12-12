import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLegacyUiSettings,
  characterListStorageKey,
  chatDraftsStorageKey,
  clearCharacterChatDrafts,
  clearLastChat,
  clearLegacyUiSettings,
  lastChatStorageKey,
  panelStorageKey,
  readCharacterListPrefs,
  readChatDraft,
  readLastChat,
  readLegacyUiSettings,
  readPanelState,
  renameChatDraft,
  uiSettingsStorageKey,
  writeCharacterListPrefs,
  writeChatDraft,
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
  assert.equal(chatDraftsStorageKey(user), 'little-tavern:drafts:u1');
  assert.equal(panelStorageKey(null), '');
  assert.equal(chatDraftsStorageKey(null), '');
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
  writeLastChat(storage, user, 'bob', 'tavern 2', { characterId: 'alice', chatName: 'tavern' });
  assert.deepEqual(readLastChat(storage, user), {
    characterId: 'bob',
    name: 'tavern 2',
    group: { characterId: 'alice', chatName: 'tavern' }
  });

  storage.setItem('little-tavern:last-chat:u1', JSON.stringify({ characterId: 'iris' }));
  assert.equal(readLastChat(storage, user), null);
  storage.setItem('little-tavern:last-chat:u1', JSON.stringify({
    characterId: 'iris',
    name: 'tavern',
    group: { characterId: 'alice' }
  }));
  assert.deepEqual(readLastChat(storage, user), { characterId: 'iris', name: 'tavern' });

  writeLastChat(storage, user, 'iris', 'tavern');
  clearLastChat(storage, user);
  assert.equal(storage.getItem('little-tavern:last-chat:u1'), null);
});

test('stores chat drafts per character and chat', () => {
  const storage = new MemoryStorage();
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), '');
  writeChatDraft(storage, user, 'iris', 'tavern', 'Hello');
  writeChatDraft(storage, user, 'iris', 'attic', 'Hi');
  writeChatDraft(storage, user, 'juno', 'tavern', 'Hey');
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), 'Hello');
  assert.equal(readChatDraft(storage, user, 'iris', 'attic'), 'Hi');
  assert.equal(readChatDraft(storage, user, 'juno', 'tavern'), 'Hey');

  writeChatDraft(storage, user, 'iris', 'tavern', '');
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), '');
  assert.equal(readChatDraft(storage, user, 'iris', 'attic'), 'Hi');
  assert.deepEqual(JSON.parse(storage.getItem('little-tavern:drafts:u1')), {
    iris: { attic: 'Hi' },
    juno: { tavern: 'Hey' }
  });

  writeChatDraft(storage, user, 'iris', 'attic', '');
  assert.deepEqual(JSON.parse(storage.getItem('little-tavern:drafts:u1')), {
    juno: { tavern: 'Hey' }
  });
});

test('renames and clears chat drafts', () => {
  const storage = new MemoryStorage();
  writeChatDraft(storage, user, 'iris', 'tavern', 'Hello');
  renameChatDraft(storage, user, 'iris', 'tavern', 'parlor');
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), '');
  assert.equal(readChatDraft(storage, user, 'iris', 'parlor'), 'Hello');

  writeChatDraft(storage, user, 'iris', 'attic', 'Hi');
  clearCharacterChatDrafts(storage, user, 'iris');
  assert.equal(readChatDraft(storage, user, 'iris', 'parlor'), '');
  assert.equal(readChatDraft(storage, user, 'iris', 'attic'), '');
});

test('ignores malformed chat draft storage', () => {
  const storage = new MemoryStorage();
  storage.setItem('little-tavern:drafts:u1', '{');
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), '');
  storage.setItem('little-tavern:drafts:u1', JSON.stringify({ iris: ['nope'] }));
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), '');
  storage.setItem('little-tavern:drafts:u1', JSON.stringify({ iris: { tavern: 7 } }));
  assert.equal(readChatDraft(storage, user, 'iris', 'tavern'), '');
});

test('applies legacy UI settings with clamping', () => {
  const storage = new MemoryStorage();
  const legacy = {
    fontScale: 0.1,
    autoLoadLastChat: false,
    allowImages: false,
    hideMessageButtons: false,
    customCss: 'body {}',
    ignored: true
  };
  storage.setItem('little-tavern:ui:u1', JSON.stringify(legacy));
  assert.deepEqual(readLegacyUiSettings(storage, user), legacy);

  const applied = applyLegacyUiSettings({ fontScale: 1 }, legacy);
  assert.equal(applied.fontScale, 0.8);
  assert.equal(applied.autoLoadLastChat, false);
  assert.equal(applied.customCss, 'body {}');
  assert.equal('ignored' in applied, false);

  clearLegacyUiSettings(storage, user);
  assert.equal(storage.getItem('little-tavern:ui:u1'), null);
});
