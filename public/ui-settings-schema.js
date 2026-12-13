import { DEFAULT_SHORTCUT_BINDINGS } from './shortcuts.js';

export const DEFAULT_MAX_CONTEXT_DEPTH = 4;
export const DEFAULT_MAX_TOOL_ROUNDS = 100;

export const TOOL_CALLING_MODES = Object.freeze(['enabled', 'disabled']);
export const DEFAULT_TOOL_CALLING = 'enabled';

export function isValidToolCalling(value) {
  return TOOL_CALLING_MODES.includes(value);
}

export const INLINE_MACRO_MODES = Object.freeze(['with-fallbacks', 'without-fallbacks', 'disabled']);
export const DEFAULT_INLINE_MACROS = 'with-fallbacks';

export function isValidInlineMacros(value) {
  return INLINE_MACRO_MODES.includes(value);
}

export const ANIMATION_MODES = Object.freeze(['allow', 'suppress', 'system']);
export const DEFAULT_ANIMATIONS = 'system';

export function isValidAnimations(value) {
  return ANIMATION_MODES.includes(value);
}

export const PREFILL_PROGRESS_MODES = Object.freeze(['off', 'percent', 'full']);
export const DEFAULT_PREFILL_PROGRESS = 'full';

export function isValidPrefillProgress(value) {
  return PREFILL_PROGRESS_MODES.includes(value);
}

export const PORTRAIT_TAB_MODES = Object.freeze(['chat', 'all']);
export const DEFAULT_PORTRAIT_TABS = 'chat';

export function isValidPortraitTabs(value) {
  return PORTRAIT_TAB_MODES.includes(value);
}

export const TOKEN_COUNTING_MODES = Object.freeze(['backend', 'approximate']);
export const DEFAULT_TOKEN_COUNTING = 'backend';

export function isValidTokenCounting(value) {
  return TOKEN_COUNTING_MODES.includes(value);
}

export function resolveFreeze(animations, systemReduceMotion) {
  return animations === 'suppress' || (animations !== 'allow' && systemReduceMotion);
}

export const FONT_SUBSETS = Object.freeze([
  { id: 'latin', label: 'Latin' },
  { id: 'latin-ext', label: 'Latin extended' },
  { id: 'cyrillic', label: 'Cyrillic' },
  { id: 'cyrillic-ext', label: 'Cyrillic extended' },
  { id: 'greek', label: 'Greek' },
  { id: 'greek-ext', label: 'Greek extended' },
  { id: 'vietnamese', label: 'Vietnamese' },
  { id: 'runic', label: 'Runic' },
  { id: 'arabic', label: 'Arabic' },
  { id: 'hebrew', label: 'Hebrew' },
  { id: 'devanagari', label: 'Devanagari' },
  { id: 'thai', label: 'Thai' },
  { id: 'japanese', label: 'Japanese' },
  { id: 'korean', label: 'Korean' },
  { id: 'chinese-simplified', label: 'Chinese simplified' },
  { id: 'chinese-traditional', label: 'Chinese traditional' },
  { id: 'symbols', label: 'Symbols' },
  { id: 'math', label: 'Math' }
]);

const FONT_SUBSET_IDS = new Set(FONT_SUBSETS.map(subset => subset.id));

export const DEFAULT_FONT_SUBSETS = Object.freeze(['latin', 'latin-ext']);

