import path from 'node:path';
import { listCardSources, readCardImage } from './cards.js';

const IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.avif', 'image/avif']
]);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw httpError(400, 'Invalid card path');
  }
}

async function serveCard(source, file) {
  const data = await readCardImage(source, file);
  if (!data) throw httpError(404, 'Card not found');
  return {
    status: 200,
    body: data,
    headers: {
      'Content-Type': IMAGE_TYPES.get(path.extname(file).toLowerCase()) || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    }
  };
}

export default async function handle(context) {
  const { method, path: routePath } = context;
  if (method === 'GET' && (routePath === '/sources' || routePath === '/sources/')) {
    return { json: { sources: await listCardSources() } };
  }
  if (routePath.startsWith('/cards/')) {
    if (method !== 'GET') throw httpError(405, 'Method not allowed');
    const rest = routePath.slice('/cards/'.length);
    const separator = rest.indexOf('/');
    if (separator <= 0) throw httpError(404, 'Card not found');
    const source = decodeSegment(rest.slice(0, separator));
    const file = decodeSegment(rest.slice(separator + 1));
    if (file.includes('/') || file.includes('\\')) throw httpError(404, 'Card not found');
    return serveCard(source, file);
  }
  return null;
}
