import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-quick-settings-'));
process.env.TAVERN_STORAGE = root;

const uiSettings = await import('../lib/ui-settings.js');
const requestParameters = await import('../public/request-parameters.js');
const quickSettings = await import('../public/quick-settings.js');
const { createBrowserEnvironment } = await import('./support/browser-environment.js');
const { createAppHarness } = await import('./support/app-harness.js');

const user = { handle: 'quick-reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function provider(id, overrides = {}) {
  return {
    id,
    type: 'generic',
    baseUrl: `http://${id}.test/v1`,
    defaultModel: 'old-model',
    defaultParams: { temperature: 0.5 },
    options: {},
    merge: { adjacent: 'merge', system: 'user' },
    hasApiKey: false,
    ...overrides
  };
}

function quickEnvironment() {
  const env = createBrowserEnvironment();
  const saved = [];
  env.route('PUT', '/api/ui-settings', request => {
    saved.push(request.json);
    return { settings: { ...request.json } };
  });
  env.route('GET', '/api/providers', () => ({ providers: [provider('one')], defaultProvider: 'one' }));
  env.route('POST', '/api/providers/one/models', () => ({
    provider: 'one',
    backend: 'generic',
    models: [{ id: 'model-one', name: 'Model One', contextWindow: 8192 }]
  }));
  env.route('PUT', /^\/api\/providers\/[^/]+$/, request => ({
    provider: { ...provider(request.path.split('/').pop()), ...request.json }
  }));
  env.route('GET', '/api/backends', () => ({
    backends: [{
      id: 'generic',
      name: 'Generic',
      requestParameters: [
        { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness.' },
        { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01 },
        { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced' }
      ],
      connectionOptions: [],
      supportsModelListing: true
    }]
  }));
  env.quickSaved = saved;
  return env;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('validates and stores quick setting ids', async () => {
  const saved = await uiSettings.saveUiSettings(user, { quickSettings: ['ui:fontScale', 'conn:model', 'conn:param:temperature'] });
  assert.deepEqual(saved.quickSettings, ['ui:fontScale', 'conn:model', 'conn:param:temperature']);

  const stored = await uiSettings.loadUiSettings(user);
  assert.deepEqual(stored.settings.quickSettings, ['ui:fontScale', 'conn:model', 'conn:param:temperature']);

  await assert.rejects(uiSettings.saveUiSettings(user, { quickSettings: 'ui:fontScale' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { quickSettings: ['ui:fontScale', 'ui:fontScale'] }));
  await assert.rejects(uiSettings.saveUiSettings(user, { quickSettings: [7] }));
});

test('resolves quick pin labels from the registry', () => {
  assert.equal(quickSettings.quickPinLabel('ui:fontScale'), 'Font scale');
  assert.equal(quickSettings.quickPinLabel('chat:chatWidth'), 'Chat width');
  assert.equal(quickSettings.quickPinLabel('conn:model'), 'Model');
  assert.equal(quickSettings.quickPinLabel('conn:timeout'), 'Timeout');
  assert.equal(quickSettings.quickPinLabel('conn:merge:adjacent'), 'Adjacent messages from same role');
  assert.equal(quickSettings.quickPinLabel('conn:merge:system'), 'System message in the middle of chat');
  assert.equal(quickSettings.quickPinLabel('conn:extras'), 'Extra parameters');
  assert.equal(quickSettings.quickPinLabel('conn:param:temperature'), 'temperature');
  assert.equal(quickSettings.quickPinLabel('unknown:thing', 'Fallback'), 'Fallback');
});

test('converts request parameter values for shared editors', () => {
  assert.equal(requestParameters.parameterValueToEditor({ type: 'number' }, 0.7), '0.7');
  assert.deepEqual(requestParameters.parameterEditorToValue({ type: 'number', label: 'Temperature' }, '0.7'), { set: true, value: 0.7 });
  assert.deepEqual(requestParameters.parameterEditorToValue({ type: 'number', label: 'Temperature' }, ''), { set: false });
  assert.deepEqual(requestParameters.parameterEditorToValue({ type: 'boolean' }, 'false'), { set: true, value: false });
  assert.deepEqual(
    requestParameters.parameterEditorToValue({ type: 'enum', options: [{ value: 0, label: 'Off' }] }, '0'),
    { set: true, value: 0 }
  );
  assert.deepEqual(
    requestParameters.parameterEditorToValue({ type: 'string-list' }, 'one\ntwo'),
    { set: true, value: ['one', 'two'] }
  );
  assert.throws(() => requestParameters.parameterEditorToValue({ type: 'json', label: 'JSON' }, '{'));
});

test('pins core settings into the quick tab and applies them immediately', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    app.sidebarTab = 'quick';
    app.chatPanelOpen = true;

    app.toggleQuickPinned('ui:fontScale');
    assert.equal(app.quickSettingsVisible, true);
    assert.deepEqual(app.uiSettings.quickSettings, ['ui:fontScale']);
    assert.deepEqual(app.settingsDraft.quickSettings, ['ui:fontScale']);
    await harness.settle();
    assert.deepEqual(environment.quickSaved.at(-1).quickSettings, ['ui:fontScale']);

    const entry = app.quickSettingEntries[0];
    assert.equal(entry.id, 'ui:fontScale');
    assert.equal(entry.description, 'Scales the interface text size.');
    app.setQuickCore(entry, '1.2');
    assert.equal(app.uiSettings.fontScale, 1.2);
    assert.equal(app.settingsDraft.fontScale, 1.2);
    assert.equal(app.settingsBaseline.fontScale, 1.2);
    await wait(350);
    assert.equal(environment.quickSaved.at(-1).fontScale, 1.2);

    app.toggleQuickPinned('ui:fontScale');
    assert.equal(app.quickSettingsVisible, false);
    assert.equal(app.sidebarTab, 'chats');
  } finally {
    await harness.dispose();
  }
});

test('CONN and QUICK share a model source for the unmodified active provider', async () => {
  const harness = createAppHarness({ environment: quickEnvironment(), mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.providerOriginalId = 'one';
    app.providerApiKeyDirty = false;
    app.providerForm = {
      id: 'one',
      type: 'generic',
      baseUrl: 'http://one.test/v1',
      apiKey: '',
      defaultModel: 'old-model',
      defaultParams: '{}',
      options: {},
      merge: { adjacent: 'merge', system: 'user' },
      clearApiKey: false
    };

    assert.equal(app.providerModelSourceKey, app.quickModelSourceKey);

    app.providerForm.baseUrl = 'http://other.test/v1';
    assert.notEqual(app.providerModelSourceKey, app.quickModelSourceKey);

    app.providerForm.baseUrl = 'http://one.test/v1';
    app.providerForm.apiKey = 'first-key';
    app.providerApiKeyDirty = true;
    assert.equal(app.providerModelSourceKey, app.quickModelSourceKey);
    app.onProviderApiKeyBlur();
    assert.equal(app.providerApiKeyVersion, 1);
    assert.notEqual(app.providerModelSourceKey, app.quickModelSourceKey);

    app.onProviderApiKeyBlur();
    assert.equal(app.providerApiKeyVersion, 1);
    app.providerForm.apiKey = 'second-key';
    app.onProviderApiKeyBlur();
    assert.equal(app.providerApiKeyVersion, 2);

    app.providerApiKeyDirty = false;
    app.providerApiKeyCommitted = false;
    app.providerApiKeyVersion = 0;
    app.providers[0].hasApiKey = true;
    const cleanKey = app.providerModelSourceKey;
    app.providerForm.clearApiKey = true;
    assert.notEqual(app.providerModelSourceKey, cleanKey);
    app.providerForm.clearApiKey = false;
    assert.equal(app.providerModelSourceKey, cleanKey);
  } finally {
    await harness.dispose();
  }
});

test('model options normalize raw provider records for the picker', async () => {
  const { normalizeOptions } = await import('../public/components/editable-picker.js');
  assert.deepEqual(normalizeOptions([{ id: 'model-one', name: 'Model One', contextWindow: 8192 }]), [
    { value: 'model-one', label: 'Model One', description: 'model-one' }
  ]);
  assert.deepEqual(normalizeOptions([{ id: 'same', name: 'same' }]), [
    { value: 'same', label: 'same', description: '' }
  ]);
});

test('model option sources keep raw model records for the public API', async () => {
  const cache = await import('../public/option-source-cache.js');
  const { api } = await import('../public/api.js');
  cache.clearOptionSources();
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();

    const quickOptions = await cache.loadOptionSource(app.quickModelSourceKey, app.loadQuickProviderModelOptions);
    assert.equal(quickOptions[0].id, 'model-one');
    assert.equal(quickOptions[0].contextWindow, 8192);

    const result = await api.providers.models('one', app.quickActiveProvider);
    assert.equal(result.models[0].id, 'model-one');
    assert.equal(result.models[0].contextWindow, 8192);
    assert.equal(environment.requests.filter(item => item.method === 'POST' && item.path === '/api/providers/one/models').length, 1);

    result.models.length = 0;
    assert.equal(cache.getOptionSource(app.quickModelSourceKey).options.length, 1);
  } finally {
    cache.clearOptionSources();
    await harness.dispose();
  }
});

test('quick numeric inputs show the value that was actually stored', async () => {
  const harness = createAppHarness({ environment: quickEnvironment(), mount: false });
  try {
    const app = harness.app;
    app.uiSettings = { ...app.uiSettings, maxContextDepth: 10, quickSettings: ['context:maxContextDepth'] };
    const entry = app.quickSettingEntries[0];
    const input = { value: '9999' };

    app.commitQuickCore(entry, { target: input });
    assert.equal(app.uiSettings.maxContextDepth, 10);
    assert.equal(input.value, 10);

    input.value = '7';
    app.commitQuickCore(entry, { target: input });
    assert.equal(app.uiSettings.maxContextDepth, 7);
    assert.equal(input.value, 7);
  } finally {
    await harness.dispose();
  }
});

test('quick JSON parameters show invalid text until they parse', async () => {
  const harness = createAppHarness({ environment: quickEnvironment(), mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:param:response_format'] };
    const entry = app.quickSettingEntries[0];

    app.setQuickDraft(entry, '{"type":');
    assert.equal(app.quickParamInvalid(entry), true);
    app.setQuickDraft(entry, '{"type":"json_object"}');
    assert.equal(app.quickParamInvalid(entry), false);

    await wait(350);
    assert.equal(app.quickDrafts[entry.id], '{"type":"json_object"}');
    assert.equal(app.quickDraftEditorValue(entry), '{"type":"json_object"}');

    app.flushQuickParam(entry);
    assert.equal(app.quickDrafts[entry.id], undefined);
    assert.equal(app.quickDraftEditorValue(app.quickSettingEntries[0]), '{\n  "type": "json_object"\n}');
  } finally {
    await harness.dispose();
  }
});

test('quick provider saves run in order and keep the newest edit', async () => {
  const environment = quickEnvironment();
  let releaseFirst;
  let saves = 0;
  environment.route('PUT', /^\/api\/providers\/[^/]+$/, request => {
    saves += 1;
    const response = { provider: { ...provider('one'), ...request.json } };
    if (saves === 1) {
      return new Promise(resolve => {
        releaseFirst = () => resolve(response);
      });
    }
    return response;
  });
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();

    app.setQuickModel('first-model');
    const first = app.flushQuickProviderPatch('one');
    app.setQuickModel('second-model');
    app.flushQuickProviderPatch('one');
    assert.equal(saves, 1);

    releaseFirst();
    await first;
    await wait(20);
    assert.equal(saves, 2);
    assert.equal(app.providers[0].defaultModel, 'second-model');
    const requests = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one');
    assert.equal(requests.at(-1).json.defaultModel, 'second-model');
  } finally {
    await harness.dispose();
  }
});

test('quick connection entries follow the active provider', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = {
      ...app.uiSettings,
      quickSettings: ['conn:model', 'conn:merge:adjacent', 'conn:param:temperature', 'conn:param:top_p', 'conn:param:missing']
    };

    const entries = app.quickSettingEntries;
    assert.deepEqual(entries.map(entry => entry.id), ['conn:model', 'conn:merge:adjacent', 'conn:param:temperature', 'conn:param:top_p']);
    assert.equal(entries[0].value, 'old-model');
    assert.equal(entries[2].description, 'Controls randomness.');

    app.setQuickModel('new-model');
    assert.equal(app.quickSettingEntries[0].value, 'new-model');
    app.setQuickMerge('adjacent', 'keep');
    assert.equal(app.quickSettingEntries[1].value, 'keep');

    const parameter = app.quickSettingEntries[2];
    app.setQuickDraft(parameter, '0.9');
    await wait(350);
    const request = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(request.json.defaultParams, { temperature: 0.9 });

    app.providers = [{ ...app.providers[0], type: 'other' }];
    app.backends = [];
    assert.deepEqual(app.quickSettingEntries.map(entry => entry.id), ['conn:model', 'conn:merge:adjacent']);
  } finally {
    await harness.dispose();
  }
});