export function isValidFontSubsets(value) {
  if (!Array.isArray(value) || value.length > FONT_SUBSETS.length) return false;
  const seen = new Set();
  for (const id of value) {
    if (!FONT_SUBSET_IDS.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function normalizeFontSubsets(value) {
  if (!Array.isArray(value)) return [...DEFAULT_FONT_SUBSETS];
  const selected = new Set(value);
  return FONT_SUBSETS.map(subset => subset.id).filter(id => selected.has(id));
}

const MAX_FONT_OVERRIDES = 200;
const MAX_FONT_FAMILY_LENGTH = 100;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export function isValidFontOverrides(value) {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > MAX_FONT_OVERRIDES) return false;
  return entries.every(([family, replacement]) => (
    typeof family === 'string'
    && family.length <= MAX_FONT_FAMILY_LENGTH
    && typeof replacement === 'string'
    && replacement.length <= MAX_FONT_FAMILY_LENGTH
    && !CONTROL_CHARACTERS.test(family)
    && !CONTROL_CHARACTERS.test(replacement)
  ));
}

export function normalizeFontOverrides(value) {
  if (!isRecord(value)) return {};
  const result = {};
  let count = 0;
  for (const [family, replacement] of Object.entries(value)) {
    const key = typeof family === 'string' ? family.trim() : '';
    const target = typeof replacement === 'string' ? replacement.trim() : '';
    if (!key || !target) continue;
    if (key.length > MAX_FONT_FAMILY_LENGTH || target.length > MAX_FONT_FAMILY_LENGTH) continue;
    if (CONTROL_CHARACTERS.test(key) || CONTROL_CHARACTERS.test(target)) continue;
    result[key] = target;
    count += 1;
    if (count >= MAX_FONT_OVERRIDES) break;
  }
  return result;
}

export const NUMERIC_UI_SETTINGS = Object.freeze({
  fontScale: { min: 0.8, max: 1.4 },
  chatWidth: { min: 30, max: 80, integer: true },
  minMountedMessages: { min: 5, max: 300, integer: true },
  toastDuration: { min: 1, max: 30 },
  toastAnimation: { min: 40, max: 1000 },
  characterPageSize: { min: 5, max: 25, integer: true },
  maxContextDepth: { min: 1, max: 10, integer: true },
  maxToolRounds: { min: 0, max: 100, integer: true },
  chatboxMaxButtons: { min: 1, max: 10, integer: true },
  messageMaxButtons: { min: 1, max: 10, integer: true },
  archivedChatRetentionDays: { min: 0, max: 30, integer: true }
});


const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const TEXT_STYLE_KEYS = Object.freeze(['plain', 'quoted', 'italic', 'bold', 'code', 'strikethrough']);

export const DEFAULT_TEXT_STYLES = Object.freeze({
  plain: { color: '#e6e9ef', background: '', monospace: false, italic: false, bold: false },
  quoted: { color: '#e18a24', background: '', monospace: false, italic: false, bold: false },
  italic: { color: '#a6a6a6', background: '', monospace: false, italic: true, bold: false },
  bold: { color: '', background: '', monospace: false, italic: false, bold: true },
  code: { color: '', background: '#232a348c', monospace: true, italic: false, bold: false },
  strikethrough: { color: '', background: '', monospace: false, italic: false, bold: false }
});

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseTextColor(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!COLOR.test(text)) return null;
  let hex = text.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    hex = [...hex].map(char => char + char).join('');
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

export function isTextColor(value) {
  return Boolean(parseTextColor(value));
}

export function textColorWithAlpha(hex, alpha) {
  const parsed = parseTextColor(hex);
  if (!parsed) return '';
  const channel = value => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0');
  const base = `#${channel(parsed.r / 255)}${channel(parsed.g / 255)}${channel(parsed.b / 255)}`;
  const opacity = Math.min(1, Math.max(0, Number(alpha)));
  return opacity >= 1 ? base : `${base}${channel(opacity)}`;
}

export function isValidTextStyles(value) {
  if (!isRecord(value)) return false;
  for (const [key, style] of Object.entries(value)) {
    if (!TEXT_STYLE_KEYS.includes(key)) return false;
    if (!isRecord(style)) return false;
    if (style.color !== undefined && (typeof style.color !== 'string' || style.color.length > 64)) return false;
    if (style.background !== undefined && (typeof style.background !== 'string' || style.background.length > 64)) return false;
    for (const prop of ['monospace', 'italic', 'bold']) {
      if (style[prop] !== undefined && typeof style[prop] !== 'boolean') return false;
    }
  }
  return true;
}

export function normalizeTextStyles(value) {
  const source = isRecord(value) ? value : {};
  const result = {};
  for (const key of TEXT_STYLE_KEYS) {
    const fallback = DEFAULT_TEXT_STYLES[key];
    const style = isRecord(source[key]) ? source[key] : {};
    result[key] = {
      color: typeof style.color === 'string' ? style.color : fallback.color,
      background: typeof style.background === 'string' ? style.background : fallback.background,
      monospace: typeof style.monospace === 'boolean' ? style.monospace : fallback.monospace,
      italic: typeof style.italic === 'boolean' ? style.italic : fallback.italic,
      bold: typeof style.bold === 'boolean' ? style.bold : fallback.bold
    };
  }
  return result;
}

export function isValidNumericUiSetting(key, value) {
  const bounds = NUMERIC_UI_SETTINGS[key];
  if (!bounds) return false;
  if (!Number.isFinite(value)) return false;
  if (bounds.integer && !Number.isInteger(value)) return false;
  return value >= bounds.min && value <= bounds.max;
}

export function clampNumericUiSetting(key, value) {
  const bounds = NUMERIC_UI_SETTINGS[key];
  if (!bounds || !Number.isFinite(value)) return undefined;
  return Math.min(bounds.max, Math.max(bounds.min, value));
}

export function normalizeUiSettingValues(value) {
  const source = isRecord(value) ? { ...value } : {};
  for (const key of Object.keys(NUMERIC_UI_SETTINGS)) {
    if (source[key] === '' || source[key] === null) continue;
    const clamped = clampNumericUiSetting(key, Number(source[key]));
    if (clamped !== undefined) source[key] = clamped;
  }
  return source;
}

export const DEFAULT_UI_SETTINGS = Object.freeze({
  fontScale: 1,
  chatWidth: 56,
  minMountedMessages: 120,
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
