import { after, test } from 'node:test';
import { createDefaultContext } from '../public/context.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-quick-settings-'));
process.env.TAVERN_STORAGE = root;

const uiSettings = await import('../lib/ui-settings.js');
const requestParameters = await import('../public/request-parameters.js');
const quickSettings = await import('../public/settings.js');
const settingsClient = await import('../public/settings-client.js');
const settingHelp = await import('../public/setting-help.js');
const motionPreference = await import('../public/motion-preference.js');
const SegmentedControl = (await import('../public/components/segmented-control.js')).default;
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

test('stores the selected image generation profile in UI settings', async () => {
  const saved = await uiSettings.saveUiSettings(user, { imagegenProfile: 'SDXL' });
  assert.equal(saved.imagegenProfile, 'SDXL');

  const stored = await uiSettings.loadUiSettings(user);
  assert.equal(stored.settings.imagegenProfile, 'SDXL');

  await assert.rejects(uiSettings.saveUiSettings(user, { imagegenProfile: 5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { imagegenProfile: 'x'.repeat(101) }));
});

test('resolves quick pin labels from the registry', () => {
  assert.equal(quickSettings.CORE_SETTINGS.every(field => field.category && field.pinId), true);
  assert.equal(new Set(quickSettings.CORE_SETTINGS.map(field => field.pinId)).size, quickSettings.CORE_SETTINGS.length);
  assert.equal(quickSettings.coreSettingByPinId('ui:fontScale').category, 'interface');
  assert.equal(quickSettings.coreSettingByPinId('chats:chatSearchMode').category, 'chats');
  assert.equal(quickSettings.coreSettingByPath('fontScale').min, 0.8);
  assert.equal(quickSettings.coreSettingByPath('fontScale').max, 1.4);
  assert.equal(quickSettings.coreSettingByPath('settingExplanation').default, 'question');
  assert.equal(quickSettings.coreSettingByPath('archivedChatRetentionDays').panel, false);
  assert.equal(settingsClient.quickPinLabel('ui:fontScale'), 'Font scale');
  assert.equal(settingsClient.quickPinLabel('ui:portraitTabs'), 'Full-size character display');
  assert.equal(settingsClient.quickPinLabel('ui:tokenCounting'), 'Token counting');
  assert.equal(settingsClient.quickPinLabel('ui:settingExplanation'), 'Setting entry explanation');
  assert.equal(settingsClient.quickPinLabel('chat:chatWidth'), 'Chat width');
  assert.equal(settingsClient.quickPinLabel('conn:model'), 'Model');
  assert.equal(settingsClient.quickPinLabel('conn:active'), 'Connection');
  assert.equal(settingsClient.quickPinLabel('context:active'), 'Context');
  assert.equal(settingsClient.quickPinLabel('tmpl:active'), 'Template');
  assert.equal(settingsClient.quickPinLabel('conn:timeout'), 'Timeout');
  assert.equal(settingsClient.quickPinLabel('conn:merge:adjacent'), 'Adjacent messages from same role');
  assert.equal(settingsClient.quickPinLabel('conn:merge:system'), 'System message in the middle of chat');
  assert.equal(settingsClient.quickPinLabel('conn:extras'), 'Extra parameters');
  assert.equal(settingsClient.quickPinLabel('conn:param:temperature'), 'temperature');
  assert.equal(settingsClient.quickPinLabel('unknown:thing', 'Fallback'), 'Fallback');
});

test('joins setting explanation text and stores the selected display mode', () => {
  assert.equal(
    settingHelp.joinSettingExplanation('Shared by passages.', 'Shared by passages.', 'At least 12 words each.'),
    'Shared by passages.\nAt least 12 words each.'
  );
  assert.equal(settingHelp.joinSettingExplanation('', null, '  '), '');
  assert.deepEqual(settingHelp.splitSettingLabel('Allow disruptive context positioning'), {
    head: 'Allow disruptive context ',
    tail: 'positioning'
  });
  assert.deepEqual(settingHelp.splitSettingLabel('Animations'), { head: '', tail: 'Animations' });
  settingHelp.setSettingExplanation('question');
  assert.equal(settingHelp.settingHelpState.mode, 'question');
  settingHelp.setSettingExplanation('unknown');
  assert.equal(settingHelp.settingHelpState.mode, 'question');
  assert.equal(
    settingHelp.settingFieldExplanation({ description: 'Base', hint: 'Detailed', tooltip: 'Extra' }),
    'Detailed\nExtra'
  );
  assert.equal(settingHelp.settingFieldExplanation({ description: 'Base' }), 'Base');
  assert.equal(settingHelp.resolveSettingText(() => 'Live'), 'Live');
  assert.equal(settingHelp.resolveSettingText(() => { throw new Error('failed'); }), '');
});

test('resolves dynamic option text reactively for animations and quick entries', async () => {
  const animations = quickSettings.coreSettingByPinId('ui:animations');
  const systemOption = animations.options.find(option => option.id === 'system');
  assert.equal(typeof systemOption.description, 'function');
  motionPreference.setSystemReduceMotion(true);
  assert.match(settingHelp.resolveSettingText(systemOption.description), /Reduce Motion is on/);
  assert.match(SegmentedControl.methods.optionTitle.call({ title: '', iconOnly: false }, systemOption), /Reduce Motion is on/);
  motionPreference.setSystemReduceMotion(false);
  assert.match(settingHelp.resolveSettingText(systemOption.description), /Reduce Motion is off/);

  const harness = createAppHarness({ environment: quickEnvironment(), mount: false });
  try {
    const app = harness.app;
    app.motionQuery = { matches: true };
    app.applyMotionPreference();
    assert.equal(motionPreference.motionPreferenceState.systemReduceMotion, true);
    app.motionQuery = { matches: false };
    app.applyMotionPreference();
    assert.equal(motionPreference.motionPreferenceState.systemReduceMotion, false);

    const chats = quickSettings.coreSettingByPinId('chats:chatSearchMode');
    const token = quickSettings.coreSettingByPinId('ui:tokenCounting');
    app.uiSettings = { ...app.uiSettings, quickSettings: ['chats:chatSearchMode', 'ui:tokenCounting'] };
    const entries = app.quickSettingEntries;
    assert.equal(entries[0].description, chats.hint);
    assert.equal(entries[1].description, token.hint);
    assert.equal(entries[0].description, settingHelp.settingFieldExplanation(chats));
  } finally {
    await harness.dispose();
  }
});

test('segmented control allows unselecting the active option only when enabled', () => {
  const events = [];
  const context = {
    disabled: false,
    allowUnselect: true,
    modelValue: 'one',
    $emit(event, value) {
      events.push([event, value]);
    }
  };
  SegmentedControl.methods.select.call(context, { id: 'one' });
  assert.deepEqual(events, [['update:modelValue', null]]);
  events.length = 0;
  SegmentedControl.methods.select.call(context, { id: 'two' });
  assert.deepEqual(events, [['update:modelValue', 'two']]);
  events.length = 0;
  SegmentedControl.methods.select.call({ ...context, allowUnselect: false }, { id: 'one' });
  assert.deepEqual(events, []);
  SegmentedControl.methods.select.call({ ...context, disabled: true }, { id: 'two' });
  assert.deepEqual(events, []);
  SegmentedControl.methods.select.call(context, { id: 'two', disabled: true });
  assert.deepEqual(events, []);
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
  assert.deepEqual(
    requestParameters.parameterEditorToValue({ type: 'json-object', label: 'Extras' }, '{"custom_flag":true}'),
    { set: true, value: { custom_flag: true } }
  );
  assert.deepEqual(requestParameters.parameterEditorToValue({ type: 'json-object' }, ''), { set: false });
  assert.throws(() => requestParameters.parameterEditorToValue({ type: 'json-object', label: 'Extras' }, '[1]'));
  assert.throws(() => requestParameters.parameterEditorToValue({ type: 'json-object', label: 'Extras' }, '"text"'));
});

test('pins core settings into the quick tab and applies them immediately', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    app.panelStateSettled = true;
    app.sidebarTab = 'quick';
    app.chatPanelOpen = true;

    await app.toggleQuickPinned('ui:fontScale');
    assert.equal(app.quickSettingsVisible, true);
    assert.deepEqual(app.uiSettings.quickSettings, ['ui:fontScale']);
    assert.deepEqual(app.settingsDraft.quickSettings, ['ui:fontScale']);
    await harness.settle();
    assert.deepEqual(environment.quickSaved.at(-1).quickSettings, ['ui:fontScale']);

    const entry = app.quickSettingEntries[0];
    assert.equal(entry.id, 'ui:fontScale');
    assert.equal(entry.description, 'Scales the interface text size.');
    await app.setQuickCore(entry, '1.2');
    assert.equal(app.uiSettings.fontScale, 1.2);
    assert.equal(app.settingsDraft.fontScale, 1.2);
    assert.equal(app.settingsBaseline.fontScale, 1.2);
    await wait(350);
    assert.equal(environment.quickSaved.at(-1).fontScale, 1.2);

    await app.toggleQuickPinned('ui:fontScale');
    await harness.nextTick();
    assert.equal(app.quickSettingsVisible, false);
    assert.equal(app.sidebarTab, '');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.sidebarTabReturn, 'quick');

    await app.toggleQuickPinned('ui:fontScale');
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'quick');
    assert.equal(app.chatPanelOpen, true);
    assert.equal(app.sidebarTabReturn, '');
  } finally {
    await harness.dispose();
  }
});

