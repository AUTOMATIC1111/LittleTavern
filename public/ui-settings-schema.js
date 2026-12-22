import { CORE_SETTINGS, coreSettingByPath } from './settings.js';
import { DEFAULT_SHORTCUT_BINDINGS } from './shortcuts.js';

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

export function clampNumericUiSetting(key, value) {
  const field = coreSettingByPath(key);
  if (!field || (field.type !== 'number' && field.type !== 'integer') || !Number.isFinite(value)) return undefined;
  return Math.min(field.max, Math.max(field.min, value));
}

export function normalizeUiSettingValues(value) {
  const source = isRecord(value) ? { ...value } : {};
  for (const field of CORE_SETTINGS) {
    if (field.type !== 'number' && field.type !== 'integer') continue;
    if (source[field.path] === '' || source[field.path] === null) continue;
    const clamped = clampNumericUiSetting(field.path, Number(source[field.path]));
    if (clamped !== undefined) source[field.path] = clamped;
  }
  return source;
}

const coreDefaults = {};
for (const field of CORE_SETTINGS) {
  coreDefaults[field.path] = field.default;
}

export const DEFAULT_UI_SETTINGS = Object.freeze({
  ...coreDefaults,
  textStyles: normalizeTextStyles(null),
  fontSubsets: [...DEFAULT_FONT_SUBSETS],
  fontOverrides: {},
  customCss: '',
  personaId: '',
  imagegenProfile: '',
  actionButtons: { order: [], placements: {} },
  tabs: { order: [], placements: {} },
  quickSettings: [],
  shortcuts: { ...DEFAULT_SHORTCUT_BINDINGS }
});
