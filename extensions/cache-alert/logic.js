export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  maxRequests: 12,
  minChars: 20000,
  breakPercent: 25,
  similarityPercent: 50,
  ttlMinutes: 10
});

function boundedNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function normalizeSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    enabled: source.enabled !== false,
    maxRequests: boundedNumber(source.maxRequests, DEFAULT_SETTINGS.maxRequests, 1, 100),
    minChars: boundedNumber(source.minChars, DEFAULT_SETTINGS.minChars, 0, 500000),
    breakPercent: boundedNumber(source.breakPercent, DEFAULT_SETTINGS.breakPercent, 1, 100),
    similarityPercent: boundedNumber(source.similarityPercent, DEFAULT_SETTINGS.similarityPercent, 1, 100),
    ttlMinutes: boundedNumber(source.ttlMinutes, DEFAULT_SETTINGS.ttlMinutes, 1, 120)
  };
}

export function lineChars(line) {
  return line.length + 1;
}

export function totalChars(lines) {
  let total = 0;
  for (const line of lines) total += lineChars(line);
  return total;
}

function splitText(text) {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

function pushText(lines, text) {
  if (typeof text !== 'string' || text === '') return;
  lines.push(...splitText(text));
}

function hashText(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function pushJson(lines, value) {
  const text = JSON.stringify(value, null, 2);
  if (typeof text === 'string') lines.push(...splitText(text));
}

function pushContent(lines, content) {
  if (typeof content === 'string') {
    pushText(lines, content);
    return;
  }
  if (!Array.isArray(content)) {
    if (content !== null && content !== undefined) pushJson(lines, content);
    return;
  }
  for (const part of content) {
    if (!part || typeof part !== 'object') {
      pushText(lines, String(part ?? ''));
      continue;
    }
    if (part.type === 'text') {
      pushText(lines, String(part.text ?? ''));
      continue;
    }
    if (part.type === 'image_url') {
      lines.push(`[image ${hashText(String(part.image_url?.url ?? ''))}]`);
      continue;
    }
    pushJson(lines, part);
  }
}

export function requestToLines(messages, tools) {
  const lines = [];
  if (Array.isArray(tools) && tools.length > 0) {
    lines.push('[tools]');
    pushJson(lines, tools);
  }
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    const role = typeof message.role === 'string' && message.role ? message.role : 'message';
    lines.push(`[${role}]`);
    pushContent(lines, message.content);
    if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
      lines.push('[reasoning]');
      pushText(lines, message.reasoning_content);
    }
    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      for (const call of message.tool_calls) {
        lines.push('[tool call]');
        pushJson(lines, call);
      }
    }
    if (typeof message.tool_call_id === 'string' && message.tool_call_id) {
      lines.push('[tool call id]');
      pushText(lines, message.tool_call_id);
    }
  }
  return lines;
}

export function matchedChars(leftLines, rightLines) {
  const counts = new Map();
  for (const line of leftLines) counts.set(line, (counts.get(line) || 0) + 1);
  let matched = 0;
  for (const line of rightLines) {
    const count = counts.get(line) || 0;
    if (count === 0) continue;
    counts.set(line, count - 1);
    matched += lineChars(line);
  }
  return matched;
}

function commonCharCount(left, right) {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

export function commonPrefix(leftLines, rightLines) {
  const limit = Math.min(leftLines.length, rightLines.length);
  let index = 0;
  let chars = 0;
  while (index < limit && leftLines[index] === rightLines[index]) {
    chars += lineChars(leftLines[index]);
    index += 1;
  }
  let partialChars = 0;
  if (index < limit) {
    partialChars = commonCharCount(leftLines[index], rightLines[index]);
    chars += partialChars;
  }
  return { chars, lines: index, index, partialChars };
}

export function similarityOf(left, right) {
  const overlap = Math.min(left.chars, right.chars);
  if (overlap <= 0) return 0;
  return Math.min(1, matchedChars(left.lines, right.lines) / overlap);
}

function breakOf(prefix, overlap) {
  if (overlap <= 0) return 1;
  return Math.max(0, Math.min(1, 1 - Math.min(prefix.chars, overlap) / overlap));
}

function evictOldest(entries) {
  if (entries.length === 0) return;
  let oldest = 0;
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index].lastSeen < entries[oldest].lastSeen) oldest = index;
  }
  entries.splice(oldest, 1);
}