test('settings page apply after a quick edit does not undo it', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    app.bindCoreSettingsController();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['ui:fontScale'] };
    await app.setQuickCore(app.quickSettingEntries[0], '1.2');
    app.coreSettingsController.setValue('toastDuration', 5);
    assert.equal(app.settingsHasCoreChanges, true);

    await app.applySettings();
    assert.equal(app.uiSettings.fontScale, 1.2);
    assert.equal(app.uiSettings.toastDuration, 5);
    assert.equal(app.settingsHasCoreChanges, false);
    const save = environment.quickSaved.at(-1);
    assert.equal(save.fontScale, 1.2);
    assert.equal(save.toastDuration, 5);
  } finally {
    await harness.dispose();
  }
});

test('quick provider edits update the open CONN draft', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.editProvider(app.providers.find(item => item.id === 'one'));
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:model'] };

    assert.equal(app.quickSettingEntries[0].id, 'conn:model');
    app.setQuickModel('draft-model');
    assert.equal(app.providerForm.defaultModel, 'draft-model');
    await app.flushQuickModel();
    assert.equal(app.providerForm.defaultModel, 'draft-model');
    assert.equal(app.providers[0].defaultModel, 'draft-model');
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
      defaultParams: {},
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
  const { normalizeOptions, filterPickerOptions } = await import('../public/components/editable-picker.js');
  assert.deepEqual(normalizeOptions([{ id: 'model-one', name: 'Model One', contextWindow: 8192 }]), [
    { value: 'model-one', label: 'Model One', description: 'model-one' }
  ]);
  assert.deepEqual(normalizeOptions([{ id: 'same', name: 'same' }]), [
    { value: 'same', label: 'same', description: '' }
  ]);
  const options = [
    { value: 'claude-sonnet', label: 'Claude Sonnet', description: '' },
    { value: 'gpt-4o', label: 'GPT-4o', description: '' },
    { value: 'local-llama', label: 'Local Llama', description: 'local' }
  ];
  assert.equal(filterPickerOptions(options, ''), options);
  assert.deepEqual(filterPickerOptions(options, 'son').map(option => option.value), ['claude-sonnet']);
  assert.deepEqual(filterPickerOptions(options, 'GPT').map(option => option.value), ['gpt-4o']);
  assert.deepEqual(filterPickerOptions(options, 'local-ll').map(option => option.value), ['local-llama']);
  assert.equal(filterPickerOptions(options, 'GPT-4o'), options);
  assert.equal(filterPickerOptions(options, 'claude sonnet'), options);
  assert.deepEqual(filterPickerOptions(options, 'missing'), []);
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

    await app.commitQuickCore(entry, { target: input });
    assert.equal(app.uiSettings.maxContextDepth, 10);
    assert.equal(input.value, 10);

    input.value = '7';
    await app.commitQuickCore(entry, { target: input });
    assert.equal(app.uiSettings.maxContextDepth, 7);
    assert.equal(input.value, 7);
  } finally {
    await harness.dispose();
  }
});

