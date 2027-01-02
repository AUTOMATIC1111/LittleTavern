import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effect } from 'vue';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { applySettingsDrafts, clearSettingsDrafts, defineSettings, registerSettingsDraft, revertSettingsDrafts, settingsDraftsHaveChanges, suspendSettingsDraftRegistration } from '../public/settings-definition.js';
import { primeExtensionData, resetExtensionDataCache } from '../public/extension-core/storage.js';
import { findSettingField } from '../public/setting-fields.js';
import { getOptionValue } from '../public/prompt-options.js';
import { MacroRun } from '../public/macros.js';

function storageEnvironment(initial) {
  const env = createBrowserEnvironment();
  const state = { data: { ...initial } };
  env.route('GET', '/api/extensions/test/data', () => ({ data: state.data }));
  env.route('PUT', '/api/extensions/test/data', request => {
    state.data = request.json;
    return { data: state.data };
  });
  return { env, state };
}

test('suspends settings draft registration until resumed', () => {
  const resume = suspendSettingsDraftRegistration();
  try {
    const suspended = registerSettingsDraft({
      id: 'suspended',
      hasChanges: () => true,
      apply: async () => {},
      revert: () => {}
    });
    assert.equal(suspended.hasChanges(), false);
    assert.equal(settingsDraftsHaveChanges(), false);
  } finally {
    resume();
  }
  const active = registerSettingsDraft({
    id: 'active',
    hasChanges: () => true,
    apply: async () => {},
    revert: () => {}
  });
  try {
    assert.equal(settingsDraftsHaveChanges(), true);
  } finally {
    active.dispose();
  }
  assert.equal(settingsDraftsHaveChanges(), false);
});

test('keeps suspended settings definitions local without publishing options or fields', async () => {
  const { env } = storageEnvironment({ count: 5 });
  const resume = suspendSettingsDraftRegistration();
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { format: 'markdown', count: 1 },
      normalize: value => ({ format: value.format, count: value.count }),
      secret: ['token'],
      fields: [{ path: 'count', label: 'Count', type: 'integer', default: 1 }]
    });
    assert.equal(settings.applied.count, 5);
    assert.equal(settings.draft.format, 'markdown');
    assert.equal(settings.hasChanges(), false);
    assert.equal(settingsDraftsHaveChanges(), false);
    assert.equal(getOptionValue('test.count'), undefined);
    assert.equal(findSettingField('test', 'count'), null);
  } finally {
    resume();
    env.restore();
  }
});

test('loads stored settings over defaults, saves merged data, and reverts edits', async () => {
  const { env, state } = storageEnvironment({ format: 'plaintext', unrelated: 1 });
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { format: 'markdown', count: 5 },
      normalize: value => ({
        format: value.format === 'plaintext' ? 'plaintext' : 'markdown',
        count: value.count
      })
    });

    assert.equal(settings.applied.format, 'plaintext');
    assert.equal(settings.draft.format, 'plaintext');
    assert.equal(settings.hasChanges(), false);

    settings.draft.format = 'markdown';
    assert.equal(settings.hasChanges(), true);
    assert.equal(settings.changed('format'), true);
    assert.equal(settings.changed('count'), false);

    revertSettingsDrafts();
    assert.equal(settings.draft.format, 'plaintext');
    assert.equal(settings.hasChanges(), false);

    settings.draft.format = 'markdown';
    await applySettingsDrafts();
    assert.deepEqual(state.data, { format: 'markdown', count: 5, unrelated: 1 });
    assert.equal(settings.applied.format, 'markdown');
    assert.equal(settings.draft.format, 'markdown');
    assert.equal(settings.hasChanges(), false);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('uses field defaults when they override definition defaults', async () => {
  const { env } = storageEnvironment({});
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { format: 'markdown', count: 12 },
      normalize: value => ({ format: value.format, count: value.count }),
      fields: [
        { path: 'count', label: 'Count', type: 'integer', default: 6 }
      ]
    });
    assert.equal(settings.applied.format, 'markdown');
    assert.equal(settings.applied.count, 6);
    assert.equal(settings.draft.count, 6);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('derives defaults from fields when the defaults object is omitted', async () => {
  const { env } = storageEnvironment({});
  try {
    const settings = await defineSettings({
      id: 'test',
      normalize: value => ({ format: value.format, count: value.count }),
      fields: [
        { path: 'format', label: 'Format', type: 'text', default: 'markdown' },
        { path: 'count', label: 'Count', type: 'integer', default: 6 }
      ]
    });
    assert.equal(settings.applied.format, 'markdown');
    assert.equal(settings.applied.count, 6);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('keeps stored values over field and definition defaults', async () => {
  const { env } = storageEnvironment({ count: 9 });
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { count: 12 },
      normalize: value => ({ count: value.count }),
      fields: [
        { path: 'count', label: 'Count', type: 'integer', default: 6 }
      ]
    });
    assert.equal(settings.applied.count, 9);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('dirty state stays reactive after applying', async () => {
  const { env } = storageEnvironment({ format: 'plaintext' });
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { format: 'markdown' },
      normalize: value => ({ format: value.format })
    });

    const seen = [];
    const stop = effect(() => {
      seen.push(settings.hasChanges());
    });

    settings.draft.format = 'markdown';
    await applySettingsDrafts();
    stop();

    assert.equal(seen.includes(true), true);
    assert.equal(seen.at(-1), false);
    assert.equal(settings.changed('format'), false);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('publishes applied values to getopt and hides declared secret paths', async () => {
  const { env } = storageEnvironment({ count: 3, token: 'secret-value' });
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { count: 1, token: '' },
      normalize: value => ({ count: value.count, token: value.token }),
      secret: ['token']
    });
    const run = new MacroRun();

    assert.equal(run.resolve('{{getopt::test.count}}'), '3');
    assert.equal(run.resolve('{{getopt::test.token}}'), '');
    assert.equal(run.resolve('{{getopt::test.constructor}}'), '');

    settings.draft.count = 7;
    await applySettingsDrafts();
    assert.equal(run.resolve('{{getopt::test.count}}'), '7');
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('uses a custom save and runs onApply after saving', async () => {
  const { env } = storageEnvironment({ count: 1 });
  try {
    let saved = null;
    let applied = null;
    const settings = await defineSettings({
      id: 'test',
      defaults: { count: 1 },
      normalize: value => ({ count: value.count }),
      async save(value) {
        saved = value;
      },
      onApply(value) {
        applied = value;
      }
    });

    settings.draft.count = 3;
    await applySettingsDrafts();
    assert.deepEqual(saved, { count: 3 });
    assert.deepEqual(applied, { count: 3 });
    assert.equal(settings.applied.count, 3);
  } finally {
    clearSettingsDrafts();
    env.restore();
  }
});

test('uses primed extension data without requesting it', async () => {
  const { env } = storageEnvironment({ count: 1 });
  primeExtensionData([{ id: 'test', data: { count: 9 } }]);
  try {
    const settings = await defineSettings({
      id: 'test',
      defaults: { count: 0 },
      normalize: value => ({ count: value.count })
    });
    assert.equal(settings.applied.count, 9);
    assert.equal(env.requests.filter(request => request.path === '/api/extensions/test/data').length, 0);
  } finally {
    clearSettingsDrafts();
    resetExtensionDataCache();
    env.restore();
  }
});
