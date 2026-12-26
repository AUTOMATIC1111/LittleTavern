import {
  deleteInstructTemplate,
  exportInstructTemplate,
  importInstructTemplate,
  listInstructTemplates,
  loadActiveInstructTemplateId,
  loadInstructTemplate,
  saveActiveInstructTemplate,
  saveInstructTemplate
} from '../instruct-templates.js';
import { deriveInstructStops, normalizeInstructTemplate, renderInstructPrompt } from '../../public/instruct-template.js';
import { decodePathPart, respondJson, sendError } from '../route-helpers.js';

export function registerInstructTemplateRoutes(router) {
  router.get('/api/instruct-templates', { auth: 'user' }, async ({ response, user }) => {
    await respondJson(response, async () => {
      const templates = await listInstructTemplates(user);
      const active = await loadActiveInstructTemplateId(user);
      return { templates, active };
    });
  });

  router.put('/api/instruct-templates', { auth: 'user', body: true }, async ({ response, user, body }) => {
    await respondJson(
      response,
      async () => ({ active: await saveActiveInstructTemplate(user, body.active || '') }),
      { onError: (res, error) => sendError(res, error, 400) }
    );
  });

  router.post('/api/instruct-templates', { auth: 'user', body: true }, async ({ response, user, body }) => {
    await respondJson(
      response,
      async () => ({ template: await saveInstructTemplate(user, body.template, body.originalId || '') }),
      { onError: (res, error) => sendError(res, error, 400) }
    );
  });

  router.post('/api/instruct-templates/import', { auth: 'user', body: true }, async ({ response, user, body }) => {
    await respondJson(
      response,
      async () => ({ template: await importInstructTemplate(user, body.data, body.fileName || '') }),
      { onError: (res, error) => sendError(res, error, 400) }
    );
  });

  router.post('/api/instruct-templates/preview', { auth: 'user', body: true }, async ({ response, body }) => {
    await respondJson(response, async () => {
      const template = normalizeInstructTemplate(body.template);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const prompt = renderInstructPrompt(messages, template, {
        charName: typeof body.charName === 'string' ? body.charName : '',
        userName: typeof body.userName === 'string' ? body.userName : '',
        group: body.group === true
      });
      const stops = deriveInstructStops(template, {
        charName: typeof body.charName === 'string' ? body.charName : '',
        userName: typeof body.userName === 'string' ? body.userName : '',
        group: body.group === true
      });
      return { prompt, stops };
    }, { onError: (res, error) => sendError(res, error, 400) });
  });

  router.get('/api/instruct-templates/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid template id');
    if (id === null) return;
    await respondJson(response, async () => {
      const template = await loadInstructTemplate(user, id);
      return { template: exportInstructTemplate(template), id: template.id, name: template.name, builtin: template.builtin };
    }, { onError: (res, error) => sendError(res, error, 404) });
  });

  router.delete('/api/instruct-templates/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid template id');
    if (id === null) return;
    await respondJson(response, async () => {
      await deleteInstructTemplate(user, id);
      return { ok: true };
    }, { onError: (res, error) => sendError(res, error, 400) });
  });
}
