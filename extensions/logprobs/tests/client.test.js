import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { sidebarTabs } from '../../../public/extension-core/registry.js';
import { activeSwipeOf, messageDisplayText } from '../../../public/message-view.js';
import { messageFixture, reasoningSegment, roundFixture, swipeFixture, textSegment, tokenFixture, toolFixture, userMessageFixture } from '../../../tests/support/message-fixtures.js';

function panelView(panel) {
  return {
    get tokens() {
      return panel.computed.tokens.call(this);
    },
    get selectedToken() {
      return panel.computed.selectedToken.call(this);
    },
    get canApply() {
      return panel.computed.canApply.call(this);
    },
    get hasPrefix() {
      return panel.computed.hasPrefix.call(this);
    },
    get firstTokenIndex() {
      return panel.computed.firstTokenIndex.call(this);
    },
    get canRedo() {
      return panel.computed.canRedo.call(this);
    },
    choose: panel.methods.choose,
    redo: panel.methods.redo
  };
}

test('shows a placeholder token without alternatives as non-clickable', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = [messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{
        segments: [textSegment('Hello!', {
          tokens: [tokenFixture('Hello', null), tokenFixture('!', -0.1, [{ token: '!', logprob: -0.1 }])]
        })]
      }]
    })]
  })];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = panelView(panel);
    panel.methods.select.call(view, 0);
    assert.equal(view.selectedToken.token, 'Hello');
    assert.equal(view.canApply, false);
    const cells = panel.computed.cells.call(view);
    assert.equal(cells.length, 1);
    assert.equal(cells[0].token, 'Hello');
    assert.equal(cells[0].chosen, true);
    assert.equal(cells[0].label, 'Hello');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('shows the prefix and redo button at the continuation start and redoes from there', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = [messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      continueFrom: { round: 0, segment: 1 },
      rounds: [roundFixture({
        segments: [
          textSegment('Prefix ', { id: 'seg_prefix', tokens: [tokenFixture('Prefix', -0.1), tokenFixture(' ', -0.1)] }),
          reasoningSegment('Continue thought.', {
            id: 'seg_think',
            tokens: [tokenFixture('Continue', -0.1), tokenFixture(' thought.', -0.1)]
          }),
          textSegment('more.', { id: 'seg_more', tokens: [tokenFixture('more', -0.1, [{ token: 'more', logprob: -0.1 }, { token: 'less', logprob: -1 }]), tokenFixture('.', -0.1)] })
        ]
      })]
    })]
  })];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });
  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = panelView(panel);
    assert.equal(view.hasPrefix, true);
    assert.equal(view.tokens.length, 4);
    assert.equal(view.tokens[0].prefix, true);
    assert.equal(view.tokens[1].prefix, true);
    assert.equal(view.tokens[2].prefix, false);
    assert.equal(view.firstTokenIndex, 2);
    assert.equal(view.canRedo, true);
    panel.methods.select.call(view, 0);
    assert.equal(view.selectedToken.prefix, true);
    assert.equal(view.canApply, false);

    const calls = [];
    app.continueMessage = async (...args) => {
      calls.push(args);
    };
    await view.redo();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 0);
    assert.deepEqual(calls[0][1], {
      source: 'logprobs-redo',
      cut: { round: 0, segment: 1 }
    });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps the rerolled replacement token selectable in the new swipe', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = [messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      continueFrom: { round: 0, segment: 1 },
      parent: {
        swipeId: 'sw_parent',
        cut: { round: 0, segment: 0, charOffset: 5, tokenIndex: 1, replacementToken: ' verdict' }
      },
      rounds: [roundFixture({
        segments: [textSegment('Final verdict', {
          tokens: [
            tokenFixture('Final', -0.1),
            tokenFixture(' verdict', -0.4, [
              { token: ' answer', logprob: -0.2 },
              { token: ' verdict', logprob: -0.4 }
            ])
          ]
        })]
      })]
    })]
  })];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });
  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = panelView(panel);
    assert.equal(view.tokens.length, 2);
    assert.equal(view.tokens[0].prefix, true);
    assert.equal(view.tokens[0].replacement, false);
    assert.equal(view.tokens[1].prefix, true);
    assert.equal(view.tokens[1].replacement, true);
    panel.methods.select.call(view, 1);
    assert.equal(view.selectedToken.token, ' verdict');
    assert.equal(view.canApply, true);
    const cells = panel.computed.cells.call(view);
    assert.equal(cells.some(cell => cell.token === ' answer' && !cell.others), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('chooses a logprobs alternative through the core continuation API', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const alternatives = [
    { token: 'Ephemeral', logprob: -0.1 },
    { token: 'The', logprob: -1.5 }
  ];
  app.messages = [messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{
        segments: [textSegment('Ephemeral.', {
          tokens: [
            tokenFixture('Ephemeral', -0.1, alternatives),
            tokenFixture('.', -0.01, [{ token: '.', logprob: -0.01 }])
          ]
        })]
      }]
    })]
  })];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages });
    const calls = [];
    app.continueMessage = async (...args) => {
      calls.push(args);
    };
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = panelView(panel);
    panel.methods.select.call(view, 0);
    const replacement = panel.computed.cells.call(view).find(cell => !cell.chosen && !cell.others);
    assert.equal(replacement.token, 'The');
    assert.equal(view.canApply, true);

    await view.choose(replacement);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 0);
    assert.equal(calls[0][1].source, 'logprobs');
    assert.deepEqual(calls[0][1].tokenReroll, {
      roundIndex: 0,
      segmentIndex: 0,
      tokenIndex: 0,
      replacementToken: { token: 'The', logprob: -1.5 }
    });
    assert.equal(messageDisplayText(app.messages[0]), 'Ephemeral.');
    assert.equal(activeSwipeOf(app.messages[0]).rounds[0].segments[0].raw, 'Ephemeral.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

function toolCallMessageFixture() {
  const before = 'Sure — greetings! Rolling now:';
  const after = 'And... a 15. What next?';
  const tokensBefore = [
    tokenFixture('Sure', -0.1, [{ token: 'Sure', logprob: -0.1 }, { token: 'Okay', logprob: -1.1 }]),
    tokenFixture(' — greetings! Rolling now:', -0.2)
  ];
  const tokensAfter = [
    tokenFixture('And...', -0.2, [{ token: 'And...', logprob: -0.2 }, { token: 'Well...', logprob: -1.4 }]),
    tokenFixture(' a 15.', -0.3),
    tokenFixture(' What next?', -0.2)
  ];
  return {
    before,
    after,
    message: messageFixture({
      id: 'msg_tool',
      swipes: [swipeFixture({
        id: 'sw_tool',
        speaker: { id: 'iris', name: 'Iris' },
        createdAt: 's0',
        rounds: [
          {
            segments: [
              reasoningSegment('Old reasoning.'),
              textSegment(before, { tokens: tokensBefore })
            ],
            tools: [toolFixture({
              callId: 'call_1',
              name: 'roll',
              arguments: '{"roll":"1d20"}',
              result: '15',
              display: 'Rolled 15'
            })]
          },
          {
            segments: [
              reasoningSegment('More reasoning.'),
              textSegment(after, { tokens: tokensAfter })
            ]
          }
        ]
      })]
    })
  };
}

async function chooseToolToken({ tokenText, replacementToken }) {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: ' then.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const fixture = toolCallMessageFixture();
  app.messages = [fixture.message];
  const logprobs = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });
  try {
    logprobs.api.events.emit('chatOpened', { messages: app.messages });
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = panelView(panel);
    const tokenIndex = view.tokens.findIndex(token => !token.tool && token.token === tokenText);
    assert.ok(tokenIndex >= 0);
    panel.methods.select.call(view, tokenIndex);
    const replacement = panel.computed.cells.call(view).find(cell => cell.token === replacementToken);
    assert.ok(replacement);
    await view.choose(replacement);
    await harness.settle();
    return {
      app,
      fixture,
      request: harness.request('POST', '/api/generate')
    };
  } finally {
    await logprobs.close();
    await harness.dispose();
  }
}

