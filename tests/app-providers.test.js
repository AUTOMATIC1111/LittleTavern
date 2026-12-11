import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';

function provider(id) {
  return {
    id,
    type: 'generic',
    baseUrl: `http://${id}.test/v1`,
    defaultModel: '',
    defaultParams: {},
    options: {},
    merge: { adjacent: 'merge', system: 'user' },
    hasApiKey: false
  };
}

function providerEnvironment() {
  const env = createBrowserEnvironment();
  let active = 'one';
  env.route('GET', '/api/providers', () => ({
    providers: [provider('one'), provider('two')],
    defaultProvider: active
  }));
  env.route('PUT', /^\/api\/providers\/[^/]+$/, request => {
    if (request.json?.makeDefault === true) active = request.path.split('/').pop();
    return { provider: provider(active) };
  });
  return env;
}

function draftEnvironment() {
  const env = createBrowserEnvironment();
  let active = 'one';
  const providers = [provider('one'), provider('two')];
  env.route('GET', '/api/providers', () => ({ providers, defaultProvider: active }));
  env.route('GET', '/api/backends', () => ({
    backends: [{
      id: 'generic',
      name: 'Generic',
      requestParameters: [
        { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling' },
        { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced' }
      ],
      connectionOptions: [],
      supportsModelListing: false
    }]
  }));
  env.route('PUT', /^\/api\/providers\/[^/]+$/, request => {
    const id = request.path.split('/').pop();
    if (request.json?.makeDefault === true) active = id;
    return { provider: { ...provider(id), ...request.json } };
  });
  env.route('DELETE', /^\/api\/providers\/[^/]+$/, request => {
    const id = request.path.split('/').pop();
    const remaining = providers.filter(item => item.id !== id);
    if (active === id) active = remaining[0]?.id ?? null;
    return { providers: remaining, defaultProvider: active };
  });
  return env;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('selecting a connection makes it active without an explicit activate action', async () => {
  const harness = createAppHarness({ environment: providerEnvironment(), mount: false });
  try {
    const app = harness.app;
    await app.loadProviders();
    assert.equal(app.activeProviderId, 'one');

    await app.selectProviderConnection(app.providers[1]);
    assert.equal(app.providerOriginalId, 'two');
    assert.equal(app.activeProviderId, 'two');
    const activation = harness.request('PUT', '/api/providers/two');
    assert.equal(activation.json.makeDefault, true);

    await app.selectProviderConnection(app.providers[1]);
    assert.equal(harness.requests('PUT', '/api/providers/two').length, 1);

    await app.selectProviderConnection(app.providers[0]);
    assert.equal(app.activeProviderId, 'one');
    assert.equal(harness.requests('PUT', '/api/providers/one').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('pending quick drafts save before the active connection changes', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:param:temperature'] };
    const entry = app.quickSettingEntries[0];
    app.setQuickDraft(entry, '0.9');

    await app.selectProviderConnection(app.providers[1]);
    await wait(20);

    assert.equal(app.activeProviderId, 'two');
    const draftSave = environment.requests
      .filter(item => item.method === 'PUT' && item.path === '/api/providers/one' && item.json.defaultParams)
      .at(-1);
    assert.deepEqual(draftSave.json.defaultParams, { temperature: 0.9 });
  } finally {
    await harness.dispose();
  }
});

test('deleting the active connection discards its quick drafts', async () => {
  const environment = draftEnvironment();
  let releaseDelete;
  environment.route('DELETE', /^\/api\/providers\/[^/]+$/, () => new Promise(resolve => {
    releaseDelete = () => resolve({ providers: [provider('one')], defaultProvider: 'one' });
  }));
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    await app.selectProviderConnection(app.providers[1]);
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:param:temperature'] };
    app.setQuickDraft(app.quickSettingEntries[0], '0.9');
    const savesBeforeDelete = harness.requests('PUT', '/api/providers/two').length;

    const deletion = app.deleteProvider();
    await wait(350);

    assert.equal(harness.requests('PUT', '/api/providers/two').length, savesBeforeDelete);
    releaseDelete();
    await deletion;

    assert.equal(app.activeProviderId, 'one');
    assert.equal(harness.requests('PUT', '/api/providers/two').length, savesBeforeDelete);
    assert.deepEqual(app.quickDrafts, {});
  } finally {
    await harness.dispose();
  }
});

test('inline connection parameters edit the request parameter JSON', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.editProvider(app.providers.find(item => item.id === 'one'));

    const temperature = app.providerParameterFields.find(field => field.name === 'temperature');
    const responseFormat = app.providerParameterFields.find(field => field.name === 'response_format');
    assert.equal(app.providerParameterEditorValue(temperature), '');

    app.setProviderParameterDraft(temperature, '0.85');
    assert.equal(app.providerParameterDrafts.temperature, '0.85');
    assert.deepEqual(app.providerForm.defaultParams, { temperature: 0.85 });
    assert.equal(app.providerParameterChanged(temperature), true);
    assert.equal(app.providerParameterChanged(responseFormat), false);
    assert.equal(app.providerExtraChanged, false);

    app.commitProviderParameter(temperature);
    assert.deepEqual(app.providerParameterDrafts, {});
    assert.equal(app.providerParameterEditorValue(temperature), '0.85');
    assert.equal(app.providerFieldChanges.defaultParams, true);
    assert.equal(app.providerParameterSetCount, 1);

    app.setProviderParameterDraft(temperature, '');
    app.commitProviderParameter(temperature);
    assert.deepEqual(app.providerForm.defaultParams, {});
    assert.equal(app.providerParameterChanged(temperature), false);

    app.setProviderParameterDraft(responseFormat, '{');
    assert.equal(app.providerParameterInvalid(responseFormat), true);
    assert.equal(app.providerParametersInvalid, true);
    app.providerParametersOpen = false;
    assert.equal(app.providerFieldChanges.defaultParams, true);
    await app.saveProvider();
    assert.equal(app.providerParametersOpen, true);
    assert.match(app.providerError, /Response format must be valid JSON/);
    assert.equal(harness.requests('PUT', '/api/providers/one').length, 0);

    app.setProviderParameterDraft(responseFormat, '{"type":"json_object"}');
    assert.equal(app.providerParameterInvalid(responseFormat), false);
    assert.equal(app.providerParametersInvalid, false);
    assert.equal(app.providerParameterChanged(responseFormat), true);
    assert.equal(app.providerExtraChanged, false);
    app.commitProviderParameter(responseFormat);
    assert.deepEqual(app.providerForm.defaultParams, { response_format: { type: 'json_object' } });

    app.setProviderExtraDraft('{"custom_flag":true}');
    assert.equal(app.providerExtraChanged, true);
    assert.equal(app.providerParameterChanged(temperature), false);
    assert.deepEqual(app.providerForm.defaultParams, { response_format: { type: 'json_object' } });
    assert.equal(app.providerFieldChanges.defaultParams, true);

    app.setProviderExtraDraft('{"temperature":1,"custom_flag":true}');
    assert.deepEqual(app.providerExtraDroppedKeys, ['temperature']);
    app.commitProviderExtra();
    assert.equal(app.providerExtraDraft, null);
    assert.deepEqual(app.providerForm.defaultParams, { response_format: { type: 'json_object' }, custom_flag: true });

    app.setProviderExtraDraft('{');
    assert.equal(app.providerExtraChanged, true);
    app.providerParametersOpen = false;
    await app.saveProvider();
    assert.equal(app.providerParametersOpen, true);
    assert.match(app.providerError, /Extra parameters must be valid JSON/);
    assert.equal(harness.requests('PUT', '/api/providers/one').length, 0);
  } finally {
    await harness.dispose();
  }
});

test('stored parameter values that do not match the backend type do not block saving', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.providers[0].defaultParams = { temperature: 'hot' };
    app.editProvider(app.providers[0]);

    const temperature = app.providerParameterFields.find(field => field.name === 'temperature');
    assert.equal(app.providerParameterInvalid(temperature), true);
    assert.equal(app.providerParametersInvalid, false);

    app.providerForm.baseUrl = 'http://changed.test/v1';
    await app.saveProvider();
    assert.equal(harness.requests('PUT', '/api/providers/one').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('includes the idle timeout in connection payloads and detects changes', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.startNewProvider();
    app.providerForm.baseUrl = 'http://new.test/v1';
    assert.equal(app.buildProviderPayload().payload.timeoutMs, 30000);

    app.providerForm.timeoutSeconds = 5;
    assert.equal(app.buildProviderPayload().payload.timeoutMs, 5000);

    app.providerForm.timeoutSeconds = '';
    assert.equal(app.buildProviderPayload().payload.timeoutMs, 0);

    app.providerForm.timeoutSeconds = 61;
    assert.throws(() => app.buildProviderPayload(), /Timeout must be between 5 and 60 seconds/);

    app.providers.find(item => item.id === 'one').timeoutMs = 45000;
    app.editProvider(app.providers.find(item => item.id === 'one'));
    assert.equal(app.providerForm.timeoutSeconds, 45);
    assert.equal(app.providerFieldChanges.timeout, false);
    app.providerForm.timeoutSeconds = 30;
    assert.equal(app.providerFieldChanges.timeout, true);

    app.providers.find(item => item.id === 'one').timeoutMs = 0;
    app.editProvider(app.providers.find(item => item.id === 'one'));
    assert.equal(app.providerForm.timeoutSeconds, '');
    assert.equal(app.providerFieldChanges.timeout, false);
  } finally {
    await harness.dispose();
  }
});

test('includes the selected template in text backend payloads', async () => {
  const environment = createBrowserEnvironment();
  environment.route('GET', '/api/backends', () => ({
    backends: [
      { id: 'generic', kind: 'chat', name: 'Generic', requestParameters: [], connectionOptions: [], supportsModelListing: false },
      { id: 'openai-text', kind: 'text', name: 'OpenAI text', requestParameters: [], connectionOptions: [], supportsModelListing: true, supportsTemplateProbe: false }
    ]
  }));
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    app.startNewProvider();
    app.providerForm.type = 'openai-text';
    app.providerForm.baseUrl = 'http://text.test/v1';
    app.providerForm.template = 'alpaca';
    const built = app.buildProviderPayload();
    assert.equal(built.payload.type, 'openai-text');
    assert.equal(built.payload.template, 'alpaca');

    app.providerForm.type = 'generic';
    const generic = app.buildProviderPayload();
    assert.equal(generic.payload.template, undefined);
  } finally {
    await harness.dispose();
  }
});
