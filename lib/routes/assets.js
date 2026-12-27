import { serveExtensionAsset, serveIndex, serveSandboxDocument, serveStyles } from '../static.js';

export function registerAssetRoutes(router) {
  const serveStyleRoute = ({ request, response }) => serveStyles(request, response);
  const serveIndexRoute = ({ request, response }) => serveIndex(request, response);
  const serveSandboxRoute = ({ request, response }) => serveSandboxDocument(request, response);
  const serveExtensionAssetRoute = ({ request, response, pathname }) => serveExtensionAsset(request, response, pathname);

  router.get('/styles/style.css', serveStyleRoute);
  router.head('/styles/style.css', serveStyleRoute);
  router.get('/', serveIndexRoute);
  router.head('/', serveIndexRoute);
  router.get('/index.html', serveIndexRoute);
  router.head('/index.html', serveIndexRoute);
  router.get('/sandbox.html', serveSandboxRoute);
  router.head('/sandbox.html', serveSandboxRoute);
  // Capture the whole path so encoded slashes and empty extension paths stay inside serveExtensionAsset.
  router.get('/extensions/*rest', serveExtensionAssetRoute);
  router.head('/extensions/*rest', serveExtensionAssetRoute);
}
