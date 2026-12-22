import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import {
  actionButtons,
  anchorItems,
  contextBlocks,
  contextPrompts,
  settingsPanels
} from '../../../public/extension-core/registry.js';
import { messageDisplayText, swipeExtensionValue } from '../../../public/message-view.js';
import { messageFixture, roundFixture, swipeFixture, textSegment,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';
import { parseGeneratedSuggestions, parseInlineSuggestions, parseStandaloneSuggestions, stripSuggestions } from '../suggestions.js';

test('parses inline suggestions and removes the tagged block', () => {
  const text = 'Hello there.\n\n<suggestions>\n- tell him to shut up\n2. search for the hidden entrance\n"pack your things"\n</suggestions>';
  const parsed = parseInlineSuggestions(text);
  assert.equal(parsed.found, true);
  assert.deepEqual(parsed.suggestions, ['tell him to shut up', 'search for the hidden entrance', 'pack your things']);
  assert.equal(parsed.cleaned, 'Hello there.');
  assert.equal(stripSuggestions(text), 'Hello there.');

  const missing = parseInlineSuggestions('Just a reply.');
  assert.equal(missing.found, false);
  assert.deepEqual(missing.suggestions, []);
  assert.equal(missing.cleaned, 'Just a reply.');
});

test('parses suggestions split across continuation output without restoring completed prefix tags', () => {
  const completedPrefix = 'Hello.<suggestions>\n- old\n</suggestions> more ';
  const ignored = parseGeneratedSuggestions(`${completedPrefix}tail`, 'tail');
  assert.equal(ignored.found, false);
  assert.deepEqual(ignored.suggestions, []);

  const openPrefix = 'Hello.\n<suggestions>\n- run';
  const generated = '\n- hide\n</suggestions>';
  const parsed = parseGeneratedSuggestions(`${openPrefix}${generated}`, generated);
  assert.equal(parsed.found, true);
  assert.deepEqual(parsed.suggestions, ['run', 'hide']);
});

test('accepts every suggestion the model returns', () => {
  const lines = Array.from({ length: 12 }, (_, index) => `- direction ${index + 1}`).join('\n');
  assert.deepEqual(parseStandaloneSuggestions(lines), Array.from({ length: 12 }, (_, index) => `direction ${index + 1}`));
  assert.deepEqual(parseStandaloneSuggestions('<suggestions>\n- one\n- two\n</suggestions>'), ['one', 'two']);
});

test('registers autosuggest prompt, pills, button, and settings', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    textMessageFixture('Hi', { name: 'Reader', role: 'user' }),
    textMessageFixture('Hello.', { speaker: { name: 'Iris' } })
  ];
  const handle = await setupExtension(harness, 'autosuggest', { name: 'Autosuggest' });

  try {
    handle.api.events.emit('chatOpened', { messages: app.messages, chat: app.chatInfo() });
    assert.deepEqual(actionButtons.map(item => item.id), ['autosuggest.button']);
    assert.equal(actionButtons[0].scope, 'last');
    assert.equal(actionButtons[0].defaultPlacement, 'chatboxMenu');
    assert.equal(actionButtons[0].when({ message: app.messages[1], index: 1, area: 'message' }), true);
    assert.equal(actionButtons[0].when({ message: app.messages[0], index: 0, area: 'message' }), false);

    assert.deepEqual(anchorItems.map(item => [item.id, item.anchor]), [
      ['autosuggest.pills', 'message.body.after'],
      ['autosuggest.streaming', 'chat.messages.after']
    ]);
    assert.equal(anchorItems[0].when({ message: app.messages[1], index: 1 }), true);
    assert.equal(anchorItems[0].when({ message: app.messages[0], index: 0 }), false);

    app.messages.push(textMessageFixture('Again', { name: 'Reader', role: 'user' }));
    handle.api.events.emit('messagesChanged', {
      source: 'user-message',
      messages: app.messages,
      chat: app.chatInfo()
    });
    assert.equal(anchorItems[0].when({ message: app.messages[1], index: 1 }), false);
    assert.equal(actionButtons[0].when({ message: app.messages[1], index: 1, area: 'message' }), true);

    assert.equal(settingsPanels[0].id, 'extension:autosuggest');
    assert.deepEqual(settingsPanels[0].fields.map(field => field.path), ['autoRequest', 'count', 'clickAction', 'showSeparateReasoning']);
    const stored = settingsPanels[0].settings.applied;
    assert.equal(stored.autoRequest, true);
    assert.equal(stored.count, 4);
    assert.equal(stored.clickAction, 'none');
    assert.equal(stored.showSeparateReasoning, false);

    assert.equal(contextPrompts.length, 3);
    const instructions = contextPrompts.find(item => item.id === 'autosuggest.instructions');
    assert.equal(instructions.label, 'Autosuggest instructions');
    assert.equal(instructions.inline, true);
    assert.equal(instructions.append, false);
    assert.equal(instructions.include({ mode: 'generation' }), true);
    assert.equal(instructions.include({ mode: 'swipe' }), false);
    assert.equal(instructions.include({ mode: 'impersonate' }), true);
    assert.equal(instructions.include({ mode: 'inspect' }), false);
    assert.match(instructions.text, /<suggestions>/);

    const directions = contextPrompts.find(item => item.id === 'autosuggest.directions');
    assert.equal(directions.label, 'Autosuggest directions');
    assert.equal(directions.hideRole, true);
    assert.equal(directions.append, false);
    assert.equal(directions.inline, false);
    assert.match(directions.text, /Do not continue the roleplay/);

    const impersonate = contextPrompts.find(item => item.id === 'autosuggest.impersonate');
    assert.equal(impersonate.label, 'Impersonate with direction');
    assert.equal(impersonate.role, 'user');
    assert.equal(impersonate.append, false);

    assert.equal(contextBlocks.length, 1);
    const nudge = contextBlocks[0];
    assert.equal(nudge.id, 'autosuggest.nudge');
    assert.equal(nudge.label, 'Autosuggest nudge');
    assert.equal(nudge.role, 'system');
    assert.equal(nudge.place, 'beforeInput');
    assert.equal(nudge.removable, false);
    assert.deepEqual([...nudge.modes], ['generation']);
    assert.match(nudge.text, /\{\{getopt::autosuggest\.count\}\}/);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps autosuggest instructions at the top for direction replies', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    textMessageFixture('Hi', { name: 'Reader', role: 'user' }),
    textMessageFixture('Hello.', { speaker: { name: 'Iris' } })
  ];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });

  try {
    app.ensureContextPrompts(app.contextDoc);
    const generation = await app.assemblePrompt({ mode: 'generation' });
    const impersonate = await app.assemblePrompt({ mode: 'impersonate' });
    const instructions = contextPrompts.find(item => item.id === 'autosuggest.instructions');

    const generationIndex = generation.messages.findIndex(message => String(message.content).includes('Suggestions are short optional directions'));
    const impersonateIndex = impersonate.messages.findIndex(message => String(message.content).includes('Suggestions are short optional directions'));
    assert.equal(generationIndex, 0);
    assert.equal(impersonateIndex, 0);
    assert.deepEqual(generation.messages[0], impersonate.messages[0]);
    assert.equal(instructions.inline, true);
    assert.equal(instructions.append, false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('stores inline suggestions and strips the tag from the swipe', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });

  try {
    const tagged = `Hello there.
<suggestions>
- run
- hide
</suggestions>`;
    handle.api.events.emit('generationStarted', { targetIndex: null, continuation: false });
    handle.api.events.emit('streamDelta', { text: tagged });
    app.messages = [textMessageFixture(tagged, { speaker: { name: 'Iris' }, createdAt: 'now' })];
    handle.api.events.emit('messagesChanged', {
      source: 'assistant-message',
      messages: app.messages,
      chat: app.chatInfo()
    });
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    await harness.settle();
    await harness.settle();

    assert.equal(messageDisplayText(app.messages[0]), 'Hello there.');
    assert.deepEqual(swipeExtensionValue(app.messages[0], 'autosuggest'), ['run', 'hide']);
    assert.equal(app.messages[0].swipes[0].rounds[0].segments.map(segment => segment.raw).join(''), 'Hello there.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('drops legacy suggestion tags and keeps hidden message tags', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const raw = '<emotion>joy</emotion>Hello.<suggestions>\n- run\n</suggestions>';
  const emotionEnd = raw.indexOf('</emotion>') + '</emotion>'.length;
  app.messages = [messageFixture({
    swipes: [swipeFixture({
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({
        segments: [textSegment(raw, { id: 'seg_fallback' })],
        inlineExecutions: [{
          id: 'ie_fallback_emotion',
          name: 'emotion',
          arguments: { emotion: 'joy' },
          anchor: { start: { segmentId: 'seg_fallback', offset: 0 }, end: { segmentId: 'seg_fallback', offset: emotionEnd } },
          stripFromDisplay: true,
          stripFromHistory: true
        }]
      })]
    })]
  })];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });
  try {
    handle.api.events.emit('generationStarted', { targetIndex: 0, continuation: false });
    handle.api.events.emit('messagesChanged', {
      source: 'assistant-message',
      messages: app.messages,
      chat: app.chatInfo()
    });
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    await harness.settle();
    await harness.settle();

    const swipe = app.messages[0].swipes[0];
    assert.equal(swipe.rounds[0].segments.map(segment => segment.raw).join(''), '<emotion>joy</emotion>Hello.');
    assert.deepEqual(swipe.extensions.autosuggest, ['run']);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('skips suggestions when the generation was stopped', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const tagged = `Hello there.
<suggestions>
- run
- hide
</suggestions>`;
  app.messages = [textMessageFixture(tagged, { speaker: { name: 'Iris' }, createdAt: 'now' })];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });

  try {
    handle.api.events.emit('generationStarted', { targetIndex: null, continuation: false });
    handle.api.events.emit('messagesChanged', {
      source: 'assistant-message',
      messages: app.messages,
      chat: app.chatInfo()
    });
    handle.api.events.emit('generationCanceled', { chat: app.chatInfo() });
    await harness.settle();
    await harness.settle();

    assert.equal(messageDisplayText(app.messages[0]), tagged);
    assert.equal(swipeExtensionValue(app.messages[0], 'autosuggest'), undefined);
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 0);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('exposes chat send to extensions', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'autosuggest', { name: 'Autosuggest' });

  try {
    assert.throws(() => handle.api.chat.send(''), /Message text is required/);
    await assert.rejects(handle.api.chat.send('Hello'), /No chat is open/);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('emits composerChanged when the draft changes', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'autosuggest', { name: 'Autosuggest' });
  const changes = [];
  const off = handle.api.events.on('composerChanged', payload => changes.push(payload.text));

  try {
    harness.app.draftMessage = 'Hello';
    await harness.settle();
    harness.app.draftMessage = '';
    await harness.settle();
    assert.deepEqual(changes, ['Hello', '']);
  } finally {
    off();
    await handle.close();
    await harness.dispose();
  }
});

