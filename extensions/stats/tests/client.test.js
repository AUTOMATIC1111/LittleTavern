import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { anchorItems, declareExtensionShortcuts, promptTransforms } from '../../../public/extension-core/registry.js';
import { registeredTools } from '../../../public/extension-core/tools.js';
import { deriveStats } from '../history.js';
import { activeSwipeOf, messageRenderParts } from '../../../public/message-view.js';
import { messageFixture, textSegment, userMessageFixture } from '../../../tests/support/message-fixtures.js';

test('sets up stats tools and executes them against an active generation', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [];
  const handle = await setupExtension(harness, 'stats', { name: 'Stats' });

  try {
    assert.deepEqual(
      registeredTools.map(tool => tool.name).sort(),
      ['get_stats', 'register_stat', 'set_stat', 'unregister_stat']
    );
    assert.equal(registeredTools.every(tool => tool.group?.id === 'stats'), true);
    assert.equal(registeredTools.find(item => item.name === 'get_stats').inline, false);
    assert.equal(registeredTools.find(item => item.name === 'register_stat').inline, true);
    assert.equal(registeredTools.find(item => item.name === 'set_stat').inline, true);
    assert.equal(registeredTools.find(item => item.name === 'unregister_stat').inline, true);
    assert.deepEqual(promptTransforms.map(item => item.id), ['stats.snapshot']);
    assert.deepEqual(anchorItems.map(item => item.id), ['stats.row']);
    assert.equal(anchorItems[0].anchor, 'message.body.after');

    const chat = app.chatInfo();
    const generationExtra = {};
    promptTransforms[0].apply([], { chat, generationExtra });
    assert.deepEqual(generationExtra, {});

    const tool = name => registeredTools.find(item => item.name === name);
    const context = { chat, callId: 'call_1', name: 'register_stat' };

    assert.equal(
      tool('register_stat').execute({ emoji: '❤️', value: '5/5', description: 'HP' }, context).content,
      '❤️ 5/5 registered'
    );
    assert.equal(
      tool('register_stat').execute({ emoji: '⭐', value: '2', description: 'Level' }, context).content,
      '⭐ 2 registered'
    );
    assert.equal(
      tool('set_stat').execute({ emoji: '❤️', value: '4/5' }, { ...context, callId: 'call_2' }).content,
      '❤️ 4/5'
    );
    assert.doesNotThrow(() => tool('set_stat').validateResult('❤️ 4/5', { emoji: '❤️', value: '4/5' }));
    assert.throws(() => tool('set_stat').validateResult('⭐⭐⭐', { emoji: '❤️', value: '4/5' }), /emoji/);
    assert.equal(
      tool('get_stats').execute({ stats: ['❤️', '⭐', '💀'] }, context).content,
      '❤️ 4/5\n⭐ 2\n💀 missing'
    );
    assert.equal(
      tool('unregister_stat').execute({ emoji: '⭐' }, context).content,
      '⭐ unregistered'
    );
    assert.equal(tool('get_stats').execute({}, context).content, '❤️ 4/5');
  } finally {
    await handle.close();
  }

  assert.equal(registeredTools.length, 0);
  assert.equal(promptTransforms.length, 0);
  assert.equal(anchorItems.length, 0);
  await harness.dispose();
});

test('runs stats macros inline and keeps them in message parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: '<register_stat>{"emoji":"❤️","value":"5/5","description":"HP"}</register_stat> The fight begins. <set_stat>{"emoji":"❤️","value":"4/5"}</set_stat>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { 'register-stat': true, 'set-stat': true, 'get-stats': true, 'unregister-stat': true };
  app.messages = [userMessageFixture('Start.', { name: 'Master' })];
  const handle = await setupExtension(harness, 'stats', { name: 'Stats' });

  try {
    await app.generateReply();
    await harness.settle();

    const message = app.messages[1];
    const parts = messageRenderParts(message);
    const register = parts.find(part => part.type === 'tool' && part.name === 'register_stat');
    const set = parts.find(part => part.type === 'tool' && part.name === 'set_stat');
    assert.equal(register.inline, true);
    assert.equal(register.result, '❤️ 5/5 registered');
    assert.equal(set.inline, true);
    assert.equal(set.result, '❤️ 4/5');
    assert.deepEqual(deriveStats(app.messages).snapshot, [{
      emoji: '❤️',
      value: '4/5',
      description: 'HP',
      svg: '',
      order: 0
    }]);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps stats active during continuations', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_set', name: 'set_stat', argumentsDelta: '{"emoji":"❤️","value":"4/5"}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: ' Continued.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { 'register-stat': true, 'set-stat': true, 'get-stats': true, 'unregister-stat': true };
  app.messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      createdAt: 's0',
      rounds: [
        {
          segments: [],
          tools: [{
            callId: 'call_reg',
            name: 'register_stat',
            arguments: '{"emoji":"❤️","value":"5/5","description":"HP"}',
            result: '❤️ 5/5 registered',
            display: '',
            error: ''
          }]
        },
        {
          segments: [textSegment('Hello.')]
        }
      ]
    }]
  })];
  const stats = await setupExtension(harness, 'stats', { name: 'Stats' });
  declareExtensionShortcuts([{
    id: 'message-continue',
    name: 'Message Continue',
    enabled: true,
    shortcuts: [{ id: 'continue-last', label: 'Continue last message', description: '', defaultBinding: '' }]
  }]);
  const continueModule = await import('../../message-continue/client.js');
  const disposeContinue = await continueModule.setup(stats.api, {
    id: 'message-continue',
    name: 'Message Continue',
    description: '',
    version: '1.0.0'
  });

  try {
    stats.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await stats.api.continuation.run();

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    const toolMessage = requests[1].json.messages.find(message => message.role === 'tool' && message.tool_call_id === 'call_set');
    assert.equal(toolMessage.content, '❤️ 4/5');
    const toolPart = activeSwipeOf(app.messages[0]).rounds.flatMap(round => round.tools || []).find(tool => tool.callId === 'call_set');
    assert.equal(toolPart.error, undefined);
    assert.equal(toolPart.result, '❤️ 4/5');
  } finally {
    await disposeContinue?.();
    await stats.close();
    await harness.dispose();
  }
});
