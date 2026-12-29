import { backtickRunLength, findClosingBackticks, findUnescaped, parseBracketLink } from './markdown-helpers.js';

const ASSET_URI_PREFIX = 'embeded://assets/';
const ASSET_IMAGE_PATH_PREFIX = `${ASSET_URI_PREFIX}other/image/`;
const ASSET_SEGMENT = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})+$/;
const textEncoder = new TextEncoder();

export function encodeAssetSegment(value) {
  return encodeURIComponent(String(value ?? '').normalize('NFC'))
    .replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function decodeAssetSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function isCanonicalAssetUri(value) {
  const uri = String(value ?? '');
  if (!uri.startsWith(ASSET_URI_PREFIX)) return false;
  const path = uri.slice(ASSET_URI_PREFIX.length);
  if (!path) return false;
  const segments = path.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !ASSET_SEGMENT.test(segment)) return false;
    const decoded = decodeAssetSegment(segment);
    if (decoded === null || decoded === '.' || decoded === '..' || /[\\/\u0000-\u001f\u007f]/.test(decoded)) return false;
  }
  return true;
}

export function assetUriFileName(uri) {
  if (!isCanonicalAssetUri(uri)) return '';
  const segment = uri.slice(ASSET_URI_PREFIX.length).split('/').pop();
  return decodeAssetSegment(segment) ?? '';
}

export function sanitizeAssetFileName(value, mime = 'image/png') {
  let name = String(value ?? '').split(/[\\/]/).pop() || '';
  name = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '-')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '');
  if (!name) {
    const extension = mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.png';
    name = `image${extension}`;
  }
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  const stem = dot > 0 ? name.slice(0, dot) : name;
  if (extension && encodedLength(extension) <= 16) {
    const truncated = truncateUtf8(stem, 180 - encodedLength(extension));
    if (truncated) return `${truncated}${extension}`;
  }
  return truncateUtf8(name, 180) || 'image';
}

function encodedLength(value) {
  return textEncoder.encode(value).byteLength;
}

function truncateUtf8(value, maxBytes) {
  let result = '';
  let bytes = 0;
  for (const character of value) {
    const size = encodedLength(character);
    if (bytes + size > maxBytes) break;
    result += character;
    bytes += size;
  }
  return result;
}

export function createGreetingAssetUri(fileName, usedUris = new Set(), mime = 'image/png') {
  const name = sanitizeAssetFileName(fileName, mime);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let suffix = 1;
  let candidate = '';
  do {
    const label = suffix === 1 ? name : `${stem}-${suffix}${extension}`;
    candidate = `${ASSET_IMAGE_PATH_PREFIX}${encodeAssetSegment(label)}`;
    suffix += 1;
  } while (usedUris.has(candidate));
  return candidate;
}

export function formatAssetImageMarkdown(assetUri, alt = '') {
  const label = String(alt ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/[[\]]/g, character => `\\${character}`);
  return `![${label}](${assetUri})`;
}

// Embedded asset images are ordinary markdown image URLs in message text, so they stay verbatim in prompts, display text, exports, and projections like any other markdown image.
function blankInlineCode(line) {
  let output = '';
  let index = 0;
  while (index < line.length) {
    const open = findUnescaped(line, '`', index);
    if (open === -1) {
      output += line.slice(index);
      break;
    }
    const runLength = backtickRunLength(line, open);
    const close = findClosingBackticks(line, open + runLength, runLength);
    output += line.slice(index, open);
    if (close === -1) {
      output += line.slice(open);
      break;
    }
    output += ' '.repeat(close + runLength - open);
    index = close + runLength;
  }
  return output;
}

function fenceOpener(line) {
  const match = /^(`{3,}|~{3,})(.*)$/.exec(line.trimStart());
  if (!match) return null;
  const marker = match[1];
  if (marker[0] === '`' && match[2].includes('`')) return null;
  return { character: marker[0], length: marker.length };
}

function isFenceCloser(line, fence) {
  const trimmed = line.trim();
  let length = 0;
  while (trimmed[length] === fence.character) length += 1;
  if (length < fence.length) return false;
  return trimmed.slice(length).trim() === '';
}

function withoutCodeSegments(text) {
  let fence = null;
  return String(text ?? '')
    .split('\n')
    .map(line => {
      if (fence) {
        if (isFenceCloser(line, fence)) fence = null;
        return '';
      }
      const opened = fenceOpener(line);
      if (opened) {
        fence = opened;
        return '';
      }
      return blankInlineCode(line);
    })
    .join('\n');
}

function scanAssetImageUris(line, uris) {
  let index = 0;
  while (index < line.length) {
    const open = findUnescaped(line, '![', index);
    if (open === -1) break;
    const link = parseBracketLink(line, open + 1);
    if (!link) {
      index = open + 2;
      continue;
    }
    if (link.destination === link.target && isCanonicalAssetUri(link.target)) uris.add(link.target);
    index = link.end + 1;
  }
}

function transformLineAssetLinks(line, transform) {
  let output = '';
  let cursor = 0;
  while (cursor < line.length) {
    const open = findUnescaped(line, '![', cursor);
    const backtick = findUnescaped(line, '`', cursor);
    if (backtick !== -1 && (open === -1 || backtick < open)) {
      const runLength = backtickRunLength(line, backtick);
      const close = findClosingBackticks(line, backtick + runLength, runLength);
      if (close === -1) {
        output += line.slice(cursor, backtick + runLength);
        cursor = backtick + runLength;
        continue;
      }
      output += line.slice(cursor, close + runLength);
      cursor = close + runLength;
      continue;
    }
    if (open === -1) return `${output}${line.slice(cursor)}`;
    const link = parseBracketLink(line, open + 1);
    if (!link || link.destination !== link.target || !isCanonicalAssetUri(link.target)) {
      output += line.slice(cursor, open + 2);
      cursor = open + 2;
      continue;
    }
    output += line.slice(cursor, open);
    const replacement = transform({ label: link.label, target: link.target, uri: link.target });
    output += typeof replacement === 'string' ? replacement : line.slice(open, link.end + 1);
    cursor = link.end + 1;
  }
  return output;
}

export function transformAssetImageLinks(text, transform) {
  if (typeof transform !== 'function') throw new TypeError('Asset image link transform must be a function');
  const source = String(text ?? '');
  if (!source.includes('embeded://')) return source;
  let fence = null;
  return source.split('\n').map(line => {
    if (fence) {
      if (isFenceCloser(line, fence)) fence = null;
      return line;
    }
    const opened = fenceOpener(line);
    if (opened) {
      fence = opened;
      return line;
    }
    return transformLineAssetLinks(line, transform);
  }).join('\n');
}

export function referencedAssetUris(text) {
  const source = withoutCodeSegments(text);
  const uris = new Set();
  if (!source.includes('embeded://')) return uris;
  for (const line of source.split('\n')) {
    if (line.includes('embeded://')) scanAssetImageUris(line, uris);
  }
  return uris;
}
