import { clampNumericUiSetting } from './ui-settings-schema.js';

export function panelStorageKey(user) {
  return user ? `little-tavern:panels:${user.id}` : '';
}

export function characterListStorageKey(user) {
  return user ? `little-tavern:characters:${user.id}` : '';
}

export function lastChatStorageKey(user) {
  return user ? `little-tavern:last-chat:${user.id}` : '';
}

export function uiSettingsStorageKey(user) {
  return user ? `little-tavern:ui:${user.id}` : '';
}

export function chatDraftsStorageKey(user) {
  return user ? `little-tavern:drafts:${user.id}` : '';
}

function readObject(storage, key) {
  if (!key) return null;
  try {
    const value = JSON.parse(storage.getItem(key) || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function writeValue(storage, key, value) {
  if (!key) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function readPanelState(storage, user) {
  return readObject(storage, panelStorageKey(user));
}

export function writePanelState(storage, user, state) {
  writeValue(storage, panelStorageKey(user), state);
}

export function readCharacterListPrefs(storage, user) {
  return readObject(storage, characterListStorageKey(user));
}

export function writeCharacterListPrefs(storage, user, sort) {
  writeValue(storage, characterListStorageKey(user), { sort });
}

export function readLastChat(storage, user) {
  const saved = readObject(storage, lastChatStorageKey(user));
  if (!saved) return null;
  if (typeof saved.characterId !== 'string' || !saved.characterId) return null;
  if (typeof saved.name !== 'string' || !saved.name) return null;
  const group = saved.group && typeof saved.group === 'object' && !Array.isArray(saved.group)
    ? {
      characterId: typeof saved.group.characterId === 'string' ? saved.group.characterId : '',
      chatName: typeof saved.group.chatName === 'string' ? saved.group.chatName : ''
    }
    : null;
  return {
    characterId: saved.characterId,
    name: saved.name,
    ...(group?.characterId && group.chatName ? { group } : {})
  };
}

export function writeLastChat(storage, user, characterId, name, group = null) {
  const payload = { characterId, name };
  if (group?.characterId && group?.chatName) {
    payload.group = { characterId: group.characterId, chatName: group.chatName };
  }
  writeValue(storage, lastChatStorageKey(user), payload);
}

export function clearLastChat(storage, user) {
  const key = lastChatStorageKey(user);
  if (!key) return;
  try {
    storage.removeItem(key);
  } catch {}
}

function readChatDraftMap(storage, user) {
  return readObject(storage, chatDraftsStorageKey(user)) || {};
}

function chatDraftText(value) {
  return typeof value === 'string' ? value : '';
}

export function readChatDraft(storage, user, characterId, chatName) {
  if (!characterId || !chatName) return '';
  const chats = readChatDraftMap(storage, user)[characterId];
  if (!chats || typeof chats !== 'object' || Array.isArray(chats)) return '';
  return chatDraftText(chats[chatName]);
}

export function writeChatDraft(storage, user, characterId, chatName, text) {
  if (!characterId || !chatName) return;
  const key = chatDraftsStorageKey(user);
  if (!key) return;
  const drafts = readChatDraftMap(storage, user);
  const existing = drafts[characterId];
  const chats = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {};
  const value = chatDraftText(text);
  if (value) chats[chatName] = value;
  else delete chats[chatName];
  const next = { ...drafts };
  if (Object.keys(chats).length > 0) next[characterId] = chats;
  else delete next[characterId];
  writeValue(storage, key, next);
}

export function renameChatDraft(storage, user, characterId, fromName, toName) {
  if (!characterId || !fromName || !toName || fromName === toName) return;
  const text = readChatDraft(storage, user, characterId, fromName);
  if (!text) return;
  writeChatDraft(storage, user, characterId, fromName, '');
  writeChatDraft(storage, user, characterId, toName, text);
}

export function clearCharacterChatDrafts(storage, user, characterId) {
  if (!characterId) return;
  const key = chatDraftsStorageKey(user);
  if (!key) return;
  const drafts = readChatDraftMap(storage, user);
  if (!(characterId in drafts)) return;
  const next = { ...drafts };
  delete next[characterId];
  writeValue(storage, key, next);
}

export function readLegacyUiSettings(storage, user) {
  return readObject(storage, uiSettingsStorageKey(user));
}

export function clearLegacyUiSettings(storage, user) {
  const key = uiSettingsStorageKey(user);
  if (!key) return;
  try {
    storage.removeItem(key);
  } catch {}
}

export function applyLegacyUiSettings(settings, legacy) {
  const next = { ...settings };
  const fontScale = clampNumericUiSetting('fontScale', legacy.fontScale);
  if (fontScale !== undefined) next.fontScale = fontScale;
  if (typeof legacy.autoLoadLastChat === 'boolean') next.autoLoadLastChat = legacy.autoLoadLastChat;
  if (typeof legacy.allowImages === 'boolean') next.allowImages = legacy.allowImages;
  if (typeof legacy.hideMessageButtons === 'boolean') next.hideMessageButtons = legacy.hideMessageButtons;
  if (typeof legacy.customCss === 'string') next.customCss = legacy.customCss;
  return next;
}
