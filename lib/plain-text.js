const DROPPED_BLOCKS = /<(script|style|head|title|template|iframe|object|svg|canvas)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const LINE_BREAK_TAGS = /<\/?(?:p|div|section|article|header|footer|aside|nav|main|figure|figcaption|blockquote|pre|ul|ol|li|table|thead|tbody|tfoot|tr|h[1-6]|details|summary|address)\b[^>]*>/gi;
const CELL_END_TAGS = /<\/(?:td|th)\s*>/gi;
const ENTITY_VALUES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"'
};

function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {}
      }
      return match;
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {}
      }
      return match;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_VALUES, key) ? ENTITY_VALUES[key] : match;
  });
}

function stripInlineMarkdown(value) {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');
}

function stripMarkdown(value) {
  const lines = value.split('\n').map(line => {
    if (/^\s{0,3}(?:[=-]{2,}|\*{3,}|_{3,})\s*$/.test(line)) return '';
    let text = line
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s{0,3}(?:>\s*)+/, '')
      .replace(/^\s{0,3}(?:[-+*]|\d+[.)])\s+/, '')
      .replace(/^\[[ xX]\]\s*/, '');
    return stripInlineMarkdown(text);
  });
  return lines.join('\n');
}

export function plainText(value) {
  let text = String(value ?? '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(DROPPED_BLOCKS, ' ');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(LINE_BREAK_TAGS, '\n');
  text = text.replace(CELL_END_TAGS, ' ');
  text = text.replace(/<hr\b[^>]*>/gi, '\n');
  text = text.replace(/<img\b[^>]*\balt\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi, (match, attribute) => attribute.replace(/^["']|["']$/g, ''));
  text = text.replace(/<[^>]*>/g, '');
  text = decodeEntities(text);
  text = stripMarkdown(text);
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
