import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { anchorItems, settingsPanels } from '../../../public/extension-core/registry.js';

test('sets up message context impersonation action and opens it on request', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-context', { name: 'Message Context' });

  try {
    assert.deepEqual(anchorItems.map(item => item.id), ['message-context.impersonation']);
    assert.equal(anchorItems[0].anchor, 'chat.composer.reasoning.actions');
    assert.equal(settingsPanels[0].category, 'context');
    assert.equal(anchorItems[0].when(), false);

    handle.api.events.emit('impersonateContext', { context: { messages: [] } });
    assert.equal(anchorItems[0].when(), true);

    handle.api.events.emit('impersonateContext', { context: null });
    assert.equal(anchorItems[0].when(), false);
  } finally {
    await handle.close();
  }

  assert.equal(anchorItems.length, 0);
  await harness.dispose();
});
