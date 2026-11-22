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

export function countWords(text) {
  const matches = String(text ?? '').match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.length : 0;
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

function wordBudgetOf(book) {
  if (book?.wordBudget === null || book?.wordBudget === undefined || book?.wordBudget === '') return null;
  const value = Number(book.wordBudget);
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
  if (!message || message.is_system) return '';
  return typeof message.mes === 'string' ? message.mes : '';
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

function activeEntry(entry, reason, words, matchedKeys = [], matchedSecondaryKeys = []) {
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
    words,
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

  const budget = wordBudgetOf(book);
  const ordered = active
    .map(item => ({ ...item, words: countWords(item.entry?.content) }))
    .sort((left, right) => left.index - right.index);
  const activated = [];
  let totalWords = 0;
  let budgetWords = 0;

  for (const item of ordered) {
    const constant = item.entry?.constant === true;
    if (!constant && budget !== null && budgetWords + item.words > budget) continue;
    if (!constant) budgetWords += item.words;
    totalWords += item.words;
    activated.push(activeEntry(item.entry, item.reason, item.words, item.matchedKeys, item.matchedSecondaryKeys));
  }

  return {
    enabled,
    name: String(book?.name ?? ''),
    description: String(book?.description ?? ''),
    scanDepth,
    wordBudget: budget,
    recursiveScanning: Boolean(book?.recursiveScanning),
    totalWords,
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
