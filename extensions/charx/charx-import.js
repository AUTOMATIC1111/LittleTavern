import { CardImportError } from '../../lib/card-import.js';
import { detectImageType } from '../../lib/image-utils.js';
import { isPlainObject } from '../../lib/objects.js';
import { openZipArchive } from '../../lib/zip.js';
import { formatAssetImageMarkdown, isCanonicalAssetUri } from '../../public/asset-uri.js';

const EMBEDED_PREFIX = 'embeded://';
const MAX_CARD_BYTES = 32 * 1024 * 1024;
const MAX_ASSET_BYTES = 32 * 1024 * 1024;
const IMAGE_EXTENSIONS = /\.(?:webp|png|jpe?g|gif|avif)$/i;
const RISU_IMAGE_TAG = /<img\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;

function assetArchivePath(uri) {
  const value = String(uri ?? '');
  return value.startsWith(EMBEDED_PREFIX) ? value.slice(EMBEDED_PREFIX.length) : '';
}

function decodedPath(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function archiveEntryForUri(entriesByName, uri) {
  const archivePath = assetArchivePath(uri);
  if (!archivePath) return null;
  return entriesByName.get(archivePath) || entriesByName.get(decodedPath(archivePath)) || null;
}

function keyList(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map(item => item.trim()).filter(Boolean);
  return [];
}

function parseLeadingDecorators(content) {
  let rest = String(content ?? '');
  const decorators = [];
  while (true) {
    const blank = /^[ \t]*(?:\r?\n)+/.exec(rest);
    if (blank) {
      const after = rest.slice(blank[0].length);
      if (/^[ \t]*@@[A-Za-z]/.test(after)) {
        rest = after;
        continue;
      }
    }
    const match = /^[ \t]*@@([A-Za-z][A-Za-z0-9_]*)(?:[ \t]+([^\r\n]*))?\r?\n?/.exec(rest);
    if (!match) break;
    decorators.push({ name: match[1].toLowerCase(), value: String(match[2] ?? '').trim() });
    rest = rest.slice(match[0].length);
  }
  if (decorators.length) rest = rest.replace(/^(?:[ \t]*\r?\n)+/, '');
  return { decorators, content: rest };
}

function cleanEntryExtensions(entry) {
  const extensions = {};
  if (isPlainObject(entry?.extensions)) {
    for (const [key, value] of Object.entries(entry.extensions)) {
      if (key.toLowerCase().startsWith('risu_')) continue;
      extensions[key] = value;
    }
  }
  return extensions;
}

function roleValue(value, fallback = 0) {
  if (value === 1 || value === 'user') return 1;
  if (value === 2 || value === 'assistant') return 2;
  if (value === 0 || value === 'system') return 0;
  const number = Number(value);
  return number === 1 || number === 2 ? number : fallback;
}

function cleanBookEntry(entry) {
  if (!isPlainObject(entry)) return null;
  const keys = keyList(entry.keys);
  if (entry.mode === 'folder' || keys.some(key => key.includes('folder:'))) return null;
  const rawContent = String(entry.content ?? '');
  if (/(^|\r?\n)[ \t]*@@dont_activate\b/i.test(rawContent)) return null;
  const parsed = parseLeadingDecorators(rawContent);
  const decorators = parsed.decorators;
  if (decorators.some(item => item.name === 'dont_activate')) return null;
  const content = parsed.content.replace(/^[ \t]*@@[A-Za-z][A-Za-z0-9_]*(?:[ \t][^\r\n]*)?\r?\n?/gm, '');
  if (!content.trim()) return null;
  const constant = entry.constant === true;
  if (!keys.length && !constant) return null;

  const secondaryKeys = keyList(entry.secondary_keys);
  const extensions = cleanEntryExtensions(entry);
  const depthDecorator = decorators.find(item => item.name === 'depth' && /^\d+$/.test(item.value));
  const roleDecorator = decorators.find(item => item.name === 'role');
  let position = entry.position;
  if (depthDecorator) {
    const depth = Number(depthDecorator.value);
    if (Number.isFinite(depth) && depth >= 0) {
      extensions.position = 4;
      extensions.depth = depth;
      extensions.role = roleDecorator
        ? roleValue(roleDecorator.value, 0)
        : roleValue(extensions.role ?? entry.role, 0);
      position = 'after_char';
    }
  }

  const cleaned = {
    name: String(entry.name ?? ''),
    comment: String(entry.comment ?? ''),
    keys,
    secondary_keys: secondaryKeys,
    content,
    enabled: entry.enabled !== false,
    constant,
    selective: entry.selective !== false,
    extensions
  };
  if (entry.id !== undefined) cleaned.id = entry.id;
  if (entry.insertion_order !== undefined) cleaned.insertion_order = entry.insertion_order;
  if (typeof entry.case_sensitive === 'boolean') cleaned.case_sensitive = entry.case_sensitive;
  else if (typeof extensions.case_sensitive === 'boolean') cleaned.case_sensitive = extensions.case_sensitive;
  if (position !== undefined && position !== null && position !== '') cleaned.position = position;
  if (!Object.keys(extensions).length) delete cleaned.extensions;
  return cleaned;
}

export function sanitizeCharacterBook(book) {
  if (!isPlainObject(book)) return book ?? null;
  const entries = Array.isArray(book.entries)
    ? book.entries
    : (isPlainObject(book.entries) ? Object.values(book.entries) : []);
  const cleaned = {};
  for (const key of ['name', 'description', 'scan_depth', 'token_budget', 'recursive_scanning', 'enabled']) {
    if (book[key] !== undefined) cleaned[key] = book[key];
  }
  const extensions = cleanEntryExtensions(book);
  if (Object.keys(extensions).length) cleaned.extensions = extensions;
  cleaned.entries = entries.map(cleanBookEntry).filter(Boolean);
  return cleaned;
}

export function sanitizeCharxCard(card) {
  if (!isPlainObject(card)) return card;
  const data = isPlainObject(card.data) ? { ...card.data } : { ...card };
  const output = isPlainObject(card.data) ? { ...card, data } : data;
  delete data.assets;
  if (isPlainObject(data.extensions)) {
    const extensions = { ...data.extensions };
    delete extensions.risuai;
    if (Object.keys(extensions).length) data.extensions = extensions;
    else delete data.extensions;
  }
  if (data.character_book !== undefined) {
    data.character_book = sanitizeCharacterBook(data.character_book);
  }
  return output;
}

export async function openCharxArchive(input) {
  if (Buffer.isBuffer(input) ? input.length === 0 : !input) throw new CardImportError('Card archive is empty');
  let zip;
  try {
    zip = await openZipArchive(input);
  } catch {
    throw new CardImportError('Invalid .charx archive');
  }
  try {
    const entries = zip.entries;
    const cardEntry = entries.find(entry => entry.name === 'card.json');
    if (!cardEntry) throw new CardImportError('No character card data found in this .charx archive');
    if (cardEntry.size > MAX_CARD_BYTES) throw new CardImportError('Card data in .charx archive is too large');
    let card;
    try {
      card = JSON.parse((await zip.readEntry(cardEntry)).toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new CardImportError('Invalid character card data in .charx archive');
    }
    if (!isPlainObject(card)) throw new CardImportError('Invalid character card data in .charx archive');

    const data = isPlainObject(card.data) ? card.data : card;
    const assetList = Array.isArray(data.assets) ? data.assets : [];
    const entriesByName = new Map();
    for (const entry of entries) {
      entriesByName.set(entry.name, entry);
      const decodedName = decodedPath(entry.name);
      if (!entriesByName.has(decodedName)) entriesByName.set(decodedName, entry);
    }
    const mainIcons = new Set(assetList.filter(asset => isPlainObject(asset) && asset.type === 'icon' && asset.name === 'main'));
    const assets = [];
    const seenUris = new Set();
    for (const asset of assetList) {
      if (!isPlainObject(asset) || mainIcons.has(asset)) continue;
      const sourceUri = String(asset.uri ?? '');
      if (!sourceUri.startsWith(EMBEDED_PREFIX) || seenUris.has(sourceUri)) continue;
      const entry = archiveEntryForUri(entriesByName, sourceUri);
      if (!entry) continue;
      seenUris.add(sourceUri);
      assets.push({
        name: String(asset.name ?? assetArchivePath(sourceUri).split('/').pop() ?? ''),
        type: String(asset.type ?? ''),
        sourceUri,
        entry
      });
    }
    return { card, assets, mainIcons, entriesByName };
  } finally {
    await zip.close();
  }
}

export async function readCharxAvatar(readEntry, archive, options = {}) {
  const maxImageBytes = Number.isFinite(options.maxImageBytes) && options.maxImageBytes > 0
    ? options.maxImageBytes
    : MAX_ASSET_BYTES;
  let avatar = null;
  for (const asset of archive.mainIcons) {
    const entry = archiveEntryForUri(archive.entriesByName, asset.uri);
    if (!entry || entry.size > maxImageBytes) continue;
    try {
      const bytes = await readEntry(entry);
      if (!detectImageType(bytes)) continue;
      avatar = bytes;
    } catch {
      avatar = null;
    }
    if (avatar) break;
  }
  return avatar;
}

export async function readCharxCard(input, options = {}) {
  const archive = await openCharxArchive(input);
  const zip = await openZipArchive(input);
  try {
    const avatar = await readCharxAvatar(entry => zip.readEntry(entry), archive, options);
    return { card: archive.card, avatar, assets: archive.assets };
  } finally {
    await zip.close();
  }
}

function addUniqueAlias(map, key, record) {
  const value = String(key ?? '').trim();
  if (!value) return;
  if (map.has(value)) {
    if (map.get(value) !== record) map.set(value, null);
    return;
  }
  map.set(value, record);
}

function withoutImageExtension(value) {
  return String(value ?? '').replace(IMAGE_EXTENSIONS, '');
}

function buildImageTagAliases(assets) {
  const exact = new Map();
  const exactLower = new Map();
  const stems = new Map();
  const stemsLower = new Map();
  for (const asset of Array.isArray(assets) ? assets : []) {
    if (!asset || typeof asset.uri !== 'string' || !asset.uri) continue;
    const name = String(asset.name ?? '');
    addUniqueAlias(exact, name, asset);
    addUniqueAlias(exactLower, name.toLowerCase(), asset);
    const stem = withoutImageExtension(name);
    if (stem && stem !== name) {
      addUniqueAlias(stems, stem, asset);
      addUniqueAlias(stemsLower, stem.toLowerCase(), asset);
    }
  }
  return { exact, exactLower, stems, stemsLower };
}

function lookupAlias(map, key) {
  return map.has(key) ? map.get(key) : undefined;
}

function resolveImageAlias(aliases, value) {
  const key = String(value ?? '').trim();
  if (!key || key.includes('{{') || key.includes('}}') || key.includes('<') || key.includes('>')) return null;
  const lower = key.toLowerCase();
  for (const [map, lookupKey] of [
    [aliases.exact, key],
    [aliases.exactLower, lower],
    [aliases.stems, key],
    [aliases.stemsLower, lower]
  ]) {
    const found = lookupAlias(map, lookupKey);
    if (found !== undefined) return found;
  }
  return null;
}

function cleanTagAttributeValue(rest) {
  const text = String(rest ?? '').trimStart();
  const first = text[0];
  if (first === '"' || first === "'" || first === '“' || first === '”') {
    const closing = first === '“' ? '”' : first;
    const end = text.indexOf(closing, 1);
    if (end > 0) return text.slice(1, end).trim();
  }
  return text
    .replace(/\s+(?=(?:alt|class|width|height|style)\s*=)/i, '\u0000')
    .split('\u0000')[0]
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
}

function risuImageTagValue(tag) {
  const inner = tag.slice(4, -1).trim();
  if (!inner) return '';
  if (inner.startsWith('=')) {
    const rest = inner.slice(1).trim();
    if (!rest) return '';
    if (rest[0] === '"' || rest[0] === "'" || rest[0] === '“' || rest[0] === '”') {
      return cleanTagAttributeValue(rest);
    }
    return rest.replace(/^["'“”]+|["'“”]+$/g, '').trim();
  }
  const match = /^(?:src|cmd)\s*=\s*/i.exec(inner);
  if (!match) return '';
  return cleanTagAttributeValue(inner.slice(match[0].length));
}

export function rewriteStaticRisuImages(card, savedAssets) {
  const aliases = buildImageTagAliases(savedAssets);
  const rewrite = text => String(text ?? '').replace(RISU_IMAGE_TAG, tag => {
    const asset = resolveImageAlias(aliases, risuImageTagValue(tag));
    if (!asset) return tag;
    return formatAssetImageMarkdown(asset.uri, asset.name || asset.uri);
  });
  if (!isPlainObject(card)) return card;
  const data = isPlainObject(card.data) ? { ...card.data } : { ...card };
  const output = isPlainObject(card.data) ? { ...card, data } : data;
  if (typeof data.first_mes === 'string') data.first_mes = rewrite(data.first_mes);
  if (Array.isArray(data.alternate_greetings)) {
    data.alternate_greetings = data.alternate_greetings.map(item => typeof item === 'string' ? rewrite(item) : item);
  }
  return output;
}

export function applyCharxAssetProperties(card, savedAssets) {
  if (!isPlainObject(card)) return card;
  const data = isPlainObject(card.data) ? card.data : card;
  const extensions = isPlainObject(data.extensions) ? data.extensions : null;
  const tavern = isPlainObject(extensions?.little_tavern) ? extensions.little_tavern : null;
  const properties = isPlainObject(tavern?.asset_properties) ? tavern.asset_properties : null;
  if (!properties) return card;

  const staged = new Map();
  for (const asset of Array.isArray(savedAssets) ? savedAssets : []) {
    if (!isPlainObject(asset) || typeof asset.uri !== 'string' || !asset.uri || !asset.id || !asset.path) continue;
    staged.set(asset.uri, asset);
  }
  const greetingCount = 1 + (Array.isArray(data.alternate_greetings) ? data.alternate_greetings.length : 0);
  const lists = Array.from({ length: greetingCount }, () => []);
  for (const [uri, rawProperties] of Object.entries(properties)) {
    if (!isCanonicalAssetUri(uri) || !isPlainObject(rawProperties)) continue;
    const asset = staged.get(uri);
    if (!asset) continue;
    const greeting = rawProperties.greeting;
    if (!Number.isInteger(greeting) || greeting < 0 || greeting >= greetingCount) continue;
    if (lists[greeting].some(item => item.assetUri === uri)) continue;
    const record = {
      id: asset.id,
      path: asset.path,
      mime: asset.mime || 'image/png',
      assetUri: uri
    };
    if (typeof rawProperties.modelVisible === 'boolean') record.modelVisible = rawProperties.modelVisible;
    if (typeof rawProperties.fullsize === 'boolean') record.fullsize = rawProperties.fullsize;
    lists[greeting].push(record);
  }

  const nextData = isPlainObject(card.data) ? { ...card.data } : { ...card };
  const nextExtensions = isPlainObject(nextData.extensions) ? { ...nextData.extensions } : {};
  const nextTavern = isPlainObject(nextExtensions.little_tavern) ? { ...nextExtensions.little_tavern } : {};
  delete nextTavern.asset_properties;
  if (lists.some(list => list.length > 0)) nextTavern.greeting_images = lists;
  if (Object.keys(nextTavern).length) nextExtensions.little_tavern = nextTavern;
  else delete nextExtensions.little_tavern;
  if (Object.keys(nextExtensions).length) nextData.extensions = nextExtensions;
  else delete nextData.extensions;
  return isPlainObject(card.data) ? { ...card, data: nextData } : nextData;
}

export function referencedCharxAssetUris(card, assets) {
  const used = new Set();
  if (!isPlainObject(card) || !Array.isArray(assets) || assets.length === 0) return used;
  const haystack = JSON.stringify(card);
  const found = new Set();
  let index = haystack.indexOf(EMBEDED_PREFIX);
  while (index !== -1) {
    let end = index + EMBEDED_PREFIX.length;
    while (end < haystack.length) {
      const character = haystack[end];
      if (character === '"' || character === '\\' || character === ')' || character === '<' || character === '>' || character === '\n' || character === '\r') break;
      end += 1;
    }
    const value = haystack.slice(index, end).trim();
    if (value) found.add(value);
    index = haystack.indexOf(EMBEDED_PREFIX, Math.max(end, index + 1));
  }
  for (const asset of assets) {
    if (!asset || typeof asset.uri !== 'string') continue;
    if (found.has(asset.uri) || (typeof asset.sourceUri === 'string' && found.has(asset.sourceUri))) {
      used.add(asset.uri);
    }
  }
  return used;
}
