import { getArtifactCatalog } from './library.js';

const CATALOG_PATH = '/catalog';

export function matchesEtag(header, etag) {
  if (!header) return false;
  const normalized = String(etag).trim().replace(/^W\//, '');
  return String(header)
    .split(',')
    .some(value => {
      const candidate = value.trim();
      return candidate === '*' || candidate.replace(/^W\//, '') === normalized;
    });
}

export default async function handle({ method, path, request }) {
  if (path !== CATALOG_PATH) return null;

  if (method !== 'GET' && method !== 'HEAD') {
    return { status: 405, json: { error: 'Method not allowed' } };
  }

  const catalog = await getArtifactCatalog();
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-cache',
    'ETag': catalog.etag,
    'X-Content-Type-Options': 'nosniff'
  };

  if (matchesEtag(request.headers['if-none-match'], catalog.etag)) {
    return { status: 304, headers };
  }

  return { body: catalog.body, headers };
}
