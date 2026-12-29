import { toRaw } from 'vue';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { clearSettingsDrafts, defineSettings } from '../public/settings-definition.js';
import { coerceFieldValue, findSettingField, normalizeFieldDescriptors, registerSettingFields, valueAtPath } from '../public/setting-fields.js';
import { quickPinLabel } from '../public/settings-client.js';
import { settingsPanels } from '../public/extension-core/registry.js';
import { api as extensionApi } from '../public/api.js';

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extensionEnvironment() {
  const env = createBrowserEnvironment();
  const state = { data: {} };
  env.route('GET', '/api/extensions/ext-demo/data', () => ({ data: state.data }));
  env.route('PUT', '/api/extensions/ext-demo/data', request => {
    state.data = request.json;
    return { data: state.data };
  });
  return { env, state };
}

test('validates field descriptors and coerces values by type', () => {
  assert.throws(() => normalizeFieldDescriptors('nope'));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'a', label: 'A', type: 'unknown' }]));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'a', label: 'A', type: 'enum' }]));
  assert.throws(() => normalizeFieldDescriptors([
    { path: 'a', label: 'A' },
    { path: 'a', label: 'Again' }
  ]));
  assert.throws(() => normalizeFieldDescriptors([{ path: '__proto__.x', label: 'A' }]));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'mode', label: 'Mode', type: 'enum', options: [{ id: 'a', label: 'A', description: 5 }] }]));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'soft', label: 'Soft', type: 'integer', min: 0, max: 10, softMax: 'yes' }]));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'toggle', label: 'Toggle', type: 'boolean', control: 'segmented' }]));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'toggle', label: 'Toggle', type: 'boolean', options: [{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }] }]));
  assert.throws(() => normalizeFieldDescriptors([{ path: 'toggle', label: 'Toggle', type: 'boolean', options: [{ id: true, label: 'On' }] }]));
  assert.throws(() => normalizeFieldDescriptors([{
    path: 'toggle',
    label: 'Toggle',
    type: 'boolean',
    control: 'select',
    options: [{ id: false, label: 'Off' }, { id: true, label: 'On' }]
  }]));

  const [toggle, implicitToggle] = normalizeFieldDescriptors([
    {
      path: 'toggle',
      label: 'Toggle',
      type: 'boolean',
      control: 'segmented',
      options: [
        { id: false, label: 'Keep original' },
        { id: true, label: 'Downscale' }
      ]
    },
    {
      path: 'implicitToggle',
      label: 'Implicit toggle',
      type: 'boolean',
      options: [
        { id: false, label: 'Off' },
        { id: true, label: 'On' }
      ]
    }
  ]);
  assert.deepEqual(toggle.options.map(option => option.id), [false, true]);
  assert.equal(implicitToggle.control, 'segmented');

  const [number, soft, mode, text, live] = normalizeFieldDescriptors([
    { path: 'count', label: 'Count', type: 'integer', min: 0, max: 10, emptyAs: 0 },
    { path: 'soft', label: 'Soft', type: 'integer', min: 0, max: 10, softMax: true },
    { path: 'mode', label: 'Mode', type: 'enum', options: [{ id: 1, label: 'One' }, { id: 2, label: 'Two' }] },
    { path: 'name', label: 'Name' },
    { path: 'live', label: 'Live', type: 'enum', options: [{ id: 'a', label: 'A', description: () => 'Current state' }] }
  ]);
  assert.equal(live.options[0].description(), 'Current state');

  assert.equal(coerceFieldValue(number, '7.6'), 8);
  assert.equal(coerceFieldValue(number, '99'), 10);
  assert.equal(coerceFieldValue(number, '-4'), 0);
  assert.equal(coerceFieldValue(number, ''), 0);
  assert.equal(coerceFieldValue(number, 'nope'), undefined);
  assert.equal(coerceFieldValue(soft, '99'), 99);
  assert.equal(coerceFieldValue(soft, '-4'), 0);
  assert.equal(coerceFieldValue(soft, '7.6'), 8);
  assert.equal(coerceFieldValue(mode, '2'), 2);
  assert.equal(coerceFieldValue(mode, 1), 1);
  assert.equal(coerceFieldValue(mode, '3'), undefined);
  assert.equal(coerceFieldValue(text, null), '');
  assert.equal(coerceFieldValue(text, 5), '5');

  const nested = { draft: { config: { flag: true } } };
  assert.equal(valueAtPath(nested, ['draft', 'config', 'flag']), true);
  assert.equal(valueAtPath(nested, ''), nested);
  assert.equal(valueAtPath(nested, []), nested);
  assert.equal(valueAtPath(nested, 'draft.config.missing'), undefined);
});

test('registers fields for label lookup and removes them on dispose', () => {
  const settings = { draft: {} };
  const dispose = registerSettingFields({
    extensionId: 'registry-demo',
    fields: [{ path: 'flag', label: 'Flag', type: 'boolean' }],
    settings
  });

  const found = findSettingField('registry-demo', 'flag');
  assert.equal(found.field.label, 'Flag');
  assert.equal(toRaw(found.settings), settings);
  assert.equal(quickPinLabel('ext:registry-demo:flag'), 'Flag');
  assert.equal(quickPinLabel('ext:registry-demo:missing', 'Fallback'), 'Fallback');

  dispose();
  assert.equal(findSettingField('registry-demo', 'flag'), null);
  assert.equal(quickPinLabel('ext:registry-demo:flag'), 'flag');
});

