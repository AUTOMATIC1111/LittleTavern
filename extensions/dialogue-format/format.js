export const FORMATS = Object.freeze({
  plain: 'plain',
  italicAction: 'italicAction',
  italicSpeech: 'italicSpeech'
});

const RAW_PATTERNS = [
  /```[\s\S]*?```/g,
  /~~~[\s\S]*?~~~/g,
  /\{\{[\s\S]*?\}\}/g,
  /!?\[[^\]\n]*\]\([^)\n]*\)/g,
  /<\/?[a-zA-Z][^>]*>/g,
  /https?:\/\/[^\s<>"')\]]+/g
];

function isSingleDelimiter(text, index, char) {
  if (text[index] !== char) return false;
  if (index > 0 && text[index - 1] === char) return false;
  if (index + 1 < text.length && text[index + 1] === char) return false;
  if (index > 0 && text[index - 1] === '\\') return false;
  return true;
}

function scanDelimiterSpans(text, char) {
  const spans = [];
  let open = -1;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (!isSingleDelimiter(text, index, char)) continue;
    if (open === -1) {
      open = index;
      continue;
    }
    spans.push({
      start: open,
      end: index + 1,
      content: text.slice(open + 1, index)
    });
    open = -1;
  }
  return spans;
}

function scanQuoteSpans(text) {
  const spans = [];
  let open = null;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    const char = text[index];
    if (!open) {
      if (char === '"') open = { start: index, close: '"' };
      else if (char === '“') open = { start: index, close: '”' };
      else if (char === '«') open = { start: index, close: '»' };
      continue;
    }
    if (char === open.close) {
      spans.push({
        start: open.start,
        end: index + 1,
        content: text.slice(open.start + 1, index),
        quoteOpen: text[open.start],
        quoteClose: char
      });
      open = null;
    }
  }
  return spans;
}

function insideSpans(spans, index) {
  return spans.some(span => index >= span.start && index < span.end);
}

function protectRaw(text) {
  const ranges = [];
  for (const pattern of RAW_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const start = match.index;
      const end = start + match[0].length;
      if (!ranges.some(range => start < range.end && end > range.start)) {
        ranges.push({ start, end });
      }
    }
  }
  ranges.sort((left, right) => left.start - right.start);
  const values = [];
  let masked = '';
  let cursor = 0;
  for (const range of ranges) {
    masked += text.slice(cursor, range.start);
    masked += `\uE000${values.length}\uE001`;
    values.push(text.slice(range.start, range.end));
    cursor = range.end;
  }
  masked += text.slice(cursor);
  return {
    text: masked,
    restore(value) {
      return value.replace(/\uE000(\d+)\uE001/g, (placeholder, index) => values[Number(index)] ?? '');
    }
  };
}

function tokensFromSpans(text, spans, type, parseOutside, marker = null) {
  const tokens = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) tokens.push(...parseOutside(text.slice(cursor, span.start)));
    tokens.push({
      type,
      text: span.content,
      marker,
      quoteOpen: span.quoteOpen,
      quoteClose: span.quoteClose
    });
    cursor = span.end;
  }
  if (cursor < text.length) tokens.push(...parseOutside(text.slice(cursor)));
  return tokens;
}

function parseBackticks(text, sourceThoughts, plainType) {
  if (!text) return [];
  if (sourceThoughts === 'none' || sourceThoughts === 'asterisk') {
    return [{ type: plainType, text }];
  }
  const spans = scanDelimiterSpans(text, '`');
  if (!spans.length) return [{ type: plainType, text }];
  return tokensFromSpans(text, spans, 'thought', part => (part ? [{ type: plainType, text: part }] : []), '`');
}

function parseInlineItalicAction(text, sourceThoughts) {
  const spans = scanDelimiterSpans(text, '*');
  if (!spans.length) return parseBackticks(text, sourceThoughts, 'plain');
  return tokensFromSpans(text, spans, 'action', part => parseBackticks(part, sourceThoughts, 'plain'));
}

function findNextDelimiter(text, from, useBackticks) {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (useBackticks && isSingleDelimiter(text, index, '`')) return { index, char: '`' };
    if (isSingleDelimiter(text, index, '*')) return { index, char: '*' };
  }
  return null;
}

function findDelimiterPair(text, from, char) {
  for (let index = from + 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (isSingleDelimiter(text, index, char)) {
      return { end: index + 1, content: text.slice(from + 1, index) };
    }
  }
  return null;
}

function parseInlinePlain(text, sourceThoughts) {
  const useBackticks = sourceThoughts !== 'none' && sourceThoughts !== 'asterisk';
  const asteriskType = sourceThoughts === 'asterisk' ? 'thought' : 'emphasis';
  const tokens = [];
  let cursor = 0;
  while (cursor < text.length) {
    const next = findNextDelimiter(text, cursor, useBackticks);
    if (!next) {
      tokens.push({ type: 'plain', text: text.slice(cursor) });
      break;
    }
    if (next.index > cursor) tokens.push({ type: 'plain', text: text.slice(cursor, next.index) });
    const pair = findDelimiterPair(text, next.index, next.char);
    if (!pair) {
      tokens.push({ type: 'plain', text: text.slice(next.index) });
      break;
    }
    tokens.push({
      type: next.char === '`' ? 'thought' : asteriskType,
      text: pair.content,
      marker: next.char
    });
    cursor = pair.end;
  }
  return tokens;
}

