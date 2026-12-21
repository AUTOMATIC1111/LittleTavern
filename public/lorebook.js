import { messageDisplayText } from './round-text.js';
import { approximateTokenCount } from './tokenize.js';

const DEFAULT_SCAN_DEPTH = 4;
const MAX_RECURSIVE_PASSES = 20;

export const LOREBOOK_POSITION_LABELS = {
  before_char: 'Before character',
  after_char: 'After character',
  '2': "Before author's note",
  '3': "After author's note",
  '5': 'Before example messages',
  '6': 'After example messages',
  '7': 'Outlet'
};

export function countLorebookTokens(text, model = '') {
  const trimmed = String(text ?? '').trim();
  return trimmed ? approximateTokenCount(trimmed, 'en', undefined, model).count : 0;
}

function entriesOf(book) {
  const entries = book?.entries;
  if (Array.isArray(entries)) return entries;
  if (entries && typeof entries === 'object') return Object.values(entries);
  return [];
}

function insertionOrder(entry) {
  const value = entry?.insertionOrder;
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sortedEntries(entries) {
  return entries
    .map((entry, index) => ({ entry, index, order: insertionOrder(entry) }))
    .sort((left, right) => {
      if (left.order === null && right.order === null) return left.index - right.index;
      if (left.order === null) return 1;
      if (right.order === null) return -1;
      return left.order - right.order || left.index - right.index;
    })
    .map(item => item.entry);
}

function stringList(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map(item => item.trim()).filter(Boolean);
  return [];
}

function keysOf(entry) {
  return stringList(entry?.keys);
}

function secondaryKeysOf(entry) {
  if (entry?.selective === false) return [];
  return stringList(entry?.secondaryKeys);
}

function scanDepthOf(book) {
  if (book?.scanDepth === null || book?.scanDepth === undefined || book?.scanDepth === '') return DEFAULT_SCAN_DEPTH;
  const value = Number(book.scanDepth);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_SCAN_DEPTH;
  return Math.round(value);
}

function tokenBudgetOf(book) {
  if (book?.tokenBudget === null || book?.tokenBudget === undefined || book?.tokenBudget === '') return null;
  const value = Number(book.tokenBudget);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function depthOf(entry) {
  if (entry?.depth === null || entry?.depth === undefined || entry?.depth === '') return 4;
  const value = Number(entry.depth);
  if (!Number.isFinite(value) || value < 0) return 4;
  return Math.round(value);
}

function messageText(message) {
  if (!message || message.role === 'system') return '';
  return messageDisplayText(message);
}

function keyMatches(haystack, key, caseSensitive) {
  if (!key) return false;
  if (caseSensitive) return haystack.includes(key);
  return haystack.toLowerCase().includes(key.toLowerCase());
}

function secondaryMatch(entry, haystack) {
  const keys = secondaryKeysOf(entry);
  if (keys.length === 0) return { ok: true, matched: [] };
  const matched = keys.filter(key => keyMatches(haystack, key, entry?.caseSensitive === true));
  const any = matched.length > 0;
  const all = matched.length === keys.length;
  let ok = false;
  switch (entry?.logic) {
    case 'and-all':
      ok = all;
      break;
    case 'not-all':
      ok = !all;
      break;
    case 'not-any':
      ok = !any;
      break;
    case 'and-any':
    default:
      ok = any;
      break;
  }
  return { ok, matched };
}

function entryMatch(entry, haystack) {
  const keys = keysOf(entry);
  if (keys.length === 0) return null;
  const matchedKeys = keys.filter(key => keyMatches(haystack, key, entry?.caseSensitive === true));
  if (matchedKeys.length === 0) return null;
  const secondary = secondaryMatch(entry, haystack);
  if (!secondary.ok) return null;
  return { keys: matchedKeys, secondaryKeys: secondary.matched };
}

function normalizedPosition(entry) {
  const value = typeof entry?.position === 'string' ? entry.position : '';
  if (!value) return 'before_char';
  if (value === 'before_char' || value === 'after_char') return value;
  if (value.startsWith('depth:')) {
    const role = value.slice(6);
    if (role === 'user' || role === 'assistant' || role === 'system') return value;
    return 'depth:system';
  }
  if (LOREBOOK_POSITION_LABELS[value]) return value;
  return 'before_char';
}

function roleOf(position) {
  if (!position.startsWith('depth:')) return 'system';
  const role = position.slice(6);
  return role === 'user' || role === 'assistant' ? role : 'system';
}

function activeEntry(entry, reason, tokens, matchedKeys = [], matchedSecondaryKeys = []) {
  const position = normalizedPosition(entry);
  const depth = position.startsWith('depth:') ? depthOf(entry) : null;
  return {
    id: entry?.id ?? null,
    name: String(entry?.name ?? ''),
    comment: String(entry?.comment ?? ''),
    keys: keysOf(entry),
    secondaryKeys: secondaryKeysOf(entry),
    content: String(entry?.content ?? ''),
    constant: entry?.constant === true,
    position,
    depth,
    role: roleOf(position),
    logic: typeof entry?.logic === 'string' ? entry.logic : 'and-any',
    caseSensitive: typeof entry?.caseSensitive === 'boolean' ? entry.caseSensitive : null,
    tokens,
    reason,
    matchedKeys,
    matchedSecondaryKeys
  };
}

export function lorebookPositionLabel(position, depth, role) {
  if (typeof position === 'string' && position.startsWith('depth:')) {
    return `At depth ${depth ?? 4} (${role ?? roleOf(position)})`;
  }
  return LOREBOOK_POSITION_LABELS[position] || 'Default';
}

export function activateLorebook(book, messages, options = {}) {
  const enabled = Boolean(book) && book.enabled !== false;
  const scanDepth = options.scanDepth !== undefined ? Math.max(0, Math.round(Number(options.scanDepth) || 0)) : scanDepthOf(book);
  const list = Array.isArray(messages) ? messages : [];
  const recent = scanDepth > 0 ? list.slice(Math.max(0, list.length - scanDepth)) : [];
  const initialHaystack = recent.map(messageText).filter(Boolean).join('\n');
  const entries = enabled ? sortedEntries(entriesOf(book)) : [];
  const active = [];
  const activeKeys = new Set();

  const keyFor = (entry, index) => (entry?.id !== undefined ? `id:${String(entry.id)}` : `index:${index}`);

  if (enabled) {
    entries.forEach((entry, index) => {
      if (entry?.enabled === false || entry?.constant !== true) return;
      activeKeys.add(keyFor(entry, index));
      active.push({ entry, index, reason: 'constant', matchedKeys: [], matchedSecondaryKeys: [] });
    });

    let haystack = initialHaystack;
    let lastCount = -1;
    let pass = 0;
    while (pass < MAX_RECURSIVE_PASSES) {
      pass += 1;
      entries.forEach((entry, index) => {
        if (entry?.enabled === false) return;
        const key = keyFor(entry, index);
        if (activeKeys.has(key)) return;
        const match = entryMatch(entry, haystack);
        if (!match) return;
        activeKeys.add(key);
        active.push({ entry, index, reason: 'keys', matchedKeys: match.keys, matchedSecondaryKeys: match.secondaryKeys });
      });
      if (!book?.recursiveScanning) break;
      if (active.length === lastCount || active.length === 0) break;
      lastCount = active.length;
      const activeText = active.map(item => String(item.entry?.content ?? '')).filter(Boolean).join('\n');
      haystack = activeText ? `${initialHaystack}\n${activeText}` : initialHaystack;
    }
  }

  const model = typeof options.model === 'string' ? options.model : '';
  const budget = tokenBudgetOf(book);
  const ordered = active
    .map(item => ({ ...item, tokens: countLorebookTokens(item.entry?.content, model) }))
    .sort((left, right) => left.index - right.index);
  const activated = [];
  let totalTokens = 0;
  let budgetTokens = 0;

  for (const item of ordered) {
    const constant = item.entry?.constant === true;
    if (!constant && budget !== null && budgetTokens + item.tokens > budget) continue;
    if (!constant) budgetTokens += item.tokens;
    totalTokens += item.tokens;
    activated.push(activeEntry(item.entry, item.reason, item.tokens, item.matchedKeys, item.matchedSecondaryKeys));
  }

  return {
    enabled,
    name: String(book?.name ?? ''),
    description: String(book?.description ?? ''),
    scanDepth,
    tokenBudget: budget,
    recursiveScanning: Boolean(book?.recursiveScanning),
    totalTokens,
    entries: activated
  };
}

export function lorebookKeywords(lorebook) {
  const entries = Array.isArray(lorebook?.entries) ? lorebook.entries : [];
  const groups = new Set();
  for (const entry of entries) {
    if (entry?.constant === true) continue;
    const words = [
      ...(Array.isArray(entry?.matchedKeys) ? entry.matchedKeys : []),
      ...(Array.isArray(entry?.matchedSecondaryKeys) ? entry.matchedSecondaryKeys : [])
    ].map(word => String(word).trim()).filter(Boolean);
    if (words.length) groups.add([...new Set(words)].join(' '));
  }
  return [...groups];
}

const MAX_LOREBOOK_ENTRIES = 500;
const MAX_LOREBOOK_NAME = 200;
const MAX_LOREBOOK_DESCRIPTION = 2000;
const MAX_LOREBOOK_CONTENT = 200000;
const NORMALIZED_LOGIC_BY_VALUE = new Map([[0, 'and-any'], [3, 'and-all'], [1, 'not-all'], [2, 'not-any']]);
const NORMALIZED_LOGIC_VALUES = new Map([['and-any', 0], ['and-all', 3], ['not-all', 1], ['not-any', 2]]);

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textValue(value, limit) {
  if (value === null || value === undefined) return '';
  return String(value).slice(0, limit);
}

function numberValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function cleanBookName(value) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_LOREBOOK_NAME) : '';
}

