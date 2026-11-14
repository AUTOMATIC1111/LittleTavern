import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUser, ensureDefaultUser, findUser, listUsers, toPublicUser } from './lib/users.js';
import { clearUserCookie, resolveUser, setUserCookie } from './lib/identity.js';

const PORT = Number(process.env.PORT || 9123);
const HOST = process.env.HOST || '127.0.0.1';
const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';
const PUBLIC_ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const MAX_BODY_BYTES = 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function serveStatic(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendJson(response, 400, { error: 'Invalid path' });
    return;
  }

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const target = path.resolve(PUBLIC_ROOT, relative);
  if (!isInside(PUBLIC_ROOT, target)) {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }

  try {
    const stats = await fs.stat(target);
    if (!stats.isFile()) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const data = await fs.readFile(target);
    response.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    throw error;
  }
}

async function handleApi(request, response, pathname) {
  if (request.method === 'GET' && pathname === '/api/users') {
    sendJson(response, 200, { users: await listUsers() });
    return;
  }

  if (request.method === 'POST' && pathname === '/api/users') {
    let body;
    try {
      body = await readJson(request);
    } catch {
      sendJson(response, 400, { error: 'Invalid JSON body' });
      return;
    }
    try {
      const user = await createUser(body.name);
      setUserCookie(response, user.id, SECURE_COOKIES);
      sendJson(response, 201, { user });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (request.method === 'POST' && pathname === '/api/users/select') {
    let body;
    try {
      body = await readJson(request);
    } catch {
      sendJson(response, 400, { error: 'Invalid JSON body' });
      return;
    }
    const user = await findUser(body.userId);
    if (!user) {
      sendJson(response, 404, { error: 'Unknown user' });
      return;
    }
    setUserCookie(response, user.id, SECURE_COOKIES);
    sendJson(response, 200, { user: toPublicUser(user) });
    return;
  }

  if (request.method === 'DELETE' && pathname === '/api/users/select') {
    clearUserCookie(response);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === 'GET' && pathname === '/api/me') {
    const user = await resolveUser(request);
    if (!user && request.headers.cookie) clearUserCookie(response);
    sendJson(response, 200, { user: user ? toPublicUser(user) : null });
    return;
  }

  sendJson(response, 404, { error: 'Not found' });
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(request, response, url.pathname);
      return;
    }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error(error);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    sendJson(response, 500, { error: 'Internal server error' });
  }
});

try {
  await ensureDefaultUser();
} catch (error) {
  console.error('Failed to initialize storage', error);
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`Little Tavern listening on http://${HOST}:${PORT}`);
});