export function insertEntry(entries, entry, maxRequests) {
  while (entries.length >= maxRequests && entries.length > 0) evictOldest(entries);
  entries.push(entry);
}

export function evaluateRequest(entries, lines, settings, now = Date.now()) {
  const chars = totalChars(lines);
  const ttlMs = settings.ttlMinutes * 60 * 1000;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (now - entries[index].lastSeen > ttlMs) entries.splice(index, 1);
  }
  if (chars < settings.minChars) return { decision: 'skip', chars };
  const next = { lines, chars, lastSeen: now };
  let best = null;
  for (const entry of entries) {
    const overlap = Math.min(entry.chars, chars);
    if (overlap < settings.minChars) continue;
    const similarity = similarityOf(entry, next);
    if (similarity * 100 < settings.similarityPercent) continue;
    const prefix = commonPrefix(entry.lines, lines);
    const breakValue = breakOf(prefix, overlap);
    if (!best || breakValue < best.breakValue) {
      best = { entry, similarity, breakValue, prefix, overlap };
    }
  }
  if (!best) {
    insertEntry(entries, next, settings.maxRequests);
    return { decision: 'add', entry: next, chars };
  }
  if (best.breakValue * 100 >= settings.breakPercent) {
    insertEntry(entries, next, settings.maxRequests);
    return {
      decision: 'alert',
      previous: best.entry,
      entry: next,
      chars,
      similarity: best.similarity,
      breakValue: best.breakValue,
      prefix: best.prefix,
      overlap: best.overlap
    };
  }
  best.entry.lines = lines;
  best.entry.chars = chars;
  best.entry.lastSeen = now;
  return {
    decision: 'replace',
    entry: best.entry,
    chars,
    similarity: best.similarity,
    breakValue: best.breakValue,
    prefix: best.prefix,
    overlap: best.overlap
  };
}

const LCS_CELL_LIMIT = 400000;
const MAX_DIFF_DEPTH = 60;
const LOOKAHEAD = 24;

function sameRow(oldNumber, newNumber, text) {
  return { type: 'same', oldNumber, newNumber, text };
}

function delRow(oldNumber, text) {
  return { type: 'del', oldNumber, newNumber: null, text };
}

function addRow(newNumber, text) {
  return { type: 'add', oldNumber: null, newNumber, text };
}

function diffLcs(oldLines, newLines, oldStart, oldEnd, newStart, newEnd, rows) {
  const rowCount = oldEnd - oldStart;
  const columnCount = newEnd - newStart;
  const table = Array.from({ length: rowCount + 1 }, () => Array.from({ length: columnCount + 1 }, () => 0));
  for (let row = rowCount - 1; row >= 0; row -= 1) {
    for (let column = columnCount - 1; column >= 0; column -= 1) {
      table[row][column] = oldLines[oldStart + row] === newLines[newStart + column]
        ? table[row + 1][column + 1] + 1
        : Math.max(table[row + 1][column], table[row][column + 1]);
    }
  }
  let row = 0;
  let column = 0;
  while (row < rowCount && column < columnCount) {
    if (oldLines[oldStart + row] === newLines[newStart + column]) {
      rows.push(sameRow(oldStart + row + 1, newStart + column + 1, oldLines[oldStart + row]));
      row += 1;
      column += 1;
    } else if (table[row + 1][column] >= table[row][column + 1]) {
      rows.push(delRow(oldStart + row + 1, oldLines[oldStart + row]));
      row += 1;
    } else {
      rows.push(addRow(newStart + column + 1, newLines[newStart + column]));
      column += 1;
    }
  }
  while (row < rowCount) {
    rows.push(delRow(oldStart + row + 1, oldLines[oldStart + row]));
    row += 1;
  }
  while (column < columnCount) {
    rows.push(addRow(newStart + column + 1, newLines[newStart + column]));
    column += 1;
  }
}