test('dismisses suggestions from the message pill area', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const message = messageFixture({
    id: 'msg_dismiss',
    swipes: [swipeFixture({
      id: 'sw_dismiss',
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_dismiss' })] })],
      extensions: { autosuggest: ['run', 'hide'] }
    })]
  });
  app.messages = [message];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });
  try {
    handle.api.events.emit('chatOpened', { messages: app.messages, chat: app.chatInfo() });
    const pills = anchorItems.find(item => item.id === 'autosuggest.pills').component;
    assert.match(pills.template, /Dismiss suggestions/);
    await pills.methods.dismiss.call({ index: 0, disabled: false });
    await harness.settle();
    assert.equal(swipeExtensionValue(app.messages[0], 'autosuggest'), undefined);
    assert.equal(messageDisplayText(app.messages[0]), 'Hello.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('leaves replies without suggestions alone when automatic requests are off', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Hello.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [textMessageFixture('Hi', { name: 'Reader', role: 'user' })];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: false }
  });

  try {
    await app.generateReply();
    await harness.settle();

    assert.equal(harness.requests('POST', '/api/generate').length, 1);
    assert.equal(messageDisplayText(app.messages.at(-1)), 'Hello.');
    assert.equal(swipeExtensionValue(app.messages.at(-1), 'autosuggest'), undefined);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('waits for separate suggestions before later generationFinished hooks', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'delta', text: 'Hello.' },
        { type: 'done', finishReason: 'stop' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: '- run\n- hide' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [textMessageFixture('Hi', { name: 'Reader', role: 'user' })];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoRequest: true }
  });
  let observed = null;
  const off = handle.api.events.on('generationFinished', () => {
    const last = app.messages[app.messages.length - 1];
    observed = {
      text: messageDisplayText(last),
      suggestions: swipeExtensionValue(last, 'autosuggest'),
      busy: handle.api.activity.isBusy()
    };
  });

  try {
    await app.generateReply();
    await harness.settle();

    assert.equal(round, 2);
    assert.equal(observed.text, 'Hello.');
    assert.deepEqual([...observed.suggestions], ['run', 'hide']);
    assert.equal(observed.busy, false);
  } finally {
    off();
    await handle.close();
    await harness.dispose();
  }
});