test('shows native tool calls as placeholder entries between token runs', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const fixture = toolCallMessageFixture();
  app.messages = [fixture.message];
  const logprobs = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });
  try {
    logprobs.api.events.emit('chatOpened', { messages: app.messages });
    const panel = sidebarTabs.find(tab => tab.id === 'logprobs').component;
    const view = panelView(panel);
    assert.deepEqual(view.tokens.map(token => (token.tool ? 'tool:' + token.name : token.token)), [
      'Sure',
      ' — greetings! Rolling now:',
      'tool:roll',
      'And...',
      ' a 15.',
      ' What next?'
    ]);
    const toolIndex = view.tokens.findIndex(token => token.tool);
    assert.equal(view.tokens[toolIndex].callId, 'call_1');
    panel.methods.select.call(view, toolIndex);
    assert.equal(view.selectedToken, null);
  } finally {
    await logprobs.close();
    await harness.dispose();
  }
});

test('replacing a logprobs token before a tool call drops the old tool round', async () => {
  const { app, fixture, request } = await chooseToolToken({ tokenText: 'Sure', replacementToken: 'Okay' });
  assert.ok(request);
  assert.ok(request.json.messages.some(message => message.role === 'assistant' && message.content === 'Okay'));
  assert.equal(request.json.messages.some(message => message.role === 'tool'), false);
  assert.equal(request.json.messages.some(message => Array.isArray(message.tool_calls)), false);
  assert.equal(request.json.messages.some(message => typeof message.content === 'string' && message.content.includes('Rolling now')), false);
  const message = app.messages[0];
  assert.equal(message.swipes.length, 2);
  assert.equal(messageDisplayText(message), 'Okay then.');
  assert.equal(messageDisplayText(message).includes(fixture.after), false);
});