function greedyDiff(oldLines, newLines, oldStart, oldEnd, newStart, newEnd, rows) {
  let oldIndex = oldStart;
  let newIndex = newStart;
  while (oldIndex < oldEnd && newIndex < newEnd) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      rows.push(sameRow(oldIndex + 1, newIndex + 1, oldLines[oldIndex]));
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    let bestOld = 0;
    let bestNew = 0;
    let bestScore = Infinity;
    const maxOld = Math.min(LOOKAHEAD, oldEnd - oldIndex - 1);
    const maxNew = Math.min(LOOKAHEAD, newEnd - newIndex - 1);
    for (let lookOld = 0; lookOld <= maxOld; lookOld += 1) {
      for (let lookNew = 0; lookNew <= maxNew; lookNew += 1) {
        if (lookOld === 0 && lookNew === 0) continue;
        if (oldLines[oldIndex + lookOld] !== newLines[newIndex + lookNew]) continue;
        let score = lookOld + lookNew;
        if (oldIndex + lookOld + 1 < oldEnd
          && newIndex + lookNew + 1 < newEnd
          && oldLines[oldIndex + lookOld + 1] === newLines[newIndex + lookNew + 1]) {
          score -= 0.5;
        }
        if (score < bestScore) {
          bestScore = score;
          bestOld = lookOld;
          bestNew = lookNew;
        }
      }
    }
    if (bestScore === Infinity) {
      rows.push(delRow(oldIndex + 1, oldLines[oldIndex]));
      rows.push(addRow(newIndex + 1, newLines[newIndex]));
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    for (let offset = 0; offset < bestOld; offset += 1) {
      rows.push(delRow(oldIndex + offset + 1, oldLines[oldIndex + offset]));
    }
    for (let offset = 0; offset < bestNew; offset += 1) {
      rows.push(addRow(newIndex + offset + 1, newLines[newIndex + offset]));
    }
    oldIndex += bestOld;
    newIndex += bestNew;
  }
  while (oldIndex < oldEnd) {
    rows.push(delRow(oldIndex + 1, oldLines[oldIndex]));
    oldIndex += 1;
  }
  while (newIndex < newEnd) {
    rows.push(addRow(newIndex + 1, newLines[newIndex]));
    newIndex += 1;
  }
}

function longestIncreasing(anchors) {
  if (anchors.length <= 1) return anchors;
  const tails = [];
  const tailIndexes = [];
  const previous = Array.from({ length: anchors.length }, () => -1);
  for (let index = 0; index < anchors.length; index += 1) {
    const value = anchors[index].newIndex;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle] < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tailIndexes[low - 1];
    tails[low] = value;
    tailIndexes[low] = index;
  }
  const result = [];
  let cursor = tailIndexes[tailIndexes.length - 1];
  while (cursor !== -1) {
    result.push(anchors[cursor]);
    cursor = previous[cursor];
  }
  result.reverse();
  return result;
}

function uniqueAnchors(oldLines, newLines, oldStart, oldEnd, newStart, newEnd) {
  const oldCounts = new Map();
  for (let index = oldStart; index < oldEnd; index += 1) {
    const line = oldLines[index];
    oldCounts.set(line, (oldCounts.get(line) || 0) + 1);
  }
  const newCounts = new Map();
  for (let index = newStart; index < newEnd; index += 1) {
    const line = newLines[index];
    newCounts.set(line, (newCounts.get(line) || 0) + 1);
  }
  const newPositions = new Map();
  for (let index = newStart; index < newEnd; index += 1) {
    const line = newLines[index];
    if (newCounts.get(line) === 1) newPositions.set(line, index);
  }
  const anchors = [];
  for (let index = oldStart; index < oldEnd; index += 1) {
    const line = oldLines[index];
    if (oldCounts.get(line) !== 1 || newCounts.get(line) !== 1) continue;
    anchors.push({ oldIndex: index, newIndex: newPositions.get(line) });
  }
  return longestIncreasing(anchors);
}

