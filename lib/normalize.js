import { isPlainObject } from './objects.js';

export function normalizeUnique(items, normalize, limit = Infinity) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const normalized = normalize(item);
    if (!normalized || seen.has(normalized.name)) continue;
    seen.add(normalized.name);
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

export function normalizeOptionList(options) {
  if (!Array.isArray(options)) return [];
  const result = [];
  for (const option of options) {
    if (isPlainObject(option)) {
      if (option.value === undefined || option.value === null) continue;
      result.push({
        value: option.value,
        label: typeof option.label === 'string' && option.label.trim() ? option.label.trim() : String(option.value)
      });
      continue;
    }
    if (option === undefined || option === null) continue;
    result.push({ value: option, label: String(option) });
  }
  return result;
}
