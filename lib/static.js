import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBaseStyleReader } from './styles.js';
import { createIndexReader } from './views.js';
import { ensureFontAsset } from './asset-cache.js';
import { findFontFile, fontCssForUser } from './font-catalog.js';
import { isExtensionEnabled, isExtensionId, isExtensionPublicPath, listExtensionManifests, readExtensionStyles } from './extensions.js';
import { resolveUser } from './identity.js';
import { loadSettings } from './settings.js';
import { sendBuffer, sendJson } from './http.js';
import { decodePathPart, entityEtag, etagMatches } from './route-helpers.js';

export const PUBLIC_ROOT = fileURLToPath(new URL('../public/', import.meta.url));
export const SANDBOX_DOCUMENT_PATH = fileURLToPath(new URL('./sandbox-document.html', import.meta.url));
export const SANDBOX_DOCUMENT_CSP = "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; child-src blob:; connect-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'";
export const APP_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline' http: https:; img-src 'self' data: blob: http: https:; media-src 'self' data: blob: http: https:; font-src 'self' data: blob: http: https:; connect-src 'self' http: https: ws: wss:; worker-src 'self' blob:; frame-src 'self' http: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self' http: https:; object-src 'none'";

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
};

const FONT_FILE = /^[a-z0-9][a-z0-9._-]{0,199}$/;

