const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'
]);

const SKIP_TAGS = new Set(['script', 'style', 'template']);

const WORD = /[\p{L}\p{N}_]+/gu;
const ALIGN_WINDOW = 80;

function wordTokens(text) {
  WORD.lastIndex = 0;
  const tokens = [];
  for (const match of text.matchAll(WORD)) {
    tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

function macroRanges(text) {
  const ranges = [];
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf('{{', index);
    if (start === -1) break;
    const end = text.indexOf('}}', start + 2);
    if (end === -1) break;
    ranges.push({ start, end: end + 2 });
    index = end + 2;
  }
  return ranges;
}

function rawWordTokens(text) {
  const ranges = macroRanges(text);
  return wordTokens(text).filter(token => !ranges.some(range => token.start >= range.start && token.start < range.end));
}

function alignTokens(source, target) {
  const mapping = new Int32Array(target.length).fill(-1);
  const findAhead = (tokens, from, text) => {
    const limit = Math.min(tokens.length, from + ALIGN_WINDOW);
    for (let index = from; index < limit; index += 1) {
      if (tokens[index].text === text) return index;
    }
    return -1;
  };
  let sourceIndex = 0;
  let targetIndex = 0;
  while (targetIndex < target.length && sourceIndex < source.length) {
    if (source[sourceIndex].text === target[targetIndex].text) {
      mapping[targetIndex] = sourceIndex;
      sourceIndex += 1;
      targetIndex += 1;
      continue;
    }
    const sourceHit = findAhead(source, sourceIndex + 1, target[targetIndex].text);
    const targetHit = findAhead(target, targetIndex + 1, source[sourceIndex].text);
    if (targetHit !== -1 && (sourceHit === -1 || targetHit - targetIndex < sourceHit - sourceIndex)) {
      mapping[targetHit] = sourceIndex;
      sourceIndex += 1;
      targetIndex = targetHit + 1;
      continue;
    }
    if (sourceHit !== -1) {
      sourceIndex = sourceHit;
      continue;
    }
    targetIndex += 1;
  }
  return mapping;
}

function mappedOffset(offset, renderedWords, rawWords, mapping, rawLength) {
  let containing = -1;
  for (let index = 0; index < renderedWords.length; index += 1) {
    const word = renderedWords[index];
    if (offset >= word.start && offset <= word.end) {
      containing = index;
      break;
    }
    if (word.start > offset) break;
  }
  if (containing !== -1 && mapping[containing] >= 0) {
    const rendered = renderedWords[containing];
    const raw = rawWords[mapping[containing]];
    return raw.start + Math.min(offset - rendered.start, raw.end - raw.start);
  }
  let previous = -1;
  let next = -1;
  for (let index = 0; index < renderedWords.length; index += 1) {
    if (mapping[index] < 0) continue;
    if (renderedWords[index].end <= offset) previous = index;
    else {
      next = index;
      break;
    }
  }
  if (previous !== -1 && next !== -1) {
    const previousRendered = renderedWords[previous];
    const nextRendered = renderedWords[next];
    const previousRaw = rawWords[mapping[previous]];
    const nextRaw = rawWords[mapping[next]];
    const gap = nextRendered.start - previousRendered.end;
    const ratio = gap > 0 ? Math.min(1, Math.max(0, (offset - previousRendered.end) / gap)) : 0;
    const rawGap = Math.max(0, nextRaw.start - previousRaw.end);
    return Math.round(previousRaw.end + ratio * rawGap);
  }
  if (previous !== -1) {
    const rendered = renderedWords[previous];
    const raw = rawWords[mapping[previous]];
    return Math.min(rawLength, raw.end + Math.max(0, offset - rendered.end));
  }
  if (next !== -1) {
    const rendered = renderedWords[next];
    const raw = rawWords[mapping[next]];
    return Math.max(0, raw.start - Math.max(0, rendered.start - offset));
  }
  return 0;
}

function flattenRendered(container) {
  let text = '';
  const starts = new Map();
  const nodes = [];
  const visit = node => {
    if (node.nodeType === 3) {
      starts.set(node, text.length);
      nodes.push(node);
      text += node.data;
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (tag === 'br' || tag === 'img') {
      text += '\n';
      return;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block) text += '\n';
    for (const child of node.childNodes) visit(child);
    if (block) text += '\n';
  };
  visit(container);
  return { text, starts, nodes };
}

function pointPosition(clientX, clientY, shadowRoot) {
  if (document.caretPositionFromPoint) {
    let position = null;
    try {
      position = shadowRoot
        ? document.caretPositionFromPoint(clientX, clientY, { shadowRoots: [shadowRoot] })
        : document.caretPositionFromPoint(clientX, clientY);
    } catch {
      position = null;
    }
    if (position) return { node: position.offsetNode, offset: position.offset };
  }
  if (!shadowRoot && document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(clientX, clientY);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

function flatOffsetAt(flat, position) {
  if (position.node.nodeType === 3) {
    const start = flat.starts.get(position.node);
    if (start !== undefined) return start + position.offset;
  }
  const range = document.createRange();
  try {
    range.setStart(position.node, position.offset);
  } catch {
    return flat.text.length;
  }
  range.collapse(true);
  for (const node of flat.nodes) {
    let comparison;
    try {
      comparison = range.comparePoint(node, 0);
    } catch {
      comparison = 1;
    }
    if (comparison !== -1) return flat.starts.get(node);
  }
  return flat.text.length;
}

function lineTopAt(position) {
  const { node, offset } = position;
  if (node.nodeType === 3 && node.data.length) {
    const start = Math.min(offset, node.data.length - 1);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + 1);
    const rects = range.getClientRects();
    if (rects.length) return rects[0].top;
  }
  const element = node.nodeType === 1 ? node : node.parentElement;
  return element ? element.getBoundingClientRect().top : null;
}

function mirrorFor(control) {
  const rect = control.getBoundingClientRect();
  const style = getComputedStyle(control);
  const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
  const paddingRight = Number.parseFloat(style.paddingRight) || 0;
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const mirror = document.createElement('div');
  Object.assign(mirror.style, {
    position: 'fixed',
    left: `${rect.left + paddingLeft}px`,
    top: `${rect.top + paddingTop}px`,
    width: `${Math.max(0, control.clientWidth - paddingLeft - paddingRight)}px`,
    margin: '0',
    padding: '0',
    border: '0',
    boxSizing: 'border-box',
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    fontVariant: style.fontVariant,
    letterSpacing: style.letterSpacing,
    lineHeight: style.lineHeight,
    textTransform: style.textTransform,
    whiteSpace: 'pre-wrap',
    overflowWrap: style.overflowWrap || 'anywhere',
    wordBreak: style.wordBreak,
    tabSize: style.tabSize,
    opacity: '0',
    color: 'transparent'
  });
  return mirror;
}

export function renderedOffsetToRaw(offset, renderedText, rawText) {
  const renderedWords = wordTokens(renderedText);
  const rawWords = rawWordTokens(rawText);
  if (renderedWords.length === 0 || rawWords.length === 0) return rawText.length;
  const mapping = alignTokens(rawWords, renderedWords);
  return Math.max(0, Math.min(rawText.length, mappedOffset(offset, renderedWords, rawWords, mapping, rawText.length)));
}

function rawImageOffset(rawText, source) {
  const value = String(source ?? '').trim();
  if (!value) return null;
  const at = rawText.indexOf(value);
  if (at === -1) return null;
  const markdown = rawText.lastIndexOf('![', at);
  if (markdown !== -1 && at - markdown < 1000) return markdown;
  const html = rawText.toLowerCase().lastIndexOf('<img', at);
  if (html !== -1 && at - html < 2000) return html;
  return at;
}

export function renderedClickTarget(container, clientX, clientY, rawText, options = {}) {
  const shadowRoot = options.shadowRoot || null;
  const element = shadowRoot && shadowRoot.elementFromPoint
    ? shadowRoot.elementFromPoint(clientX, clientY)
    : document.elementFromPoint ? document.elementFromPoint(clientX, clientY) : null;
  const image = element && container.contains(element) && element.closest ? element.closest('img') : null;
  if (image) {
    const source = image.closest?.('[data-asset-uri]')?.getAttribute('data-asset-uri')
      || image.getAttribute('src');
    const offset = rawImageOffset(rawText, source);
    if (offset !== null) return { offset, top: image.getBoundingClientRect().top };
  }
  const position = pointPosition(clientX, clientY, shadowRoot);
  if (!position || !container.contains(position.node)) return { offset: rawText.length, top: null };
  const flat = flattenRendered(container);
  const offset = renderedOffsetToRaw(flatOffsetAt(flat, position), flat.text, rawText);
  return { offset, top: lineTopAt(position) };
}

export function caretLineTop(control, index) {
  const value = control.value;
  const caret = Math.max(0, Math.min(index, value.length));
  if (!value) return control.getBoundingClientRect().top;
  const mirror = mirrorFor(control);
  const wrapStart = caret < value.length ? caret : caret - 1;
  mirror.appendChild(document.createTextNode(value.slice(0, wrapStart)));
  const marker = document.createElement('span');
  marker.textContent = value.slice(wrapStart, wrapStart + 1);
  mirror.appendChild(marker);
  mirror.appendChild(document.createTextNode(value.slice(wrapStart + 1)));
  document.body.appendChild(mirror);
  try {
    const rect = marker.getBoundingClientRect();
    return rect.height ? rect.top : control.getBoundingClientRect().top;
  } finally {
    mirror.remove();
  }
}