test('quick JSON parameters stage and commit the parsed value', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:param:response_format'] };
    const entry = app.quickSettingEntries[0];
    assert.equal(entry.value, undefined);

    app.setQuickParameter(entry, { set: true, value: { type: 'json_object' } });
    assert.deepEqual(app.quickSettingEntries[0].value, { type: 'json_object' }, JSON.stringify({ direct: entry.controller.value('defaultParams.response_format'), entries: app.quickSettingEntries.map(item => [item.id, item.value]) }));
    await app.flushQuickParameter(entry);

    const save = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(save.json.defaultParams, { temperature: 0.5, response_format: { type: 'json_object' } });
    assert.deepEqual(app.quickSettingEntries[0].value, { type: 'json_object' });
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
    const first = app.flushQuickModel();
    app.setQuickModel('second-model');
    app.flushQuickModel();
    await wait(0);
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
    app.setQuickParameter(parameter, { set: true, value: 0.9 });
    await app.flushQuickParameter(parameter);
    const request = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(request.json.defaultParams, { temperature: 0.9 });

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
    await app.activeConnectionController.flush('timeoutSeconds');
    assert.equal(app.providers[0].timeoutMs, 60000);
    let request = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.equal(request.json.timeoutMs, 60000);

    app.setQuickTimeout('');
    assert.equal(app.quickSettingEntries[0].value, '');
    await app.activeConnectionController.flush('timeoutSeconds');
    assert.equal(app.providers[0].timeoutMs, 0);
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

    await app.reorderQuickSettings({ from: 1, to: 0 });
    assert.deepEqual(app.uiSettings.quickSettings, ['chat:chatWidth', 'ui:fontScale', 'conn:param:missing']);

    await app.reorderQuickSettings({ from: 0, to: 2 });
    assert.deepEqual(app.uiSettings.quickSettings, ['ui:fontScale', 'chat:chatWidth', 'conn:param:missing']);

    await app.reorderQuickSettings({ from: 1, to: 2 });
    assert.deepEqual(app.uiSettings.quickSettings, ['ui:fontScale', 'chat:chatWidth', 'conn:param:missing']);
  } finally {
    await harness.dispose();
  }
});

