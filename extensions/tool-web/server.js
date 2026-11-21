import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { extractText } from './html.js';
import { normalizeLimit, searchWeb } from './search.js';
import { httpResponse, readResponseText, ResponseTooLargeError } from './response.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_CHARS = 20000;
const MAX_MAX_CHARS = 100000;
const MAX_BODY_BYTES = 64 * 1024;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_LIMIT = 100;

const pageCache = new Map();

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requiredText(value, name) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw httpError(400, `${name} is required`);
  return text;
}

function fail(message, status = 400) {
  throw httpError(status, message);
}

function cacheGet(key) {
  const entry = pageCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    pageCache.delete(key);
    return null;
  }
  pageCache.delete(key);
  pageCache.set(key, entry);
  return entry.text;
}

function cacheSet(key, text) {
  pageCache.set(key, { text, at: Date.now() });
  while (pageCache.size > CACHE_LIMIT) {
    pageCache.delete(pageCache.keys().next().value);
  }
}

function isPublicIPv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIPv6(address) {
  const value = address.toLowerCase().split('%')[0];
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPublicIPv4(mapped[1]);
  if (value === '::' || value === '::1') return false;
  if (/^f[cd]/.test(value)) return false;
  if (/^fe[89ab]/.test(value)) return false;
  if (/^ff/.test(value)) return false;
  if (/^2001:db8/.test(value)) return false;
  if (value.startsWith('::ffff:')) return false;
  return true;
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return isPublicIPv4(address);
  if (family === 6) return isPublicIPv6(address);
  return false;
}

async function ensurePublic(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    fail(`invalid URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(`only http and https URLs are allowed: ${value}`);
  }
  if (url.username || url.password) fail(`URL must not contain credentials: ${value}`);

  const host = url.hostname;
  if (!host) fail(`URL has no host: ${value}`);

  let records;
  try {
    records = await lookup(host, { all: true });
  } catch (error) {
    fail(`could not resolve host ${host}: ${error.code || error.message}`);
  }
  if (records.length === 0) fail(`could not resolve host ${host}`);
  for (const record of records) {
    if (!isPublicAddress(record.address)) {
      fail(`host ${host} resolves to a private address: ${value}`);
    }
  }
  return { url, addresses: records.map(record => record.address) };
}

function pinnedLookup(address) {
  const family = net.isIP(address);
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    if (options?.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

function requestPage(url, address) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, {
      headers: { 'User-Agent': USER_AGENT },
      lookup: pinnedLookup(address),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }, incoming => resolve(httpResponse(incoming, url.href)));
    request.on('error', reject);
    request.end();
  });
}

async function publicFetch(target) {
  let current = String(target).trim();
  for (let index = 0; index <= MAX_REDIRECTS; index += 1) {
    const { url, addresses } = await ensurePublic(current);
    let response;
    try {
      response = await requestPage(url, addresses[0]);
    } catch (error) {
      fail(`${current}: failed to load page (${error.message})`, 502);
    }

    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get('location');
    response.cancel();
    if (!location) fail(`${current}: redirect without a location`, 502);
    try {
      current = new URL(location, current).href;
    } catch {
      fail(`${location}: redirect has an invalid URL`, 502);
    }
  }
  fail(`${target}: too many redirects`, 502);
}

function isReadable(contentType) {
  return !contentType || contentType.startsWith('text/') || contentType === 'application/xhtml+xml' || contentType === 'application/json';
}

function unsupportedMessage(url, contentType) {
  const kind = contentType || 'unknown';
  if (kind.includes('pdf') || url.toLowerCase().endsWith('.pdf')) {
    return `${url}: this is a PDF document, which is not supported`;
  }
  if (kind.startsWith('image/')) {
    return `${url}: this is an image (${kind}), so it has no readable text`;
  }
  return `${url}: unsupported content type ${kind}; only HTML and text are readable`;
}

async function downloadText(url) {
  const response = await publicFetch(url);
  if (response.status >= 400) {
    fail(`${url}: server responded with status ${response.status}`, 502);
  }

  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!isReadable(contentType)) fail(unsupportedMessage(url, contentType), 400);

  let body;
  try {
    body = await readResponseText(response);
  } catch (error) {
    if (error instanceof ResponseTooLargeError || error.code === 'RESPONSE_TOO_LARGE') {
      fail(`${url}: page is too large to read`, 502);
    }
    fail(`${url}: failed to read page (${error.message})`, 502);
  }

  if (contentType === 'text/plain' || contentType === 'application/json') return body.trim();

  const base = response.url || url;
  const text = extractText(body, base);
  return text || `${url}: no text content found`;
}

function normalizeOffset(value) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function pageText(text, offset, maxChars) {
  const begin = normalizeOffset(offset);
  const size = normalizeLimit(maxChars, DEFAULT_MAX_CHARS, MAX_MAX_CHARS);
  if (begin >= text.length) return `[offset ${begin} is beyond the text length of ${text.length} characters]`;
  const chunk = text.slice(begin, begin + size);
  const end = begin + chunk.length;
  if (end < text.length) {
    return `${chunk}\n\n[truncated: showing characters ${begin}-${end} of ${text.length}; continue with offset=${end}]`;
  }
  return chunk;
}

export async function fetchPage(user, url, offset, maxChars) {
  const target = requiredText(url, 'url');
  const key = `${user}:${target}`;
  let text = cacheGet(key);
  if (text === null) {
    text = await downloadText(target);
    cacheSet(key, text);
  }
  return pageText(text, offset, maxChars);
}

export default async function handle(context) {
  if (context.method !== 'POST') throw httpError(405, 'Method not allowed');

  const path = context.path.replace(/\/+$/, '') || '/';

  if (path === '/search') {
    const body = await context.readJson(MAX_BODY_BYTES);
    const query = requiredText(body?.query, 'query');
    if (query.length > 2000) throw httpError(400, 'query is too long');
    try {
      const result = await searchWeb(query, body?.limit);
      return { markdown: result.markdown, count: result.count };
    } catch (error) {
      if (Number.isInteger(error?.status)) throw error;
      throw httpError(502, error.message);
    }
  }

  if (path === '/fetch') {
    const body = await context.readJson(MAX_BODY_BYTES);
    const url = requiredText(body?.url, 'url');
    const user = context.user?.handle || context.user?.id || 'default';
    try {
      return { content: await fetchPage(user, url, body?.offset, body?.max_chars) };
    } catch (error) {
      if (Number.isInteger(error?.status)) throw error;
      throw httpError(400, error.message);
    }
  }

  return null;
}
