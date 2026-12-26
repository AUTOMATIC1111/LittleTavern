import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CACHE_ROOT, assetDownloadsDisabled, clearFontAssetState, ensureFontAsset, holdFontDownloads, isHttpsUrl } from './asset-cache.js';
import { writeAtomicFile } from './atomic.js';
import { listFontDeclarations } from './extensions.js';
import { FONT_DISPLAYS, FONT_STYLES, FONT_WEIGHT, UNICODE_RANGE, fontFaceCss, fontFileName } from './fonts.js';
import { loadUiSettings } from './ui-settings.js';
import { DEFAULT_FONT_SUBSETS, FONT_SUBSETS } from '../public/ui-settings-schema.js';

const FONT_ROOT = path.join(CACHE_ROOT, 'fonts');
const CSS_ROOT = path.join(FONT_ROOT, 'css');
const GOOGLE_CSS = 'https://fonts.googleapis.com/css2';
const GOOGLE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const FETCH_TIMEOUT_MS = 15000;
const RETRY_AFTER_MS = 60000;
const FONT_SUBSET_RANGES = {
  japanese: ['U+3000-30FF', 'U+31F0-31FF', 'U+3400-4DBF', 'U+4E00-9FFF', 'U+20000-2FA1F', 'U+FF00-FFEF'],
  korean: ['U+1100-11FF', 'U+3130-318F', 'U+A960-A97F', 'U+AC00-D7AF', 'U+3400-4DBF', 'U+4E00-9FFF', 'U+20000-2FA1F'],
  'chinese-simplified': ['U+3400-4DBF', 'U+4E00-9FFF', 'U+20000-2FA1F'],
  'chinese-traditional': ['U+3400-4DBF', 'U+4E00-9FFF', 'U+20000-2FA1F']
};
const FONT_SUBSET_IDS = new Set(FONT_SUBSETS.map(subset => subset.id));

const cssCache = new Map();
const familyRequests = new Map();
const familyFailures = new Map();
const familyFetchQueue = [];
const fontFiles = new Map();
const missingLog = new Set();

let metadataLoaded = false;
let metadataPromise = null;
let startPromise = null;
let activeFamilyFetches = 0;
let cacheReset = null;

function familyKey(family) {
  const slug = String(family)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'font';
  const hash = createHash('sha256').update(String(family)).digest('hex').slice(0, 8);
  return `${slug}-${hash}`;
}

function slug(value, limit = 48) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, limit) || 'value';
}

function weightRange(value) {
  const text = String(value ?? '').trim();
  if (text === 'normal') return [400, 400];
  if (text === 'bold') return [700, 700];
  const parts = text.split(/\s+/).map(Number).filter(Number.isFinite);
  if (parts.length === 0) return [400, 400];
  if (parts.length === 1) return [parts[0], parts[0]];
  return [Math.min(parts[0], parts[1]), Math.max(parts[0], parts[1])];
}

function weightAxisValues(values) {
  if (values.length === 0) return [];
  const ranges = values.map(weightRange);
  if (ranges.some(([start, end]) => start !== end)) {
    const start = Math.min(...ranges.map(([value]) => value));
    const end = Math.max(...ranges.map(([, value]) => value));
    return [`${start}..${end}`];
  }
  return [...new Set(ranges.map(([start]) => String(start)))]
    .sort((left, right) => Number(left) - Number(right));
}

function styleMatches(declared, block) {
  if (declared === 'oblique') return block === 'italic' || block === 'oblique';
  return declared === block;
}

function weightMatches(declared, block) {
  const [leftStart, leftEnd] = weightRange(declared);
  const [rightStart, rightEnd] = weightRange(block);
  return leftStart <= rightEnd && rightStart <= leftEnd;
}

