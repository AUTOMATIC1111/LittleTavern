import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtensions } from './support/extension-harness.js';
import { actionButtons, messageBodyRenderers } from '../public/extension-core/registry.js';
import { registerLogprobStoragePolicy } from '../public/logprob-storage.js';
import { messageDisplayText } from '../public/message-view.js';
import { messageFixture } from './support/message-fixtures.js';

const EDIT_BUDGET_MS = 2500;
const STREAM_BUDGET_MS = 3000;

function buildTokens(count, alternativesPerToken, options = {}) {
  const alternatePrefix = options.alternatePrefix ?? ' alt';
  const tokenFor = options.tokenFor ?? (index => (index === 0 ? 'Hello' : ` w${index}`));
  const tokens = [];
  for (let index = 0; index < count; index += 1) {
    const alternatives = [];
    for (let alternative = 0; alternative < alternativesPerToken; alternative += 1) {
      alternatives.push({
        token: `${alternatePrefix}${alternative}`,
        logprob: -0.1 - alternative * 0.01
      });
    }
    tokens.push({
      token: tokenFor(index),
      logprob: -0.5,
      alternatives
    });
  }
  return tokens;
}

function tokenMessage(id, count, alternativesPerToken) {
  const tokens = buildTokens(count, alternativesPerToken);
  return messageFixture({
    id,
    swipes: [{
      id: `s_${id}`,
      speaker: { name: 'Iris' },
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [{
        segments: [{
          id: `seg_${id}`,
          type: 'text',
          raw: tokens.map(entry => entry.token).join(''),
          tokens
        }]
      }]
    }]
  });
}

function textMessage(id, raw) {
  return messageFixture({
    id,
    swipes: [{
      id: `s_${id}`,
      speaker: { name: 'Iris' },
      createdAt: '2026-01-01T00:00:00.000Z',
      rounds: [{
        segments: [{ id: `seg_${id}`, type: 'text', raw }]
      }]
    }]
  });
}

test('streaming 100 logprobs tokens after a token reroll stays within the interactive budget', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const streamedTokens = buildTokens(100, 6, { tokenFor: index => ` new${index}` });
  const streamedText = streamedTokens.map(entry => entry.token).join('');
  const events = [];
  for (const token of streamedTokens) {
    events.push({ type: 'delta', text: token.token });
    events.push({ type: 'logprobs', tokens: [{ ...token, reasoning: false }] });
  }
  events.push({ type: 'done', finishReason: 'stop' });
  env.route('POST', '/api/generate', () => streamResponse(events));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  registerLogprobStoragePolicy(() => ({ mode: 'memory', recentMessages: 20 }));
  const extensions = await setupExtensions(harness, [
    { id: 'local-history' },
    { id: 'logprobs' }
  ]);
  try {
    app.messages = [tokenMessage('m_reroll', 1500, 12)];
    const prefixTokensForMessage = app.messages[0].swipes[0].rounds[0].segments[0].tokens;
    extensions.byId('local-history').api.events.emit('chatOpened', {
      messages: app.messages.slice(),
      chat: app.chatInfo()
    });
    const started = performance.now();
    await app.continueMessage(0, {
      source: 'logprobs',
      tokenReroll: {
        roundIndex: 0,
        segmentIndex: 0,
        tokenIndex: prefixTokensForMessage.length - 1,
        replacementToken: { token: ' chosen', logprob: -0.4 }
      }
    });
    await harness.settle();
    const elapsed = performance.now() - started;
    const message = app.messages[0];
    assert.equal(message.swipes.length, 2);
    const display = messageDisplayText(message);
    assert.match(display, /chosen/);
    assert.equal(display.endsWith(streamedText), true);
    assert.equal(streamedTokens.length, 100);
    assert.ok(elapsed < STREAM_BUDGET_MS, `100-token logprobs reroll took ${elapsed.toFixed(1)}ms, budget ${STREAM_BUDGET_MS}ms`);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('ten message edits with recent token-heavy messages stay within the interactive budget', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  registerLogprobStoragePolicy(() => ({ mode: 'memory', recentMessages: 20 }));
  const extensions = await setupExtensions(harness, [
    { id: 'message-editing' },
    { id: 'local-history' },
    { id: 'logprobs' }
  ]);
  try {
    const messages = [textMessage('m_edit', 'Original text.')];
    for (let index = 1; index <= 6; index += 1) {
      messages.push(tokenMessage(`m_tokens_${index}`, 1500, 12));
    }
    app.messages = messages;
    extensions.byId('local-history').api.events.emit('chatOpened', {
      messages: app.messages.slice(),
      chat: app.chatInfo()
    });
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    const started = performance.now();
    for (let round = 0; round < 10; round += 1) {
      await edit.methods.edit.call({ index: 0 });
      body.methods.onBlockInput.call({}, { key: '0' }, { target: { value: `Edited ${round}` } });
      await edit.methods.save.call({ index: 0 });
      await harness.settle();
    }
    const elapsed = performance.now() - started;
    assert.equal(messageDisplayText(app.messages[0]), 'Edited 9');
    assert.equal(app.messages[0].swipes.length, 1);
    assert.ok(elapsed < EDIT_BUDGET_MS, `ten edits took ${elapsed.toFixed(1)}ms, budget ${EDIT_BUDGET_MS}ms`);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});
