import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { normalizeInstructTemplate } from '../public/instruct-template.js';

function template(overrides = {}) {
  return normalizeInstructTemplate({
    name: 'ChatML',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    wrap: false,
    macro: false,
    ...overrides
  });
}

function probeRoute(env, value) {
  env.route('POST', '/api/providers/txt/template', () => ({
    template: value,
    source: 'test',
    match: true,
    actual: 'actual prompt',
    expected: 'actual prompt'
  }));
}

function activeRoute(env) {
  env.route('PUT', '/api/instruct-templates', request => ({ active: request.json.active }));
}

async function harnessWith(existing) {
  const env = createBrowserEnvironment();
  activeRoute(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.activeProviderId = 'txt';
  app.instructTemplatesLoaded = true;
  app.instructTemplates = existing;
  app.instructTemplateActiveId = existing[0]?.id || '';
  return { env, harness, app };
}

test('probe matching an existing template becomes a draft change', async () => {
  const base = template();
  const { env, harness, app } = await harnessWith([
    { id: 'chatml', name: base.name, builtin: false, template: base }
  ]);
  probeRoute(env, template({ input_sequence: 'V<' }));

  try {
    await app.probeInstructTemplateFromProvider();
    assert.equal(app.instructTemplateOriginalId, 'chatml');
    assert.equal(app.instructTemplateSelectedId, 'chatml');
    assert.equal(app.instructTemplateDraft.input_sequence, 'V<');
    assert.equal(app.instructTemplateHasChanges, true);
    assert.equal(app.instructTemplateCanApply, true);
  } finally {
    await harness.dispose();
  }
});

test('probe matching an existing template without changes is only a switch', async () => {
  const base = template();
  const { env, harness, app } = await harnessWith([
    { id: 'chatml', name: base.name, builtin: false, template: base }
  ]);
  probeRoute(env, template());

  try {
    await app.probeInstructTemplateFromProvider();
    assert.equal(app.instructTemplateOriginalId, 'chatml');
    assert.equal(app.instructTemplateSelectedId, 'chatml');
    assert.equal(app.instructTemplateHasChanges, false);
    assert.equal(app.instructTemplateCanApply, false);
    assert.equal(app.instructTemplateActiveId, 'chatml');
  } finally {
    await harness.dispose();
  }
});

test('probe with an unknown name creates a new template draft', async () => {
  const { env, harness, app } = await harnessWith([]);
  probeRoute(env, template({ name: 'Detected' }));

  try {
    await app.probeInstructTemplateFromProvider();
    assert.equal(app.instructTemplateOriginalId, '');
    assert.equal(app.instructTemplateSelectedId, '');
    assert.equal(app.instructTemplateDraft.name, 'Detected');
    assert.equal(app.instructTemplateHasChanges, false);
    assert.equal(app.instructTemplateCanApply, true);
  } finally {
    await harness.dispose();
  }
});

test('starting a new template uses the entered name', async () => {
  const { harness, app } = await harnessWith([]);
  try {
    app.startNewInstructTemplate('My format');
    assert.equal(app.instructTemplateOriginalId, '');
    assert.equal(app.instructTemplateSelectedId, '');
    assert.equal(app.instructTemplateDraft.name, 'My format');
  } finally {
    await harness.dispose();
  }
});

test('auto-selects the best template when the text model changes', async () => {
  const env = createBrowserEnvironment();
  activeRoute(env);
  env.route('POST', '/api/instruct-templates/preview', () => ({ prompt: '', stops: [] }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    app.backends = [{ id: 'text', kind: 'text', name: 'Text', requestParameters: [], connectionOptions: [], supportsModelListing: false }];
    app.backendsLoaded = true;
    app.providers = [{ id: 'txt', type: 'text', baseUrl: 'http://text.test/v1', defaultModel: 'Qwen4-35B-A3B' }];
    app.providersLoaded = true;
    app.activeProviderId = 'txt';
    app.instructTemplates = [
      { id: 'plain', name: 'Plain', builtin: false, template: template({ name: 'Plain' }) },
      { id: 'qwen', name: 'Qwen', builtin: false, template: template({ name: 'Qwen', activation_regex: 'Qwen4' }) },
      { id: 'qwen-specific', name: 'Qwen specific', builtin: false, template: template({ name: 'Qwen specific', activation_regex: 'Qwen4-35B' }) },
      { id: 'gemma', name: 'Gemma', builtin: false, template: template({ name: 'Gemma', activation_regex: 'Gemma' }) }
    ];
    app.instructTemplateActiveId = 'plain';
    app.instructTemplatesLoaded = true;

    await app.maybeAutoSelectInstructTemplate();
    assert.equal(app.instructTemplateActiveId, 'qwen-specific');
    assert.equal(harness.request('PUT', '/api/instruct-templates').json.active, 'qwen-specific');

    app.instructTemplateActiveId = 'qwen';
    app.instructTemplateAutoProviderKey = '';
    app.instructTemplateAutoModel = '';
    await app.maybeAutoSelectInstructTemplate();
    assert.equal(app.instructTemplateActiveId, 'qwen');

    app.instructTemplateAutoModel = 'Qwen4-35B-A3B';
    app.providers[0].defaultModel = 'Gemma-2-27B';
    await harness.settle();
    await app.maybeAutoSelectInstructTemplate();
    assert.equal(app.instructTemplateActiveId, 'gemma');
  } finally {
    await harness.dispose();
  }
});
