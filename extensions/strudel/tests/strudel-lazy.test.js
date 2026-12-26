import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import '../roulade.js';

test('opening a chat does not load the Strudel engine or sample maps', async () => {
  const originalCreate = globalThis.Roulade.createSoundEngine;
  let engineCalls = 0;
  globalThis.Roulade.createSoundEngine = async () => {
    engineCalls += 1;
    return {};
  };
  const env = createBrowserEnvironment();
  env.window.requestIdleCallback = callback => {
    callback();
    return 1;
  };
  chatRoutes(env);
  env.route('GET', '/api/extensions/strudel/setup', () => ({
    cardSounds: {},
    sounds: { sounds: [] }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'strudel', { name: 'Strudel' });
  try {
    handle.api.events.emit('chatRevealed', { chat: app.chatInfo() });
    await harness.settle();
    assert.equal(engineCalls, 0);
  } finally {
    globalThis.Roulade.createSoundEngine = originalCreate;
    await handle.close();
    await harness.dispose();
  }
});
