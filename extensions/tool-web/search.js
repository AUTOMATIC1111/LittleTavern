import { cleanLabel, findOne, findAll, hasClass, labelWithout, parseHtml } from './html.js';
import { readResponseText } from './response.js';

const SEARCH_URL = 'https://html.duckduckgo.com/html/';
const BING_URL = 'https://www.bing.com/search';
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const REQUEST_TIMEOUT_MS = 30000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

export function normalizeLimit(value, fallback = DEFAULT_LIMIT, maximum = MAX_LIMIT) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(number, maximum));
}

function realDuckDuckGoUrl(link) {
  try {
    const url = new URL(link);
    if (url.hostname.includes('duckduckgo.com') && url.pathname.startsWith('/l/')) {
      const target = url.searchParams.get('uddg');
      if (target) return target;
    }
    return link;
  } catch {
    return link;
  }
}

function normalizeLink(link) {
  const value = String(link || '').trim();
  if (value.startsWith('//')) return `https:${value}`;
  return value;
}

export function parseDuckDuckGo(html, limit = DEFAULT_LIMIT) {
  const root = parseHtml(html);
  const results = [];

  for (const block of findAll(root, node => node.tag === 'div' && hasClass(node, 'result'))) {
    const titleTag = findOne(block, node => node.tag === 'a' && hasClass(node, 'result__a'));
    const linkTag = findOne(block, node => node.tag === 'a' && hasClass(node, 'result__url'));
    const snippetTag = findOne(block, node => hasClass(node, 'result__snippet'));
    const title = titleTag ? cleanLabel(titleTag) : '';
    const link = normalizeLink(linkTag?.attrs.href || titleTag?.attrs.href || '');
    const snippet = snippetTag ? cleanLabel(snippetTag) : '';

    if (!title || !/^https?:\/\//i.test(link)) continue;
    results.push({ title, url: realDuckDuckGoUrl(link), snippet });
    if (results.length >= limit) break;
  }

  return results;
}

function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function realBingUrl(href) {
  const value = normalizeLink(href);
  try {
    const url = new URL(value);
    if (/(^|\.)bing\.com$/i.test(url.hostname) && url.pathname.startsWith('/ck/a')) {
      const encoded = url.searchParams.get('u') || '';
      if (encoded.startsWith('a1')) {
        const decoded = base64UrlDecode(encoded.slice(2));
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
    if (/^https?:\/\//i.test(url.href)) return url.href;
  } catch {
    return '';
  }
  return '';
}

export function parseBing(html, limit = DEFAULT_LIMIT) {
  const root = parseHtml(html);
  const results = [];

  for (const block of findAll(root, node => node.tag === 'li' && hasClass(node, 'b_algo'))) {
    const heading = findOne(block, node => node.tag === 'h2');
    const titleTag = heading ? findOne(heading, node => node.tag === 'a' && typeof node.attrs.href === 'string') : null;
    if (!titleTag) continue;

    const title = cleanLabel(titleTag);
    const url = realBingUrl(titleTag.attrs.href);
    if (!title || !url) continue;

    const caption = findOne(block, node => hasClass(node, 'b_caption'));
    const paragraph = caption ? findOne(caption, node => node.tag === 'p') : null;
    const snippet = caption
      ? labelWithout(paragraph || caption, 'b_algoReadMore')
      : '';

    results.push({ title, url, snippet });
    if (results.length >= limit) break;
  }

  return results;
}

function escapeLinkText(text) {
  return text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

export function toMarkdown(results) {
  if (results.length === 0) return 'No results found.';
  return `${results.map(item => `# [${escapeLinkText(item.title)}](<${item.url}>)\n${item.snippet}`).join('\n\n')}\n`;
}

async function downloadSearch(url) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    throw new Error(`search request failed: ${error.message}`);
  }
  if (!response.ok) throw new Error(`search responded with status ${response.status}`);
  return readResponseText(response);
}

async function duckDuckGoSearch(query, limit) {
  const url = new URL(SEARCH_URL);
  url.searchParams.set('q', query);
  const html = await downloadSearch(url.href);
  return parseDuckDuckGo(html, limit);
}

async function bingSearch(query, limit) {
  const url = new URL(BING_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('setlang', 'en');
  url.searchParams.set('cc', 'us');
  const html = await downloadSearch(url.href);
  return parseBing(html, limit);
}

export async function searchWeb(query, limit) {
  const text = String(query ?? '').trim();
  if (!text) throw new Error('query is required');
  const size = normalizeLimit(limit);

  let results = [];
  try {
    results = await duckDuckGoSearch(text, size);
  } catch {
    results = [];
  }
  if (results.length === 0) results = await bingSearch(text, size);

  return {
    query: text,
    count: results.length,
    results,
    markdown: toMarkdown(results)
  };
}
