import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';

const {
  commitImagegenProfilePath,
  ensureImagegenProfiles,
  imagegenProfileEditor,
  imagegenProfileHasChanges,
  imagegenProfileParameterGroups,
  imagegenProfilePinId,
  imagegenProfileSettings,
  refreshImagegenProfiles,
  resetImagegenProfileEditor,
  selectImagegenProfile,
  startNewImagegenProfile
} = await import('../public/imagegen-profile-editor.js');
const { findSettingField } = await import('../public/setting-fields.js');

const provider = {
  id: 'demo',
  name: 'Demo',
  parameters: [
    { name: 'width', label: 'Width', type: 'integer', group: 'Image', default: 832, min: 64, max: 4096, step: 64 },
    { name: 'height', label: 'Height', type: 'integer', group: 'Image', default: 1216, min: 64, max: 4096, step: 64 },
    { name: 'steps', label: 'Steps', type: 'integer', group: 'Sampling', default: 25, min: 1, max: 150 },
    { name: 'seed', label: 'Seed', type: 'integer', group: 'Image', default: null, nullable: true },
    { name: 'negativePrompt', label: 'Negative prompt', type: 'textarea', group: 'Generation', default: '' }
  ],
  resolution: { width: 'width', height: 'height' }
};

function profile(overrides = {}) {
  return {
    name: 'SDXL',
    connection: 'local',
    provider: 'demo',
    available: true,
    promptPrefix: 'masterpiece',
    promptSuffix: '',
    lockAspectRatio: false,
    params: { width: 832, height: 1216, steps: 25, seed: null, negativePrompt: '' },
    ...overrides
  };
}

function environment() {
  const env = createBrowserEnvironment();
  const stored = profile();
  env.route('GET', '/api/imagegen/providers', () => ({ providers: [provider] }));
  env.route('GET', '/api/imagegen/connections', () => ({
    connections: [{ name: 'local', provider: 'demo', available: true, config: {}, secrets: [] }]
  }));
  env.route('GET', '/api/imagegen/profiles', () => ({ profiles: [stored] }));
  env.route('PUT', /^\/api\/imagegen\/profiles\/[^/]+$/, request => {
    const body = request.json;
    if (body.params) Object.assign(stored.params, body.params);
    if (typeof body.promptPrefix === 'string') stored.promptPrefix = body.promptPrefix;
    if (typeof body.promptSuffix === 'string') stored.promptSuffix = body.promptSuffix;
    if (typeof body.lockAspectRatio === 'boolean') stored.lockAspectRatio = body.lockAspectRatio;
    return { profile: { ...stored } };
  });
  env.stored = stored;
  return env;
}

function profileSaves(env) {
  return env.requests.filter(request => request.method === 'PUT' && request.path.startsWith('/api/imagegen/profiles/'));
}

test('registers the selected profile fields as quick pins', async () => {
  const env = environment();
  try {
    await ensureImagegenProfiles();
    assert.equal(selectImagegenProfile('SDXL'), true);

    const width = findSettingField('imagegen-profiles', 'params.width');
    assert.ok(width);
    assert.equal(width.field.label, 'Width');
    assert.equal(width.field.type, 'integer');
    assert.equal(width.field.min, 64);
    assert.equal(width.field.max, 4096);
    assert.match(width.field.description, /"SDXL" profile/);
    assert.equal(width.settings.value('params.width'), 832);

    assert.ok(findSettingField('imagegen-profiles', 'promptPrefix'));
    assert.ok(findSettingField('imagegen-profiles', 'lockAspectRatio'));
    assert.equal(findSettingField('imagegen-profiles', 'params.missing'), null);
    assert.equal(imagegenProfilePinId('params.width'), 'ext:imagegen-profiles:params.width');
    assert.deepEqual(imagegenProfileParameterGroups.value.map(group => group.name), ['Image', 'Sampling', 'Generation']);
  } finally {
    env.restore();
    resetImagegenProfileEditor();
  }
});

