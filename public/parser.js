import { findTagEnd, sanitizeHtml } from './html.js';

export function escapeHtml(text) {
  return text ? text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;') : "";
}

const HTML_BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'audio', 'base', 'basefont', 'blockquote', 'body', 'canvas', 'caption',
  'center', 'col', 'colgroup', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'head', 'header', 'hgroup', 'hr', 'html', 'iframe', 'legend', 'li', 'link', 'main', 'math', 'menu',
  'menuitem', 'nav', 'noframes', 'noscript', 'ol', 'optgroup', 'option', 'p', 'param', 'picture',
  'pre', 'script', 'section', 'source', 'style', 'summary', 'svg', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'title', 'tr', 'track', 'ul', 'video', 'xmp'
]);

const HTML_RAW_TEXT_TAGS = new Set([
  'iframe', 'noembed', 'noframes', 'noscript', 'plaintext', 'script', 'style', 'textarea', 'title', 'xmp'
]);

const HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const HTML_BLANK_LINE_TAGS = new Set(['p']);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function htmlBlockTag(trimmed) {
  const match = trimmed.match(/^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>]|$)/);
  if (!match) return '';
  const tag = match[1].toLowerCase();
  return HTML_BLOCK_TAGS.has(tag) ? tag : '';
}

function isHtmlBlockComplete(block, content) {
  const tag = block.tag;
  const source = content.join('\n');
  if (HTML_VOID_TAGS.has(tag)) return true;
  if (HTML_RAW_TEXT_TAGS.has(tag)) return new RegExp(`</\\s*${escapeRegExp(tag)}\\b`, 'i').test(source);
  if (HTML_BLANK_LINE_TAGS.has(tag) && content.slice(1).some(line => line.trim() === '')) return true;

  const pattern = new RegExp(`<\\s*/?\\s*${escapeRegExp(tag)}\\b[^>]*>`, 'gis');
  let depth = 0;
  let opened = false;

  for (const match of source.matchAll(pattern)) {
    const token = match[0];
    const closing = /^<\s*\//.test(token);
    const selfClosing = /\/\s*>$/.test(token);
    if (closing) depth -= 1;
    else if (!selfClosing) {
      depth += 1;
      opened = true;
    }
  }

  return opened && depth <= 0;
}

class HtmlProtector {
  constructor() {
    this.values = [];
  }

  add(value) {
    this.values.push(value);
    return `\uE002${this.values.length - 1}\uE003`;
  }

  restore(html) {
    return html.replace(/\uE002(\d+)\uE003/g, (match, index) => this.values[Number(index)] ?? '');
  }
}

function protectInlineHtml(text, options, protector) {
  let output = '';
  let index = 0;
  let svgDepth = 0;

  while (index < text.length) {
    const open = text.indexOf('<', index);
    const tick = findUnescaped(text, '`', index);

    if (tick !== -1 && (open === -1 || tick < open)) {
      const runLength = backtickRunLength(text, tick);
      const close = findClosingBackticks(text, tick + runLength, runLength);
      if (close === -1) {
        output += text.slice(index);
        break;
      }
      output += text.slice(index, close + runLength);
      index = close + runLength;
      continue;
    }

    if (open === -1) {
      output += text.slice(index);
      break;
    }

    output += text.slice(index, open);
    if (isEscaped(text, open)) {
      output += '<';
      index = open + 1;
      continue;
    }

    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4);
      index = end === -1 ? text.length : end + 3;
      continue;
    }

    const next = text[open + 1];
    if (next === '!' || next === '?') {
      const end = text.indexOf('>', open + 2);
      index = end === -1 ? text.length : end + 1;
      continue;
    }

    const afterOpen = text.slice(open + 1);
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(afterOpen)) {
      output += '<';
      index = open + 1;
      continue;
    }

    const tagMatch = afterOpen.match(/^\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!tagMatch) {
      output += '<';
      index = open + 1;
      continue;
    }

    const end = findTagEnd(text, open + 1);
    if (end === -1) {
      output += text.slice(open);
      break;
    }

    const rawTag = text.slice(open, end + 1);
    const tag = tagMatch[1].toLowerCase();
    const closing = rawTag.startsWith('</');
    const selfClosing = /\/\s*>$/.test(rawTag);

    if (!closing && HTML_RAW_TEXT_TAGS.has(tag)) {
      const close = text.slice(end + 1).search(new RegExp(`</\\s*${escapeRegExp(tag)}\\b`, 'i'));
      if (close === -1) break;
      const closeEnd = findTagEnd(text, end + 1 + close + 2);
      index = closeEnd === -1 ? text.length : closeEnd + 1;
      continue;
    }

    const sanitized = sanitizeHtml(rawTag, { ...options, svg: svgDepth > 0 || tag === 'svg' });
    if (sanitized) output += protector.add(sanitized);
    if (tag === 'svg') {
      if (closing) svgDepth = Math.max(0, svgDepth - 1);
      else if (!selfClosing) svgDepth += 1;
    }
    index = end + 1;
  }

  return output;
}

