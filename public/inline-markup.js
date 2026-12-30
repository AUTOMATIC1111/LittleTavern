const INHIBITED_MARKUP_TAGS = new Set(['code', 'pre', 'script', 'style', 'textarea', 'title']);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isTagNameStart(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNamePart(code) {
  return isTagNameStart(code) || (code >= 48 && code <= 57) || code === 58 || code === 45;
}

function readTagName(source, start) {
  if (!isTagNameStart(source.charCodeAt(start))) return '';
  let end = start + 1;
  while (end < source.length && isTagNamePart(source.charCodeAt(end))) end += 1;
  return source.slice(start, end).toLowerCase();
}

function tagSelfClosing(source, start, closeIndex) {
  let cursor = closeIndex - 1;
  while (cursor >= start) {
    const code = source.charCodeAt(cursor);
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13 && code !== 12) break;
    cursor -= 1;
  }
  return cursor >= start && source[cursor] === '/';
}

function readHtmlTag(source, start) {
  if (source.startsWith('<!--', start)) {
    const close = source.indexOf('-->', start + 4);
    return { end: close === -1 ? source.length : close + 3, name: '', closing: false, selfClosing: false };
  }
  let index = start + 1;
  let closing = false;
  if (source[index] === '/') {
    closing = true;
    index += 1;
  }
  const name = readTagName(source, index);
  if (!name) {
    if (source[index] === '!') {
      const close = source.indexOf('>', index + 1);
      return { end: close === -1 ? source.length : close + 1, name: '', closing: false, selfClosing: false };
    }
    return null;
  }
  index += name.length;
  let quote = '';
  for (; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '>') {
      return { end: index + 1, name, closing, selfClosing: tagSelfClosing(source, start, index) };
    }
    if (character === '<') return null;
  }
  return { end: source.length, name, closing, selfClosing: false };
}

export function inlineSlotToken(instanceId, index, nonce = '') {
  const prefix = nonce ? `${nonce}-` : '';
  return `\uE000taverninline${prefix}${instanceId}slot${index}\uE001`;
}

export function inlineSlotMarkup(slotId) {
  return `<span class="inline-tool-slot" data-inline-tool-slot="${slotId}"></span>`;
}

function replaceTokens(text, tokenMap, markupAllowed) {
  let output = '';
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf('\uE000', index);
    if (start === -1) {
      output += text.slice(index);
      break;
    }
    if (start > index) output += text.slice(index, start);
    const end = text.indexOf('\uE001', start + 1);
    const matched = end === -1 ? null : tokenMap.get(text.slice(start, end + 1));
    if (!matched) {
      output += text[start];
      index = start + 1;
      continue;
    }
    output += markupAllowed ? matched.markup : escapeHtml(matched.fallback ?? '');
    index = end + 1;
  }
  return output;
}

export function replaceInlinePlaceholders(html, entries) {
  const source = String(html ?? '');
  const tokens = (Array.isArray(entries) ? entries : []).filter(entry => entry?.token);
  if (!tokens.length) return source;
  const tokenMap = new Map(tokens.map(entry => [entry.token, entry]));
  const inhibited = [];
  let output = '';
  let index = 0;
  let textStart = 0;
  const flushText = end => {
    if (end <= textStart) return;
    output += replaceTokens(source.slice(textStart, end), tokenMap, inhibited.length === 0);
  };
  while (index < source.length) {
    const nextTag = source.indexOf('<', index);
    if (nextTag === -1) break;
    const tag = readHtmlTag(source, nextTag);
    if (!tag) {
      index = nextTag + 1;
      continue;
    }
    flushText(nextTag);
    output += replaceTokens(source.slice(nextTag, tag.end), tokenMap, false);
    if (tag.name && INHIBITED_MARKUP_TAGS.has(tag.name)) {
      if (tag.closing) {
        const last = inhibited.lastIndexOf(tag.name);
        if (last !== -1) inhibited.splice(last, 1);
      } else if (!tag.selfClosing) {
        inhibited.push(tag.name);
      }
    }
    index = tag.end;
    textStart = tag.end;
  }
  flushText(source.length);
  return output;
}