export function lorebookNameFromFileName(fileName) {
  const base = String(fileName ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, '')
    .replace(/^main[-_]/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return base.slice(0, MAX_LOREBOOK_NAME);
}

function normalizedEntryId(value) {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

function storedPositionId(value) {
  if (value === 'before_char' || value === 0 || value === '0') return 'before_char';
  if (value === 'after_char' || value === 1 || value === '1') return 'after_char';
  const number = Number(value);
  if (Number.isInteger(number) && number >= 2 && number <= 7) return String(number);
  if (typeof value === 'string' && LOREBOOK_POSITION_LABELS[value]) return value;
  return '';
}

function storedPositionNumber(value) {
  if (value === 'after_char') return 1;
  const number = Number(value);
  if (Number.isInteger(number) && number >= 0 && number <= 7) return number;
  return 0;
}

function storedPositionParts(value) {
  if (typeof value === 'string' && value.startsWith('depth:')) {
    const role = value.slice(6);
    return { position: 4, role: role === 'user' ? 1 : role === 'assistant' ? 2 : 0 };
  }
  return { position: storedPositionNumber(value), role: null };
}

function storedLogicId(value) {
  if (typeof value === 'string' && NORMALIZED_LOGIC_VALUES.has(value)) return value;
  const number = Number(value);
  return NORMALIZED_LOGIC_BY_VALUE.get(number) ?? 'and-any';
}

function storedRoleId(value) {
  if (value === 'user') return 1;
  if (value === 'assistant') return 2;
  const number = Number(value);
  return number === 1 || number === 2 ? number : 0;
}

function storedRoleName(value) {
  if (value === 1 || value === 'user') return 'user';
  if (value === 2 || value === 'assistant') return 'assistant';
  return 'system';
}

function depthNumber(value) {
  const number = numberValue(value);
  return number === null ? 4 : number;
}

function normalizeStoredLorebookEntry(entry, index) {
  const source = plainObject(entry) ? entry : {};
  const keys = source.keys !== undefined ? source.keys : source.key;
  const secondaryKeys = source.secondary_keys !== undefined
    ? source.secondary_keys
    : (source.keysecondary !== undefined ? source.keysecondary : source.secondaryKeys);
  const insertionOrderValue = source.insertion_order !== undefined ? source.insertion_order : source.insertionOrder;
  const extensions = plainObject(source.extensions) ? source.extensions : {};
  const caseSensitive = typeof source.case_sensitive === 'boolean'
    ? source.case_sensitive
    : (typeof source.caseSensitive === 'boolean'
      ? source.caseSensitive
      : (typeof extensions.case_sensitive === 'boolean' ? extensions.case_sensitive : null));
  let position = storedPositionId(extensions.position) || storedPositionId(source.position);
  let role = storedRoleId(extensions.role ?? source.role);
  if (!position && typeof source.position === 'string' && source.position.startsWith('depth:')) {
    position = '4';
    role = storedRoleId(source.position.slice(6));
  }
  return {
    id: Number.isFinite(source.id) || typeof source.id === 'string' ? source.id : index + 1,
    name: String(source.name ?? '').trim(),
    comment: String(source.comment ?? '').trim(),
    keys: stringList(keys),
    secondaryKeys: stringList(secondaryKeys),
    content: String(source.content ?? ''),
    enabled: source.enabled !== false,
    constant: Boolean(source.constant),
    selective: source.selective !== false,
    insertionOrder: numberValue(insertionOrderValue),
    position: position === '4' ? `depth:${storedRoleName(role)}` : position,
    depth: depthNumber(extensions.depth ?? source.depth),
    logic: storedLogicId(extensions.selectiveLogic ?? source.selectiveLogic ?? source.logic),
    caseSensitive
  };
}

export function normalizeCharacterBook(book) {
  if (!plainObject(book)) return null;
  const scanDepth = book.scan_depth == null ? NaN : Number(book.scan_depth);
  const tokenBudget = book.token_budget == null ? NaN : Number(book.token_budget);
  return {
    name: String(book.name ?? '').trim(),
    description: String(book.description ?? '').trim(),
    scanDepth: Number.isFinite(scanDepth) ? scanDepth : null,
    tokenBudget: Number.isFinite(tokenBudget) ? tokenBudget : null,
    recursiveScanning: Boolean(book.recursive_scanning),
    enabled: book.enabled !== false,
    entries: entriesOf(book).map(normalizeStoredLorebookEntry)
  };
}

function buildStoredLorebookEntry(item, previous, fallbackId, usedIds, index) {
  const entry = plainObject(previous) ? { ...previous } : {};
  let id = normalizedEntryId(item.id);
  if (id === null) id = normalizedEntryId(previous?.id);
  if (id === null) id = fallbackId;
  while (usedIds.has(id)) id = typeof id === 'number' ? id + 1 : `${id}-${usedIds.size}`;
  usedIds.add(id);

  const extensions = plainObject(entry.extensions) ? { ...entry.extensions } : {};
  const { position, role } = storedPositionParts(item.position);
  const depth = numberValue(item.depth) ?? 4;
  const logic = NORMALIZED_LOGIC_VALUES.get(item.logic) ?? 0;
  const keys = item.keys !== undefined ? item.keys : item.keysText;
  const secondaryKeys = item.secondaryKeys !== undefined ? item.secondaryKeys : item.secondaryKeysText;

  entry.id = id;
  entry.name = textValue(item.name, MAX_LOREBOOK_NAME).trim();
  entry.comment = textValue(item.comment, MAX_LOREBOOK_NAME).trim();
  entry.keys = stringList(keys);
  entry.secondary_keys = stringList(secondaryKeys);
  entry.content = textValue(item.content, MAX_LOREBOOK_CONTENT);
  entry.enabled = item.enabled !== false;
  entry.constant = item.constant === true;
  entry.selective = entry.secondary_keys.length > 0;
  entry.insertion_order = index * 10;
  delete entry.priority;

  if (item.caseSensitive === true || item.caseSensitive === false) {
    entry.case_sensitive = item.caseSensitive;
    extensions.case_sensitive = item.caseSensitive;
  } else {
    delete entry.case_sensitive;
    delete extensions.case_sensitive;
  }

  entry.position = position === 0 ? 'before_char' : 'after_char';
  extensions.position = position;
  extensions.depth = depth;
  extensions.selectiveLogic = logic;
  if (role !== null) extensions.role = role;
  extensions.display_index = index;
  if (Object.keys(extensions).length) entry.extensions = extensions;
  else delete entry.extensions;

  return entry;
}

export function buildCharacterBook(input, previousBook) {
  if (!plainObject(input)) return null;

  const byId = new Map();
  entriesOf(previousBook).forEach((entry, index) => {
    if (!plainObject(entry)) return;
    if (entry.id !== undefined) byId.set(`id:${String(entry.id)}`, entry);
    byId.set(`index:${index}`, entry);
  });

  const usedIds = new Set();
  const entries = [];
  const sourceEntries = Array.isArray(input.entries) ? input.entries.slice(0, MAX_LOREBOOK_ENTRIES) : [];
  sourceEntries.forEach((item, index) => {
    if (!plainObject(item)) return;
    const previous = (item.id !== undefined ? byId.get(`id:${String(item.id)}`) : null) || byId.get(`index:${index}`);
    entries.push(buildStoredLorebookEntry(item, previous, index + 1, usedIds, entries.length));
  });

  const book = plainObject(previousBook) ? { ...previousBook } : {};
  book.name = textValue(input.name, MAX_LOREBOOK_NAME).trim();
  book.description = textValue(input.description, MAX_LOREBOOK_DESCRIPTION).trim();

  const scanDepth = numberValue(input.scanDepth);
  if (scanDepth === null) delete book.scan_depth;
  else book.scan_depth = scanDepth;

  const tokenBudget = numberValue(input.tokenBudget);
  delete book.word_budget;
  if (tokenBudget === null) delete book.token_budget;
  else book.token_budget = tokenBudget;

  book.enabled = input.enabled !== false;

  if (input.recursiveScanning === true) book.recursive_scanning = true;
  else delete book.recursive_scanning;

  book.entries = entries;
  if (!plainObject(book.extensions)) book.extensions = {};
  return book;
}

function normalizeAppLorebook(input, fallbackName = '') {
  const name = cleanBookName(input?.name) || cleanBookName(fallbackName);
  const built = buildCharacterBook({ ...input, name }, null);
  const normalized = normalizeCharacterBook(built);
  if (!normalized) throw new Error('Invalid lorebook');
  if (!normalized.name) normalized.name = cleanBookName(fallbackName);
  return normalized;
}

function stEntryPosition(entry) {
  const raw = entry?.position;
  if (typeof raw === 'string') {
    if (raw === 'before_char' || raw === 'after_char' || raw.startsWith('depth:') || LOREBOOK_POSITION_LABELS[raw]) return raw;
    if (raw.trim() === '') return 'before_char';
  }
  const number = Number(raw);
  if (number === 0) return 'before_char';
  if (number === 1) return 'after_char';
  if (number === 2 || number === 3 || number === 5 || number === 6 || number === 7) return String(number);
  if (number === 4) return `depth:${storedRoleName(entry?.role)}`;
  return 'before_char';
}

function stEntryToApp(entry, index) {
  const source = plainObject(entry) ? entry : {};
  const rawKeys = source.key !== undefined ? source.key : (source.keys !== undefined ? source.keys : source.keysText);
  const rawSecondary = source.keysecondary !== undefined
    ? source.keysecondary
    : (source.secondaryKeys !== undefined ? source.secondaryKeys : source.secondaryKeysText);
  const hasDisable = source.disable !== undefined;
  return {
    id: normalizedEntryId(source.uid ?? source.id) ?? index + 1,
    name: String(source.name ?? source.comment ?? '').trim(),
    comment: String(source.comment ?? source.name ?? '').trim(),
    keys: stringList(rawKeys),
    secondaryKeys: source.selective === false ? [] : stringList(rawSecondary),
    content: String(source.content ?? ''),
    enabled: hasDisable ? source.disable !== true : source.enabled !== false,
    constant: source.constant === true,
    position: stEntryPosition(source),
    depth: numberValue(source.depth ?? source.extensions?.depth) ?? 4,
    logic: storedLogicId(source.selectiveLogic ?? source.logic),
    caseSensitive: typeof source.caseSensitive === 'boolean' ? source.caseSensitive : null
  };
}

function stRecords(entries) {
  const records = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (!plainObject(entry)) continue;
    records.push({ key, entry });
  }
  records.sort((left, right) => {
    const leftIndex = numberValue(left.entry.displayIndex);
    const rightIndex = numberValue(right.entry.displayIndex);
    if (leftIndex !== null && rightIndex !== null && leftIndex !== rightIndex) return leftIndex - rightIndex;
    if (leftIndex !== null && rightIndex === null) return -1;
    if (leftIndex === null && rightIndex !== null) return 1;
    const leftUid = numberValue(left.entry.uid);
    const rightUid = numberValue(right.entry.uid);
    if (leftUid !== null && rightUid !== null && leftUid !== rightUid) return leftUid - rightUid;
    const leftKey = numberValue(left.key);
    const rightKey = numberValue(right.key);
    if (leftKey !== null && rightKey !== null && leftKey !== rightKey) return leftKey - rightKey;
    return 0;
  });
  return records.map(item => item.entry);
}

function looksLikeStoredLorebook(raw) {
  if (!plainObject(raw) || !Array.isArray(raw.entries)) return false;
  if ('scan_depth' in raw || 'token_budget' in raw || 'recursive_scanning' in raw) return true;
  return raw.entries.some(entry => plainObject(entry) && (
    'key' in entry
    || 'uid' in entry
    || 'disable' in entry
    || 'secondary_keys' in entry
    || 'keysecondary' in entry
    || 'insertion_order' in entry
    || 'selectiveLogic' in entry
  ));
}

function isSillyTavernShape(input) {
  if (plainObject(input.entries) && !Array.isArray(input.entries)) return true;
  if ('scan_depth' in input || 'token_budget' in input || 'recursive_scanning' in input) return true;
  if (!Array.isArray(input.entries)) return false;
  return input.entries.some(entry => plainObject(entry) && (
    'key' in entry
    || 'uid' in entry
    || 'disable' in entry
    || 'keysecondary' in entry
    || 'selectiveLogic' in entry
  ));
}

export function importSillyTavernLorebook(input, fallbackName = '') {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Invalid lorebook JSON');
    }
  }
  if (Array.isArray(raw)) raw = { entries: raw };
  if (!plainObject(raw)) throw new Error('Invalid lorebook file');
  const fallback = cleanBookName(lorebookNameFromFileName(fallbackName)) || cleanBookName(fallbackName) || 'Imported lorebook';

  if (plainObject(raw.data) && plainObject(raw.data.character_book)) {
    raw = { ...raw.data.character_book, name: raw.data.character_book.name || raw.data.name || '' };
  } else if (plainObject(raw.character_book) && raw.entries === undefined) {
    raw = { ...raw.character_book, name: raw.name || raw.character_book.name || '' };
  }

  const embeddedName = cleanBookName(raw.name) || cleanBookName(raw.originalData?.name);
  const name = embeddedName || fallback;

  if (plainObject(raw.entries) && !Array.isArray(raw.entries)) {
    const entries = stRecords(raw.entries).map(stEntryToApp);
    return normalizeAppLorebook({
      name,
      description: raw.description ?? raw.originalData?.description ?? '',
      scanDepth: raw.scanDepth ?? raw.scan_depth ?? null,
      tokenBudget: raw.tokenBudget ?? raw.token_budget ?? null,
      recursiveScanning: raw.recursiveScanning ?? raw.recursive_scanning ?? false,
      enabled: raw.enabled !== false,
      entries
    }, name);
  }

  if (Array.isArray(raw.entries)) {
    const stArray = raw.entries.some(entry => plainObject(entry) && (
      'key' in entry || 'keysecondary' in entry || 'disable' in entry || 'uid' in entry || 'selectiveLogic' in entry
    ));
    if (stArray) {
      const entries = raw.entries.filter(plainObject).map(stEntryToApp);
      return normalizeAppLorebook({
        name,
        description: raw.description ?? '',
        scanDepth: raw.scanDepth ?? raw.scan_depth ?? null,
        tokenBudget: raw.tokenBudget ?? raw.token_budget ?? null,
        recursiveScanning: raw.recursiveScanning ?? raw.recursive_scanning ?? false,
        enabled: raw.enabled !== false,
        entries
      }, name);
    }
    if (looksLikeStoredLorebook(raw)) {
      const normalized = normalizeCharacterBook(raw);
      if (!normalized) throw new Error('Invalid lorebook file');
      normalized.name = normalized.name || name;
      return normalized;
    }
    return normalizeAppLorebook(raw, name);
  }

  throw new Error('Lorebook has no entries');
}

