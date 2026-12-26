import { sendJson } from '../http.js';
import { listFontDeclarations } from '../extensions.js';
import { clearFontFiles, fontCssForFamilies, refreshFonts, requiredFontSubsets } from '../font-catalog.js';
import { serializeByKey } from '../serialize.js';
import { serveFont } from '../static.js';
import { loadUiSettings } from '../ui-settings.js';

export function registerFontRoutes(router) {
  // Reserved font endpoints overlap /api/fonts/:file and must not fall into font lookup for other methods.
  router.get('/api/fonts/subsets', { auth: 'user', exactOnly: true }, async ({ response }) => {
    const required = await requiredFontSubsets();
    const declarations = await listFontDeclarations();
    const families = new Map();
    for (const font of declarations) {
      const key = font.family.toLowerCase();
      if (!families.has(key)) families.set(key, font.family);
    }
    sendJson(response, 200, {
      required,
      families: [...families.values()].sort((left, right) => left.localeCompare(right))
    });
  });

  router.post('/api/fonts/resolve', { auth: 'user', body: true, exactOnly: true }, async ({ response, user, body }) => {
    try {
      const settings = await loadUiSettings(user);
      const css = await serializeByKey('font-cache', () => (
        fontCssForFamilies(body?.families, settings.settings.fontSubsets)
      ));
      sendJson(response, 200, { css });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: error.message });
    }
  });

  router.post('/api/fonts/refresh', { auth: 'user', exactOnly: true }, async ({ response, user }) => {
    try {
      await serializeByKey('font-cache', () => refreshFonts(user));
      sendJson(response, 200, { ok: true });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: error.message });
    }
  });

  router.post('/api/fonts/clear', { auth: 'user', exactOnly: true }, async ({ response }) => {
    try {
      await serializeByKey('font-cache', () => clearFontFiles());
      sendJson(response, 200, { ok: true });
    } catch (error) {
      console.error(error);
      sendJson(response, 500, { error: error.message });
    }
  });

  const serveFontRoute = ({ request, response, params }) => serveFont(request, response, params.file);
  router.get('/api/fonts/:file', serveFontRoute);
  router.head('/api/fonts/:file', serveFontRoute);
}
