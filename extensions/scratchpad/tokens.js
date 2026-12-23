export function parseStops(value) {
  if (typeof value !== 'string') return [];
  const stops = [];
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !stops.includes(trimmed)) stops.push(trimmed);
  }
  return stops;
}

export function alignTokens(tokens, text, baseLength) {
  const source = Array.isArray(tokens) ? tokens : [];
  const full = typeof text === 'string' ? text : '';
  const start = Number.isInteger(baseLength) ? Math.max(0, Math.min(full.length, baseLength)) : full.length;
  const generated = full.slice(start);
  let search = 0;
  const aligned = [];
  for (const token of source) {
    if (!token || typeof token !== 'object') break;
    const value = typeof token.token === 'string' ? token.token : '';
    if (!value) continue;
    const offset = generated.indexOf(value, search);
    if (offset === -1) break;
    const tokenStart = start + offset;
    aligned.push({ ...token, start: tokenStart, end: tokenStart + value.length });
    search = offset + value.length;
  }
  return aligned;
}

export function mergeLogprobTokens(current, incoming) {
  const base = Array.isArray(current) ? current : [];
  const next = Array.isArray(incoming) ? incoming : [];
  if (next.length === 0) return base;
  if (base.length === 0) return [...next];
  const sameTokens = (left, right) => left.length === right.length
    && left.every((token, index) => token?.token === right[index]?.token);
  if (sameTokens(base, next)) return base;
  if (next.length > base.length && next.slice(0, base.length).every((token, index) => token?.token === base[index]?.token)) {
    return [...next];
  }
  return [...base, ...next];
}

export function buildSegments(text, tokens) {
  const full = typeof text === 'string' ? text : '';
  const list = Array.isArray(tokens) ? tokens : [];
  const segments = [];
  let cursor = 0;
  for (let index = 0; index < list.length; index += 1) {
    const token = list[index];
    if (!token || !Number.isInteger(token.start) || !Number.isInteger(token.end)) continue;
    if (token.start < cursor || token.end < token.start || token.end > full.length) continue;
    if (token.start > cursor) segments.push({ text: full.slice(cursor, token.start), tokenIndex: -1 });
    segments.push({ text: full.slice(token.start, token.end), tokenIndex: index });
    cursor = token.end;
  }
  if (cursor < full.length) segments.push({ text: full.slice(cursor), tokenIndex: -1 });
  return segments;
}

function probabilityOf(logprob, explicit) {
  if (Number.isFinite(explicit)) return explicit;
  return Number.isFinite(logprob) ? Math.exp(logprob) : null;
}

function cellFor(token) {
  const text = token && typeof token.token === 'string' ? token.token : '';
  if (!text) return null;
  const logprob = Number.isFinite(token.logprob) ? token.logprob : null;
  return {
    token: text,
    logprob,
    probability: probabilityOf(logprob, token.probability)
  };
}

export function displayToken(value) {
  const text = String(value ?? '');
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '↵')
    .replace(/\t/g, '⇥')
    .replace(/ /g, '·') || '·';
}

export function probabilityLabel(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'n/a';
}

export function alternativeCells(token) {
  const chosen = cellFor(token);
  if (!chosen) return [];
  const byText = new Map();
  for (const alternative of Array.isArray(token.alternatives) ? token.alternatives : []) {
    const cell = cellFor(alternative);
    if (!cell) continue;
    const existing = byText.get(cell.token);
    if (!existing || (cell.probability ?? -1) > (existing.probability ?? -1)) byText.set(cell.token, cell);
  }
  byText.set(chosen.token, { ...chosen, chosen: true });
  const cells = [...byText.values()].map(cell => ({
    ...cell,
    label: displayToken(cell.token),
    percent: probabilityLabel(cell.probability),
    chosen: cell.chosen === true
  }));
  cells.sort((left, right) => {
    const leftValue = Number.isFinite(left.probability) ? left.probability : -1;
    const rightValue = Number.isFinite(right.probability) ? right.probability : -1;
    if (rightValue !== leftValue) return rightValue - leftValue;
    if (left.chosen !== right.chosen) return left.chosen ? -1 : 1;
    return left.token.localeCompare(right.token);
  });
  return cells;
}

export function applyAlternative(text, token, replacement) {
  const full = typeof text === 'string' ? text : '';
  if (!token || !Number.isInteger(token.start) || token.start < 0 || token.start > full.length) return full;
  const value = typeof replacement === 'string' ? replacement : '';
  return `${full.slice(0, token.start)}${value}`;
}

export function findTokenAtRects(items, x, y) {
  for (const item of Array.isArray(items) ? items : []) {
    for (const rect of Array.isArray(item?.rects) ? item.rects : []) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return { index: item.index, rect };
      }
    }
  }
  return null;
}