test('timeout pins to quick and patches the active provider', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:timeout'] };

    const entry = app.quickSettingEntries[0];
    assert.equal(entry.kind, 'timeout');
    assert.equal(entry.value, 30);
    assert.equal(entry.min, 5);
    assert.equal(entry.max, 60);

    app.setQuickTimeout('60');
    assert.equal(app.quickSettingEntries[0].value, 60);
    assert.equal(app.providers[0].timeoutMs, 60000);
    await wait(350);
    let request = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.equal(request.json.timeoutMs, 60000);

    app.setQuickTimeout('');
    assert.equal(app.quickSettingEntries[0].value, '');
    assert.equal(app.providers[0].timeoutMs, 0);
    await wait(350);
    request = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.equal(request.json.timeoutMs, 0);

    app.setQuickTimeout('61');
    assert.equal(app.providers[0].timeoutMs, 0);
  } finally {
    await harness.dispose();
  }
});

test('reorders visible quick entries without disturbing hidden pins', async () => {
  const harness = createAppHarness({ environment: quickEnvironment(), mount: false });
  try {
    const app = harness.app;
    app.uiSettings = {
      ...app.uiSettings,
      quickSettings: ['ui:fontScale', 'conn:param:missing', 'chat:chatWidth']
    };
    assert.deepEqual(app.quickSettingEntries.map(entry => entry.id), ['ui:fontScale', 'chat:chatWidth']);

    app.reorderQuickSettings({ from: 1, to: 0 });
    assert.deepEqual(app.uiSettings.quickSettings, ['chat:chatWidth', 'ui:fontScale', 'conn:param:missing']);

    app.reorderQuickSettings({ from: 0, to: 2 });
    assert.deepEqual(app.uiSettings.quickSettings, ['ui:fontScale', 'chat:chatWidth', 'conn:param:missing']);

    app.reorderQuickSettings({ from: 1, to: 2 });
    assert.deepEqual(app.uiSettings.quickSettings, ['ui:fontScale', 'chat:chatWidth', 'conn:param:missing']);
  } finally {
    await harness.dispose();
  }
});

