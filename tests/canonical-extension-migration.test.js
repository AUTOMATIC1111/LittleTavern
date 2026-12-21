import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import {
  actionButtons,
  anchorItems,
  flushHandlers,
  messageBodyRenderers,
  rightSidebarTabs,
  shortcutHandlers
} from '../public/extension-core/registry.js';
import { createCanonicalUserMessage } from '../public/chat-messages.js';
import { createDefaultContext } from '../public/context.js';
import { messageDisplayText, swipeExtensionValue } from '../public/message-view.js';
import { deriveStats } from '../extensions/stats/history.js';
import {
  isNote,
  noteKey
} from '../extensions/notes/client.js';
import {
  messageFixture,
  roundFixture,
  textSegment
} from './support/message-fixtures.js';

test('canonical stats derive from inline and native execution records without extra parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    {
      type: 'delta',
      text: '<register_stat>{"emoji":"❤️","value":"5/5","description":"HP"}</register_stat> Fight. <set_stat>{"emoji":"❤️","value":"4/5"}</set_stat>'
    },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.toolsDraft = { 'register-stat': true, 'set-stat': true, 'get-stats': true, 'unregister-stat': true };
  app.messages = [createCanonicalUserMessage('Start.', { name: 'Master' })];
  const handle = await setupExtension(harness, 'stats', { name: 'Stats' });
  try {
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    const executions = message.swipes[0].rounds[0].inlineExecutions;
    assert.deepEqual(executions.map(item => item.name), ['register_stat', 'set_stat']);
    assert.equal(executions[0].display || executions[0].result, '❤️ 5/5 registered');
    assert.deepEqual(deriveStats(app.messages).snapshot, [{
      emoji: '❤️',
      value: '4/5',
      description: 'HP',
      svg: '',
      order: 0
    }]);

    const native = messageFixture({
      id: 'native_stats',
      swipes: [{
        id: 'custom_sw',
        rounds: [roundFixture({
          segments: [textSegment('Native.', { id: 'custom_seg' })],
          tools: [
            {
              callId: 'call_reg',
              name: 'register_stat',
              arguments: '{"emoji":"⭐","value":"2","description":"Level"}',
              result: '⭐ 2 registered'
            },
            {
              callId: 'call_set',
              name: 'set_stat',
              arguments: '{"emoji":"⭐","value":"3"}',
              result: '⭐ 3'
            }
          ]
        })]
      }]
    });
    assert.deepEqual(deriveStats([native]).snapshot, [{
      emoji: '⭐',
      value: '3',
      description: 'Level',
      svg: '',
      order: 0
    }]);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical end chat blocks sending from the tool record', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Farewell.<end_chat>The story has reached its end.</end_chat>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [createCanonicalUserMessage('Bye.', { name: 'Master' })];
  const handle = await setupExtension(harness, 'tool-endchat', { name: 'End Chat' });
  try {
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    assert.equal(messageDisplayText(message).trim(), 'Farewell.');
    assert.equal(app.chatBlocked, true);
    assert.match(app.chatBlocker.message, /The story has reached its end\./);
    assert.equal(handle.api.chat.blocker().id, 'tool-endchat.blocker');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical messagebox placeholder reads the tool record and clears for a user turn', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Last words.<set_messagebox_placeholder>Say your last words...</set_messagebox_placeholder>' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [createCanonicalUserMessage('Go on.', { name: 'Master' })];
  const handle = await setupExtension(harness, 'tool-messagebox-placeholder');
  try {
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    assert.equal(messageDisplayText(message).trim(), 'Last words.');
    assert.equal(app.composerPlaceholder, 'Say your last words...');

    app.messages = [...app.messages, createCanonicalUserMessage('Nothing left.', { name: 'Master' })];
    await harness.settle();
    assert.equal(app.composerPlaceholder, 'Message...');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical message ghost toggles the message extension and prompt filter', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    createCanonicalUserMessage('One.', { name: 'Master' }),
    messageFixture({
      id: 'ghost_msg',
      swipes: [{ id: 'ghost_sw', rounds: [roundFixture({ segments: [textSegment('Two.', { id: 'ghost_seg' })] })] }]
    })
  ];
  const handle = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    const handler = shortcutHandlers.get('message-ghost.ghost-last');
    assert.equal(handler.when(), true);
    await handler.run();
    await harness.settle();

    assert.deepEqual(app.messages[1].extensions['message-ghost'], { ghosted: true });
    assert.equal(app.messages[0].extensions, undefined);
    const transforms = (await import('../public/extension-core/registry.js')).promptTransforms;
    const transform = transforms.find(item => item.id === 'message-ghost.prompt');
    const filtered = transform.apply([{ role: 'user', text: 'One.', extensions: {} }, app.messages[1]]);
    assert.deepEqual(filtered.map(message => message.id || message.role), ['user']);

    await handler.run();
    await harness.settle();
    assert.equal(app.messages[1].extensions?.['message-ghost'], undefined);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical notes add, edit, style, hide from prompts, and delete note messages', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    messageFixture({
      id: 'assistant_msg',
      swipes: [{ id: 'assistant_sw', rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'assistant_seg' })] })] }]
    })
  ];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });
  try {
    const action = (await import('../public/extension-core/registry.js')).actionButtons.find(item => item.id === 'notes.add');
    await action.component.methods.add.call({ disabled: false });
    await harness.settle();

    assert.equal(app.messages.length, 2);
    const note = app.messages[1];
    assert.equal(isNote(note), true);
    assert.equal(note.role, 'user');
    assert.deepEqual(note.extensions.notes, { note: true, noteId: noteKey(note, 1) });
    assert.deepEqual(note.extensions['message-ghost'], { ghosted: true });
    assert.equal(rightSidebarTabs.find(item => item.id === 'notes.panel').when(), true);

    const editor = messageBodyRenderers.find(item => item.id === 'notes.body').component;
    const context = {
      message: note,
      index: 1,
      noteKey: noteKey(note, 1),
      sourceId: 1,
      $refs: { editor: { innerText: 'Remember the lantern.' } }
    };
    editor.methods.onInput.call(context);
    await flushHandlers.find(item => item.id === 'notes.flush').flush();
    await harness.settle();

    const edited = app.messages[1];
    assert.equal(edited.swipes[0].rounds[0].segments[0].raw, 'Remember the lantern.');
    assert.equal(edited.swipes[0].rounds[0].segments[0].edited, true);
    await editor.methods.chooseStyle.call({ noteKey: noteKey(edited, 1) }, 'Thermal Paper Receipt');
    await harness.settle();
    assert.equal(app.messages[1].extensions.notes.noteStyle, 'Thermal Paper Receipt');

    const transforms = (await import('../public/extension-core/registry.js')).promptTransforms;
    const filter = transforms.find(item => item.id === 'notes.prompt');
    assert.deepEqual(filter.apply(app.messages).map(message => message.id), ['assistant_msg']);

    await editor.methods.remove.call({ noteKey: noteKey(edited, 1), index: 1 });
    await harness.settle();
    assert.equal(app.messages.length, 1);
    assert.equal(rightSidebarTabs.find(item => item.id === 'notes.panel').when(), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical guidance stores message extension state and renders a context block', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.providers = [{ id: 'test', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'test';
  app.contextDoc = createDefaultContext();
  app.messages = [
    messageFixture({
      id: 'guide_assistant',
      swipes: [{ id: 'guide_sw', rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'guide_seg' })] })] }]
    }),
    createCanonicalUserMessage('Hi there.', { name: 'Master' })
  ];
  const handle = await setupExtension(harness, 'message-guidance', { name: 'Message guidance' });
  try {
    app.ensureContextBlocks(app.contextDoc);
    handle.api.events.emit('messagesChanged', {
      source: 'test',
      messages: app.messages,
      chat: app.chatInfo()
    });
    const toggle = (await import('../public/extension-core/registry.js')).actionButtons.find(item => item.id === 'message-guidance.toggle');
    const field = anchorItems.find(item => item.id === 'message-guidance.field.inline');
    assert.equal(toggle.when({ index: 1 }), true);
    assert.equal(field.when({ index: 0 }), true);
    toggle.component.methods.toggle.call({});
    field.component.methods.onInput.call({}, { target: { value: '  be bolder  ' } });
    await app.runExtensionFlushes();
    await harness.settle();

    assert.deepEqual(app.messages[0].extensions['message-guidance'], { guidance: 'be bolder' });
    const built = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(built.messages.at(-1).role, 'user');
    assert.match(built.messages.at(-1).content, /be bolder/);
    assert.ok(built.messages.some(message => message.content === 'Hi there.'));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('canonical strudel store metadata feeds chat sound rows without auto replay', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/extensions/strudel/setup', () => ({
    cardSounds: {},
    sounds: {
      sounds: [{
        id: 'builtin:bell',
        name: 'Bell',
        title: 'Bell',
        code: 'note("c4")',
        loop: false,
        category: '',
        source: 'builtin'
      }]
    }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'sound_msg',
    swipes: [{
      id: 'sound_sw',
      rounds: [roundFixture({
        segments: [textSegment('<playsound>Bell</playsound>', { id: 'sound_seg' })],
        inlineExecutions: [{
          id: 'sound_ie',
          name: 'playsound',
          arguments: { name: 'Bell' },
          anchor: { start: { segmentId: 'sound_seg', offset: 0 }, end: { segmentId: 'sound_seg', offset: 27 } },
          stripFromDisplay: true,
          data: {
            id: 'builtin:bell',
            name: 'Bell',
            title: 'Bell',
            loop: false,
            slot: 'effects',
            playId: 'playsound:call:builtin:bell'
          }
        }]
      })]
    }]
  })];
  const handle = await setupExtension(harness, 'strudel', { name: 'Strudel' });
  try {
    const panel = await handle.module.strudelSoundsTab.promise;
    panel.component.methods.setTab.call({}, 'chat');
    const sounds = panel.component.computed.listSounds.call({});
    assert.equal(sounds.length, 1);
    assert.equal(sounds[0].name, 'Bell');
    assert.equal(sounds[0].playId, 'playsound:call:builtin:bell');
    assert.equal(messageDisplayText(app.messages[0]), '');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('lorebook message action appears only when keyed entries were added', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/extensions/lorebooks/books', () => ({ books: [] }));
  let chatData = {};
  env.route('GET', '/api/characters/iris/chats/tavern/data', () => ({ data: chatData }));
  env.route('PATCH', '/api/characters/iris/chats/tavern/data', request => {
    chatData = { ...chatData, [request.json.key]: request.json.value };
    return { data: chatData };
  });
  let reply = 0;
  env.route('POST', '/api/generate', () => {
    reply += 1;
    return streamResponse([
      { type: 'delta', text: reply === 1 ? 'First.' : 'Second.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'lorebooks', { name: 'Lorebooks' });
  try {
    await harness.settle();
    app.messages = [createCanonicalUserMessage('Start.', { name: 'Master' })];
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const first = app.messages[1];
    assert.deepEqual(swipeExtensionValue(first, 'lorebooks'), { hasEntries: false });
    const button = actionButtons.find(item => item.id === 'lorebooks.message');
    assert.equal(button.when({ message: first, index: 1 }), false);

    app.characterCard.lorebook = {
      name: 'Iris lore',
      description: '',
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: false,
      enabled: true,
      entries: [{
        id: 1,
        name: 'Lantern',
        comment: '',
        keys: ['lantern'],
        secondaryKeys: [],
        content: 'The lantern glows.',
        enabled: true,
        constant: false,
        position: 'before_char',
        depth: 4,
        logic: 'and-any',
        caseSensitive: false,
        selective: false,
        insertionOrder: 0
      }]
    };
    app.messages.push(createCanonicalUserMessage('The lantern flickers.', { name: 'Master' }));
    await app.generateReply();
    await harness.settle();
    await harness.settle();

    const second = app.messages[3];
    assert.deepEqual(swipeExtensionValue(second, 'lorebooks'), { hasEntries: true });
    assert.equal(button.when({ message: second, index: 3 }), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('extensions share the canonical message api and event payloads', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'bridge_msg',
    activeSwipeId: 'bridge_sw',
    swipes: [{
      id: 'bridge_sw',
      rounds: [roundFixture({
        segments: [textSegment('Hello <emotion>joy</emotion> world', { id: 'bridge_seg', tokenize: true })],
        inlineExecutions: [{
          id: 'bridge_ie',
          name: 'emotion',
          arguments: { emotion: 'joy' },
          anchor: { start: { segmentId: 'bridge_seg', offset: 6 }, end: { segmentId: 'bridge_seg', offset: 28 } },
          stripFromDisplay: true,
          stripFromHistory: true
        }]
      })]
    }],
    extensions: {
      'message-ghost': { ghosted: false },
      notes: { note: true }
    }
  })];
  const handle = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    assert.equal('replace' in handle.api.messages, true);
    assert.equal('update' in handle.api.messages, true);
    assert.equal('preview' in handle.api.messages, true);
    assert.equal('view' in handle.api.messages, false);
    const publicMessages = handle.api.messages.get();
    assert.equal(publicMessages.length, 1);
    assert.equal(publicMessages[0].swipes[0].rounds[0].inlineExecutions[0].id, 'bridge_ie');

    let eventPayload = null;
    const offEvent = handle.api.events.on('messagesChanged', payload => {
      eventPayload = payload;
    });
    await handle.api.messages.update(0, { ...publicMessages[0], name: 'Renamed' }, { source: 'test' });
    await harness.settle();
    assert.ok(eventPayload);
    assert.equal(eventPayload.messages[0].name, 'Renamed');
    assert.equal(eventPayload.messages[0].swipes[0].rounds.length, 1);
    assert.equal('messageViews' in eventPayload, false);
    offEvent();
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
