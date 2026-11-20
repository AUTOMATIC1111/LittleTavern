const K1 = 1.2;
const B = 0.75;
const SNIPPET_CHARS = 240;
const ALL_TERMS_BONUS = 1.2;
const LIMIT_DEFAULT = 5;
const LIMIT_MAX = 20;

export function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase();
}

export function tokenize(value) {
  const matches = normalizeText(value).match(/[\p{L}\p{N}]+/gu);
  return matches || [];
}

function toInteger(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function containsSequence(tokens, sequence) {
  if (sequence.length === 0 || sequence.length > tokens.length) return false;
  for (let start = 0; start <= tokens.length - sequence.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < sequence.length; offset += 1) {
      if (tokens[start + offset] !== sequence[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function makeSnippet(document, terms) {
  const text = document.text;
  if (text.length <= SNIPPET_CHARS) return text.trim();

  let match = -1;
  for (const term of terms) {
    const position = document.lowerText.indexOf(term);
    if (position !== -1 && (match === -1 || position < match)) match = position;
  }
  if (match === -1) match = 0;

  let start = Math.max(0, match - Math.floor(SNIPPET_CHARS / 2));
  let end = Math.min(text.length, start + SNIPPET_CHARS);
  if (end - start < SNIPPET_CHARS) start = Math.max(0, end - SNIPPET_CHARS);

  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space !== -1 && space - start < 40) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space !== -1 && end - space < 40) end = space;
  }

  const body = text.slice(start, end).trim();
  return `${start > 0 ? '...' : ''}${body}${end < text.length ? '...' : ''}`;
}

export function createHistoryIndex(entries) {
  const documents = [];
  const df = new Map();
  let totalLength = 0;

  for (const entry of Array.isArray(entries) ? entries : []) {
    const text = typeof entry?.text === 'string' ? entry.text : '';
    if (!text.trim()) continue;
    const tokens = tokenize(text);
    if (tokens.length === 0) continue;

    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
    for (const token of counts.keys()) df.set(token, (df.get(token) || 0) + 1);

    documents.push({
      number: entry.number,
      name: entry.name,
      text,
      lowerText: text.toLowerCase(),
      tokens,
      counts,
      length: tokens.length
    });
    totalLength += tokens.length;
  }

  return {
    documents,
    df,
    total: documents.length,
    averageLength: documents.length > 0 ? totalLength / documents.length : 0
  };
}

export function searchHistory(index, query, options = {}) {
  const limit = toInteger(options.limit, LIMIT_DEFAULT, 1, LIMIT_MAX);
  const offset = toInteger(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const phrase = tokenize(query);
  if (phrase.length === 0) {
    return { total: 0, offset, limit, results: [] };
  }

  const terms = [...new Set(phrase)];
  const idfs = new Map();
  for (const term of terms) {
    const df = index.df.get(term) || 0;
    idfs.set(term, Math.log(1 + (index.total - df + 0.5) / (df + 0.5)));
  }

  const scored = [];
  for (const document of index.documents) {
    let score = 0;
    let matched = 0;
    for (const term of terms) {
      const tf = document.counts.get(term) || 0;
      if (tf === 0) continue;
      matched += 1;
      const idf = idfs.get(term);
      const lengthRatio = document.length / index.averageLength;
      score += idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * lengthRatio));
    }
    if (score <= 0) continue;
    if (matched === terms.length && terms.length > 1) score *= ALL_TERMS_BONUS;
    if (phrase.length > 1 && containsSequence(document.tokens, phrase)) {
      let phraseIdf = 0;
      for (const term of terms) {
        if (document.counts.has(term)) phraseIdf += idfs.get(term);
      }
      score += phraseIdf;
    }
    scored.push({ document, score });
  }

  scored.sort((left, right) => right.score - left.score || right.document.number - left.document.number);

  const results = scored.slice(offset, offset + limit).map(item => ({
    number: item.document.number,
    name: item.document.name,
    snippet: makeSnippet(item.document, terms)
  }));

  return { total: scored.length, offset, limit, results };
}

export function formatSearchResults(result) {
  if (result.results.length === 0) {
    return result.total === 0 ? 'No matches.' : `No matches at offset ${result.offset}.`;
  }
  const from = result.offset + 1;
  const to = result.offset + result.results.length;
  const lines = [`Matches ${from}..${to} of ${result.total}:`];
  for (const item of result.results) {
    lines.push(`#${item.number} ${item.name}: ${item.snippet}`);
  }
  return lines.join('\n');
}

export function formatMessageView(entry) {
  return `#${entry.number} ${entry.name}:\n${entry.text.trim()}`;
}
