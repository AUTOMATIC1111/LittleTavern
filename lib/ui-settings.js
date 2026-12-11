import { isPlainObject } from './objects.js';
import { ACTION_PLACEMENTS, normalizeActionButtonLayout as normalizeSharedActionButtonLayout } from '../public/extension-core/buttons.js';
import { DEFAULT_SHORTCUT_BINDINGS, SHORTCUT_COMMANDS, isValidShortcutMap, normalizeShortcuts } from '../public/shortcuts.js';
import { NUMERIC_UI_SETTINGS, DEFAULT_FONT_SUBSETS, DEFAULT_MAX_CONTEXT_DEPTH, DEFAULT_MAX_TOOL_ROUNDS, DEFAULT_ANIMATIONS, DEFAULT_PORTRAIT_TABS, DEFAULT_PREFILL_PROGRESS, DEFAULT_TOKEN_COUNTING, DEFAULT_TOOL_CALLING, DEFAULT_INLINE_MACROS, clampNumericUiSetting, isValidAnimations, isValidFontOverrides, isValidFontSubsets, isValidInlineMacros, isValidNumericUiSetting, isValidPortraitTabs, isValidPrefillProgress, isValidTextStyles, isValidTokenCounting, isValidToolCalling, normalizeFontOverrides, normalizeFontSubsets, normalizeTextStyles } from '../public/ui-settings-schema.js';
import { listExtensionShortcutCommands } from './extensions.js';
import { loadSettings, updateSettings } from './settings.js';

const MAX_CUSTOM_CSS_LENGTH = 200000;

export const DEFAULT_UI_SETTINGS = Object.freeze({
  fontScale: 1,
  chatWidth: 56,
  autoLoadLastChat: true,
  allowImages: true,
  chatSearchMode: 'latest',
  portraitTabs: DEFAULT_PORTRAIT_TABS,
  renderChatHtml: true,
  renderNotesHtml: true,
  hideMessageButtons: true,
  lorebooksEnabled: true,
  allowDisruptiveContext: false,
  maxContextDepth: DEFAULT_MAX_CONTEXT_DEPTH,
  maxToolRounds: DEFAULT_MAX_TOOL_ROUNDS,
  toolCalling: DEFAULT_TOOL_CALLING,
  inlineMacros: DEFAULT_INLINE_MACROS,
  tokenCounting: DEFAULT_TOKEN_COUNTING,
  chatboxMaxButtons: 4,
  messageMaxButtons: 10,
  reasoningMode: 'streaming',
  prefillProgress: DEFAULT_PREFILL_PROGRESS,
  textStyles: normalizeTextStyles(null),
  fontSubsets: [...DEFAULT_FONT_SUBSETS],
  fontOverrides: {},
  characterPageSize: 20,
  archivedChatRetentionDays: 7,
  customCss: '',
  personaId: '',
  imagegenProfile: '',
  actionButtons: { order: [], placements: {} },
  toastDuration: 3.5,
  toastAnimation: 120,
  animations: DEFAULT_ANIMATIONS,
  quickSettings: [],
  shortcuts: { ...DEFAULT_SHORTCUT_BINDINGS }
});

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

const REASONING_MODES = new Set(['hidden', 'streaming', 'always']);
const CHAT_SEARCH_MODES = new Set(['latest', 'full']);
const BOOLEAN_UI_SETTINGS = ['autoLoadLastChat', 'allowImages', 'renderChatHtml', 'renderNotesHtml', 'hideMessageButtons', 'lorebooksEnabled', 'allowDisruptiveContext'];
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
  if (key === 'textStyles') return isValidTextStyles(value);
  if (key === 'fontSubsets') return isValidFontSubsets(value);
  if (key === 'fontOverrides') return isValidFontOverrides(value);
  if (key === 'reasoningMode') return REASONING_MODES.has(value);
  if (key === 'prefillProgress') return isValidPrefillProgress(value);
  if (key === 'chatSearchMode') return CHAT_SEARCH_MODES.has(value);
  if (key === 'portraitTabs') return isValidPortraitTabs(value);
  if (key === 'tokenCounting') return isValidTokenCounting(value);
  if (key === 'toolCalling') return isValidToolCalling(value);
  if (key === 'inlineMacros') return isValidInlineMacros(value);
  if (key === 'animations') return isValidAnimations(value);
  if (BOOLEAN_UI_SETTINGS.includes(key)) return typeof value === 'boolean';
  if (key in NUMERIC_UI_SETTINGS) return isValidNumericUiSetting(key, value);
  if (key === 'customCss') return typeof value === 'string' && value.length <= MAX_CUSTOM_CSS_LENGTH;
  if (key === 'personaId') return typeof value === 'string' && value.length <= 100;
  if (key === 'imagegenProfile') return typeof value === 'string' && value.length <= 100;
  return false;
}

export function normalizeUiSettings(value, commands = SHORTCUT_COMMANDS) {
  const source = isPlainObject(value) ? value : null;
  const settings = {
    ...DEFAULT_UI_SETTINGS,
    actionButtons: { order: [], placements: {} },
    quickSettings: [],
    fontOverrides: {}
  };
  settings.shortcuts = normalizeShortcuts(source ? source.shortcuts : null, undefined, commands);
  if (!source) return settings;

  for (const key of Object.keys(NUMERIC_UI_SETTINGS)) {
    const clamped = clampNumericUiSetting(key, value[key]);
    if (clamped !== undefined && (!NUMERIC_UI_SETTINGS[key].integer || Number.isInteger(value[key]))) {
      settings[key] = clamped;
    }
  }
  for (const key of BOOLEAN_UI_SETTINGS) {
    if (typeof value[key] === 'boolean') settings[key] = value[key];
  }
  if (REASONING_MODES.has(value.reasoningMode)) settings.reasoningMode = value.reasoningMode;
  if (isValidPrefillProgress(value.prefillProgress)) settings.prefillProgress = value.prefillProgress;
  if (CHAT_SEARCH_MODES.has(value.chatSearchMode)) settings.chatSearchMode = value.chatSearchMode;
  if (isValidPortraitTabs(value.portraitTabs)) settings.portraitTabs = value.portraitTabs;
  if (isValidTokenCounting(value.tokenCounting)) settings.tokenCounting = value.tokenCounting;
  if (isValidToolCalling(value.toolCalling)) settings.toolCalling = value.toolCalling;
  if (isValidInlineMacros(value.inlineMacros)) settings.inlineMacros = value.inlineMacros;
  if (isValidAnimations(value.animations)) settings.animations = value.animations;
  if (value.textStyles !== undefined) settings.textStyles = normalizeTextStyles(value.textStyles);
  if (value.fontSubsets !== undefined) settings.fontSubsets = normalizeFontSubsets(value.fontSubsets);
  if (value.fontOverrides !== undefined) settings.fontOverrides = normalizeFontOverrides(value.fontOverrides);
  if (typeof value.customCss === 'string') settings.customCss = value.customCss.slice(0, MAX_CUSTOM_CSS_LENGTH);
  if (typeof value.personaId === 'string') settings.personaId = value.personaId.slice(0, 100);
  if (typeof value.imagegenProfile === 'string') settings.imagegenProfile = value.imagegenProfile.slice(0, 100);
  if (value.actionButtons !== undefined) {
    settings.actionButtons = normalizeActionButtonLayout(value.actionButtons);
  }
  if (value.quickSettings !== undefined) {
    settings.quickSettings = normalizeQuickSettings(value.quickSettings);
  }

  return settings;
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
