import { isPlainObject } from './objects.js';
import { ACTION_PLACEMENTS, normalizeActionButtonLayout as normalizeSharedActionButtonLayout } from '../public/extension-core/buttons.js';
import { TAB_PLACEMENTS, normalizeTabLayout as normalizeSharedTabLayout } from '../public/extension-core/tabs.js';
import { SHORTCUT_COMMANDS, isValidShortcutMap, normalizeShortcuts } from '../public/shortcuts.js';
import { clampNumericUiSetting, DEFAULT_UI_SETTINGS, isValidFontOverrides, isValidFontSubsets, isValidTextStyles, normalizeFontOverrides, normalizeFontSubsets, normalizeTextStyles } from '../public/ui-settings-schema.js';
import { CORE_SETTINGS, isValidCoreSettingValue } from '../public/settings.js';
import { listExtensionShortcutCommands } from './extensions.js';
import { loadSettings, updateSettings } from './settings.js';

export { DEFAULT_UI_SETTINGS };

const MAX_CUSTOM_CSS_LENGTH = 200000;

const ACTION_ID = /^[a-zA-Z0-9._-]+$/;
const MAX_ACTION_BUTTONS = 200;

function validActionId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 200 && ACTION_ID.test(id);
}

function validActionButtonLayout(value) {
  if (!isPlainObject(value) || !Array.isArray(value.order) || !isPlainObject(value.placements)) return false;
  if (value.order.length > MAX_ACTION_BUTTONS) return false;
  if (!value.order.every(validActionId)) return false;
  const placements = Object.entries(value.placements);
  if (placements.length > MAX_ACTION_BUTTONS) return false;
  return placements.every(([id, placement]) => validActionId(id) && ACTION_PLACEMENTS.has(placement));
}

function normalizeActionButtonLayout(value) {
  const layout = normalizeSharedActionButtonLayout(value, validActionId);
  return { order: layout.order.slice(0, MAX_ACTION_BUTTONS), placements: layout.placements };
}

const MAX_TABS = 200;

function validTabLayout(value) {
  if (!isPlainObject(value) || !Array.isArray(value.order) || !isPlainObject(value.placements)) return false;
  if (value.order.length > MAX_TABS) return false;
  if (!value.order.every(validActionId)) return false;
  const placements = Object.entries(value.placements);
  if (placements.length > MAX_TABS) return false;
  return placements.every(([id, placement]) => validActionId(id) && TAB_PLACEMENTS.has(placement));
}

function normalizeTabLayout(value) {
  const layout = normalizeSharedTabLayout(value, validActionId);
  return { order: layout.order.slice(0, MAX_TABS), placements: layout.placements };
}

const MAX_QUICK_SETTINGS = 100;
const MAX_QUICK_SETTING_ID = 200;

function validQuickSettingId(id) {
  return typeof id === 'string'
    && id.length > 0
    && id.length <= MAX_QUICK_SETTING_ID
    && !/[\u0000-\u001f\u007f]/.test(id);
}

