const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const DROP_CONTENT_TAGS = new Set([
  'script', 'iframe', 'object', 'embed', 'applet', 'frame', 'frameset', 'noframes', 'noembed',
  'noscript', 'plaintext', 'xmp', 'textarea', 'title', 'template', 'foreignobject', 'math'
]);

const DROP_TAGS = new Set([
  'meta', 'base', 'link', 'form', 'input', 'button', 'select', 'option', 'optgroup', 'datalist', 'output', 'keygen',
  'animate', 'animatemotion', 'animatetransform', 'set', 'discard', 'mpath', 'handler'
]);

const MEDIA_TAGS = new Set(['img', 'picture', 'video', 'audio', 'source', 'track', 'image']);

const HTML_TAGS = new Set([
  'a', 'abbr', 'acronym', 'address', 'area', 'article', 'aside', 'audio', 'b', 'bdi', 'bdo', 'big',
  'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'dd', 'del',
  'details', 'dfn', 'dialog', 'div', 'dl', 'dt', 'em', 'fieldset', 'figcaption', 'figure', 'font',
  'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'i', 'img', 'ins', 'kbd',
  'label', 'legend', 'li', 'main', 'map', 'mark', 'menu', 'meter', 'nav', 'ol', 'p', 'picture', 'pre',
  'progress', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section', 'small', 'source', 'span', 'strike',
  'strong', 'sub', 'summary', 'sup', 'svg', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time',
  'tr', 'track', 'tt', 'u', 'ul', 'var', 'video', 'wbr'
]);

const SVG_TAGS = new Set([
  'a', 'altglyph', 'altglyphdef', 'altglyphitem', 'circle', 'clippath', 'defs', 'desc', 'ellipse',
  'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite', 'feconvolvematrix',
  'fediffuselighting', 'fedisplacementmap', 'fedistantlight', 'fedropshadow', 'feflood',
  'fegaussianblur', 'feimage', 'femerge', 'femergenode', 'femorphology', 'feoffset', 'fepointlight',
  'fespecularlighting', 'fespotlight', 'fetile', 'feturbulence', 'filter', 'g', 'image', 'line',
  'lineargradient', 'marker', 'mask', 'path', 'pattern', 'polygon', 'polyline', 'radialgradient',
  'rect', 'stop', 'svg', 'switch', 'symbol', 'text', 'textpath', 'title', 'tspan', 'use', 'view'
]);

const BLOCKED_ATTRIBUTES = new Set([
  'srcdoc', 'http-equiv', 'action', 'formaction', 'ping', 'srcset', 'contenteditable', 'autofocus',
  'autoplay', 'is', 'itemscope', 'itemtype', 'itemid', 'itemref', 'itemprop'
]);

const URL_ATTRIBUTES = new Set([
  'href', 'src', 'xlink:href', 'poster', 'background', 'cite', 'longdesc', 'data'
]);

const LINK_URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'cite', 'longdesc']);

const ATTRIBUTE_NAME = /^[a-zA-Z_:][a-zA-Z0-9:._-]*$/;
const ENTITY_VALUES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  tab: '\t',
  newline: '\n',
  nbsp: '\u00a0'
};

function codepoint(value) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number) || number < 0 || number > 0x10ffff) return null;
  try {
    return String.fromCodePoint(number);
  } catch {
    return null;
  }
}

function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (key.startsWith('#x')) return codepoint(Number.parseInt(key.slice(2), 16).toString(10)) ?? match;
    if (key.startsWith('#')) return codepoint(key.slice(1)) ?? match;
    return Object.prototype.hasOwnProperty.call(ENTITY_VALUES, key) ? ENTITY_VALUES[key] : match;
  });
}

function normalizeUrl(value) {
  return decodeEntities(value).replace(/[\u0000-\u0020\u007f]+/g, '');
}

function safeLinkUrl(value) {
  const url = normalizeUrl(value);
  if (!url) return true;
  if (/^(javascript|vbscript|data|file):/i.test(url)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return /^(https?|mailto|tel):/i.test(url);
  return true;
}

function safeMediaUrl(value, options) {
  if (!options.images) return false;
  const url = normalizeUrl(value);
  if (!url) return true;
  if (/^data:/i.test(url)) return /^data:image\//i.test(url);
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return /^https?:/i.test(url);
  return true;
}

function safeUrl(name, value, options) {
  return LINK_URL_ATTRIBUTES.has(name) ? safeLinkUrl(value) : safeMediaUrl(value, options);
}

export function findTagEnd(source, from) {
  let quote = '';
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '<') return -1;
    if (char === '"' || char === "'") quote = char;
    else if (char === '>') return index;
  }
  return -1;
}

