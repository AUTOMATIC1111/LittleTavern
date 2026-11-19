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
  return { characterId: saved.characterId, name: saved.name };
}

export function writeLastChat(storage, user, characterId, name) {
  writeValue(storage, lastChatStorageKey(user), { characterId, name });
}

export function clearLastChat(storage, user) {
  const key = lastChatStorageKey(user);
  if (!key) return;
  try {
    storage.removeItem(key);
  } catch {}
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
  if (typeof legacy.blur === 'boolean') next.blur = legacy.blur;
  const blurStrength = clampNumericUiSetting('blurStrength', legacy.blurStrength);
  if (blurStrength !== undefined) next.blurStrength = blurStrength;
  const fontScale = clampNumericUiSetting('fontScale', legacy.fontScale);
  if (fontScale !== undefined) next.fontScale = fontScale;
  if (typeof legacy.autoLoadLastChat === 'boolean') next.autoLoadLastChat = legacy.autoLoadLastChat;
  if (typeof legacy.allowImages === 'boolean') next.allowImages = legacy.allowImages;
  if (typeof legacy.hideMessageButtons === 'boolean') next.hideMessageButtons = legacy.hideMessageButtons;
  if (typeof legacy.customCss === 'string') next.customCss = legacy.customCss;
  if (typeof legacy.quoteColor === 'string') next.quoteColor = legacy.quoteColor;
  if (typeof legacy.italicColor === 'string') next.italicColor = legacy.italicColor;
  return next;
}