test('commits one field without committing other staged edits', async () => {
  const { env, state } = extensionEnvironment();
  try {
    const settings = await defineSettings({
      id: 'ext-demo',
      defaults: { count: 1, mode: 'a' },
      normalize: value => ({ count: value.count, mode: value.mode }),
      fields: [
        { path: 'count', label: 'Count', type: 'integer', min: 0, max: 10, emptyAs: 0 },
        { path: 'mode', label: 'Mode', type: 'enum', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }
      ]
    });

    assert.equal(settings.fields.length, 2);
    assert.equal(settings.value('count'), 1);

    settings.draft.mode = 'b';
    assert.equal(settings.changed('mode'), true);

    assert.equal(settings.setValue('count', '7'), true);
    assert.equal(settings.setValue('mode', 'unknown'), false);
    assert.equal(settings.draft.count, 7);
    assert.equal(settings.changed('count'), true);

    await settings.commitPath('count');
    assert.deepEqual(state.data, { count: 7, mode: 'a' });
    assert.equal(settings.applied.count, 7);
    assert.equal(settings.changed('count'), false);
    assert.equal(settings.changed('mode'), true);
    assert.equal(settings.draft.mode, 'b');

    assert.equal(settings.setValue('count', '99'), true);
    assert.equal(settings.draft.count, 10);
    await settings.commitPath('count');
    assert.deepEqual(state.data, { count: 10, mode: 'a' });

    settings.setValue('count', '');
    await settings.commitPath('count');
    assert.deepEqual(state.data, { count: 0, mode: 'a' });

    settings.revert();
    assert.equal(settings.draft.mode, 'a');
    assert.equal(settings.changed('mode'), false);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('builds quick entries from extension fields and saves after edits', async () => {
  const { env } = extensionEnvironment();
  const settings = await defineSettings({
    id: 'ext-demo',
    defaults: { count: 1, mode: 'a' },
    normalize: value => ({ count: value.count, mode: value.mode }),
    fields: [
      { path: 'count', label: 'Count', type: 'integer', min: 0, max: 10 },
      { path: 'mode', label: 'Mode', type: 'enum', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
      { path: 'extra', label: 'Extra', type: 'number', show: values => values.mode === 'b' }
    ]
  });
  const harness = createAppHarness({ environment: env, mount: false });

  try {
    const app = harness.app;
    app.uiSettings = { ...app.uiSettings, quickSettings: ['ext:ext-demo:count', 'ext:ext-demo:extra'] };

    const entries = app.quickSettingEntries;
    assert.deepEqual(entries.map(entry => entry.id), ['ext:ext-demo:count', 'ext:ext-demo:extra']);
    assert.equal(entries[0].kind, 'extension');
    assert.equal(entries[0].label, 'Count');
    assert.equal(entries[0].value, 1);
    assert.match(entries[1].description, /Not active in the current mode/);

    settings.draft.mode = 'b';
    assert.doesNotMatch(app.quickSettingEntries[1].description, /Not active/);

    app.setQuickExtension(entries[0], '5');
    assert.equal(settings.draft.count, 5);
    await wait(350);
    assert.equal(settings.applied.count, 5);
    assert.deepEqual(settings.applied.mode, 'a');
  } finally {
    await harness.dispose();
    settings.dispose();
  }
});

test('registers generated settings panels without a component', () => {
  const extension = { id: 'panel-demo', name: 'Panel Demo' };
  const draft = { value: '' };
  const settings = {
    fields: [{ path: 'value', label: 'Value', type: 'text' }],
    draft,
    value(path) {
      return draft[path];
    },
    setValue(path, value) {
      draft[path] = value;
      return true;
    },
    changed() {
      return false;
    }
  };
  const dispose = extensionApi.ui.registerSettingsPanel({ extension, settings });

  try {
    const panel = settingsPanels.find(item => item.id === 'extension:panel-demo');
    assert.ok(panel);
    assert.equal(panel.component, undefined);
    assert.equal(panel.label, 'Panel Demo');
    assert.equal(panel.group, '');
    assert.equal(toRaw(panel.settings), settings);
    assert.equal(panel.fields.length, 1);
  } finally {
    dispose();
  }

  assert.throws(() => extensionApi.ui.registerSettingsPanel({
    extension: { id: 'empty-panel', name: 'Empty Panel' },
    settings: { fields: [] }
  }));
});

test('settings panels can choose their category label and group', () => {
  const extension = { id: 'panel-group', name: 'Panel Group' };
  const draft = { value: '' };
  const settings = {
    fields: [{ path: 'value', label: 'Value', type: 'text' }],
    draft,
    value(path) {
      return draft[path];
    },
    setValue(path, value) {
      draft[path] = value;
      return true;
    },
    changed() {
      return false;
    }
  };
  const dispose = extensionApi.ui.registerSettingsPanel({ extension, settings, label: 'Generation', group: 'imagegen' });

  try {
    const panel = settingsPanels.find(item => item.id === 'extension:panel-group');
    assert.equal(panel.label, 'Generation');
    assert.equal(panel.group, 'imagegen');
  } finally {
    dispose();
  }
});