function findClosingTagStart(source, tag, from) {
  const pattern = new RegExp(`</\\s*${tag}\\b`, 'i');
  const match = pattern.exec(source.slice(from));
  return match ? from + match.index : -1;
}

function findClosingTagEnd(source, tag, from) {
  const start = findClosingTagStart(source, tag, from);
  if (start === -1) return -1;
  const end = findTagEnd(source, start + 2);
  return end === -1 ? source.length : end + 1;
}

function parseAttributes(source) {
  const attributes = [];
  let index = 0;

  while (index < source.length) {
    while (index < source.length && /[\s/]/.test(source[index])) index += 1;
    if (index >= source.length) break;

    const nameStart = index;
    while (index < source.length && !/[\s=/>]/.test(source[index])) index += 1;
    const name = source.slice(nameStart, index);
    if (!name) {
      index += 1;
      continue;
    }

    while (index < source.length && /\s/.test(source[index])) index += 1;

    let value = null;
    if (source[index] === '=') {
      index += 1;
      while (index < source.length && /\s/.test(source[index])) index += 1;
      if (source[index] === '"' || source[index] === "'") {
        const quote = source[index];
        index += 1;
        const valueStart = index;
        while (index < source.length && source[index] !== quote) index += 1;
        value = source.slice(valueStart, index);
        if (source[index] === quote) index += 1;
      } else {
        const valueStart = index;
        while (index < source.length && !/[\s>]/.test(source[index])) index += 1;
        value = source.slice(valueStart, index);
      }
    }

    attributes.push([name, value]);
  }

  return attributes;
}

function parseOpenTag(rawTag) {
  const selfClosing = /\/\s*>$/.test(rawTag);
  let body = rawTag.slice(1, rawTag.length - 1);
  if (selfClosing) body = body.replace(/\/\s*$/, '');

  const match = body.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
  if (!match) return null;
  return {
    tag: match[1].toLowerCase(),
    name: match[1],
    attributes: parseAttributes(body.slice(match[0].length)),
    selfClosing,
    raw: rawTag
  };
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function decodeCssEscapes(value) {
  const source = String(value ?? '');
  let output = '';

  for (let index = 0; index < source.length; index += 1) {
    if (source[index] !== '\\') {
      output += source[index];
      continue;
    }

    index += 1;
    if (index >= source.length) break;
    if (source[index] === '\r' && source[index + 1] === '\n') {
      index += 1;
      continue;
    }
    if (source[index] === '\n' || source[index] === '\r' || source[index] === '\f') continue;

    const hex = /^[0-9a-f]{1,6}/i.exec(source.slice(index));
    if (!hex) {
      output += source[index];
      continue;
    }

    const codepointValue = Number.parseInt(hex[0], 16);
    index += hex[0].length - 1;
    if (/[ \t\r\n\f]/.test(source[index + 1] ?? '')) {
      if (source[index + 1] === '\r' && source[index + 2] === '\n') index += 1;
      index += 1;
    }
    output += codepointValue > 0 && codepointValue <= 0x10ffff ? String.fromCodePoint(codepointValue) : '\ufffd';
  }

  return output;
}

function splitDeclarations(css) {
  const declarations = [];
  let start = 0;
  let depth = 0;
  let quote = '';

  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      if (depth > 0) depth -= 1;
      continue;
    }
    if (char === ';' && depth === 0) {
      declarations.push(css.slice(start, index));
      start = index + 1;
    }
  }

  declarations.push(css.slice(start));
  return declarations;
}

