const OPEN_TAG = /<\s*suggestions\b[^>]*>/gi;
const CLOSE_TAG = /<\s*\/\s*suggestions\s*>/i;
const LIST_MARKER = /^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+/;
const FENCE = /^[ \t]*(?:```|~~~)/;

function stripQuotes(text) {
  if (text.length < 2) return text;
  const first = text[0];
  const last = text[text.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === '“' && last === '”')) {
    return text.slice(1, -1).trim();
  }
  return text;
}

export function linesToSuggestions(text) {
  const suggestions = [];
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (const raw of lines) {
    let line = raw.trim();
    if (!line) continue;
    if (FENCE.test(line)) continue;
    if (/^<\s*\/?\s*suggestions\b/i.test(line)) continue;
    line = line.replace(LIST_MARKER, '').trim();
    line = stripQuotes(line);
    if (!line) continue;
    suggestions.push(line);
  }
  return suggestions;
}

export function parseInlineSuggestions(text) {
  const source = String(text ?? '');
  const matches = [...source.matchAll(OPEN_TAG)];
  if (matches.length === 0) {
    return { found: false, suggestions: [], cleaned: source };
  }
  const last = matches[matches.length - 1];
  const start = last.index;
  const contentStart = start + last[0].length;
  const rest = source.slice(contentStart);
  const close = rest.match(CLOSE_TAG);
  const inner = close ? rest.slice(0, close.index) : rest;
  const tail = close ? rest.slice(close.index + close[0].length) : '';
  const cleaned = `${source.slice(0, start)}${tail}`.replace(/\s+$/, '');
  return {
    found: true,
    suggestions: linesToSuggestions(inner),
    cleaned
  };
}

export function parseStandaloneSuggestions(text) {
  const inline = parseInlineSuggestions(text);
  if (inline.found) return inline.suggestions;
  return linesToSuggestions(text);
}

export function stripSuggestions(text) {
  return parseInlineSuggestions(text).cleaned;
}

export function parseGeneratedSuggestions(text, generatedText) {
  const full = String(text ?? '');
  const generated = String(generatedText ?? '');
  const parsed = parseInlineSuggestions(generated);
  if (parsed.found) return parsed;
  const generatedStart = full.length - generated.length;
  if (generatedStart <= 0) return { found: false, suggestions: [], cleaned: full };
  const opens = [...full.slice(0, generatedStart).matchAll(OPEN_TAG)];
  if (opens.length === 0) return { found: false, suggestions: [], cleaned: full };
  const lastOpen = opens[opens.length - 1];
  const openEnd = lastOpen.index + lastOpen[0].length;
  if (CLOSE_TAG.test(full.slice(openEnd, generatedStart))) return { found: false, suggestions: [], cleaned: full };
  if (!CLOSE_TAG.test(generated)) return { found: false, suggestions: [], cleaned: full };
  return parseInlineSuggestions(full.slice(lastOpen.index));
}