function diffRange(oldLines, newLines, oldStart, oldEnd, newStart, newEnd, rows, depth) {
  while (oldStart < oldEnd && newStart < newEnd && oldLines[oldStart] === newLines[newStart]) {
    rows.push(sameRow(oldStart + 1, newStart + 1, oldLines[oldStart]));
    oldStart += 1;
    newStart += 1;
  }
  let suffix = 0;
  while (oldEnd - suffix > oldStart
    && newEnd - suffix > newStart
    && oldLines[oldEnd - suffix - 1] === newLines[newEnd - suffix - 1]) {
    suffix += 1;
  }
  const oldBodyEnd = oldEnd - suffix;
  const newBodyEnd = newEnd - suffix;
  if (oldStart >= oldBodyEnd) {
    for (let index = newStart; index < newBodyEnd; index += 1) {
      rows.push(addRow(index + 1, newLines[index]));
    }
  } else if (newStart >= newBodyEnd) {
    for (let index = oldStart; index < oldBodyEnd; index += 1) {
      rows.push(delRow(index + 1, oldLines[index]));
    }
  } else {
    const product = (oldBodyEnd - oldStart) * (newBodyEnd - newStart);
    if (product <= LCS_CELL_LIMIT) {
      diffLcs(oldLines, newLines, oldStart, oldBodyEnd, newStart, newBodyEnd, rows);
    } else if (depth >= MAX_DIFF_DEPTH) {
      greedyDiff(oldLines, newLines, oldStart, oldBodyEnd, newStart, newBodyEnd, rows);
    } else {
      const anchors = uniqueAnchors(oldLines, newLines, oldStart, oldBodyEnd, newStart, newBodyEnd);
      if (anchors.length === 0) {
        greedyDiff(oldLines, newLines, oldStart, oldBodyEnd, newStart, newBodyEnd, rows);
      } else {
        let nextOld = oldStart;
        let nextNew = newStart;
        for (const anchor of anchors) {
          diffRange(oldLines, newLines, nextOld, anchor.oldIndex, nextNew, anchor.newIndex, rows, depth + 1);
          rows.push(sameRow(anchor.oldIndex + 1, anchor.newIndex + 1, oldLines[anchor.oldIndex]));
          nextOld = anchor.oldIndex + 1;
          nextNew = anchor.newIndex + 1;
        }
        diffRange(oldLines, newLines, nextOld, oldBodyEnd, nextNew, newBodyEnd, rows, depth + 1);
      }
    }
  }
  for (let offset = 0; offset < suffix; offset += 1) {
    const oldIndex = oldEnd - suffix + offset;
    const newIndex = newEnd - suffix + offset;
    rows.push(sameRow(oldIndex + 1, newIndex + 1, oldLines[oldIndex]));
  }
}

export function diffRows(previousLines, currentLines) {
  const rows = [];
  diffRange(previousLines, currentLines, 0, previousLines.length, 0, currentLines.length, rows, 0);
  return rows;
}

function makeHunk(rows, start, end, first) {
  const slice = rows.slice(start, end);
  let firstChange = -1;
  if (first) {
    firstChange = slice.findIndex(row => row.type !== 'same');
    if (firstChange !== -1) {
      let end = firstChange;
      while (end < slice.length && slice[end].type !== 'same') {
        slice[end].break = true;
        end += 1;
      }
    }
  }
  const oldNumbers = slice.map(row => row.oldNumber).filter(value => value !== null);
  const newNumbers = slice.map(row => row.newNumber).filter(value => value !== null);
  const oldStart = oldNumbers.length > 0 ? oldNumbers[0] : 1;
  const newStart = newNumbers.length > 0 ? newNumbers[0] : 1;
  return {
    start,
    end,
    break: first && firstChange !== -1,
    header: `@@ -${oldStart},${oldNumbers.length} +${newStart},${newNumbers.length} @@`,
    rows: slice
  };
}

export function diffHunks(previousLines, currentLines, context = 3) {
  const rows = diffRows(previousLines, currentLines);
  const changes = [];
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index].type !== 'same') changes.push(index);
  }
  if (changes.length === 0) return [];
  const hunks = [];
  let start = Math.max(0, changes[0] - context);
  let last = changes[0];
  for (let index = 1; index < changes.length; index += 1) {
    const change = changes[index];
    if (change - last - 1 <= context * 2) {
      last = change;
      continue;
    }
    hunks.push(makeHunk(rows, start, Math.min(rows.length, last + context + 1), hunks.length === 0));
    start = Math.max(0, change - context);
    last = change;
  }
  hunks.push(makeHunk(rows, start, Math.min(rows.length, last + context + 1), hunks.length === 0));
  return hunks;
}