function parseTokens(text, format, sourceThoughts) {
  if (format === FORMATS.italicSpeech) {
    const spans = scanDelimiterSpans(text, '*');
    return tokensFromSpans(text, spans, 'speech', part => parseBackticks(part, sourceThoughts, 'plain'));
  }
  const spans = scanQuoteSpans(text);
  if (format === FORMATS.italicAction) {
    return tokensFromSpans(text, spans, 'speech', part => parseInlineItalicAction(part, sourceThoughts));
  }
  return tokensFromSpans(text, spans, 'speech', part => parseInlinePlain(part, sourceThoughts));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function namePattern(name) {
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'gu');
}

export function fixNameMentions(text, options = {}) {
  const source = String(text ?? '');
  if (!source) return source;
  const raw = protectRaw(source);
  const replacements = [
    { name: String(options.charName ?? '').trim(), macro: '{{char}}' },
    { name: String(options.userName ?? '').trim(), macro: '{{user}}' }
  ];
  let output = raw.text;
  for (const item of replacements) {
    if (!item.name) continue;
    output = output.replace(namePattern(item.name), item.macro);
  }
  return raw.restore(output);
}

function hasContent(text) {
  return /[\p{L}\p{N}]/u.test(text);
}

function wrapWith(text, open, close) {
  const leading = text.match(/^\s*/)[0];
  const trailing = text.match(/\s*$/)[0];
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  return `${leading}${open}${core}${close}${trailing}`;
}

function stripEmphasis(text) {
  const spans = scanDelimiterSpans(text, '*');
  if (!spans.length) return text;
  let result = '';
  let cursor = 0;
  for (const span of spans) {
    result += text.slice(cursor, span.start);
    result += span.content;
    cursor = span.end;
  }
  result += text.slice(cursor);
  return result;
}

function wrapLines(text) {
  return text
    .split(/(\r\n|\n|\r)/)
    .map(part => {
      if (/^\r\n$|^\n$|^\r$/.test(part)) return part;
      const leading = part.match(/^\s*/)[0];
      const trailing = part.match(/\s*$/)[0];
      const core = part.slice(leading.length, part.length - trailing.length);
      if (!hasContent(core)) return part;
      return `${leading}*${core}*${trailing}`;
    })
    .join('');
}

function renderSpeech(token, targetFormat) {
  if (targetFormat === FORMATS.italicSpeech) {
    return wrapWith(stripEmphasis(token.text), '*', '*');
  }
  const open = token.quoteOpen || '"';
  const close = token.quoteClose || '"';
  return wrapWith(token.text, open, close);
}

function renderThought(token, targetFormat, targetThoughts) {
  if (targetThoughts === 'plain') return token.text;
  let marker = '`';
  if (targetThoughts === 'backtick') {
    marker = '`';
  } else if (targetThoughts === 'asterisk' && targetFormat === FORMATS.plain) {
    marker = '*';
  } else if (targetThoughts === 'keep') {
    marker = token.marker === '*' && targetFormat === FORMATS.plain ? '*' : '`';
  }
  return wrapWith(token.text, marker, marker);
}

function renderPlainToken(token) {
  if (token.type === 'emphasis') return wrapWith(token.text, '*', '*');
  return token.text;
}

function renderActionRun(run) {
  const combined = run.map(token => token.text).join('');
  return wrapLines(combined);
}

function renderTokens(tokens, targetFormat, targetThoughts) {
  let output = '';
  let run = [];
  const flush = () => {
    if (!run.length) return;
    output += renderActionRun(run);
    run = [];
  };
  for (const token of tokens) {
    if (token.type === 'speech') {
      flush();
      output += renderSpeech(token, targetFormat);
    } else if (token.type === 'thought') {
      flush();
      output += renderThought(token, targetFormat, targetThoughts);
    } else if (targetFormat === FORMATS.italicAction) {
      run.push(token);
    } else {
      output += renderPlainToken(token);
    }
  }
  flush();
  return output;
}

function wordCount(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function looksLikeAction(text) {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return wordCount(trimmed) >= 2 || /[.!?…]$/.test(trimmed);
}

function looksLikeSpeech(text) {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[?!]/.test(trimmed) || /["“”«»]/.test(trimmed)) return true;
  return wordCount(trimmed) >= 2 && /[.!?…]$/.test(trimmed);
}

export function detectFormat(text, options = {}) {
  if (options.sourceThoughts === 'asterisk') return FORMATS.plain;
  const quotes = scanQuoteSpans(text);
  const asterisks = scanDelimiterSpans(text, '*').filter(span => !insideSpans(quotes, span.start));
  if (quotes.length > 0) {
    if (asterisks.some(span => looksLikeAction(span.content))) return FORMATS.italicAction;
    return FORMATS.plain;
  }
  if (asterisks.some(span => looksLikeSpeech(span.content))) return FORMATS.italicSpeech;
  return FORMATS.plain;
}

export function convertText(text, options = {}) {
  const sourceFormat = options.sourceFormat && options.sourceFormat !== 'auto'
    ? options.sourceFormat
    : detectFormat(text, options);
  const targetFormat = options.targetFormat || FORMATS.plain;
  const sourceThoughts = options.sourceThoughts || 'auto';
  const targetThoughts = options.targetThoughts || 'keep';
  const raw = protectRaw(text);
  const tokens = parseTokens(raw.text, sourceFormat, sourceThoughts);
  const converted = renderTokens(tokens, targetFormat, targetThoughts);
  return {
    text: raw.restore(converted),
    sourceFormat
  };
}
