import { loadSettings, saveSettings } from './settings.js';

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
  characterPageSize: 20,
  customCss: '',
  personaId: '',
  quoteColor: '#e18a24',
  italicColor: '#a6a6a6',
  messageActionOrder: [],
  toastDuration: 3.5,
  toastAnimation: 120
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

const MESSAGE_ACTION_ID = /^[a-zA-Z0-9._-]+$/;
const MAX_MESSAGE_ACTIONS = 100;

function validMessageActionOrder(value) {
  return Array.isArray(value)
    && value.length <= MAX_MESSAGE_ACTIONS
    && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200 && MESSAGE_ACTION_ID.test(id));
}

function validValue(key, value) {
  if (key === 'messageActionOrder') return validMessageActionOrder(value);
  if (key === 'blur' || key === 'autoLoadLastChat' || key === 'allowImages' || key === 'renderChatHtml' || key === 'renderNotesHtml' || key === 'hideMessageButtons') return typeof value === 'boolean';
  if (key === 'blurStrength') return Number.isFinite(value) && value >= 0 && value <= 30;
  if (key === 'fontScale') return Number.isFinite(value) && value >= 0.8 && value <= 1.4;
  if (key === 'toastDuration') return Number.isFinite(value) && value >= 1 && value <= 30;
  if (key === 'toastAnimation') return Number.isFinite(value) && value >= 40 && value <= 1000;
  if (key === 'characterPageSize') return Number.isInteger(value) && value >= 5 && value <= 200;
  if (key === 'customCss') return typeof value === 'string' && value.length <= MAX_CUSTOM_CSS_LENGTH;
  if (key === 'personaId') return typeof value === 'string' && value.length <= 100;
  if (key === 'quoteColor' || key === 'italicColor') return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  return false;
}

function normalizeUiSettings(value) {
  const settings = { ...DEFAULT_UI_SETTINGS, messageActionOrder: [] };
  if (!isPlainObject(value)) return settings;

  if (typeof value.blur === 'boolean') settings.blur = value.blur;
  if (Number.isFinite(value.blurStrength)) settings.blurStrength = clamp(value.blurStrength, 0, 30);
  if (Number.isFinite(value.fontScale)) settings.fontScale = clamp(value.fontScale, 0.8, 1.4);
  if (Number.isFinite(value.toastDuration)) settings.toastDuration = clamp(value.toastDuration, 1, 30);
  if (Number.isFinite(value.toastAnimation)) settings.toastAnimation = clamp(value.toastAnimation, 40, 1000);
  if (Number.isInteger(value.characterPageSize)) settings.characterPageSize = clamp(value.characterPageSize, 5, 200);
  if (typeof value.autoLoadLastChat === 'boolean') settings.autoLoadLastChat = value.autoLoadLastChat;
  if (typeof value.allowImages === 'boolean') settings.allowImages = value.allowImages;
  if (typeof value.renderChatHtml === 'boolean') settings.renderChatHtml = value.renderChatHtml;
  if (typeof value.renderNotesHtml === 'boolean') settings.renderNotesHtml = value.renderNotesHtml;
  if (typeof value.hideMessageButtons === 'boolean') settings.hideMessageButtons = value.hideMessageButtons;
  if (typeof value.customCss === 'string') settings.customCss = value.customCss.slice(0, MAX_CUSTOM_CSS_LENGTH);
  if (typeof value.personaId === 'string') settings.personaId = value.personaId.slice(0, 100);
  if (typeof value.quoteColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.quoteColor)) settings.quoteColor = value.quoteColor.toLowerCase();
  if (typeof value.italicColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.italicColor)) settings.italicColor = value.italicColor.toLowerCase();
  if (Array.isArray(value.messageActionOrder)) {
    const seen = new Set();
    settings.messageActionOrder = value.messageActionOrder
      .filter(id => typeof id === 'string' && id.length > 0 && id.length <= 200 && MESSAGE_ACTION_ID.test(id))
      .filter(id => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .slice(0, MAX_MESSAGE_ACTIONS);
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

  const settings = await loadSettings(user);
  const stored = isPlainObject(settings.ui) ? settings.ui : {};
  const next = { ...stored };

  for (const [key, value] of Object.entries(input)) {
    if (!(key in DEFAULT_UI_SETTINGS)) continue;
    if (!validValue(key, value)) throw new Error(`Invalid UI setting: ${key}`);
    if (key === 'messageActionOrder') {
      next[key] = [...new Set(value)];
      continue;
    }
    next[key] = key === 'quoteColor' || key === 'italicColor' ? value.toLowerCase() : value;
  }

  settings.ui = next;
  await saveSettings(user, settings);
  return normalizeUiSettings(next);
}