export function normalizeLorebookForLibrary(input, fallbackName = '') {
  if (!plainObject(input)) throw new Error('Lorebook must be an object');
  if (isSillyTavernShape(input)) return importSillyTavernLorebook(input, fallbackName);
  return normalizeAppLorebook(input, fallbackName);
}

export function exportSillyTavernLorebook(book, fallbackName = '') {
  const normalized = normalizeLorebookForLibrary(book, fallbackName);
  const name = normalized.name || cleanBookName(lorebookNameFromFileName(fallbackName)) || 'Lorebook';
  const entries = {};
  normalized.entries.forEach((entry, index) => {
    const depthPosition = typeof entry.position === 'string' && entry.position.startsWith('depth:');
    const position = depthPosition ? 4 : storedPositionNumber(entry.position);
    entries[String(index)] = {
      uid: index,
      key: [...entry.keys],
      keysecondary: [...entry.secondaryKeys],
      comment: entry.comment || entry.name || '',
      content: entry.content,
      constant: entry.constant === true,
      vectorized: false,
      selective: entry.secondaryKeys.length > 0,
      selectiveLogic: NORMALIZED_LOGIC_VALUES.get(entry.logic) ?? 0,
      addMemo: true,
      order: entry.insertionOrder ?? index * 10,
      position,
      disable: entry.enabled === false,
      excludeRecursion: false,
      preventRecursion: false,
      delayUntilRecursion: false,
      probability: 100,
      useProbability: true,
      depth: entry.depth ?? 4,
      group: '',
      groupOverride: false,
      groupWeight: 100,
      scanDepth: null,
      caseSensitive: typeof entry.caseSensitive === 'boolean' ? entry.caseSensitive : null,
      matchWholeWords: null,
      useGroupScoring: null,
      automationId: '',
      role: depthPosition ? storedRoleId(entry.position.slice(6)) : 0,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      displayIndex: index
    };
  });
  return {
    name,
    description: normalized.description,
    scan_depth: normalized.scanDepth,
    token_budget: normalized.tokenBudget,
    recursive_scanning: normalized.recursiveScanning,
    enabled: normalized.enabled !== false,
    entries
  };
}

