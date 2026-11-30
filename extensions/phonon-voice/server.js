import {
  cleanupLibraryDownloads,
  clearLibrary,
  installLibrary,
  libraryStatus,
  readLibraryFile
} from './library.js';

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function notModified(request, etag) {
  const value = request?.headers?.['if-none-match'];
  if (!value) return false;
  return value.split(',').map(item => item.trim()).includes(etag);
}

export function startup() {
  return cleanupLibraryDownloads();
}

export default async function handle({ method, path: routePath, readJson, request }) {
  if (routePath === '/library' || routePath === '/library/' || routePath === '/library/status' || routePath === '/library/status/') {
    if (method !== 'GET') throw httpError(405, 'Method not allowed');
    return { json: await libraryStatus() };
  }

  if (routePath === '/library/install' || routePath === '/library/install/') {
    if (method !== 'POST') throw httpError(405, 'Method not allowed');
    const body = await readJson(1024).catch(() => ({}));
    if (body?.force === true) await clearLibrary();
    installLibrary().catch(() => {});
    return { json: await libraryStatus() };
  }

  if (routePath === '/library/clear' || routePath === '/library/clear/') {
    if (method !== 'POST') throw httpError(405, 'Method not allowed');
    return { json: await clearLibrary() };
  }

  if (routePath.startsWith('/library/')) {
    if (method !== 'GET' && method !== 'HEAD') throw httpError(405, 'Method not allowed');
    const file = await readLibraryFile(routePath.slice('/library/'.length));
    const headers = {
      'Content-Type': file.contentType,
      'Cache-Control': 'no-cache',
      ETag: file.etag,
      'Last-Modified': file.lastModified
    };
    if (notModified(request, file.etag)) return { status: 304, headers };
    return { body: file.data, headers };
  }

  return false;
}
