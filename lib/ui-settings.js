import { isPlainObject } from './objects.js';
import { ACTION_PLACEMENTS, normalizeActionButtonLayout as normalizeSharedActionButtonLayout } from '../public/extension-core/buttons.js';
import { NUMERIC_UI_SETTINGS, clampNumericUiSetting, isValidNumericUiSetting } from '../public/ui-settings-schema.js';
import { loadSettings, updateSettings } from './settings.js';

const MAX_CUSTOM_CSS_LENGTH = 200000;

export const DEFAULT_UI_SETTINGS = Object.freeze({
  blur: true,
  blurStrength: 12,
  fontScale: 1,
  autoLoadLastChat: true,
  allowImages: true,
  renderChatHtml: true,
  renderNotesHtml: true,
  hideMessageButtons: true,
  reasoningOpenByDefault: true,
  characterPageSize: 20,
  customCss: '',
  personaId: '',
  quoteColor: '#e18a24',
  italicColor: '#a6a6a6',
  actionButtons: { order: [], placements: {} },
  toastDuration: 3.5,
  toastAnimation: 120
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

function validValue(key, value) {
  if (key === 'actionButtons') return validActionButtonLayout(value);
  if (key === 'blur' || key === 'autoLoadLastChat' || key === 'allowImages' || key === 'renderChatHtml' || key === 'renderNotesHtml' || key === 'hideMessageButtons' || key === 'reasoningOpenByDefault') return typeof value === 'boolean';
  if (key in NUMERIC_UI_SETTINGS) return isValidNumericUiSetting(key, value);
  if (key === 'customCss') return typeof value === 'string' && value.length <= MAX_CUSTOM_CSS_LENGTH;
  if (key === 'personaId') return typeof value === 'string' && value.length <= 100;
  if (key === 'quoteColor' || key === 'italicColor') return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  return false;
}

function normalizeUiSettings(value) {
  const settings = { ...DEFAULT_UI_SETTINGS, actionButtons: { order: [], placements: {} } };
  if (!isPlainObject(value)) return settings;

  if (typeof value.blur === 'boolean') settings.blur = value.blur;
  for (const key of Object.keys(NUMERIC_UI_SETTINGS)) {
    const clamped = clampNumericUiSetting(key, value[key]);
    if (clamped !== undefined && (!NUMERIC_UI_SETTINGS[key].integer || Number.isInteger(value[key]))) {
      settings[key] = clamped;
    }
  }
  if (typeof value.autoLoadLastChat === 'boolean') settings.autoLoadLastChat = value.autoLoadLastChat;
  if (typeof value.allowImages === 'boolean') settings.allowImages = value.allowImages;
  if (typeof value.renderChatHtml === 'boolean') settings.renderChatHtml = value.renderChatHtml;
  if (typeof value.renderNotesHtml === 'boolean') settings.renderNotesHtml = value.renderNotesHtml;
  if (typeof value.hideMessageButtons === 'boolean') settings.hideMessageButtons = value.hideMessageButtons;
  if (typeof value.reasoningOpenByDefault === 'boolean') settings.reasoningOpenByDefault = value.reasoningOpenByDefault;
  if (typeof value.customCss === 'string') settings.customCss = value.customCss.slice(0, MAX_CUSTOM_CSS_LENGTH);
  if (typeof value.personaId === 'string') settings.personaId = value.personaId.slice(0, 100);
  if (typeof value.quoteColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.quoteColor)) settings.quoteColor = value.quoteColor.toLowerCase();
  if (typeof value.italicColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.italicColor)) settings.italicColor = value.italicColor.toLowerCase();
  if (value.actionButtons !== undefined) {
    settings.actionButtons = normalizeActionButtonLayout(value.actionButtons);
  }

  return settings;
}

export async function loadUiSettings(user) {
  const settings = await loadSettings(user);
  const stored = isPlainObject(settings.ui);
  return { settings: normalizeUiSettings(stored ? settings.ui : null), stored };
}

export async function saveUiSettings(user, input) {
  if (!isPlainObject(input)) throw new Error('UI settings must be an object');

  const saved = await updateSettings(user, settings => {
    const stored = isPlainObject(settings.ui) ? settings.ui : {};
    const next = { ...stored };

    for (const [key, value] of Object.entries(input)) {
      if (!(key in DEFAULT_UI_SETTINGS)) continue;
      if (!validValue(key, value)) throw new Error(`Invalid UI setting: ${key}`);
      if (key === 'actionButtons') {
        next[key] = normalizeActionButtonLayout(value);
        continue;
      }
      next[key] = key === 'quoteColor' || key === 'italicColor' ? value.toLowerCase() : value;
    }

    settings.ui = next;
  });

  return normalizeUiSettings(isPlainObject(saved.ui) ? saved.ui : null);
}