test('quick profile commits patch only the edited field', async () => {
  const env = environment();
  try {
    await ensureImagegenProfiles();
    selectImagegenProfile('SDXL');

    assert.equal(imagegenProfileSettings.setValue('params.width', '1024'), true);
    await commitImagegenProfilePath('params.width');
    assert.deepEqual(profileSaves(env).at(-1).json, { params: { width: 1024 } });
    assert.equal(imagegenProfileSettings.value('params.width'), 1024);
    assert.equal(imagegenProfileHasChanges(), false);

    imagegenProfileSettings.setValue('params.steps', 40);
    assert.equal(imagegenProfileHasChanges(), true);
    imagegenProfileSettings.setValue('promptPrefix', 'best quality');
    await imagegenProfileSettings.commitPath('promptPrefix');
    assert.deepEqual(profileSaves(env).at(-1).json, { promptPrefix: 'best quality' });
    assert.equal(imagegenProfileHasChanges(), true);

    imagegenProfileSettings.setValue('lockAspectRatio', true);
    await imagegenProfileSettings.commitPath('lockAspectRatio');
    assert.deepEqual(profileSaves(env).at(-1).json, { lockAspectRatio: true });
    assert.equal(env.stored.lockAspectRatio, true);
  } finally {
    env.restore();
    resetImagegenProfileEditor();
  }
});

test('profile field values clamp to the provider declaration', async () => {
  const env = environment();
  try {
    await ensureImagegenProfiles();
    selectImagegenProfile('SDXL');

    assert.equal(imagegenProfileSettings.setValue('params.steps', 9999), true);
    assert.equal(imagegenProfileSettings.value('params.steps'), 150);
    assert.equal(imagegenProfileSettings.setValue('params.width', ''), false);
    assert.equal(imagegenProfileSettings.value('params.width'), 832);
    assert.equal(imagegenProfileSettings.setValue('params.seed', 123), true);
    assert.equal(imagegenProfileSettings.setValue('params.seed', ''), true);
    assert.equal(imagegenProfileSettings.value('params.seed'), null);
    assert.equal(imagegenProfileSettings.setValue('params.width', 1024), true);
    assert.equal(imagegenProfileSettings.setValue('params.width', 1024), false);
  } finally {
    env.restore();
    resetImagegenProfileEditor();
  }
});

test('selecting a missing profile keeps the current draft', async () => {
  const env = environment();
  try {
    await ensureImagegenProfiles();
    selectImagegenProfile('SDXL');
    assert.equal(selectImagegenProfile('missing'), false);
    assert.equal(imagegenProfileEditor.originalName, 'SDXL');
    assert.equal(imagegenProfileEditor.draft.params.width, 832);
  } finally {
    env.restore();
    resetImagegenProfileEditor();
  }
});

test('starts a new profile draft from the first available connection', async () => {
  const env = environment();
  try {
    await ensureImagegenProfiles();
    assert.equal(startNewImagegenProfile(), true);
    assert.equal(imagegenProfileEditor.originalName, '');
    assert.equal(imagegenProfileEditor.draft.connection, 'local');
    assert.equal(imagegenProfileEditor.draft.params.width, 832);
    assert.equal(imagegenProfileHasChanges(), false);
  } finally {
    env.restore();
    resetImagegenProfileEditor();
  }
});


test('refresh reloads the saved profile and keeps local edits', async () => {
  const env = environment();
  try {
    await ensureImagegenProfiles();
    selectImagegenProfile('SDXL');

    env.stored.promptSuffix = 'high detail';
    await refreshImagegenProfiles();
    assert.equal(imagegenProfileSettings.value('promptSuffix'), 'high detail');

    imagegenProfileSettings.setValue('params.steps', 30);
    env.stored.promptPrefix = 'changed on the server';
    await refreshImagegenProfiles();
    assert.equal(imagegenProfileSettings.value('params.steps'), 30);
    assert.equal(imagegenProfileSettings.value('promptPrefix'), 'masterpiece');
    assert.equal(imagegenProfileHasChanges(), true);
  } finally {
    env.restore();
    resetImagegenProfileEditor();
  }
});