export function activateLorebooks(books, messages, options = {}) {
  const list = Array.isArray(books) ? books.filter(plainObject) : [];
  if (list.length <= 1) return activateLorebook(list[0] || null, messages, options);
  const results = list.map(book => ({ book, result: activateLorebook(book, messages, options) }));
  const summaries = [];
  const entries = [];
  let totalTokens = 0;
  for (const { book, result } of results) {
    const bookId = typeof book.id === 'string' && book.id ? book.id : null;
    const bookName = result.name || String(book.name ?? '');
    totalTokens += result.totalTokens;
    summaries.push({
      id: bookId,
      name: bookName,
      description: result.description,
      enabled: result.enabled,
      totalTokens: result.totalTokens,
      activeEntries: result.entries.length,
      scanDepth: result.scanDepth,
      tokenBudget: result.tokenBudget,
      recursiveScanning: result.recursiveScanning
    });
    for (const entry of result.entries) {
      entries.push(bookId === null ? { ...entry, bookName } : { ...entry, bookId, bookName });
    }
  }
  return {
    enabled: results.some(item => item.result.enabled),
    name: summaries.filter(item => item.enabled && item.name).map(item => item.name).join(', '),
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: results.some(item => item.result.recursiveScanning),
    totalTokens,
    entries,
    books: summaries
  };
}