export function buildGoogleCssUrl(family, declarations) {
  const normal = [];
  const italic = [];
  for (const declaration of declarations) {
    (declaration.style === 'normal' ? normal : italic).push(declaration.weight);
  }
  const normalWeights = weightAxisValues(normal);
  const italicWeights = weightAxisValues(italic);
  // Google Fonts CSS2 family names are case-sensitive; do not lowercase or merge family groups to save requests.
  const familyPart = encodeURIComponent(family).replace(/%20/g, '+');
  let axes = '';
  if (italicWeights.length > 0) {
    const pairs = [
      ...normalWeights.map(weight => `0,${weight}`),
      ...italicWeights.map(weight => `1,${weight}`)
    ];
    axes = `:ital,wght@${pairs.join(';')}`;
  } else {
    axes = `:wght@${normalWeights.join(';')}`;
  }
  return `${GOOGLE_CSS}?family=${familyPart}${axes}&display=swap`;
}

function cssValue(body, property) {
  const match = body.match(new RegExp(`${property}:\\s*([^;}]+)(?:;|}|$)`));
  return match ? match[1].trim() : '';
}

function cssUrl(body) {
  const match = body.match(/url\(\s*(?:'([^']+)'|"([^"]+)"|([^)]+))\s*\)/);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

function urlExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    return pathname.split('.').pop().toLowerCase();
  } catch {
    return '';
  }
}

