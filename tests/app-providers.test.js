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

test('builds identifying classes for connection request parameters', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    assert.equal(app.connectionParameterClass({ name: 'temperature', label: 'Temperature' }), 'connection-parameter-temperature');
    assert.equal(app.connectionParameterClass({ name: 'top_p', label: 'Top P' }), 'connection-parameter-top-p');
    assert.equal(app.connectionParameterClass({ name: '__extra', label: 'Extra parameters' }), 'connection-parameter-extra');
    assert.equal(app.connectionParameterGroupClass({ name: 'Sampling' }), 'connection-parameter-group-sampling');
    assert.equal(app.connectionOptionClass({ name: 'reasoningField', label: 'Send reasoning in field' }), 'connection-option-reasoning-field');
  } finally {
    await harness.dispose();
  }
});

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

test('uses stored context transformation for text providers and defaults to merge', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    app.backends = [{ id: 'openai-text', kind: 'text' }];
    app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'top' } }];
    app.activeProviderId = 'txt';
    assert.deepEqual(app.activeProviderMerge, { adjacent: 'keep', system: 'user' });

    app.providers = [{ id: 'txt', type: 'openai-text' }];
    assert.deepEqual(app.activeProviderMerge, { adjacent: 'merge', system: 'user' });
  } finally {
    await harness.dispose();
  }
});

test('switching connections flushes pending quick commits first', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:param:temperature'] };
    const entry = app.quickSettingEntries[0];
    app.setQuickParameter(entry, { set: true, value: 0.9 });

    await app.selectProviderConnection(app.providers[1]);
    await wait(20);

    assert.equal(app.activeProviderId, 'two');
    const quickSave = harness.requests('PUT', '/api/providers/one')
      .filter(item => item.json.defaultParams)
      .at(-1);
    assert.deepEqual(quickSave.json.defaultParams, { temperature: 0.9 });
    const activation = harness.requests('PUT', '/api/providers/two').at(-1);
    assert.equal(activation.json.makeDefault, true);
    const order = environment.requests
      .filter(item => item.method === 'PUT' && (item.path === '/api/providers/one' || item.path === '/api/providers/two'))
      .map(item => `${item.path}:${item.json.makeDefault ? 'default' : 'params'}`);
    assert.deepEqual(order, ['/api/providers/one:params', '/api/providers/two:default']);
  } finally {
    await harness.dispose();
  }
});

test('deleting the active connection discards its pending commit', async () => {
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
    app.setQuickParameter(app.quickSettingEntries[0], { set: true, value: 0.9 });
    const controller = app.connectionControllers.get('two');
    const savesBeforeDelete = harness.requests('PUT', '/api/providers/two').length;

    const deletion = app.deleteProvider();
    await wait(350);

    assert.equal(controller.disposed, true);
    assert.equal(app.connectionControllers.has('two'), false);
    assert.equal(harness.requests('PUT', '/api/providers/two').length, savesBeforeDelete);
    releaseDelete();
    await deletion;

    assert.equal(app.activeProviderId, 'one');
    assert.equal(harness.requests('PUT', '/api/providers/two').length, savesBeforeDelete);
  } finally {
    await harness.dispose();
  }
});

test('a failed delete restores the open connection form', async () => {
  const environment = draftEnvironment();
  environment.route('DELETE', /^\/api\/providers\/[^/]+$/, () => environment.json({ error: 'locked' }, { status: 500 }));
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.editProvider(app.providers.find(item => item.id === 'one'));

    await app.deleteProvider();

    assert.equal(app.connectionFormController, app.connectionControllers.get('one'));
    assert.equal(app.providerOriginalId, 'one');
    assert.equal(app.providerForm.id, 'one');
    assert.equal(app.providerForm.baseUrl, 'http://one.test/v1');
  } finally {
    await harness.dispose();
  }
});

test('a new connection is created through a draft controller and promoted on save', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    await app.startNewProvider();

    const draft = app.connectionNewController;
    assert.ok(draft);
    assert.equal(draft.id, 'connection:new');
    app.providerForm.id = 'fresh';
    app.providerForm.baseUrl = 'http://fresh.test/v1';
    app.providerForm.defaultModel = 'fresh-model';
    app.providerForm.defaultParams.temperature = 0.7;

    await app.saveProvider();

    assert.equal(app.providerOriginalId, 'fresh');
    assert.equal(app.activeProviderId, 'fresh');
    assert.equal(app.connectionNewController, null);
    assert.equal(draft.disposed, true);
    assert.equal(app.connectionControllers.has('fresh'), true);
    assert.equal(app.connectionFormController, app.connectionControllers.get('fresh'));
    assert.equal(app.providers.some(provider => provider.id === 'fresh'), true);
    assert.equal(app.providerForm.id, 'fresh');
    assert.equal(app.providerForm.baseUrl, 'http://fresh.test/v1');
    assert.equal(app.providerHasChanges, false);

    const save = harness.request('PUT', '/api/providers/fresh');
    assert.equal(save.json.baseUrl, 'http://fresh.test/v1');
    assert.deepEqual(save.json.defaultParams, { temperature: 0.7 });
  } finally {
    await harness.dispose();
  }
});

