import { reactive } from 'vue';
import { resolveSettingText } from './setting-help.js';

export const settingsSearchState = reactive({
  query: ''
});

export const settingsSearchItems = reactive([]);

const TEXT_ATTRIBUTES = ['aria-label', 'title', 'placeholder'];
// Skip pin titles and aria labels; otherwise every setting card would match "pin".
const SKIPPED_ATTRIBUTE_ANCESTOR = '.quick-pin';

export function normalizeSettingsSearch(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function settingsSearchTokens(query) {
  const normalized = normalizeSettingsSearch(query);
  return normalized ? normalized.split(' ') : [];
}

export function settingsSearchMatches(text, tokens) {
  if (!tokens || tokens.length === 0) return false;
  const haystack = normalizeSettingsSearch(text);
  if (!haystack) return false;
  return tokens.every(token => haystack.includes(token));
}

export function settingsCardSearchText(element, extra = '') {
  const parts = [extra];
  if (element && typeof element.querySelectorAll === 'function') {
    parts.push(element.textContent || '');
    const nodes = [element, ...element.querySelectorAll('[aria-label], [title], [placeholder]')];
    for (const node of nodes) {
      if (node !== element && typeof node.closest === 'function' && node.closest(SKIPPED_ATTRIBUTE_ANCESTOR)) continue;
      for (const attribute of TEXT_ATTRIBUTES) {
        const value = typeof node.getAttribute === 'function' ? node.getAttribute(attribute) : null;
        if (value) parts.push(value);
      }
    }
  } else if (element && element.textContent) {
    parts.push(element.textContent);
  }
  return normalizeSettingsSearch(parts.filter(Boolean).join(' '));
}

export function settingsPanelSearchText(panel) {
  if (!panel) return '';
  const parts = [panel.label, panel.keywords];
  for (const field of panel.fields || []) {
    parts.push(field.label, field.description, field.hint, field.keywords);
    for (const option of field.options || []) {
      parts.push(option.label, resolveSettingText(option.description), resolveSettingText(option.title));
    }
  }
  return normalizeSettingsSearch(parts.filter(value => typeof value === 'string' && value).join(' '));
}

export function registerSettingsSearchItem(category) {
  settingsSearchItems.push({ category: typeof category === 'string' ? category : '', text: '' });
  return settingsSearchItems[settingsSearchItems.length - 1];
}

export function updateSettingsSearchItem(entry, text) {
  if (!entry || entry.text === text) return;
  entry.text = text;
}

export function unregisterSettingsSearchItem(entry) {
  const index = settingsSearchItems.indexOf(entry);
  if (index !== -1) settingsSearchItems.splice(index, 1);
}

export function matchedSettingsSearchCategories(tokens) {
  const matched = new Set();
  if (!tokens || tokens.length === 0) return matched;
  for (const entry of settingsSearchItems) {
    if (!entry.category || matched.has(entry.category)) continue;
    if (settingsSearchMatches(entry.text, tokens)) matched.add(entry.category);
  }
  return matched;
}
