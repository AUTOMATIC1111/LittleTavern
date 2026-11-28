const MAX_FONT_FAMILY = 80;
const MAX_FONT_DECLARATIONS = 256;
const MAX_UNICODE_RANGE = 4000;

const FONT_FAMILY = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const FONT_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EXTENSION_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const FONT_STYLES = new Set(['normal', 'italic', 'oblique']);
export const FONT_DISPLAYS = new Set(['auto', 'block', 'swap', 'fallback', 'optional']);
export const FONT_WEIGHT = /^(?:[1-9]\d{0,2}|1000)(?:\s+(?:[1-9]\d{0,2}|1000))?$/;
const FONT_SUBSET = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const UNICODE_RANGE = /^[Uu+0-9A-Fa-f?*,\s-]+$/;
const FONT_FORMATS = new Map([
  ['woff2', 'woff2'],
  ['woff', 'woff'],
  ['ttf', 'truetype'],
  ['otf', 'opentype']
]);

function isHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function fontExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    const extension = pathname.split('.').pop().toLowerCase();
    return FONT_FORMATS.has(extension) ? extension : '';
  } catch {
    return '';
  }
}

function fontWeight(value) {
  if (typeof value === 'number' && Number.isInteger(value)) value = String(value);
  if (typeof value !== 'string') return '400';
  const text = value.trim().replace(/\s+/g, ' ');
  if (text === 'normal' || text === 'bold') return text;
  if (!FONT_WEIGHT.test(text)) return '400';
  const parts = text.split(' ');
  if (parts.length === 2) {
    const left = Number(parts[0]);
    const right = Number(parts[1]);
    return left <= right ? `${left} ${right}` : `${right} ${left}`;
  }
  return text;
}

function unicodeRange(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim().slice(0, MAX_UNICODE_RANGE);
  return text && UNICODE_RANGE.test(text) ? text : '';
}

function subsetList(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const subset = item.trim().toLowerCase();
    if (!FONT_SUBSET.test(subset) || seen.has(subset)) continue;
    seen.add(subset);
    result.push(subset);
  }
  return result;
}

function rangeList(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const item of value) {
    const range = unicodeRange(item);
    if (!range || seen.has(range)) continue;
    seen.add(range);
    result.push(range);
  }
  return result;
}

const warned = new Set();

function warnOnce(message) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}

export function fontKey(font) {
  return [
    String(font?.family ?? '').toLowerCase(),
    font?.name ?? '',
    font?.style ?? '',
    font?.weight ?? '',
    font?.display ?? '',
    (font?.subsets ?? []).join(','),
    (font?.unicodeRanges ?? []).join(','),
    font?.url ?? ''
  ].join('|');
}

export function normalizeFontDeclarations(value) {
  if (!Array.isArray(value)) return [];
  const fonts = [];
  const seen = new Set();
  const directNames = new Map();
  for (const entry of value.slice(0, MAX_FONT_DECLARATIONS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const family = typeof entry.family === 'string' ? entry.family.trim().slice(0, MAX_FONT_FAMILY) : '';
    if (!FONT_FAMILY.test(family)) continue;
    const url = typeof entry.url === 'string' ? entry.url.trim() : '';
    if (url && !isHttpsUrl(url)) continue;
    const extension = url ? fontExtension(url) : '';
    if (url && !extension) continue;
    const name = typeof entry.name === 'string' ? entry.name.trim().toLowerCase() : '';
    if (url && !FONT_NAME.test(name)) {
      warnOnce(`Ignoring font "${family}": a direct URL needs a safe local name`);
      continue;
    }
    if (url) {
      const existing = directNames.get(name);
      if (existing && existing !== url) {
        warnOnce(`Ignoring font "${family}": local name "${name}" is already used for another URL`);
        continue;
      }
      directNames.set(name, url);
    }
    const font = {
      family,
      name: url ? name : '',
      style: FONT_STYLES.has(entry.style) ? entry.style : 'normal',
      weight: fontWeight(entry.weight),
      display: FONT_DISPLAYS.has(entry.display) ? entry.display : 'swap',
      subsets: subsetList(entry.subsets),
      unicodeRanges: rangeList(entry.unicodeRanges),
      url,
      extension
    };
    const key = fontKey(font);
    if (seen.has(key)) continue;
    seen.add(key);
    fonts.push(font);
  }
  return fonts;
}

export function dedupeFonts(fonts) {
  const result = [];
  const seen = new Set();
  for (const font of Array.isArray(fonts) ? fonts : []) {
    const key = fontKey(font);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(font);
  }
  return result;
}

export function fontFormat(extension) {
  return FONT_FORMATS.get(extension) ?? '';
}

export function fontFileName(extensionId, font) {
  if (!font?.url || !font?.name || !font?.extension) return '';
  if (!EXTENSION_ID.test(extensionId)) return '';
  return `${extensionId}-${font.name}.${font.extension}`;
}

export function fontFaceCss(entries) {
  const rules = [];
  const seen = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry?.fileName) continue;
    const key = `${String(entry.family ?? '').toLowerCase()}|${entry.fileName}|${entry.style ?? ''}|${entry.weight ?? ''}|${entry.display ?? ''}|${entry.unicodeRange ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const range = entry.unicodeRange ? ` unicode-range: ${entry.unicodeRange};` : '';
    rules.push(`@font-face { font-family: "${entry.family}"; font-style: ${entry.style}; font-weight: ${entry.weight}; font-display: ${entry.display}; src: url("/api/fonts/${entry.fileName}") format("${fontFormat(entry.extension)}");${range} }`);
  }
  return rules.join('\n');
}