test('replacing a logprobs token after a tool call keeps the tool round and cuts only the trailing text', async () => {
  const { app, fixture, request } = await chooseToolToken({ tokenText: 'And...', replacementToken: 'Well...' });
  assert.ok(request);
  const messages = request.json.messages;
  const assistantTool = messages.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
  assert.ok(assistantTool);
  assert.equal(assistantTool.content, fixture.before);
  assert.equal(assistantTool.tool_calls[0].function.name, 'roll');
  assert.ok(messages.some(message => message.role === 'tool' && message.content === '15'));
  assert.ok(messages.some(message => message.role === 'assistant' && message.content === 'Well...'));
  assert.equal(messages.some(message => typeof message.content === 'string' && (
    message.content.includes('And...') || message.content.includes('What next?')
  )), false);
  const message = app.messages[0];
  assert.equal(messageDisplayText(message), `${fixture.before}Well... then.`);
  assert.equal(messageDisplayText(message).includes(fixture.after), false);
});

function logprobsTabVisibilityFixture() {
  const withTokens = messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{
        segments: [textSegment('Hello!', { tokens: [tokenFixture('Hello', -0.1), tokenFixture('!', -0.1)] })]
      }]
    })]
  });
  const withoutTokens = messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{ segments: [textSegment('Hello!')] }]
    })]
  });
  return { withTokens, withoutTokens };
}

test('starts hidden on page load without logprobs and appears once tokens exist', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const { withTokens, withoutTokens } = logprobsTabVisibilityFixture();
  app.messages = [withoutTokens];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    const tab = sidebarTabs.find(item => item.id === 'logprobs');
    handle.api.events.emit('chatOpened', { messages: app.messages });
    assert.equal(tab.when(), false);

    handle.api.events.emit('chatOpened', { messages: [withTokens] });
    assert.equal(tab.when(), true);
    assert.match(tab.component.template, /No logprobs recorded\./);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps the window open across chat switches and hides it only after a reply without logprobs', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const { withTokens, withoutTokens } = logprobsTabVisibilityFixture();
  app.messages = [withTokens];
  const handle = await setupExtension(harness, 'logprobs', { name: 'Logprobs' });

  try {
    const tab = sidebarTabs.find(item => item.id === 'logprobs');
    handle.api.events.emit('chatOpened', { messages: app.messages });
    assert.equal(tab.when(), true);

    app.selectedChat = null;
    handle.api.events.emit('chatClosed', {});
    assert.equal(tab.when(), false);

    app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'other' };
    handle.api.events.emit('chatOpened', { messages: [withoutTokens] });
    assert.equal(tab.when(), true);

    handle.api.events.emit('messagesChanged', {
      source: 'user-message',
      messages: [withoutTokens, userMessageFixture()]
    });
    assert.equal(tab.when(), true);

    handle.api.events.emit('messagesChanged', {
      source: 'assistant-message',
      messages: [withoutTokens, userMessageFixture(), withoutTokens]
    });
    assert.equal(tab.when(), false);

    handle.api.events.emit('chatOpened', { messages: [withTokens] });
    assert.equal(tab.when(), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
