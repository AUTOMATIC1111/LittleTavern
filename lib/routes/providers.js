import { listBackends } from '../backends.js';
import {
  countTokens,
  deleteProvider,
  getProviderVisionSupport,
  listProviderModels,
  listProviders,
  ProviderConfigError,
  ProviderInputError,
  ProviderResponseError,
  probeProviderTemplate,
  saveProvider,
  streamGenerate,
  testProviderConnection
} from '../providers.js';
import { assertLlmRequestType, deleteLlmRequestRoute, listLlmRequestTypes, LlmRequestTypeError, saveLlmRequestRoute } from '../llm-request-types.js';
import { sendJson } from '../http.js';
import { createRequestController } from '../request-state.js';
import { decodePathPart, readJsonOrSend, respondJson } from '../route-helpers.js';

function sendProviderError(response, error) {
  if (error instanceof LlmRequestTypeError) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  if (error instanceof ProviderInputError || error instanceof ProviderConfigError) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  if (error instanceof ProviderResponseError) {
    sendJson(response, 502, { error: error.message });
    return;
  }
  throw error;
}

function writeNdjson(response, event) {
  if (response.destroyed || response.writableEnded) return Promise.resolve();
  if (response.write(`${JSON.stringify(event)}\n`)) return Promise.resolve();

  return new Promise(resolve => {
    const done = () => {
      response.off('drain', done);
      response.off('close', done);
      resolve();
    };
    response.on('drain', done);
    response.on('close', done);
  });
}

async function generateStreamRoute(response, user, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(response, 400, { error: 'Request body must be an object' });
    return;
  }

  let validatedLlmRequestType;
  try {
    validatedLlmRequestType = await assertLlmRequestType(body.llmRequestType);
  } catch (error) {
    sendProviderError(response, error);
    return;
  }

  const { controller, release } = createRequestController(response);
  const iterator = streamGenerate(user, body, { signal: controller.signal, validatedLlmRequestType });

  let first;
  try {
    first = await iterator.next();
  } catch (error) {
    release();
    try {
      sendProviderError(response, error);
    } catch {
      console.error(error);
      sendJson(response, 500, { error: 'Internal server error' });
    }
    return;
  }

  if (first.done) {
    release();
    sendJson(response, 200, { ok: true });
    return;
  }

  response.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  try {
    await writeNdjson(response, first.value);
    while (true) {
      const next = await iterator.next();
      if (next.done) break;
      await writeNdjson(response, next.value);
    }
    if (!response.writableEnded) response.end();
  } catch (error) {
    if (!response.destroyed && !response.writableEnded) {
      await writeNdjson(response, { type: 'error', error: error.message });
      response.end();
    }
  } finally {
    release();
    await iterator.return().catch(() => {});
  }
}

export function registerProviderRoutes(router) {
  router.get('/api/backends', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, { backends: await listBackends(user) });
  });

  router.get('/api/providers', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, await listProviders(user));
  });

  router.put('/api/providers/:id', { auth: 'user' }, async ({ request, response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid provider id');
    if (id === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(
      response,
      async () => ({ provider: await saveProvider(user, id, parsed.body) }),
      { onError: sendProviderError }
    );
  });

  router.delete('/api/providers/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid provider id');
    if (id === null) return;
    await respondJson(response, () => deleteProvider(user, id), { onError: sendProviderError });
  });

  router.post('/api/providers/:id/models', { auth: 'user' }, async ({ request, response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid provider id');
    if (id === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(response, async () => listProviderModels(user, id, parsed.body), { onError: sendProviderError });
  });

  router.post('/api/providers/:id/test', { auth: 'user' }, async ({ request, response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid provider id');
    if (id === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(response, async () => testProviderConnection(user, id, parsed.body), { onError: sendProviderError });
  });

  router.post('/api/providers/:id/template', { auth: 'user' }, async ({ request, response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid provider id');
    if (id === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(response, async () => probeProviderTemplate(user, id), { onError: sendProviderError });
  });

  router.get('/api/llm-request-types', { auth: 'user' }, async ({ response, user }) => {
    sendJson(response, 200, await listLlmRequestTypes(user));
  });

  router.put('/api/llm-request-types/:id', { auth: 'user' }, async ({ request, response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid request type');
    if (id === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    await respondJson(response, () => saveLlmRequestRoute(user, id, parsed.body), { onError: sendProviderError });
  });

  router.delete('/api/llm-request-types/:id', { auth: 'user' }, async ({ response, user, params }) => {
    const id = decodePathPart(params.id, response, 'Invalid request type');
    if (id === null) return;
    await respondJson(response, () => deleteLlmRequestRoute(user, id), { onError: sendProviderError });
  });

  router.post('/api/generate', { auth: 'user', body: true }, async ({ response, user, body }) => {
    await generateStreamRoute(response, user, body);
  });

  router.post('/api/token-count', { auth: 'user', body: true }, async ({ response, user, body }) => {
    const { controller, release } = createRequestController(response);
    try {
      sendJson(response, 200, await countTokens(user, body, { signal: controller.signal }));
    } catch (error) {
      sendProviderError(response, error);
    } finally {
      release();
    }
  });

  router.get('/api/vision-support', { auth: 'user' }, async ({ response, user, query }) => {
    const llmRequestType = query.get('type') || null;
    try {
      sendJson(response, 200, await getProviderVisionSupport(user, { timeoutMs: 10000, llmRequestType }));
    } catch (error) {
      sendProviderError(response, error);
    }
  });
}