test('extra request parameters stage in one field and save as a whole', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.providers[0].defaultParams = { temperature: 0.5, custom_flag: true };
    app.editProvider(app.providers[0]);
    assert.deepEqual(app.providerForm.extraParams, { custom_flag: true });

    await app.toggleQuickPinned('conn:extras');
    assert.equal(app.isQuickPinned('conn:extras'), true);
    const entry = app.quickSettingEntries.find(item => item.id === 'conn:extras');
    assert.deepEqual(entry.value, { custom_flag: true });

    app.setQuickExtra(entry, { set: true, value: { custom_flag: false } });
    assert.deepEqual(app.providerForm.extraParams, { custom_flag: false });
    await app.flushQuickExtra(entry);

    const save = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(save.json.defaultParams, { temperature: 0.5, custom_flag: false });
  } finally {
    await harness.dispose();
  }
});

test('quick parameter and extras commits share the open CONN draft and leave staged paths staged', async () => {
  const environment = quickEnvironment();
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.editProvider(app.providers.find(item => item.id === 'one'));
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:param:temperature', 'conn:extras'] };

    const temperature = app.providerParameterFields.find(field => field.name === 'temperature');
    const topP = app.providerParameterFields.find(field => field.name === 'top_p');
    app.setProviderParameterValue(temperature, { set: true, value: 0.7 });
    app.setProviderParameterValue(topP, { set: true, value: 0.8 });
    assert.deepEqual(app.providerForm.defaultParams, { temperature: 0.7, top_p: 0.8 });

    const parameterEntry = app.quickSettingEntries.find(entry => entry.id === 'conn:param:temperature');
    app.setQuickParameter(parameterEntry, { set: true, value: 1.2 });
    assert.equal(app.providerForm.defaultParams.temperature, 1.2);
    await app.flushQuickParameter(parameterEntry);
    assert.equal(app.providerForm.defaultParams.temperature, 1.2);
    assert.equal(app.providerForm.defaultParams.top_p, 0.8);
    let save = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(save.json.defaultParams, { temperature: 1.2 });

    const extraEntry = app.quickSettingEntries.find(entry => entry.id === 'conn:extras');
    app.setQuickExtra(extraEntry, { set: true, value: { temperature: 2, custom_flag: true } });
    assert.deepEqual(app.providerForm.extraParams, { temperature: 2, custom_flag: true });
    await app.flushQuickExtra(extraEntry);
    save = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').at(-1);
    assert.deepEqual(save.json.defaultParams, { temperature: 1.2, custom_flag: true });
    assert.equal(app.providerForm.defaultParams.temperature, 1.2);
    assert.equal(app.providerForm.defaultParams.top_p, 0.8);
  } finally {
    await harness.dispose();
  }
});