const LATEX_SYMBOLS = {
  'rightarrow': '→',
  'leftarrow': '←',
  'leftrightarrow': '↔',
  'Rightarrow': '⇒',
  'Leftarrow': '⇐',
  'Leftrightarrow': '⇔',
  'pm': '±',
  'infty': '∞',
  'times': '×',
  'div': '÷',
  'approx': '≈',
  'neq': '≠',
  'leq': '≤',
  'geq': '≥',
  'alpha': 'α',
  'beta': 'β',
  'gamma': 'γ',
  'Delta': 'Δ',
  'pi': 'π',
  'theta': 'θ'
};

const DRAFT_MARKERS = ['&quot;', '**', '~~', '*'];

function completeDraftMarkers(text) {
  const stack = [];
  let index = 0;

  while (index < text.length) {
    const marker = DRAFT_MARKERS.find(item => text.startsWith(item, index));
    if (marker) {
      if (stack[stack.length - 1] === marker) stack.pop();
      else stack.push(marker);
      index += marker.length;
      continue;
    }
    if (text[index] === '“') stack.push('”');
    else if (text[index] === '”' && stack[stack.length - 1] === '”') stack.pop();
    index += 1;
  }

  return text + stack.reverse().join('');
}

const ESCAPABLE_PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const ESCAPED_ENTITIES = ['&quot;', '&amp;', '&lt;', '&gt;', '&#039;'];

function protectEscapes(text) {
  const values = [];
  let output = '';
  let index = 0;

  while (index < text.length) {
    if (text[index] === '\\') {
      const entity = ESCAPED_ENTITIES.find(value => text.startsWith(value, index + 1));
      const next = entity ? null : text[index + 1];
      if (entity || (next && ESCAPABLE_PUNCTUATION.includes(next))) {
        values.push(entity || next);
        output += `\uE000${values.length - 1}\uE001`;
        index += entity ? entity.length + 1 : 2;
        continue;
      }
    }
    output += text[index];
    index += 1;
  }

  return {
    text: output,
    restore(html) {
      return html.replace(/\uE000(\d+)\uE001/g, (match, value) => values[Number(value)]);
    }
  };
}

function formatText(text, draft = false) {
  const protectedText = protectEscapes(text);
  const source = draft ? completeDraftMarkers(protectedText.text) : protectedText.text;
  const html = source
    .replace(/\$\\([a-zA-Z]+)\$/g, (match, cmd) => LATEX_SYMBOLS[cmd] || match)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\b__([^_]+)__\b/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\b_([^_]+)_\b/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/&quot;([\s\S]*?)&quot;/g, '<span class="quoted">&quot;$1&quot;</span>')
    .replace(/“([\s\S]*?)”/g, '<span class="quoted">“$1”</span>');
  return protectedText.restore(html);
}