export function parseGoogleFontCss(css, family) {
  const blocks = [];
  const parts = String(css ?? '').split(/\/\*\s*([^*]+?)\s*\*\//);
  const chunks = [];
  if (parts[0] && parts[0].trim()) chunks.push(['', parts[0]]);
  for (let index = 1; index < parts.length; index += 2) {
    chunks.push([parts[index].trim(), parts[index + 1] || '']);
  }
  for (const [subset, body] of chunks) {
    for (const match of body.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
      const block = match[1];
      const blockFamily = cssValue(block, 'font-family').replace(/^['"]|['"]$/g, '');
      if (blockFamily.toLowerCase() !== family.toLowerCase()) continue;
      const url = cssUrl(block);
      if (!isHttpsUrl(url)) continue;
      const extension = urlExtension(url);
      if (!url || !['woff2', 'woff', 'ttf', 'otf'].includes(extension)) continue;
      const style = cssValue(block, 'font-style') || 'normal';
      const weight = cssValue(block, 'font-weight') || '400';
      const display = cssValue(block, 'font-display') || 'swap';
      const unicodeRange = cssValue(block, 'unicode-range');
      blocks.push({
        subset,
        family: blockFamily,
        style: FONT_STYLES.has(style) ? style : 'normal',
        weight: FONT_WEIGHT.test(weight) ? weight : '400',
        display: FONT_DISPLAYS.has(display) ? display : 'swap',
        unicodeRange: UNICODE_RANGE.test(unicodeRange) ? unicodeRange : '',
        url,
        extension
      });
    }
  }
  return blocks;
}

function metadataPath(family) {
  return path.join(CSS_ROOT, `${familyKey(family)}.json`);
}

async function loadMetadata() {
  let entries;
  try {
    entries = await fs.readdir(CSS_ROOT, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await fs.readFile(path.join(CSS_ROOT, entry.name), 'utf8'));
      if (typeof data?.family !== 'string' || !Array.isArray(data.blocks)) continue;
      cssCache.set(familyKey(data.family), data);
    } catch {
      // Ignore a corrupt metadata file. It will be fetched again.
    }
  }
}

async function loadMetadataOnce() {
  if (cacheReset) await cacheReset;
  if (metadataLoaded) return;
  if (!metadataPromise) {
    metadataPromise = loadMetadata()
      .then(() => {
        metadataLoaded = true;
      })
      .finally(() => {
        metadataPromise = null;
      });
  }
  await metadataPromise;
}

async function fetchFamilyCss(family, declarations) {
  if (cacheReset) await cacheReset;
  const key = familyKey(family);
  const cssUrlValue = buildGoogleCssUrl(family, declarations);
  const requestKey = `${key}|${cssUrlValue}`;
  const cached = cssCache.get(key);
  if (cached && cached.cssUrl === cssUrlValue) return cached;
  if (assetDownloadsDisabled()) return cached || null;
  const existing = familyRequests.get(requestKey);
  if (existing) {
    const data = await existing;
    if (!cached || data?.cssUrl === cssUrlValue) return data;
  }
  const failure = familyFailures.get(requestKey);
  if (failure && failure.until > Date.now()) return cached || null;

  const task = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await fetch(cssUrlValue, {
        signal: controller.signal,
        headers: { 'user-agent': GOOGLE_UA }
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blocks = parseGoogleFontCss(await response.text(), family);
      if (blocks.length === 0) throw new Error('no font-face blocks found');
      const data = {
        version: 1,
        family,
        cssUrl: cssUrlValue,
        fetchedAt: Date.now(),
        blocks
      };
      await writeAtomicFile(metadataPath(family), `${JSON.stringify(data, null, 2)}\n`);
      cssCache.set(key, data);
      familyFailures.delete(requestKey);
      return data;
    } catch (error) {
      const message = error?.name === 'AbortError' ? 'timed out' : error.message;
      console.error(`Failed to resolve font family ${family}: ${message}`);
      familyFailures.set(requestKey, { until: Date.now() + RETRY_AFTER_MS });
      return cached || null;
    } finally {
      clearTimeout(timer);
    }
  })();
  familyRequests.set(requestKey, task);
  try {
    return await task;
  } finally {
    familyRequests.delete(requestKey);
  }
}

function drainFamilyQueue() {
  while (activeFamilyFetches < 4 && familyFetchQueue.length > 0) {
    const task = familyFetchQueue.shift();
    activeFamilyFetches += 1;
    fetchFamilyCss(task.family, task.declarations)
      .then(task.resolve, task.reject)
      .finally(() => {
        activeFamilyFetches -= 1;
        drainFamilyQueue();
      });
  }
}

function queueFamilyFetch(family, declarations) {
  return new Promise((resolve, reject) => {
    familyFetchQueue.push({ family, declarations, resolve, reject });
    drainFamilyQueue();
  });
}

function fontAliases(overrides) {
  const aliases = new Map();
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return aliases;
  for (const [family, replacement] of Object.entries(overrides)) {
    const key = String(family ?? '').trim().toLowerCase();
    const target = String(replacement ?? '').trim();
    if (!key || !target || key === target.toLowerCase()) continue;
    aliases.set(key, target);
  }
  return aliases;
}

function mergeDeclarations(fonts) {
  const families = new Map();
  for (const font of Array.isArray(fonts) ? fonts : []) {
    let group = families.get(font.family);
    if (!group) {
      group = { family: font.family, declarations: [] };
      families.set(font.family, group);
    }
    const key = font.url
      ? `${font.style}|${font.weight}|${font.url}|${font.extensionId}:${font.name}`
      : `${font.style}|${font.weight}|${font.url}`;
    let declaration = group.declarations.find(item => item.key === key);
    if (!declaration) {
      declaration = {
        key,
        family: font.family,
        name: font.name,
        extensionId: font.extensionId,
        style: font.style,
        weight: font.weight,
        display: font.display,
        subsets: new Set(),
        unicodeRanges: new Set(),
        url: font.url,
        extension: font.extension
      };
      group.declarations.push(declaration);
    }
    for (const subset of font.subsets) declaration.subsets.add(subset);
    for (const range of font.unicodeRanges) declaration.unicodeRanges.add(range);
  }
  return families;
}

export function googleFontFileName(family, style, weight, subset, url, extension) {
  const familyPart = `${slug(family, 40)}-${createHash('sha256').update(family).digest('hex').slice(0, 6)}`;
  const weightPart = String(weight).trim().replace(/\s+/g, '-');
  const urlPart = createHash('sha256').update(String(url ?? '')).digest('hex').slice(0, 8);
  return `${familyPart}-${slug(weightPart, 16)}-${slug(style, 12)}-${slug(subset, 40)}-${urlPart}.${extension}`;
}

function addEntry(entries, data) {
  const fileFamily = data.fileFamily || data.family;
  const fileName = data.fileName || googleFontFileName(fileFamily, data.style, data.weight, data.subset, data.url, data.extension);
  const key = `${String(data.family ?? '').toLowerCase()}|${fileName}|${data.style}|${data.weight}|${data.display}|${data.unicodeRange || ''}`;
  if (entries.has(key)) return;
  entries.set(key, { ...data, fileName });
}

function parseRangePart(value) {
  const match = /^U\+([0-9A-Fa-f?]{1,6})(?:-([0-9A-Fa-f?]{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  const expand = (text, fill) => parseInt(text.replace(/\?/g, fill), 16);
  if (!match[1]) return null;
  const start = expand(match[1], '0');
  const end = expand(match[2] || match[1], 'F');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return [Math.min(start, end), Math.max(start, end)];
}

function rangeParts(value) {
  return String(value ?? '')
    .split(',')
    .map(parseRangePart)
    .filter(Boolean);
}

export function rangesIntersect(requiredRanges, blockRange) {
  const ranges = requiredRanges instanceof Set || Array.isArray(requiredRanges) ? [...requiredRanges] : [];
  if (ranges.length === 0) return false;
  const blockParts = rangeParts(blockRange);
  if (blockParts.length === 0) return true;
  for (const range of ranges) {
    for (const required of rangeParts(range)) {
      for (const block of blockParts) {
        if (required[0] <= block[1] && block[0] <= required[1]) return true;
      }
    }
  }
  return false;
}

export function matchesFontSubset(requested, block) {
  if (requested.has(block.subset)) return true;
  // Blocks with no unicode range and no known subset id (empty or fallback comment) apply to any requested set.
  if (!block.unicodeRange && (!block.subset || !FONT_SUBSET_IDS.has(block.subset))) {
    return requested.size > 0;
  }
  for (const subset of requested) {
    const ranges = FONT_SUBSET_RANGES[subset];
    if (ranges && rangesIntersect(ranges, block.unicodeRange)) return true;
  }
  return false;
}

function logMissing(family, detail) {
  const key = `${family}:${detail}`;
  if (missingLog.has(key)) return;
  missingLog.add(key);
  console.warn(`Missing font subset for ${family}: ${detail}`);
}

const CUSTOM_FAMILY = /^[^\r\n{};<>]{1,100}$/;

function customFamilyDeclarations(families) {
  const unique = new Map();
  for (const value of Array.isArray(families) ? families : []) {
    if (typeof value !== 'string') continue;
    const family = value.trim();
    if (!family || !CUSTOM_FAMILY.test(family)) continue;
    const key = family.toLowerCase();
    if (unique.has(key)) continue;
    unique.set(key, family);
    if (unique.size >= 16) break;
  }
  return [...unique.values()].flatMap(family => [
    { family, style: 'normal', weight: '400' },
    { family, style: 'normal', weight: '700' },
    { family, style: 'italic', weight: '400' }
  ]).map(declaration => ({
    ...declaration,
    display: 'swap',
    subsets: [],
    unicodeRanges: [],
    url: '',
    extension: ''
  }));
}

export async function fontCssForFamilies(families, subsets = DEFAULT_FONT_SUBSETS) {
  const declarations = customFamilyDeclarations(families);
  if (declarations.length === 0) return '';
  await loadMetadataOnce();
  const groups = mergeDeclarations(declarations);
  const entries = await buildEntries(groups, new Set(subsets), { resolve: true });
  rememberEntries(entries);
  startDownloads(entries);
  return fontFaceCss(entries);
}

const ALIAS_DECLARATIONS = [
  { style: 'normal', weight: '400', display: 'swap' },
  { style: 'normal', weight: '700', display: 'swap' },
  { style: 'italic', weight: '400', display: 'swap' }
];

async function buildEntries(groups, userSubsets, options = {}) {
  const entries = new Map();
  const resolve = options.resolve !== false;
  const aliases = options.aliases instanceof Map ? options.aliases : new Map();
  for (const group of groups.values()) {
    const alias = aliases.get(group.family.toLowerCase()) || '';
    if (alias) {
      const desiredUrl = buildGoogleCssUrl(alias, ALIAS_DECLARATIONS);
      const metadata = resolve ? await queueFamilyFetch(alias, ALIAS_DECLARATIONS) : cssCache.get(familyKey(alias));
      if (!metadata) {
        if (resolve) console.warn(`Font family ${alias} is not resolved yet, using fallback fonts.`);
        else queueFamilyFetch(alias, ALIAS_DECLARATIONS).catch(() => {});
        continue;
      }
      if (!resolve && metadata.cssUrl !== desiredUrl) {
        queueFamilyFetch(alias, ALIAS_DECLARATIONS).catch(() => {});
      }
      const requested = new Set(userSubsets);
      for (const block of metadata.blocks) {
        if (!matchesFontSubset(requested, block)) continue;
        addEntry(entries, {
          family: group.family,
          fileFamily: block.family,
          style: block.style,
          weight: block.weight,
          display: block.display,
          url: block.url,
          unicodeRange: block.unicodeRange,
          subset: block.subset,
          extension: block.extension
        });
      }
      continue;
    }

    const google = group.declarations.filter(declaration => !declaration.url);
    if (google.length > 0) {
      const desiredUrl = buildGoogleCssUrl(group.family, google);
      const metadata = resolve ? await queueFamilyFetch(group.family, google) : cssCache.get(familyKey(group.family));
      if (!metadata) {
        if (resolve) console.warn(`Font family ${group.family} is not resolved yet, using fallback fonts.`);
        else queueFamilyFetch(group.family, google).catch(() => {});
        continue;
      }
      if (!resolve && metadata.cssUrl !== desiredUrl) {
        queueFamilyFetch(group.family, google).catch(() => {});
      }
      for (const declaration of google) {
        const requested = new Set([...userSubsets, ...declaration.subsets]);
        const blocks = metadata.blocks.filter(block => (
          styleMatches(declaration.style, block.style) && weightMatches(declaration.weight, block.weight)
        ));
        let matched = 0;
        for (const block of blocks) {
          if (matchesFontSubset(requested, block) || rangesIntersect(declaration.unicodeRanges, block.unicodeRange)) {
            addEntry(entries, {
              family: block.family,
              style: block.style,
              weight: block.weight,
              display: block.display || declaration.display,
              url: block.url,
              unicodeRange: block.unicodeRange,
              subset: block.subset,
              extension: block.extension
            });
            matched += 1;
          }
        }
        if (matched === 0 && (declaration.subsets.size > 0 || declaration.unicodeRanges.size > 0)) {
          logMissing(declaration.family, [...declaration.subsets, ...declaration.unicodeRanges].join(', '));
        }
      }
    }

    for (const declaration of group.declarations.filter(item => item.url)) {
      const fileName = fontFileName(declaration.extensionId, declaration);
      if (!fileName) continue;
      addEntry(entries, {
        family: declaration.family,
        style: declaration.style,
        weight: declaration.weight,
        display: declaration.display,
        url: declaration.url,
        unicodeRange: [...declaration.unicodeRanges].join(', '),
        subset: 'direct',
        extension: declaration.extension,
        fileName
      });
    }
  }
  return [...entries.values()];
}

function rememberEntries(entries) {
  for (const entry of entries) fontFiles.set(entry.fileName, entry);
}

function startDownloads(entries) {
  if (assetDownloadsDisabled()) return;
  for (const entry of entries) {
    ensureFontAsset(entry).catch(error => {
      console.error(error.message);
    });
  }
}

export async function startFontCatalog() {
  if (startPromise) return startPromise;
  const task = (async () => {
    await loadMetadataOnce();
    const groups = mergeDeclarations(await listFontDeclarations());
    const families = [...groups.values()].filter(group => group.declarations.some(declaration => !declaration.url));
    await Promise.all(families.map(group => (
      queueFamilyFetch(group.family, group.declarations.filter(declaration => !declaration.url))
    )));
    const downloadSubsets = new Set(DEFAULT_FONT_SUBSETS);
    const allSubsets = new Set(FONT_SUBSETS.map(subset => subset.id));
    for (const group of groups.values()) {
      for (const declaration of group.declarations) {
        for (const subset of declaration.subsets) {
          downloadSubsets.add(subset);
          allSubsets.add(subset);
        }
      }
    }
    const entries = await buildEntries(groups, [...downloadSubsets], { resolve: false });
    rememberEntries(entries);
    startDownloads(entries);
    const allEntries = await buildEntries(groups, [...allSubsets], { resolve: false });
    rememberEntries(allEntries);
    return allEntries;
  })().catch(error => {
    console.error('Failed to start font catalog', error);
    return [];
  }).finally(() => {
    if (startPromise === task) startPromise = null;
  });
  startPromise = task;
  return task;
}

export async function prefetchFontsForUser(user) {
  await loadMetadataOnce();
  const groups = mergeDeclarations(await listFontDeclarations());
  const settings = await loadUiSettings(user);
  const entries = await buildEntries(groups, settings.settings.fontSubsets, {
    aliases: fontAliases(settings.settings.fontOverrides)
  });
  rememberEntries(entries);
  startDownloads(entries);
  return entries;
}

async function waitForFontCatalog(timeoutMs) {
  const pending = startPromise;
  if (!pending) return;
  await new Promise(resolve => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
    pending.then(() => {
      clearTimeout(timer);
      resolve();
    }, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export async function fontCssForUser(user) {
  await loadMetadataOnce();
  if (cssCache.size === 0) await waitForFontCatalog(2000);
  const groups = mergeDeclarations(await listFontDeclarations());
  const settings = user ? (await loadUiSettings(user)).settings : null;
  const subsets = settings ? settings.fontSubsets : DEFAULT_FONT_SUBSETS;
  const aliases = settings ? fontAliases(settings.fontOverrides) : new Map();
  const entries = await buildEntries(groups, subsets, { resolve: false, aliases });
  rememberEntries(entries);
  return fontFaceCss(entries);
}

export async function findFontFile(fileName) {
  if (cacheReset) {
    await cacheReset;
    if (!startPromise) await startFontCatalog();
  }
  const known = fontFiles.get(fileName);
  if (known) return known;
  const pending = startPromise;
  if (pending) {
    await pending;
    return fontFiles.get(fileName) || null;
  }
  return null;
}

export async function requiredFontSubsets() {
  const fonts = await listFontDeclarations();
  const subsets = new Map();
  for (const font of fonts) {
    for (const subset of font.subsets) {
      let families = subsets.get(subset);
      if (!families) {
        families = new Set();
        subsets.set(subset, families);
      }
      families.add(font.family);
    }
  }
  return [...subsets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, families]) => ({ id, families: [...families].sort() }));
}

export async function clearFontFiles() {
  let entries;
  try {
    entries = await fs.readdir(FONT_ROOT, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  await Promise.all(entries
    .filter(entry => entry.name !== 'css' && !entry.name.startsWith('.tmp-'))
    .map(entry => fs.rm(path.join(FONT_ROOT, entry.name), { recursive: true, force: true })));
  clearFontAssetState();
}

export async function clearFontCache() {
  while (cacheReset) await cacheReset;
  const running = startPromise;
  if (running) await running.catch(() => {});
  let release;
  let releaseFontDownloads;
  cacheReset = new Promise(resolve => {
    release = resolve;
  });
  try {
    await Promise.allSettled([...familyRequests.values()]);
    releaseFontDownloads = await holdFontDownloads();
    await fs.rm(FONT_ROOT, { recursive: true, force: true });
    clearFontAssetState();
    cssCache.clear();
    familyRequests.clear();
    familyFailures.clear();
    fontFiles.clear();
    missingLog.clear();
    metadataLoaded = false;
    metadataPromise = null;
    startPromise = null;
  } finally {
    releaseFontDownloads?.();
    cacheReset = null;
    release();
  }
}

export async function refreshFonts(user) {
  await clearFontCache();
  await startFontCatalog();
  await prefetchFontsForUser(user);
}