test('quick extras stay unsaved while the active backend is unknown', async () => {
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

    const savesBefore = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').length;
    app.backends = [];
    app.setQuickExtra(entry, { set: true, value: { custom_flag: 3 } });
    await app.flushQuickExtra(entry);
    assert.equal(environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/one').length, savesBefore);
  } finally {
    await harness.dispose();
  }
});

test('selection pins switch the active connection, context, and template', async () => {
  const environment = createBrowserEnvironment();
  let defaultProvider = 'one';
  environment.route('PUT', '/api/ui-settings', request => ({ settings: { ...request.json } }));
  environment.route('GET', '/api/providers', () => ({
    providers: [provider('one'), provider('two')],
    defaultProvider
  }));
  environment.route('PUT', /^\/api\/providers\/[^/]+$/, request => {
    const id = request.path.split('/').pop();
    if (request.json.makeDefault) defaultProvider = id;
    return { provider: { ...provider(id), ...request.json } };
  });
  environment.route('GET', '/api/backends', () => ({
    backends: [{ id: 'generic', name: 'Generic', requestParameters: [], connectionOptions: [] }]
  }));
  environment.route('PUT', '/api/context', request => ({ ...request.json }));
  environment.route('PUT', '/api/instruct-templates', request => ({ ...request.json }));
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    await app.loadBackends();
    await app.loadProviders();
    app.contexts = [
      { name: 'default', doc: createDefaultContext() },
      { name: 'alternate', doc: createDefaultContext() }
    ];
    app.selectContext('default');
    app.instructTemplates = [
      { id: 'plain', name: 'Plain', template: { name: 'Plain' } },
      { id: 'alpaca', name: 'Alpaca', builtin: true, template: { name: 'Alpaca' } }
    ];
    app.instructTemplateActiveId = 'plain';
    app.uiSettings = { ...app.uiSettings, quickSettings: ['conn:active', 'context:active', 'tmpl:active'] };

    const entries = app.quickSettingEntries;
    assert.deepEqual(entries.map(entry => entry.id), ['conn:active', 'context:active', 'tmpl:active']);
    assert.equal(entries[0].kind, 'selection');
    assert.equal(entries[0].label, 'Connection');
    assert.equal(entries[0].value, 'one');
    assert.deepEqual(entries[0].options.map(option => option.id), ['one', 'two']);
    assert.equal(entries[1].value, 'default');
    assert.deepEqual(entries[1].options.map(option => option.id), ['default', 'alternate']);
    assert.equal(entries[2].value, 'plain');
    assert.equal(entries[2].options[1].label, 'Alpaca (built-in)');

    const connectionSelect = { value: 'two' };
    await app.setQuickSelection(entries[0], { target: connectionSelect });
    assert.equal(app.activeProviderId, 'two');
    assert.equal(environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/providers/two').at(-1).json.makeDefault, true);

    const missingSelect = { value: 'missing' };
    await app.setQuickSelection(app.quickSettingEntries[0], { target: missingSelect });
    assert.equal(missingSelect.value, 'two');

    const contextSelect = { value: 'alternate' };
    await app.setQuickSelection(app.quickSettingEntries[1], { target: contextSelect });
    assert.equal(app.contextActive, 'alternate');
    assert.equal(environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/context').at(-1).json.active, 'alternate');

    const templateSelect = { value: 'alpaca' };
    await app.setQuickSelection(app.quickSettingEntries[2], { target: templateSelect });
    assert.equal(app.instructTemplateActiveId, 'alpaca');
    assert.equal(environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/instruct-templates').at(-1).json.active, 'alpaca');
  } finally {
    await harness.dispose();
  }
});

test('image generation profile pins edit the selected profile', async () => {
  const environment = createBrowserEnvironment();
  const stored = {
    name: 'SDXL',
    connection: 'local',
    provider: 'demo',
    available: true,
    promptPrefix: 'masterpiece',
    promptSuffix: '',
    lockAspectRatio: false,
    params: { width: 832, steps: 25 }
  };
  environment.route('GET', '/api/imagegen/providers', () => ({
    providers: [{
      id: 'demo',
      name: 'Demo',
      configFields: [],
      resolution: null,
      parameters: [
        { name: 'width', label: 'Width', type: 'integer', group: 'Image', default: 832, min: 64, max: 4096, step: 64 },
        { name: 'steps', label: 'Steps', type: 'integer', group: 'Sampling', default: 25, min: 1, max: 150 }
      ]
    }]
  }));
  environment.route('GET', '/api/imagegen/connections', () => ({
    connections: [{ name: 'local', provider: 'demo', available: true, config: {}, secrets: [] }]
  }));
  environment.route('GET', '/api/imagegen/profiles', () => ({ profiles: [{ ...stored, params: { ...stored.params } }] }));
  environment.route('PUT', /^\/api\/imagegen\/profiles\/[^/]+$/, request => {
    if (request.json.params) Object.assign(stored.params, request.json.params);
    return { profile: { ...stored } };
  });
  const harness = createAppHarness({ environment, mount: false });
  try {
    const app = harness.app;
    app.uiSettings = {
      ...app.uiSettings,
      imagegenProfile: 'SDXL',
      quickSettings: [
        'ext:imagegen-profiles:params.width',
        'ext:imagegen-profiles:params.steps',
        'ext:imagegen-profiles:promptPrefix'
      ]
    };
    await app.ensureImagegenProfileEditor();

    const entries = app.quickSettingEntries;
    assert.deepEqual(entries.map(entry => entry.id), app.uiSettings.quickSettings);
    assert.deepEqual(entries.map(entry => entry.label), ['Width', 'Steps', 'Prompt prefix']);
    assert.equal(entries[0].kind, 'extension');
    assert.equal(entries[0].value, 832);
    assert.match(entries[0].description, /"SDXL" profile/);

    app.setQuickExtension(entries[0], 1024);
    await wait(350);
    const saves = environment.requests.filter(item => item.method === 'PUT' && item.path === '/api/imagegen/profiles/SDXL');
    assert.equal(saves.length, 1);
    assert.deepEqual(saves[0].json, { params: { width: 1024 } });
    assert.equal(app.quickSettingEntries[0].value, 1024);
  } finally {
    await harness.dispose();
    const { resetImagegenProfileEditor } = await import('../public/imagegen-profile-editor.js');
    resetImagegenProfileEditor();
  }
});
