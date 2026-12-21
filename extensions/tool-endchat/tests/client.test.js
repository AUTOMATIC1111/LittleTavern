import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { chatBlockers } from '../../../public/extension-core/registry.js';
import { registeredTools } from '../../../public/extension-core/tools.js';
import { messageFixture, textSegment, userMessageFixture } from '../../../tests/support/message-fixtures.js';

test('ends the chat and blocks sending and new swipes', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const handle = await setupExtension(harness, 'tool-endchat', { name: 'End Chat' });

  try {
    const tool = registeredTools.find(item => item.name === 'end_chat');
    assert.ok(tool);
    assert.equal(tool.parameters.required, undefined);
    const result = tool.execute({ reason: 'The story is over.' }, {
      chat: app.chatInfo(),
      callId: 'call_end',
      name: 'end_chat'
    });
    assert.equal(result.content, 'Chat ended: The story is over.');
    assert.equal(result.display, 'The story is over.');
    assert.deepEqual(result.data, { reason: 'The story is over.' });
    assert.deepEqual(chatBlockers.map(item => item.id), ['tool-endchat.blocker']);

    app.messages = [
      userMessageFixture('Goodbye.', { name: 'Master' }),
      messageFixture({
        swipes: [{
          speaker: { name: 'Iris' },
          rounds: [{
            segments: [textSegment('')],
            tools: [{
              callId: 'call_end',
              name: 'end_chat',
              arguments: '{"reason":"The story is over."}',
              result: 'Chat ended: The story is over.',
              display: 'The story is over.'
            }]
          }]
        }]
      })
    ];
    await harness.settle();
    assert.equal(app.chatBlocked, true);
    assert.equal(app.chatBlocker.id, 'tool-endchat.blocker');
    assert.match(app.chatBlocker.message, /The story is over\./);
    assert.equal(handle.api.chat.blocker().id, 'tool-endchat.blocker');

    app.draftMessage = 'One more thing.';
    await app.sendMessage();
    assert.equal(app.messages.length, 2);
    assert.equal(app.draftMessage, 'One more thing.');
    assert.ok(app.activeToasts.length > 0);

    app.generateSwipe(0);
    assert.equal(app.isGenerating, false);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);

    app.messages = [app.messages[0], messageFixture({
      swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('')] }] }]
    })];
    await harness.settle();
    assert.equal(app.chatBlocked, false);
    assert.equal(app.chatBlocker, null);
    assert.equal(handle.api.chat.blocker(), null);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
