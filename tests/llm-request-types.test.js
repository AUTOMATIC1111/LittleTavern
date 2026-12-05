import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-llm-request-types-'));
process.env.TAVERN_STORAGE = root;
const settings = await import('../lib/settings.js');
const providers = await import('../lib/providers.js');
const requestTypes = await import('../lib/llm-request-types.js');
const { normalizeLlmRequestTypes, requireLlmRequestType } = await import('../public/llm-request-types.js');
const { requestTypeDescriptions, requestTypeTitle } = await import('../public/components/llm-routing.js');

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function sseResponse(text) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":"${text}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`));
      controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function collect(iterator) {
  const events = [];
  for await (const event of iterator) events.push(event);
  return events;
}

test('normalizes request type declarations', () => {
  assert.deepEqual(normalizeLlmRequestTypes(null), {});
  assert.deepEqual(normalizeLlmRequestTypes({
    classify: { description: '  Picks\nemotion labels. ' },
    extra: { description: 'Valid.', future: true },
    empty: { description: '   ' },
    'Bad Id': { description: 'Invalid id.' },
    stringValue: 'not an object'
  }), {
    classify: { description: 'Picks emotion labels.' },
    extra: { description: 'Valid.' }
  });
  assert.equal(requireLlmRequestType(' classify '), 'classify');
  assert.throws(() => requireLlmRequestType(''), /required/);
  assert.throws(() => requireLlmRequestType('Bad Id'), /Invalid/);
});

test('shows one request type description or per-owner guidance', () => {
  const same = [
    { name: 'Core', description: 'Writes an image prompt.' },
    { name: 'Emotions', description: 'Writes  an\nimage prompt.' }
  ];
  assert.deepEqual(requestTypeDescriptions(same), ['Writes an image prompt.']);
  assert.equal(requestTypeTitle(same), 'Writes an image prompt.');

  const different = [
    { name: 'Autosuggest', description: 'Writes suggestions.' },
    { name: 'Emotions', description: 'Writes emotion labels.' }
  ];
  assert.equal(requestTypeTitle(different), 'Described differently by Autosuggest, Emotions. Hover a name in Used by.');
  assert.equal(requestTypeTitle([]), 'No installed extension declares this request type.');
});

test('lists core, enabled, and configured request types', async () => {
  const user = { handle: 'routing-list-user' };
  await settings.saveSettings(user, { extensions: { autosuggest: false } });

  const initial = await requestTypes.listLlmRequestTypes(user);
  const initialIds = initial.requestTypes.map(row => row.id);
  assert.ok(initialIds.includes('chat'));
  assert.ok(initialIds.includes('image-prompt'));
  assert.ok(initialIds.includes('compaction'));
  assert.ok(!initialIds.includes('suggest'));

  await providers.saveProvider(user, 'main', {
    baseUrl: 'http://main.test/v1',
    defaultModel: 'main-model',
    makeDefault: true
  });
  await requestTypes.saveLlmRequestRoute(user, 'suggest', { provider: 'main', model: 'small-model' });

  const configured = await requestTypes.listLlmRequestTypes(user);
  const suggest = configured.requestTypes.find(row => row.id === 'suggest');
  assert.deepEqual(suggest.route, { provider: 'main', model: 'small-model' });
  assert.deepEqual(suggest.owners.map(owner => [owner.id, owner.name, owner.enabled]), [
    ['autosuggest', 'Autosuggest', false]
  ]);

  const core = configured.requestTypes.find(row => row.id === 'chat');
  assert.deepEqual(core.route, null);
  assert.deepEqual(core.owners.map(owner => owner.name), ['Core']);

  const imagePrompt = configured.requestTypes.find(row => row.id === 'image-prompt');
  assert.deepEqual(imagePrompt.owners.map(owner => owner.id), [null, 'emotions']);
  assert.equal(imagePrompt.owners[0].description, imagePrompt.owners[1].description);

  assert.deepEqual(await requestTypes.deleteLlmRequestRoute(user, 'suggest'), { id: 'suggest' });
  const hidden = await requestTypes.listLlmRequestTypes(user);
  assert.equal(hidden.requestTypes.some(row => row.id === 'suggest'), false);
});

test('routes generation and token counting through the configured connection', async () => {
  const user = { handle: 'routing-stream-user' };
  await providers.saveProvider(user, 'small', {
    baseUrl: 'http://small.test/v1',
    defaultModel: 'small-model'
  });
  await providers.saveProvider(user, 'main', {
    baseUrl: 'http://main.test/v1',
    defaultModel: 'main-model',
    makeDefault: true
  });
  await requestTypes.saveLlmRequestRoute(user, 'compaction', { provider: 'small', model: 'small-model-2' });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return sseResponse('ok');
  };

  const events = await collect(providers.streamGenerate(user, {
    llmRequestType: 'compaction',
    messages: [{ role: 'user', content: 'Hi' }]
  }, { fetch: fakeFetch }));

  assert.equal(captured.url, 'http://small.test/v1/chat/completions');
  assert.equal(JSON.parse(captured.options.body).model, 'small-model-2');
  assert.deepEqual(events[0], {
    type: 'start',
    provider: 'small',
    model: 'small-model-2',
    llmRequestType: 'compaction'
  });

  assert.deepEqual(requestTypes.llmRequestRoute(await settings.loadSettings(user), 'compaction'), {
    provider: 'small',
    model: 'small-model-2'
  });

  const listed = await providers.listProviders(user);
  assert.deepEqual(listed.routing, { compaction: { provider: 'small', model: 'small-model-2' } });
  assert.equal(listed.defaultProvider, 'main');
});

test('rejects unknown request types and missing connections', async () => {
  const user = { handle: 'routing-errors-user' };
  await providers.saveProvider(user, 'main', { baseUrl: 'http://main.test/v1', makeDefault: true });

  await assert.rejects(requestTypes.assertLlmRequestType('missing'), /Unknown/);
  await assert.rejects(requestTypes.assertLlmRequestType(''), /required/);
  assert.equal(await requestTypes.assertLlmRequestType(' chat '), 'chat');
  await assert.rejects(
    requestTypes.saveLlmRequestRoute(user, 'chat', { provider: 'missing', model: '' }),
    /Unknown connection/
  );
  await assert.rejects(
    requestTypes.saveLlmRequestRoute(user, 'missing', { provider: 'main', model: '' }),
    /Unknown llmRequestType/
  );
  await assert.rejects(
    requestTypes.saveLlmRequestRoute(user, 'chat', { model: '' }),
    /connection is required/
  );
});

test('keeps configured routes whose declaration is gone', async () => {
  const user = { handle: 'routing-orphan-user' };
  await providers.saveProvider(user, 'main', { baseUrl: 'http://main.test/v1', makeDefault: true });
  await settings.saveSettings(user, {
    providers: (await settings.loadSettings(user)).providers,
    defaultProvider: 'main',
    llmRequestRouting: { removed: { provider: 'main', model: 'old-model' } }
  });

  const listed = await requestTypes.listLlmRequestTypes(user);
  const orphan = listed.requestTypes.find(row => row.id === 'removed');
  assert.ok(orphan);
  assert.deepEqual(orphan.owners, []);
  assert.deepEqual(orphan.route, { provider: 'main', model: 'old-model' });
  assert.equal(await requestTypes.assertLlmRequestType('removed').catch(error => error.message), 'Unknown llmRequestType: removed');
});

test('removing a connection clears routes that pointed to it', async () => {
  const user = { handle: 'routing-delete-user' };
  await providers.saveProvider(user, 'main', { baseUrl: 'http://main.test/v1', makeDefault: true });
  await providers.saveProvider(user, 'small', { baseUrl: 'http://small.test/v1' });
  await requestTypes.saveLlmRequestRoute(user, 'suggest', { provider: 'small', model: 'tiny' });

  const listed = await providers.deleteProvider(user, 'small');
  assert.deepEqual(listed.routing, {});
  const stored = await settings.loadSettings(user);
  assert.equal(stored.llmRequestRouting, undefined);
});