function isEscaped(text, index) {
  let backslashes = 0;
  let cursor = index - 1;
  while (cursor >= 0 && text[cursor] === '\\') {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

function findUnescaped(text, pattern, from, extra = 0) {
  let index = text.indexOf(pattern, from);
  while (index !== -1) {
    if (!isEscaped(text, index) && !isEscaped(text, index + extra)) return index;
    index = text.indexOf(pattern, index + 1);
  }
  return -1;
}

function normalizeUrl(value) {
  const url = String(value ?? '').trim();
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (/^\/\//.test(url)) return url;
  if (/^\/(?!\/)/.test(url)) return url;
  return '';
}

function linkTitle(url) {
  const match = url.match(/^(?:https?:)?\/\/([^/?#]+)/i);
  return match ? match[1] : url;
}

function parseBracketLink(text, open) {
  let depth = 0;
  let labelEnd = -1;

  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '[') depth += 1;
    else if (char === ']') {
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
    if (char === '(') urlDepth += 1;
    else if (char === ')') {
      if (urlDepth === 0) {
        end = index;
        break;
      }
      urlDepth -= 1;
    }
  }

  if (end === -1) return null;
  const label = text.slice(open + 1, labelEnd);
  const target = text.slice(urlStart, end).trim().split(/\s+/)[0];
  return { label, target, end };
}

function parseImageToken(text, open) {
  const link = parseBracketLink(text, open + 1);
  if (!link) return null;
  const url = normalizeUrl(link.target);
  if (!url) return null;
  return { alt: link.label, url, end: link.end };
}

function decodeImageUrl(url) {
  return url.replace(/&(amp|lt|gt|quot|#039);/g, (match, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    return "'";
  });
}

function imageMetadataKey(url) {
  const decoded = decodeImageUrl(url);
  return decoded.startsWith('//') ? `https:${decoded}` : decoded;
}

function imageSizeAttributes(url, imageMetadata) {
  const metadata = imageMetadata && imageMetadata[imageMetadataKey(url)];
  if (!metadata) return '';
  const { width, height } = metadata;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return '';
  return ` width="${width}" height="${height}"`;
}

function findLinkOpen(text, from) {
  let index = text.indexOf('[', from);
  while (index !== -1) {
    const imageBracket = text[index - 1] === '!' && !isEscaped(text, index - 1);
    if (!imageBracket && !isEscaped(text, index)) return index;
    index = text.indexOf('[', index + 1);
  }
  return -1;
}

function parseAutolink(text, open) {
  const close = text.indexOf('&gt;', open + 4);
  if (close === -1) return null;
  const target = text.slice(open + 4, close);
  if (!/^https?:\/\/[^\s]+$/i.test(target)) return null;
  const url = normalizeUrl(target);
  if (!url) return null;
  return { target, url, end: close + 4 };
}

function svgFenceSource(lang, content) {
  const language = String(lang ?? '').toLowerCase();
  if (language && language !== 'svg') return null;
  const tagged = language === 'svg';
  const source = content.join('\n').trimStart();
  if (!source) return tagged ? '' : null;
  if (/^<\?xml\b/i.test(source) && !/\?>/i.test(source)) return tagged ? '' : null;
  const body = source.replace(/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!DOCTYPE[^>]*>\s*)?/i, '').trimStart();
  if (/^<svg(?=[\s/>]|$)/i.test(body)) return body;
  if (!tagged) return null;
  const lower = body.toLowerCase();
  if (lower === '' || '<svg'.startsWith(lower) || lower.startsWith('<!doctype')) return '';
  return null;
}

function backtickRunLength(text, start) {
  let end = start;
  while (text[end] === '`') end += 1;
  return end - start;
}

function findClosingBackticks(text, from, length) {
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

function inlineFormatting(text, images, draft = false, imageMetadata = null) {
  let html = '';
  let index = 0;

  while (index < text.length) {
    const codeOpen = findUnescaped(text, '`', index);
    const imageOpen = images ? findUnescaped(text, '![', index, 1) : -1;
    const linkOpen = findLinkOpen(text, index);
    const autolinkOpen = findUnescaped(text, '&lt;', index);
    const candidates = [
      { open: codeOpen, kind: 'code' },
      { open: imageOpen, kind: 'image' },
      { open: linkOpen, kind: 'link' },
      { open: autolinkOpen, kind: 'autolink' }
    ].filter(candidate => candidate.open !== -1);

    if (candidates.length === 0) {
      html += formatText(text.slice(index), draft);
      break;
    }

    candidates.sort((a, b) => a.open - b.open);
    const { open, kind } = candidates[0];

    if (kind === 'code') {
      const openLength = backtickRunLength(text, open);
      const close = findClosingBackticks(text, open + openLength, openLength);
      if (close === -1) {
        html += formatText(text.slice(index), draft);
        break;
      }
      let content = text.slice(open + openLength, close);
      if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
        content = content.slice(1, -1);
      }
      html += formatText(text.slice(index, open));
      html += `<code>${content}</code>`;
      index = close + openLength;
      continue;
    }

    if (kind === 'image') {
      const image = parseImageToken(text, open);
      if (!image) {
        html += formatText(text.slice(index, open + 2));
        index = open + 2;
        continue;
      }

      html += formatText(text.slice(index, open));
      html += `<img class="markdown-image" src="${image.url}" alt="${image.alt}"${imageSizeAttributes(image.url, imageMetadata)} loading="lazy" referrerpolicy="no-referrer">`;
      index = image.end + 1;
      continue;
    }

    if (kind === 'autolink') {
      const autolink = parseAutolink(text, open);
      if (!autolink) {
        html += formatText(text.slice(index, open + 4));
        index = open + 4;
        continue;
      }

      html += formatText(text.slice(index, open));
      html += `<a class="markdown-link" href="${autolink.url}" title="${linkTitle(autolink.url)}" target="_blank" rel="noopener noreferrer">${autolink.target}</a>`;
      index = autolink.end;
      continue;
    }

    const link = parseBracketLink(text, open);
    const url = link ? normalizeUrl(link.target) : '';
    if (!url) {
      html += formatText(text.slice(index, open + 1));
      index = open + 1;
      continue;
    }

    html += formatText(text.slice(index, open));
    html += `<a class="markdown-link" href="${url}" title="${linkTitle(url)}" target="_blank" rel="noopener noreferrer">${inlineFormatting(link.label, images, draft, imageMetadata)}</a>`;
    index = link.end + 1;
  }

  return html;
}

function indentationWidth(whitespace) {
  return whitespace.replace(/\t/g, '    ').length;
}

function splitTableRow(line) {
  let pipes = 0;
  let start = 0;
  const cells = [];

  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '|' && !isEscaped(line, index)) {
      cells.push(line.slice(start, index).trim());
      start = index + 1;
      pipes += 1;
    }
  }

  if (pipes === 0) return null;
  cells.push(line.slice(start).trim());
  if (line.startsWith('|')) cells.shift();
  const last = line.length - 1;
  if (line[last] === '|' && !isEscaped(line, last)) cells.pop();
  return cells;
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every(cell => /^:?-+:?$/.test(cell));
}

function parseAlignments(cells) {
  return cells.map(cell => {
    if (/^:-+:$/.test(cell)) return 'center';
    if (/^:-+$/.test(cell)) return 'left';
    if (/^-+:$/.test(cell)) return 'right';
    return '';
  });
}

function alignmentStyle(alignments, column) {
  const alignment = alignments[column];
  return alignment ? ` style="text-align: ${alignment}"` : '';
}

function listTag(item) {
  return /^\d/.test(item.marker) ? 'ol' : 'ul';
}

function renderListLevel(items, start, indent, parser, draft) {
  const tag = listTag(items[start]);
  const startNumber = tag === 'ol' ? parseInt(items[start].marker, 10) : 1;
  const startAttr = tag === 'ol' && Number.isFinite(startNumber) && startNumber > 1 ? ` start="${startNumber}"` : '';
  let html = `<${tag}${startAttr}>`;
  let index = start;

  while (index < items.length) {
    const item = items[index];
    if (item.indent < indent) break;
    if (item.indent > indent) break;
    if (listTag(item) !== tag) break;

    const itemIndex = index;
    index += 1;
    const taskMatch = item.text.match(/^\[([ xX])\](?:\s+(.*))?$/);
    const checked = Boolean(taskMatch) && taskMatch[1].toLowerCase() === 'x';
    const task = taskMatch
      ? `<span class="markdown-task${checked ? ' checked' : ''}" role="checkbox" aria-checked="${checked}" aria-disabled="true"></span> `
      : '';
    const itemText = taskMatch ? (taskMatch[2] ?? '') : item.text;
    const itemClass = taskMatch ? ' class="task-list-item"' : '';
    html += `<li${itemClass}>${task}${parser.inlineText(itemText, draft && itemIndex === items.length - 1)}`;

    while (index < items.length && items[index].indent > indent) {
      const nestedIndent = items[index].indent;
      const [nestedHtml, nextIndex] = renderListLevel(items, index, nestedIndent, parser, draft);
      html += nestedHtml;
      index = nextIndex;
    }

    html += '</li>';
  }

  html += `</${tag}>`;
  return [html, index];
}

function renderList(items, parser, draft) {
  let html = '';
  let index = 0;

  while (index < items.length) {
    const [levelHtml, nextIndex] = renderListLevel(items, index, items[index].indent, parser, draft);
    html += levelHtml;
    index = nextIndex;
  }

  return html;
}

export class MarkdownStreamParser {
  constructor(options = {}) {
    this.buffer = "";
    this.block = null;
    this.images = options.images !== false;
    this.html = options.html !== false;
    this.styles = options.styles === true;
    this.imageMetadata = options.imageMetadata && typeof options.imageMetadata === 'object' ? options.imageMetadata : {};
  }

  inlineText(text, draft = false) {
    if (!this.html) return inlineFormatting(escapeHtml(text), this.images, draft, this.imageMetadata);
    const protector = new HtmlProtector();
    const protectedText = protectInlineHtml(text, { images: this.images, styles: this.styles, imageMetadata: this.imageMetadata }, protector);
    return protector.restore(inlineFormatting(escapeHtml(protectedText), this.images, draft, this.imageMetadata));
  }

  inlineLines(lines, draft = false) {
    if (!this.html) return inlineFormatting(lines.map(escapeHtml).join('<br>'), this.images, draft, this.imageMetadata);
    const protector = new HtmlProtector();
    const body = lines
      .map(line => escapeHtml(protectInlineHtml(line, { images: this.images, styles: this.styles, imageMetadata: this.imageMetadata }, protector)))
      .join('<br>');
    return protector.restore(inlineFormatting(body, this.images, draft, this.imageMetadata));
  }

  processLine(line, block) {
    const trimmed = line.trim();
    const headerMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    const isRule = /^(?:-{3,}|_{3,}|\*{3,})$/.test(trimmed);

    if (block?.type === 'code') {
      if (trimmed.startsWith('```')) {
        return { html: this.renderBlock(block), nextBlock: null };
      }
      return { html: "", nextBlock: { ...block, content: [...block.content, line] } };
    }

    if (block?.type === 'html') {
      const content = [...block.content, line];
      if (isHtmlBlockComplete(block, content)) {
        return { html: this.renderBlock({ ...block, content }), nextBlock: null };
      }
      return { html: "", nextBlock: { ...block, content } };
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      return { html: this.renderBlock(block), nextBlock: { type: 'code', content: [], lang } };
    }

    if (this.html) {
      const tag = htmlBlockTag(trimmed);
      if (tag) {
        const nextBlock = { type: 'html', tag, content: [line] };
        if (isHtmlBlockComplete(nextBlock, nextBlock.content)) {
          return { html: this.renderBlock(block) + this.renderBlock(nextBlock), nextBlock: null };
        }
        return { html: this.renderBlock(block), nextBlock };
      }
    }

    const quoteMatch = line.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      if (block?.type === 'quote') {
        return { html: "", nextBlock: { ...block, lines: [...block.lines, quoteMatch[1]] } };
      }
      return { html: this.renderBlock(block), nextBlock: { type: 'quote', lines: [quoteMatch[1]] } };
    }

    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listMatch) {
      const item = {
        indent: indentationWidth(listMatch[1]),
        marker: listMatch[2],
        text: listMatch[3]
      };

      if (block?.type === 'list') {
        return { html: "", nextBlock: { ...block, items: [...block.items, item] } };
      }
      return { html: this.renderBlock(block), nextBlock: { type: 'list', items: [item] } };
    }

    const row = splitTableRow(trimmed);
    if (block?.type === 'table') {
      if (block.pending) {
        if (row && isSeparatorRow(row) && row.length === block.content[0].length) {
          return { html: "", nextBlock: { type: 'table', content: block.content, hasHeader: true, pending: false, alignments: parseAlignments(row) } };
        }
        const paragraphHtml = this.renderBlock({ type: 'paragraph', content: [block.pendingLine] });
        const result = this.processLine(line, null);
        return { html: paragraphHtml + result.html, nextBlock: result.nextBlock };
      }
      if (row && !headerMatch && !isRule) {
        if (isSeparatorRow(row)) return { html: "", nextBlock: { ...block, hasHeader: true, alignments: parseAlignments(row) } };
        return { html: "", nextBlock: { ...block, content: [...block.content, row] } };
      }
    }

    if (row && !headerMatch && !isRule) {
      const outerPiped = trimmed.startsWith('|') && trimmed.endsWith('|');
      const separator = isSeparatorRow(row);
      if (outerPiped) {
        return {
          html: this.renderBlock(block),
          nextBlock: { type: 'table', content: separator ? [] : [row], hasHeader: separator, alignments: separator ? parseAlignments(row) : [] }
        };
      }
      if (!separator) {
        return {
          html: this.renderBlock(block),
          nextBlock: { type: 'table', content: [row], hasHeader: false, pending: true, pendingLine: line }
        };
      }
    }

    const html = this.renderBlock(block);

    if (trimmed === '') {
      return { html: html + '<div class="markdown-spacer"></div>', nextBlock: null };
    }
    if (isRule) {
      return { html: html + '<hr class="markdown-hr">', nextBlock: null };
    }
    if (headerMatch) {
      const lvl = headerMatch[1].length;
      const hHtml = `<h${lvl}>${this.inlineText(headerMatch[2])}</h${lvl}>`;
      return { html: html + hHtml, nextBlock: null };
    }

    if (block?.type === 'paragraph') {
      return { html: "", nextBlock: { ...block, content: [...block.content, line] } };
    }
    return { html, nextBlock: { type: 'paragraph', content: [line] } };
  }

  renderBlock(block, draft = false) {
    if (!block) return "";
    if (block.type === 'table' && block.pending) {
      return this.renderBlock({ type: 'paragraph', content: [block.pendingLine] }, draft);
    }
    const { type, content, lang, hasHeader } = block;

    if (type === 'code') {
      const svg = this.html ? svgFenceSource(lang, content) : null;
      if (svg !== null) return svg ? sanitizeHtml(svg, { images: this.images, styles: this.styles, imageMetadata: this.imageMetadata }) : '';
      const codeEscaped = content.map(escapeHtml).join('\n');
      const langEscaped = escapeHtml(lang);
      const lineCount = Math.max(content.length, 1);
      const gutter = Array.from({ length: lineCount }, (_, index) => `<span>${index + 1}</span>`).join('');
      return `<div class="markdown-code-frame"><div class="code-block-lines"><div class="code-block-gutter" aria-hidden="true">${gutter}</div><pre class="markdown-code-block"><code class="language-${langEscaped}">${codeEscaped}</code></pre></div><div class="code-block-actions"><button type="button" class="message-action code-block-action" data-code-action="download" title="Download code" aria-label="Download code"><span class="icon icon-code-download" aria-hidden="true"></span></button><button type="button" class="message-action code-block-action" data-code-action="copy" title="Copy code" aria-label="Copy code"><span class="icon icon-code-copy" aria-hidden="true"></span></button><button type="button" class="message-action code-block-action code-block-collapse" data-code-action="collapse" title="Collapse code" aria-label="Collapse code" aria-expanded="true"><span class="icon icon-code-collapse" aria-hidden="true"></span></button></div></div>`;
    }
    if (type === 'html') {
      return sanitizeHtml(content.join('\n'), { images: this.images, styles: this.styles, imageMetadata: this.imageMetadata });
    }
    if (type === 'list') {
      return renderList(block.items, this, draft);
    }
    if (type === 'table') {
      if (content.length === 0) return "";
      const alignments = block.alignments || [];
      let html = '<div class="table-container"><table class="ai-rendered-table">';
      const startIndex = (hasHeader && content.length > 0) ? 1 : 0;

      if (hasHeader && content.length > 0) {
        const ths = content[0].map((cell, column) => `<th${alignmentStyle(alignments, column)}>${this.inlineText(cell)}</th>`).join('');
        html += `<thead><tr>${ths}</tr></thead>`;
      }
      html += '<tbody>';
      for (let i = startIndex; i < content.length; i++) {
        const tds = content[i].map((cell, column) => `<td${alignmentStyle(alignments, column)}>${this.inlineText(cell)}</td>`).join('');
        html += `<tr>${tds}</tr>`;
      }
      html += '</tbody></table></div>';
      return html;
    }
    if (type === 'quote') {
      const inner = parseMarkdown(block.lines.join('\n'), { images: this.images, html: this.html, styles: this.styles, imageMetadata: this.imageMetadata });
      return `<blockquote>${inner}</blockquote>`;
    }
    if (type === 'paragraph') {
      const body = this.inlineLines(content, draft);
      return `<p class="markdown-paragraph">${body}</p>`;
    }
    return "";
  }

  feed(chunk) {
    this.buffer += chunk.replace(/\r\n?/g, '\n');
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();

    const finalizedHtml = [];
    for (const line of lines) {
      const result = this.processLine(line, this.block);
      if (result.html) finalizedHtml.push(result.html);
      this.block = result.nextBlock;
    }

    return {
      newHtmlLines: finalizedHtml.filter(Boolean),
      currentLineHtml: this.getDraftHtml()
    };
  }

  getDraftHtml() {
    if (!this.buffer) return this.renderBlock(this.block);
    const result = this.processLine(this.buffer, this.block);
    const draft = result.nextBlock?.type === 'paragraph' || result.nextBlock?.type === 'list' || (result.nextBlock?.type === 'table' && result.nextBlock?.pending);
    return (result.html || "") + this.renderBlock(result.nextBlock, draft);
  }

  flush() {
    const finalizedHtml = [];
    if (this.buffer) {
      finalizedHtml.push(...this.feed('\n').newHtmlLines);
    }
    if (this.block) {
      finalizedHtml.push(this.renderBlock(this.block));
      this.block = null;
    }
    return finalizedHtml.filter(Boolean);
  }
}

export function parseMarkdown(text, options = {}) {
  const source = String(text ?? '');
  if (!source.trim()) return "";
  const parser = new MarkdownStreamParser(options);
  const html = parser.feed(`${source}\n`).newHtmlLines;
  return [...html, ...parser.flush()].join('');
}
