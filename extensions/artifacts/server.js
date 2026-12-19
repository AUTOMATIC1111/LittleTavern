import { assetDownloadsDisabled } from '../../lib/asset-cache.js';
import { getArtifactCatalog } from './library.js';

const CATALOG_PATH = '/catalog';
const SKINS_PATH = '/skins';
const ASSET_NAME = 'artifacts.zip';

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

async function catalogOptions(context) {
  const options = { ...(context.catalogOptions || {}) };
  if (typeof context.asset !== 'function' || options.archive) return options;
  try {
    options.archive = await context.asset(ASSET_NAME);
  } catch (error) {
    if (!assetDownloadsDisabled()) console.error(`Failed to prepare artifact catalog: ${error.message}`);
  }
  return options;
}

export default async function handle(context) {
  const { method, path: routePath, request } = context;
  if (routePath !== CATALOG_PATH && routePath !== SKINS_PATH) return null;

  if (method !== 'GET' && method !== 'HEAD') {
    return { status: 405, json: { error: 'Method not allowed' } };
  }

  const catalog = await getArtifactCatalog(await catalogOptions(context));
  const view = routePath === SKINS_PATH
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
