import { textMessageFixture } from './support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';

test('previews the image prompt context mode', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    textMessageFixture('The radio hums.', { speaker: { name: 'Iris' } })
  ];
  const handle = await setupExtension(harness, 'imagegen-chat', { name: 'Image gen - chat' });
  try {
    app.contextPreviewMode = 'imagegen-chat.inspect';
    await app.refreshContextPreview();

    assert.ok(app.contextPreview);
    assert.equal(app.contextPreview.requestType, 'image-prompt');
    assert.ok(app.contextPreview.messages.some(message => (
      typeof message.content === 'string' && message.content.includes('image generation prompt')
    )));
    assert.equal(app.contextPreviewError, '');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