function validQuickSettings(value) {
  if (!Array.isArray(value) || value.length > MAX_QUICK_SETTINGS) return false;
  const seen = new Set();
  for (const id of value) {
    if (!validQuickSettingId(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function normalizeQuickSettings(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const id of value) {
    if (!validQuickSettingId(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result.slice(0, MAX_QUICK_SETTINGS);
}

async function shortcutCommands() {
  const extensionCommands = await listExtensionShortcutCommands();
  return [...SHORTCUT_COMMANDS, ...extensionCommands];
}

function validValue(key, value, commands = SHORTCUT_COMMANDS) {
  if (key === 'quickSettings') return validQuickSettings(value);
  if (key === 'shortcuts') return isValidShortcutMap(value, undefined, commands);
  if (key === 'actionButtons') return validActionButtonLayout(value);
  if (key === 'tabs') return validTabLayout(value);
  if (key === 'textStyles') return isValidTextStyles(value);
  if (key === 'fontSubsets') return isValidFontSubsets(value);
  if (key === 'fontOverrides') return isValidFontOverrides(value);
  if (key === 'customCss') return typeof value === 'string' && value.length <= MAX_CUSTOM_CSS_LENGTH;
  if (key === 'personaId') return typeof value === 'string' && value.length <= 100;
  if (key === 'imagegenProfile') return typeof value === 'string' && value.length <= 100;
  return isValidCoreSettingValue(key, value);
}

export function normalizeUiSettings(value, commands = SHORTCUT_COMMANDS) {
  const source = isPlainObject(value) ? value : null;
  const settings = {
    ...DEFAULT_UI_SETTINGS,
    actionButtons: { order: [], placements: {} },
    tabs: { order: [], placements: {} },
    quickSettings: [],
    fontOverrides: {}
  };
  settings.shortcuts = normalizeShortcuts(source ? source.shortcuts : null, undefined, commands);
  if (!source) return settings;

  for (const field of CORE_SETTINGS) {
    const raw = value[field.path];
    if (field.type === 'number' || field.type === 'integer') {
      const clamped = clampNumericUiSetting(field.path, raw);
      if (clamped !== undefined && (field.type !== 'integer' || Number.isInteger(raw))) {
        settings[field.path] = clamped;
      }
    } else if (isValidCoreSettingValue(field.path, raw)) {
      settings[field.path] = raw;
    }
  }
  if (typeof value.cardImportShowSummary === 'boolean') {
    settings.cardImportShowSummary = value.cardImportShowSummary ? 'warnings' : 'never';
  }
  if (value.textStyles !== undefined) settings.textStyles = normalizeTextStyles(value.textStyles);
  if (value.fontSubsets !== undefined) settings.fontSubsets = normalizeFontSubsets(value.fontSubsets);
  if (value.fontOverrides !== undefined) settings.fontOverrides = normalizeFontOverrides(value.fontOverrides);
  if (typeof value.customCss === 'string') settings.customCss = value.customCss.slice(0, MAX_CUSTOM_CSS_LENGTH);
  if (typeof value.personaId === 'string') settings.personaId = value.personaId.slice(0, 100);
  if (typeof value.imagegenProfile === 'string') settings.imagegenProfile = value.imagegenProfile.slice(0, 100);
  if (value.actionButtons !== undefined) {
    settings.actionButtons = normalizeActionButtonLayout(value.actionButtons);
  }
  if (value.tabs !== undefined) {
    settings.tabs = normalizeTabLayout(value.tabs);
  }
  if (value.quickSettings !== undefined) {
    settings.quickSettings = normalizeQuickSettings(value.quickSettings);
  }

  return settings;
}

export async function loadUiSettingsValues(user) {
  const settings = await loadSettings(user);
  return normalizeUiSettings(isPlainObject(settings.ui) ? settings.ui : null);
}

export async function loadUiSettings(user) {
  const [settings, commands] = await Promise.all([loadSettings(user), shortcutCommands()]);
  const stored = isPlainObject(settings.ui);
  return { settings: normalizeUiSettings(stored ? settings.ui : null, commands), stored };
}

export async function saveUiSettings(user, input) {
  if (!isPlainObject(input)) throw new Error('UI settings must be an object');
  const commands = await shortcutCommands();

  const saved = await updateSettings(user, settings => {
    const stored = isPlainObject(settings.ui) ? settings.ui : {};
    const next = { ...stored };

    for (const [key, value] of Object.entries(input)) {
      if (!(key in DEFAULT_UI_SETTINGS)) continue;
      if (!validValue(key, value, commands)) throw new Error(`Invalid UI setting: ${key}`);
      if (key === 'actionButtons') {
        next[key] = normalizeActionButtonLayout(value);
        continue;
      }
      if (key === 'tabs') {
        next[key] = normalizeTabLayout(value);
        continue;
      }
      if (key === 'quickSettings') {
        next[key] = normalizeQuickSettings(value);
        continue;
      }
      if (key === 'shortcuts') {
        next[key] = normalizeShortcuts(value, undefined, commands);
        continue;
      }
      if (key === 'textStyles') {
        next[key] = normalizeTextStyles(value);
        continue;
      }
      if (key === 'fontOverrides') {
        next[key] = normalizeFontOverrides(value);
        continue;
      }
      next[key] = value;
    }

    settings.ui = next;
  });

  return normalizeUiSettings(isPlainObject(saved.ui) ? saved.ui : null, commands);
}