test('extra request parameters use one JSON block and pin as a whole', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    app.backends = [{ id: 'generic', requestParameters: [] }];
    app.providerOriginalId = 'one';
    app.providerForm = {
      id: 'one',
      type: 'generic',
      baseUrl: 'http://one.test/v1',
      apiKey: '',
      defaultModel: '',
      defaultParams: '{"custom_flag":true}',
      options: {},
      merge: { adjacent: 'merge', system: 'user' },
      clearApiKey: false
    };

    app.openParameterDialog();
    assert.equal(app.parameterDialogExtra, '{\n  "custom_flag": true\n}');
    app.toggleQuickPinned('conn:extras');
    assert.equal(app.isQuickPinned('conn:extras'), true);

    app.parameterDialogExtra = '{';
    assert.equal(app.parameterDialogExtraInvalid, true);
    app.saveParameterDialog();
    assert.equal(app.parameterDialogOpen, true);
    assert.ok(app.parameterDialogError);

    app.parameterDialogExtra = '{"custom_flag":false}';
    assert.equal(app.parameterDialogExtraInvalid, false);
    app.saveParameterDialog();
    assert.equal(app.parameterDialogOpen, false);
    assert.deepEqual(JSON.parse(app.providerForm.defaultParams), { custom_flag: false });
  } finally {
    await harness.dispose();
  }
});

test('quick extra parameters stay red and unsaved until the JSON is valid', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:extras'] };

    const entry = app.quickSettingEntries[0];
    assert.equal(entry.kind, 'extra');
    assert.deepEqual(entry.value, {});

    app.setQuickDraft(entry, '{"custom_flag":');
    assert.equal(app.quickExtraInvalid(entry), true);
    await wait(350);
    assert.equal(environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').length, 0);

    app.setQuickDraft(entry, '{"custom_flag":1}');
    assert.equal(app.quickExtraInvalid(entry), false);
    await wait(350);
    const request = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(request.json.defaultParams, { temperature: 0.5, custom_flag: 1 });

    app.setQuickDraft(entry, '{"temperature":1.5,"custom_flag":2}');
    await wait(350);
    const knownRequest = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(knownRequest.json.defaultParams, { temperature: 0.5, custom_flag: 2 });

    const savesBeforeMissingBackend = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').length;
    app.backends = [];
    app.setQuickDraft(entry, '{"temperature":2,"custom_flag":3}');
    await wait(350);
    assert.equal(environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').length, savesBeforeMissingBackend);
    assert.equal(app.quickDrafts[entry.id], '{"temperature":2,"custom_flag":3}');
  } finally {
    await harness.dispose();
  }
});
