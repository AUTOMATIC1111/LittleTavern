import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';

test('lists and previews an extension context mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    { name: 'Iris', is_user: false, is_system: false, mes: 'Hello there.', extra: {} }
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
