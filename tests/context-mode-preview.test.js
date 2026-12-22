import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { messageFixture, textSegment } from './support/message-fixtures.js';

test('lists and previews an extension context mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    messageFixture({
      swipes: [{
        speaker: { id: 'iris', name: 'Iris' },
        rounds: [{ segments: [textSegment('Hello there.')] }]
      }]
    })
  ];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    assert.ok(app.contextPreviewModeOptions.some(option => option.label === 'Continue'));

    app.contextPreviewMode = 'message-continue.continue';
    await app.refreshContextPreview();

    assert.equal(app.contextPreview.modeId, 'message-continue.continue');
    assert.equal(app.contextPreview.requestType, 'continue');
    assert.ok(app.contextPreview.messages.some(message => (
      typeof message.content === 'string' && message.content.includes('Hello there.')
    )));
    assert.equal(app.contextPreviewError, '');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('previews the fake tool continuation seed', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.uiSettings = { ...app.uiSettings, continueWithoutPrefill: 'tool' };
  app.messages = [
    messageFixture({
      swipes: [{
        speaker: { id: 'iris', name: 'Iris' },
        rounds: [{ segments: [textSegment('Hello there.')] }]
      }]
    })
  ];
  const handle = await setupExtension(harness, 'message-continue', { name: 'Message Continue' });
  try {
    app.contextPreviewMode = 'message-continue.continue';
    await app.refreshContextPreview();

    assert.equal(app.contextPreviewError, '');
    const seededAssistant = app.contextPreview.messages.at(-2);
    assert.equal(seededAssistant.role, 'assistant');
    assert.equal(seededAssistant.content, 'Hello there.');
    assert.deepEqual(seededAssistant.tool_calls.map(call => call.function.name), ['sync_output']);
    const toolResult = app.contextPreview.messages.at(-1);
    assert.equal(toolResult.role, 'tool');
    assert.equal(JSON.parse(toolResult.content).status, 'ok');
    assert.ok(app.contextPreview.segments.some(segment => segment.category === 'tool-call' && segment.text.includes('sync_output')));
    assert.ok(app.contextPreview.segments.some(segment => segment.category === 'tool' && segment.text.includes('"status":"ok"')));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
