import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { resolveImportHandler } from '../public/extension-core/imports.js';
import { createDefaultContext, serializeContextTemplate } from '../public/context.js';

function contextEnvironment() {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/context', () => ({
    contexts: [
      { name: 'default', context: null },
      { name: 'compact', context: { merge: 'off', blocks: [] } }
    ],
    active: 'default'
  }));
  env.route('PUT', '/api/context', request => ({
    contexts: request.json?.contexts ?? [],
    active: request.json?.active ?? ''
  }));
  return env;
}

test('loads context builders and applies edits to the selected one', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();

    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact']);
    assert.equal(harness.app.contextOriginalName, 'default');
    assert.equal(harness.app.contextHasChanges, false);
    assert.equal(harness.app.contextSystemMessageChanged(), false);

    const moved = harness.app.contextDoc.blocks[1];
    harness.app.contextDoc.blocks.splice(1, 1);
    harness.app.contextDoc.blocks.splice(3, 0, moved);
    assert.equal(harness.app.contextBlockChanged(moved), true);
    assert.equal(harness.app.contextHasChanges, true);
    harness.app.revertContext();
    assert.equal(harness.app.contextHasChanges, false);

    harness.app.contextDoc.merge = 'strict';
    assert.equal(harness.app.contextHasChanges, true);
    assert.equal(harness.app.contextBlockChanged(harness.app.contextDoc.blocks[0]), false);

    harness.app.revertContext();
    assert.equal(harness.app.contextDoc.merge, 'adjacent');
    assert.equal(harness.app.contextHasChanges, false);

    harness.app.contextDoc.blocks[0].text = 'Changed identity';
    harness.app.contextNameDraft = 'main';
    assert.equal(harness.app.contextBlockChanged(harness.app.contextDoc.blocks[0]), true);
    assert.equal(harness.app.contextNameChanged, true);

    await harness.app.applyContext();
    assert.equal(harness.app.contextHasChanges, false);
    assert.equal(harness.app.contextOriginalName, 'main');
    assert.equal(harness.app.contextBaseline.blocks[0].text, 'Changed identity');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['main', 'compact']);

    const request = harness.request('PUT', '/api/context');
    assert.equal(request.json.active, 'main');
    assert.deepEqual(request.json.contexts.map(entry => entry.name), ['main', 'compact']);
  } finally {
    await harness.dispose();
  }
});

test('renames the selected builder immediately', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    harness.env.state.promptResult = 'renamed';
    await harness.app.renameContext();

    assert.equal(harness.app.contextOriginalName, 'renamed');
    assert.equal(harness.app.contextActive, 'renamed');
    assert.equal(harness.app.contextNameDraft, 'renamed');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['renamed', 'compact']);
    assert.equal(harness.request('PUT', '/api/context').json.active, 'renamed');
  } finally {
    await harness.dispose();
  }
});

test('adds, selects, and deletes context builders immediately', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    await harness.app.createContext();

    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'New context']);
    assert.equal(harness.app.contextActive, 'New context');
    assert.equal(harness.app.contextOriginalName, 'New context');

    await harness.app.deleteContext();
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact']);
    assert.equal(harness.app.contextActive, 'compact');

    const requests = harness.requests('PUT', '/api/context');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].json.active, 'compact');
  } finally {
    await harness.dispose();
  }
});

test('imports a context template as a new named builder', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const template = serializeContextTemplate(createDefaultContext(), 'Shared');
    const name = await harness.app.importContextTemplate(JSON.stringify(template));

    assert.equal(name, 'Shared');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'Shared']);
    assert.equal(harness.app.contextActive, 'Shared');
    assert.equal(harness.app.contextNameDraft, 'Shared');
    assert.equal(harness.request('PUT', '/api/context').json.active, 'Shared');
  } finally {
    await harness.dispose();
  }
});

test('imports a SillyTavern preset as a new context builder', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const preset = {
      temperature: 1,
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'Write as {{char}}.' },
        { identifier: 'charDescription', name: 'Description', marker: true },
        { identifier: 'chatHistory', name: 'History', marker: true },
        { identifier: 'jailbreak', name: 'Jailbreak', role: 'system', content: 'Stay in character.' }
      ],
      prompt_order: [{
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'jailbreak', enabled: true }
        ]
      }]
    };
    const name = await harness.app.importContextTemplate(JSON.stringify(preset), 'Marinara');

    assert.equal(name, 'Marinara');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'Marinara']);
    assert.equal(harness.app.contextActive, 'Marinara');
    assert.equal(harness.app.contextDoc.blocks.some(block => block.text === 'Write as {{char}}.'), true);
    assert.equal(harness.request('PUT', '/api/context').json.active, 'Marinara');
  } finally {
    await harness.dispose();
  }
});

test('a dropped context file is claimed and imported as a new builder', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    harness.app.user = { id: 'u1', name: 'Master' };

    const template = serializeContextTemplate(createDefaultContext(), 'Dropped');
    const buffer = Buffer.from(JSON.stringify(template));
    const file = {
      name: 'Dropped.json',
      type: 'application/json',
      text: async () => buffer.toString('utf8')
    };

    const handler = await resolveImportHandler(file);
    assert.equal(handler.id, 'base.context-template');
    const toast = await handler.handle(file);

    assert.equal(toast.title, 'Context imported');
    assert.equal(toast.message, 'Dropped');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'Dropped']);
    assert.equal(harness.app.contextActive, 'Dropped');
    assert.equal(harness.request('PUT', '/api/context').json.active, 'Dropped');
  } finally {
    await harness.dispose();
  }
});
