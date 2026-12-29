export function escapeHtml(text) {
  return text ? text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;') : "";
}

export function isEscaped(text, index) {
  let backslashes = 0;
  let cursor = index - 1;
  while (cursor >= 0 && text[cursor] === '\\') {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

export function findUnescaped(text, pattern, from) {
  let index = text.indexOf(pattern, from);
  while (index !== -1) {
    if (!isEscaped(text, index)) return index;
    index = text.indexOf(pattern, index + 1);
  }
  return -1;
}

export function backtickRunLength(text, start) {
  let end = start;
  while (text[end] === '`') end += 1;
  return end - start;
}

export function findClosingBackticks(text, from, length) {
  let index = from;
  while (index < text.length) {
    const next = text.indexOf('`', index);
    if (next === -1) return -1;
    const runLength = backtickRunLength(text, next);
    if (runLength === length) return next;
    index = next + runLength;
  }
  return -1;
}

export function parseBracketLink(text, open) {
  let depth = 0;
  let labelEnd = -1;

  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '[' && !isEscaped(text, index)) depth += 1;
    else if (char === ']' && !isEscaped(text, index)) {
      depth -= 1;
      if (depth === 0) {
        labelEnd = index;
        break;
      }
    }
  }

  if (labelEnd === -1 || text[labelEnd + 1] !== '(') return null;
  const urlStart = labelEnd + 2;
  let urlDepth = 0;
  let end = -1;

  for (let index = urlStart; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(' && !isEscaped(text, index)) urlDepth += 1;
    else if (char === ')' && !isEscaped(text, index)) {
      if (urlDepth === 0) {
        end = index;
        break;
      }
      urlDepth -= 1;
    }
  }

  if (end === -1) return null;
  const label = text.slice(open + 1, labelEnd);
  const destination = text.slice(urlStart, end).trim();
  const target = destination.split(/\s+/)[0];
  return { label, target, destination, end };
}