const STYLESHEET_HREF = /(\s)href=(["'])\/styles\/style\.css(?:\?[^"']*)?\2/;

const readBaseStyles = createBaseStyleReader(path.join(PUBLIC_ROOT, 'styles'));
const readIndexHtml = createIndexReader(PUBLIC_ROOT);

let stylesheetHrefCache = null;

export function baseStylesheetHref(baseStyles) {
  if (stylesheetHrefCache && stylesheetHrefCache.baseStyles === baseStyles) return stylesheetHrefCache.href;
  const href = !baseStyles
    ? '/styles/style.css'
    : `/styles/style.css?v=${createHash('sha1').update(baseStyles).digest('base64url').slice(0, 10)}`;
  stylesheetHrefCache = { baseStyles, href };
  return href;
}

export function injectStylesheetHref(html, href) {
  return html.replace(STYLESHEET_HREF, (match, space, quote) => `${space}href=${quote}${href}${quote}`);
}

async function readBaseStylesForIndex() {
  try {
    return await readBaseStyles();
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export async function serveStyles(request, response) {
  let css;
  try {
    css = await readBaseStyles();
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }

  const user = await resolveUser(request);
  const fontCss = await fontCssForUser(user);
  if (fontCss) css += `\n\n/* extension fonts */\n${fontCss}\n`;
  for (const style of await readExtensionStyles(user)) {
    css += `\n\n/* ${style.source} */\n${style.content}\n`;
  }

  const etag = `W/"${createHash('sha1').update(css).digest('base64url')}"`;
  const headers = {
    'Content-Type': 'text/css; charset=utf-8',
    'Cache-Control': 'no-cache',
    Vary: 'Cookie, Accept-Encoding',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff'
  };
  if (etagMatches(request, etag)) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  sendBuffer(response, 200, Buffer.from(css, 'utf8'), headers);
}

async function extensionPreloadTags(request) {
  const [manifests, user] = await Promise.all([listExtensionManifests(), resolveUser(request)]);
  const settings = user ? await loadSettings(user) : {};
  return manifests
    .filter(manifest => manifest.hasClient && !manifest.hidden && isExtensionEnabled(manifest, settings))
    .map(manifest => `<link rel="modulepreload" href="/extensions/${encodeURIComponent(manifest.id)}/client.js?v=${encodeURIComponent(manifest.version)}" fetchpriority="low">`)
    .join('\n');
}

export async function serveIndex(request, response) {
  let page;
  try {
    page = await readIndexHtml();
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }

  const preload = await extensionPreloadTags(request);
  const styleHref = baseStylesheetHref(await readBaseStylesForIndex());
  let html = injectStylesheetHref(page.html, styleHref);
  if (preload) html = html.replace('</head>', `${preload}\n</head>`);
  const etag = `W/"${createHash('sha1').update(page.etag).update(styleHref).update(preload).digest('base64url')}"`;
  const headers = {
    'Content-Type': MIME_TYPES['.html'],
    'Cache-Control': 'no-cache',
    Vary: 'Cookie, Accept-Encoding',
    ETag: etag,
    'Content-Security-Policy': APP_CSP,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  };
  if (etagMatches(request, etag)) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  sendBuffer(response, 200, Buffer.from(html, 'utf8'), headers);
}

export async function serveFont(request, response, fileName) {
  if (!FONT_FILE.test(fileName)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }
  const font = await findFontFile(fileName);
  if (!font) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }
  const readFont = async () => {
    const target = await ensureFontAsset(font);
    const stats = await fs.stat(target);
    const data = await fs.readFile(target);
    return { stats, data };
  };
  let result;
  try {
    result = await readFont();
  } catch (error) {
    if (error.code !== 'ENOENT') {
      sendJson(response, error.status || 503, { error: error.message });
      return;
    }
    try {
      result = await readFont();
    } catch (retryError) {
      const status = retryError.status || (retryError.code === 'ENOENT' ? 404 : 503);
      sendJson(response, status, { error: retryError.message });
      return;
    }
  }
  const etag = entityEtag(result.stats);
  if (etagMatches(request, etag)) {
    response.writeHead(304, { ETag: etag });
    response.end();
    return;
  }
  sendBuffer(response, 200, result.data, {
    'Content-Type': MIME_TYPES[`.${font.extension}`] || 'application/octet-stream',
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff'
  });
}

async function serveStaticFile(request, response, root, relative, headerOverrides = null) {
  const target = path.resolve(root, relative);
  if (!isInside(root, target)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  try {
    const stats = await fs.stat(target);
    if (!stats.isFile()) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const etag = entityEtag(stats);
    const headers = {
      'Cache-Control': 'no-cache',
      ETag: etag,
      'Last-Modified': stats.mtime.toUTCString(),
      Vary: 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
      ...(headerOverrides || {})
    };
    if (etagMatches(request, etag)) {
      response.writeHead(304, headers);
      response.end();
      return;
    }
    const data = await fs.readFile(target);
    sendBuffer(response, 200, data, {
      ...headers,
      'Content-Type': headerOverrides?.['Content-Type']
        || MIME_TYPES[path.extname(target).toLowerCase()]
        || 'application/octet-stream'
    });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }
}

export async function serveSandboxDocument(request, response) {
  await serveStaticFile(request, response, path.dirname(SANDBOX_DOCUMENT_PATH), path.basename(SANDBOX_DOCUMENT_PATH), {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': SANDBOX_DOCUMENT_CSP,
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'SAMEORIGIN'
  });
}

export async function serveExtensionAsset(request, response, pathname) {
  const decoded = decodePathPart(pathname, response, 'Invalid path');
  if (decoded === null) return;

  if (!decoded.startsWith('/extensions/') || decoded.includes('\\')) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  const parts = decoded.slice('/extensions/'.length).split('/');
  const extensionId = parts[0];
  if (!isExtensionId(extensionId)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  const manifests = await listExtensionManifests();
  const manifest = manifests.find(item => item.id === extensionId);
  const relative = parts.slice(1).join('/');
  if (!manifest || !isExtensionPublicPath(manifest, relative)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  await serveStaticFile(request, response, path.join(manifest.root, manifest.directory), relative);
}

export async function serveStatic(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  const decoded = decodePathPart(pathname, response, 'Invalid path');
  if (decoded === null) return;

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  await serveStaticFile(request, response, PUBLIC_ROOT, relative);
}
