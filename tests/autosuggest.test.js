import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import {
  actionButtons,
  anchorItems,
  contextPrompts,
  settingsPanels,
  swipeExtraKeys
} from '../public/extension-core/registry.js';
import { parseInlineSuggestions, parseStandaloneSuggestions, stripSuggestions } from '../extensions/autosuggest/suggestions.js';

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
    { name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }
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

    app.messages.push({ name: 'Reader', is_user: true, is_system: false, mes: 'Again', extra: {} });
    handle.api.events.emit('messagesChanged', {
      source: 'user-message',
      messages: app.messages,
      chat: app.chatInfo()
    });
    assert.equal(anchorItems[0].when({ message: app.messages[1], index: 1 }), false);
    assert.equal(actionButtons[0].when({ message: app.messages[1], index: 1, area: 'message' }), true);

    assert.equal(swipeExtraKeys.has('autosuggest'), true);
    assert.equal(settingsPanels[0].id, 'extension:autosuggest');
    const panel = settingsPanels[0].component;
    assert.equal(panel.computed.mode.call({}), 'inline');
    assert.equal(panel.computed.clickAction.call({}), 'none');
    assert.equal(panel.computed.showReasoning.call({}), false);

    assert.equal(contextPrompts.length, 2);
    const prompt = contextPrompts.find(item => item.id === 'autosuggest.prompt');
    assert.equal(prompt.hideRole, true);
    assert.equal(prompt.append, true);
    assert.equal(prompt.include({ mode: 'generation' }), true);
    assert.equal(prompt.include({ mode: 'swipe' }), true);
    assert.equal(prompt.include({ mode: 'impersonate' }), false);
    assert.equal(prompt.include({ mode: 'inspect' }), false);
    const direction = contextPrompts.find(item => item.id === 'autosuggest.impersonate');
    assert.equal(direction.label, 'Impersonate with direction');
    assert.equal(direction.role, 'user');
    assert.equal(direction.append, false);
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
    storage: { autoMode: 'inline' }
  });

  try {
    const tagged = `Hello there.
<suggestions>
- run
- hide
</suggestions>`;
    handle.api.events.emit('generationStarted', { targetIndex: null, continuation: false });
    handle.api.events.emit('streamDelta', { text: tagged });
    app.messages = [{
      name: 'Iris',
      is_user: false,
      is_system: false,
      send_date: 'now',
      mes: tagged,
      extra: {},
      swipes: [tagged],
      swipe_id: 0,
      swipe_info: [{ extra: {} }]
    }];
    handle.api.events.emit('messagesChanged', {
      source: 'assistant-message',
      messages: app.messages,
      chat: app.chatInfo()
    });
    handle.api.events.emit('generationFinished', { chat: app.chatInfo() });
    await harness.settle();
    await harness.settle();

    assert.equal(app.messages[0].mes, 'Hello there.');
    assert.deepEqual([...app.messages[0].extra.autosuggest], ['run', 'hide']);
    assert.deepEqual([...app.messages[0].swipes], ['Hello there.']);
    assert.deepEqual([...app.messages[0].swipe_info[0].extra.autosuggest], ['run', 'hide']);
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
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 'now',
    mes: tagged,
    extra: {},
    swipes: [tagged],
    swipe_id: 0,
    swipe_info: [{ extra: {} }]
  }];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoMode: 'inline' }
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

    assert.equal(app.messages[0].mes, tagged);
    assert.equal(app.messages[0].extra.autosuggest, undefined);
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
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const handle = await setupExtension(harness, 'autosuggest', {
    name: 'Autosuggest',
    storage: { autoMode: 'separate' }
  });
  let observed = null;
  const off = handle.api.events.on('generationFinished', () => {
    const last = app.messages[app.messages.length - 1];
    observed = {
      mes: last?.mes,
      suggestions: last?.extra?.autosuggest,
      busy: handle.api.activity.isBusy()
    };
  });

  try {
    await app.generateReply();
    await harness.settle();

    assert.equal(round, 2);
    assert.equal(observed.mes, 'Hello.');
    assert.deepEqual([...observed.suggestions], ['run', 'hide']);
    assert.equal(observed.busy, false);
  } finally {
    off();
    await handle.close();
    await harness.dispose();
  }
});
