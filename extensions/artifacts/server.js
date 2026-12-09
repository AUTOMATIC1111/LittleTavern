import { getArtifactCatalog } from './library.js';

const CATALOG_PATH = '/catalog';
const SKINS_PATH = '/skins';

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
  if (path !== CATALOG_PATH && path !== SKINS_PATH) return null;

  if (method !== 'GET' && method !== 'HEAD') {
    return { status: 405, json: { error: 'Method not allowed' } };
  }

  const catalog = await getArtifactCatalog();
  const view = path === SKINS_PATH
    ? { body: catalog.skinsBody, etag: catalog.skinsEtag }
    : { body: catalog.summaryBody, etag: catalog.summaryEtag };
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-cache',
    'ETag': view.etag,
    'X-Content-Type-Options': 'nosniff'
  };

  if (matchesEtag(request.headers['if-none-match'], view.etag)) {
    return { status: 304, headers };
  }

  return { body: view.body, headers };
}
