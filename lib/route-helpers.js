import { readBody, readJson, sendJson } from './http.js';
import { clearUserCookie, resolveUser, secureCookiesFor } from './identity.js';

export const MAX_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
export const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
export const MAX_CHAT_IMAGE_BYTES = 32 * 1024 * 1024;

export async function readJsonOrSend(request, response, limit = MAX_BODY_BYTES) {
  try {
    return { ok: true, body: await readJson(request, limit) };
  } catch (error) {
    const tooLarge = error.status === 413;
    sendJson(response, tooLarge ? 413 : 400, {
      error: tooLarge ? 'Request body is too large' : 'Invalid JSON body'
    });
    return { ok: false };
  }
}

export async function readBytesOrSend(request, response, limit, tooLargeMessage) {
  try {
    return { ok: true, body: await readBody(request, limit) };
  } catch (error) {
    if (error.status === 413) {
      sendJson(response, 413, { error: tooLargeMessage });
      return { ok: false };
    }
    throw error;
  }
}

export function decodePathPart(value, response, message) {
  try {
    return decodeURIComponent(value);
  } catch {
    sendJson(response, 400, { error: message });
    return null;
  }
}

export async function respondJson(response, work, options = {}) {
  try {
    sendJson(response, options.status ?? 200, await work());
  } catch (error) {
    (options.onError ?? sendError)(response, error);
  }
}

export function sendError(response, error, fallbackStatus = 500) {
  const status = Number.isInteger(error?.status) ? error.status : fallbackStatus;
  if (status >= 500) console.error(error);
  sendJson(response, status, { error: error?.message || 'Request failed' });
}

export async function requireUser(request, response) {
  const user = await resolveUser(request);
  if (!user) {
    if (request.headers.cookie) clearUserCookie(response, secureCookiesFor(request));
    sendJson(response, 401, { error: 'Select a user first' });
    return null;
  }
  return user;
}

export async function requireAdmin(request, response) {
  const user = await requireUser(request, response);
  if (!user) return null;
  if (user.role !== 'admin') {
    sendJson(response, 403, { error: 'Admin access required' });
    return null;
  }
  return user;
}

export function headerText(value) {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function sendAsset(request, response, asset, headers) {
  if (etagMatches(request, asset.etag)) {
    response.writeHead(304, { ETag: asset.etag });
    response.end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': asset.contentType,
    'Content-Length': asset.data.length,
    ETag: asset.etag,
    ...headers
  });
  response.end(request.method === 'HEAD' ? undefined : asset.data);
}

export function entityEtag(stats) {
  return `W/"${stats.size.toString(36)}-${Math.floor(stats.mtimeMs).toString(36)}"`;
}

export function etagMatches(request, etag) {
  const header = request.headers['if-none-match'];
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some(value => value.trim() === etag);
}