test('inline connection parameters stage in the shared connection draft', async () => {
  const environment = draftEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.editProvider(app.providers.find(item => item.id === 'one'));

    const temperature = app.providerParameterFields.find(field => field.name === 'temperature');
    const responseFormat = app.providerParameterFields.find(field => field.name === 'response_format');

    app.setProviderParameterValue(temperature, { set: true, value: 0.85 });
    assert.deepEqual(app.providerForm.defaultParams, { temperature: 0.85 });
    assert.equal(app.providerParameterChanged(temperature), true);
    assert.equal(app.providerParameterChanged(responseFormat), false);
    assert.equal(app.providerExtraChanged, false);
    assert.equal(app.providerFieldChanges.defaultParams, true);
    assert.equal(app.providerParameterSetCount, 1);

    app.setProviderParameterValue(temperature, { set: false });
    assert.deepEqual(app.providerForm.defaultParams, {});
    assert.equal(app.providerParameterChanged(temperature), false);

    app.setConnectionParameterInvalid('response_format', true);
    assert.equal(app.providerParametersInvalid, true);
    app.providerParametersOpen = false;
    await app.saveProvider();
    assert.equal(app.providerParametersOpen, true);
    assert.match(app.providerError, /invalid request parameter/i);
    assert.equal(harness.requests('PUT', '/api/providers/one').length, 0);

    app.setConnectionParameterInvalid('response_format', false);
    app.setProviderParameterValue(responseFormat, { set: true, value: { type: 'json_object' } });
    assert.equal(app.providerParametersInvalid, false);
    assert.equal(app.providerParameterChanged(responseFormat), true);
    assert.equal(app.providerExtraChanged, false);
    assert.deepEqual(app.providerForm.defaultParams, { response_format: { type: 'json_object' } });

    app.setProviderExtraValue({ set: true, value: { custom_flag: true } });
    assert.equal(app.providerExtraChanged, true);
    assert.equal(app.providerParameterChanged(temperature), false);
    assert.deepEqual(app.providerForm.extraParams, { custom_flag: true });
    assert.equal(app.providerFieldChanges.defaultParams, true);

    app.setProviderExtraValue({ set: true, value: { temperature: 1, custom_flag: true } });
    assert.deepEqual(app.providerExtraDroppedKeys, ['temperature']);

    await app.saveProvider();
    const save = harness.request('PUT', '/api/providers/one');
    assert.deepEqual(save.json.defaultParams, { response_format: { type: 'json_object' }, custom_flag: true });
    assert.equal(app.providerHasChanges, false);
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

    assert.equal(app.providerForm.defaultParams.temperature, 'hot');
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

test('keeps enum connection option values in provider payloads', async () => {
  const environment = createBrowserEnvironment();
  environment.route('GET', '/api/providers', () => ({ providers: [], defaultProvider: null }));
  environment.route('GET', '/api/backends', () => ({
    backends: [{
      id: 'generic',
      kind: 'chat',
      name: 'Generic',
      requestParameters: [],
      connectionOptions: [{
        name: 'reasoningField',
        label: 'Send reasoning in field',
        type: 'enum',
        default: 'none',
        options: [
          { value: 'none', label: "Don't send" },
          { value: 'reasoning_content', label: 'reasoning_content' },
          { value: 'reasoning', label: 'reasoning' }
        ]
      }],
      supportsModelListing: false
    }]
  }));
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    app.startNewProvider();
    app.providerForm.id = 'enum-test';
    app.providerForm.baseUrl = 'http://enum.test/v1';
    assert.deepEqual(app.providerForm.options, { reasoningField: 'none' });
    assert.deepEqual(app.connectionOptionChoices(app.providerConnectionOptions[0]).map(item => item.id), ['none', 'reasoning_content', 'reasoning']);

    app.providerForm.options.reasoningField = 'reasoning_content';
    const built = app.buildProviderPayload();
    assert.deepEqual(built.payload.options, { reasoningField: 'reasoning_content' });
  } finally {
    await harness.dispose();
  }
});

test('exposes active provider prefill capabilities', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    app.backends = [
      { id: 'generic', kind: 'chat', supportsReasoningPrefill: false, supportsReasoningTextPrefill: false },
      { id: 'tabbyapi', kind: 'chat', supportsReasoningPrefill: true, supportsReasoningTextPrefill: true },
      { id: 'openai-text', kind: 'text', supportsReasoningPrefill: true, supportsReasoningTextPrefill: true }
    ];
    app.providers = [
      { id: 'plain', type: 'generic' },
      { id: 'tabby', type: 'tabbyapi' },
      { id: 'text', type: 'openai-text' }
    ];

    app.activeProviderId = 'plain';
    assert.deepEqual({ ...app.activeProviderPrefillSupport }, { reasoning: false, reasoning_text: false });

    app.activeProviderId = 'tabby';
    assert.deepEqual({ ...app.activeProviderPrefillSupport }, { reasoning: true, reasoning_text: true });

    app.activeProviderId = 'text';
    assert.deepEqual({ ...app.activeProviderPrefillSupport }, { reasoning: true, reasoning_text: true });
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
