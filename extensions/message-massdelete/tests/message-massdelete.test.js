import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { textMessageFixture } from '../../../tests/support/message-fixtures.js';
import { actionButtons } from '../../../public/extension-core/registry.js';
import { deleteMessagesFrom, rangeBounds, withoutRange } from '../client.js';
import { messageDisplayText } from '../../../public/message-view.js';

test('registers mass delete in the chatbox dropdown', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-massdelete', { name: 'Message mass delete' });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['message-massdelete.start']);
    assert.equal(actionButtons[0].scope, 'last');
    assert.equal(actionButtons[0].menu, true);
    assert.equal(actionButtons[0].defaultPlacement, 'chatboxMenu');
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  await harness.dispose();
});

test('deletes from the hovered message to the last message in one change', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = ['m0', 'm1', 'm2', 'm3', 'm4'].map(text => textMessageFixture(text, { speaker: { name: 'Iris' } }));
  const handle = await setupExtension(harness, 'message-massdelete', { name: 'Message mass delete' });

  try {
    const removed = await deleteMessagesFrom(handle.api, 2);
    assert.equal(removed, 3);
    assert.deepEqual(app.messages.map(message => messageDisplayText(message)), ['m0', 'm1']);
    const saves = env.requests.filter(request => (
      request.method === 'PUT' && request.path === '/api/characters/iris/chats/tavern'
    ));
    assert.equal(saves.length, 1);
    assert.equal(saves[0].json.messages.length, 2);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('computes the inclusive range to the end of the chat', () => {
  assert.deepEqual(rangeBounds(2, 4), { start: 2, end: 4 });
  assert.deepEqual(rangeBounds(4, 4), { start: 4, end: 4 });
  assert.deepEqual(rangeBounds(9, 4), { start: 4, end: 4 });
  assert.equal(rangeBounds(-1, 4), null);
  assert.equal(rangeBounds(0, -1), null);
  assert.deepEqual(withoutRange([0, 1, 2, 3, 4], 2, 4), [0, 1]);
});