function sanitizeStyleAttribute(value, options) {
  const source = stripCssComments(decodeEntities(value));
  const output = [];

  for (const declaration of splitDeclarations(source)) {
    const colon = declaration.indexOf(':');
    if (colon <= 0) continue;
    const property = declaration.slice(0, colon).trim();
    const propertyValue = declaration.slice(colon + 1).trim();
    if (!property || !propertyValue) continue;
    const lowerProperty = decodeCssEscapes(property).toLowerCase();
    const decodedValue = decodeCssEscapes(propertyValue);
    if (lowerProperty === '-moz-binding' || lowerProperty === '-ms-behavior' || lowerProperty.startsWith('behavior')) continue;
    if (/(expression|javascript|vbscript)\s*[:(]/i.test(decodedValue)) continue;
    if (/[<>]/.test(decodedValue)) continue;
    if (!options.images && /url\s*\(/i.test(decodedValue)) continue;
    output.push(`${property}: ${propertyValue}`);
  }

  return output.join('; ');
}

function hasUnsafeCss(css, options) {
  if (/@import\b/i.test(css)) return true;
  if (/expression\s*\(/i.test(css)) return true;
  if (/(javascript|vbscript)\s*:/i.test(css)) return true;
  if (/(?:-moz-binding|-ms-behavior|behavior)\s*:/i.test(css)) return true;
  if (!options.images && /url\s*\(/i.test(css)) return true;
  return false;
}

function sanitizeStyleContent(css, options) {
  let output = stripCssComments(css);
  const decoded = decodeCssEscapes(output);
  if (decoded !== output) return hasUnsafeCss(decoded, options) ? null : output.replace(/[<>]/g, '');
  output = output.replace(/@import\b[^;]*;?/gi, '');
  output = output.replace(/expression\s*\([^)]*\)/gi, 'none');
  output = output.replace(/(javascript|vbscript)\s*:/gi, 'none:');
  output = output.replace(/(?:-moz-binding|-ms-behavior|behavior)\s*:[^;}]*;?/gi, '');
  if (!options.images) output = output.replace(/url\s*\([^)]*\)/gi, 'none');
  return output.replace(/[<>]/g, '');
}

function escapeAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeAttributes(attributes, tag, options) {
  const output = [];

  for (const [rawName, rawValue] of attributes) {
    const name = rawName.toLowerCase();
    if (!ATTRIBUTE_NAME.test(name)) continue;
    if (name.startsWith('on') || BLOCKED_ATTRIBUTES.has(name)) continue;
    const outputName = options.svg ? rawName : name;

    if (name === 'style') {
      const style = sanitizeStyleAttribute(rawValue ?? '', options);
      if (style) output.push(['style', style]);
      continue;
    }

    if (URL_ATTRIBUTES.has(name)) {
      if (!safeUrl(name, rawValue ?? '', options)) continue;
      output.push([outputName, decodeEntities(rawValue ?? '')]);
      continue;
    }

    if (name === 'target') {
      if (rawValue && decodeEntities(rawValue).trim() === '_blank') output.push(['target', '_blank']);
      continue;
    }

    output.push([outputName, rawValue === null ? null : decodeEntities(rawValue)]);
  }

  if (tag === 'a' && output.some(([name]) => name === 'href')) {
    const rel = output.findIndex(([name]) => name === 'rel');
    if (rel === -1) output.push(['rel', 'noopener noreferrer']);
    else output[rel] = ['rel', 'noopener noreferrer'];
  }

  return output;
}

function renderAttributes(attributes) {
  return attributes
    .map(([name, value]) => value === null ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`)
    .join('');
}

function escapeText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function allowedTag(tag, options) {
  return (options.svg ? SVG_TAGS : HTML_TAGS).has(tag);
}

function imageMetadataKey(value) {
  const url = String(value ?? '').trim();
  if (/^https?:\/\//i.test(url)) return url;
  if (/^\/\//.test(url)) return `https:${url}`;
  return '';
}

function applyImageDimensions(tag, attributes, options) {
  if (tag !== 'img' || !options.imageMetadata) return attributes;
  const source = attributes.find(([name]) => name === 'src');
  const key = imageMetadataKey(source?.[1]);
  const metadata = key ? options.imageMetadata[key] : null;
  if (!metadata) return attributes;
  const width = metadata.width;
  const height = metadata.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return attributes;
  return [
    ...attributes.filter(([name]) => name !== 'width' && name !== 'height'),
    ['width', String(width)],
    ['height', String(height)]
  ];
}

function sanitizeTag(openTag, options) {
  const { tag, name, attributes, selfClosing, raw } = openTag;
  // Drop sets come before the allowlist; unknown tags escape as raw text so prose like x<y keeps its angle brackets.
  if (DROP_TAGS.has(tag)) return '';
  if (!options.images && MEDIA_TAGS.has(tag)) return '';
  if (!allowedTag(tag, options)) return escapeText(raw || `<${name}>`);

  const sanitized = applyImageDimensions(tag, sanitizeAttributes(attributes, tag, options), options);
  const rendered = renderAttributes(sanitized);
  const outputTag = options.svg ? name : tag;
  if (selfClosing && !VOID_TAGS.has(tag)) return `<${outputTag}${rendered}></${outputTag}>`;
  return `<${outputTag}${rendered}>`;
}

function closingTag(name, tag, options, raw) {
  const source = raw || `</${name}>`;
  // Escape the original raw closing tag so case and spacing stay intact when an unknown tag is shown as text.
  if (DROP_TAGS.has(tag) || VOID_TAGS.has(tag)) return '';
  if (tag === 'style' && !options.styles) return '';
  if (DROP_CONTENT_TAGS.has(tag) && !(options.svg && tag === 'title')) return '';
  if (!options.images && MEDIA_TAGS.has(tag)) return '';
  if (!allowedTag(tag, options)) return escapeText(source);
  return `</${options.svg ? name : tag}>`;
}

export function sanitizeHtml(input, options = {}) {
  const settings = {
    images: options.images !== false,
    imageMetadata: options.imageMetadata && typeof options.imageMetadata === 'object' ? options.imageMetadata : null,
    svg: options.svg === true,
    styles: options.styles === true
  };
  const source = String(input ?? '');
  let output = '';
  let index = 0;
  let svgDepth = settings.svg ? 1 : 0;

  while (index < source.length) {
    const open = source.indexOf('<', index);
    if (open === -1) {
      output += source.slice(index);
      break;
    }

    output += source.slice(index, open);

    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      index = end === -1 ? source.length : end + 3;
      continue;
    }

    if (source.startsWith('<![CDATA[', open)) {
      const end = source.indexOf(']]>', open + 9);
      index = end === -1 ? source.length : end + 3;
      continue;
    }

    const next = source[open + 1];
    if (next === '!' || next === '?') {
      const end = source.indexOf('>', open + 2);
      index = end === -1 ? source.length : end + 1;
      continue;
    }

    if (next === '/') {
      const match = source.slice(open).match(/^<\s*\/\s*([a-zA-Z][a-zA-Z0-9:-]*)/);
      if (!match) {
        output += '&lt;';
        index = open + 1;
        continue;
      }
      const end = findTagEnd(source, open + 2);
      if (end === -1) {
        output += escapeText(source.slice(open));
        break;
      }
      const tag = match[1].toLowerCase();
      output += closingTag(match[1], tag, { ...settings, svg: svgDepth > 0 }, source.slice(open, end + 1));
      if (tag === 'svg' && svgDepth > 0) svgDepth -= 1;
      index = end + 1;
      continue;
    }

    if (!/[a-zA-Z]/.test(next ?? '')) {
      output += '&lt;';
      index = open + 1;
      continue;
    }

    const end = findTagEnd(source, open + 1);
    if (end === -1) {
      output += escapeText(source.slice(open));
      break;
    }

    const rawTag = source.slice(open, end + 1);
    const parsed = parseOpenTag(rawTag);
    if (!parsed) {
      output += '&lt;';
      index = open + 1;
      continue;
    }

    const { tag, selfClosing } = parsed;
    const inSvgTag = svgDepth > 0 || tag === 'svg';

    if (tag === 'style') {
      if (!settings.styles) {
        if (selfClosing) {
          index = end + 1;
          continue;
        }
        const closeEnd = findClosingTagEnd(source, 'style', end + 1);
        index = closeEnd === -1 ? source.length : closeEnd;
        continue;
      }
      if (selfClosing) {
        output += '<style></style>';
        index = end + 1;
        continue;
      }
      const closeStart = findClosingTagStart(source, 'style', end + 1);
      if (closeStart === -1) {
        const style = sanitizeStyleContent(source.slice(end + 1), settings);
        if (style !== null) output += `<style>${style}</style>`;
        index = source.length;
        continue;
      }
      const closeEnd = findTagEnd(source, closeStart + 2);
      const style = sanitizeStyleContent(source.slice(end + 1, closeStart), settings);
      if (style !== null) output += `<style>${style}</style>`;
      index = closeEnd === -1 ? source.length : closeEnd + 1;
      continue;
    }

    if (DROP_CONTENT_TAGS.has(tag) && !(inSvgTag && tag === 'title')) {
      if (selfClosing) {
        index = end + 1;
        continue;
      }
      const closeEnd = findClosingTagEnd(source, tag, end + 1);
      index = closeEnd === -1 ? source.length : closeEnd;
      continue;
    }

    output += sanitizeTag(parsed, { ...settings, svg: inSvgTag });
    if (tag === 'svg' && !selfClosing) svgDepth += 1;
    index = end + 1;
  }

  return output;
}
