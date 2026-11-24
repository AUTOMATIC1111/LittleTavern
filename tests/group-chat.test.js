import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPromptWithSegments } from '../public/prompt.js';
import { createDefaultContext, EMPTY_CONTINUATION_PROMPT } from '../public/context.js';
import {
  registerSpeakerTool,
  resolveSpeaker,
  setSpeakerParticipants,
  speakerChain,
  speakerSegments,
  speakerToolSchema,
  splitTextOnSpeaker
} from '../public/group-chat.js';
import { visibleInlineToolText } from '../public/inline-tools.js';
import { MarkdownStreamParser } from '../public/parser.js';
import { registeredTools } from '../public/extension-core/tools.js';
import { createAppHarness } from './support/app-harness.js';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { actionButtons, messageBodyRenderers } from '../public/extension-core/registry.js';

const participants = [
  { id: 'alice', name: 'Alice' },
  { id: 'bob', name: 'Bob' },
  { id: 'cara', name: 'Cara' }
];

test('resolves speaker names with normalization and typo tolerance', () => {
  assert.deepEqual(resolveSpeaker('Bob', participants), { id: 'bob', name: 'Bob', raw: 'Bob' });
  assert.equal(resolveSpeaker('bbo', participants).id, 'bob');
  assert.equal(resolveSpeaker('Cara', participants).id, 'cara');
  assert.equal(resolveSpeaker('Unknown', participants).id, '');
});

test('registers the speaker tool with resolved participant data', async () => {
  const unregister = registerSpeakerTool();
  try {
    setSpeakerParticipants(participants);
    const tool = registeredTools.find(item => item.name === 'speaker');
    assert.ok(tool);
    const output = await tool.execute({ name: 'bbo' });
    assert.equal(output.display, '');
    assert.deepEqual(output.data, { id: 'bob', name: 'Bob', raw: 'bbo' });
  } finally {
    unregister();
    setSpeakerParticipants([]);
  }
});

test('keeps the last speaker across user messages', () => {
  const messages = [
    { name: 'Bob', is_user: false, mes: '<speaker>Bob</speaker> Hello.' },
    { name: 'User', is_user: true, mes: 'Hi.' },
    { name: 'Bob', is_user: false, mes: 'Still me.' }
  ];
  const chain = speakerChain(messages, { participants });
  assert.equal(chain[0].end.name, 'Bob');
  assert.equal(chain[1].active.name, 'Bob');
  assert.equal(chain[2].start.name, 'Bob');
  assert.equal(chain[2].end.name, 'Bob');
});

test('lets a speaker tag change the speaker inside a message', () => {
  const message = {
    name: 'Alice',
    is_user: false,
    mes: '<speaker>Alice</speaker> One. <speaker>Bob</speaker> Two.'
  };
  const parts = splitTextOnSpeaker(message.mes);
  const segments = speakerSegments(parts, participants[0], participants);
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
  assert.deepEqual(segments.map(segment => segment.parts.map(part => part.text).join('')), ['One.', 'Two.']);
});

test('cleans whitespace around speaker tags for display', () => {
  const tools = new Map([['speaker', speakerToolSchema]]);
  assert.equal(visibleInlineToolText('Hello\n\n<speaker>Bob</speaker>\n\nWorld', tools), 'Hello\nWorld');
  assert.equal(visibleInlineToolText('\n\n<speaker>Bob</speaker>\n\nHello.', tools), 'Hello.');
  assert.equal(visibleInlineToolText('One.<speaker>Bob</speaker>Two.', tools), 'One.\nTwo.');
});

test('merges repeated speakers and drops whitespace-only lead segments', () => {
  const parts = splitTextOnSpeaker('\n\n<speaker>Bob</speaker>\n\nHello.\n<speaker>Bob</speaker>\nAgain.');
  const segments = speakerSegments(parts, { id: 'bob', name: 'Bob' }, participants);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].speaker.name, 'Bob');
  assert.equal(segments[0].parts.map(part => part.text).join(''), 'Hello.\nAgain.');
});

test('builds group definitions and per-speaker character macros', () => {
  const messages = [
    { name: 'Bob', is_user: false, mes: '<speaker>Bob</speaker> Hello.' },
    { name: 'User', is_user: true, mes: 'Hi.' },
    { name: 'Bob', is_user: false, mes: '{{char}} waves.' }
  ];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', description: 'Bob is {{char}}.' }
    },
    chain: speakerChain(messages, { participants })
  };
  const built = buildPromptWithSegments(
    { name: 'Alice', description: 'The host.' },
    'Master',
    messages,
    null,
    { group }
  );
  const system = built.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
  assert.ok(system.includes('This is a group chat'));
  assert.ok(system.includes('Character: Bob'));
  assert.ok(system.includes('Bob is Bob.'));
    const assistant = built.messages[built.messages.length - 1];
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, 'Bob waves.');
});

test('splits a group app message into speaker segments', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: participants.map(participant => ({ ...participant }))
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null },
      bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null },
      cara: { id: 'cara', name: 'Cara', hasAvatar: false, avatarUrl: null }
    };
    app.messages = [{
      name: 'Alice',
      is_user: false,
      is_system: false,
      mes: '<speaker>Alice</speaker> One. <speaker>Bob</speaker> Two.'
    }];
    const segments = app.messageSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
    assert.equal(segments[0].isLast, false);
    assert.equal(segments[1].isLast, true);
    assert.deepEqual(app.messageSpeakerChain[0].end, { id: 'bob', name: 'Bob', raw: 'Bob' });
  } finally {
    await harness.dispose();
  }
});

test('reads speaker parts even when stored after their text tag', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null },
      bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }
    };
    app.messages = [{
      name: 'Bob',
      is_user: false,
      is_system: false,
      mes: '<speaker>Bob</speaker>Hello.',
      extra: {
        parts: [
          { type: 'text', text: '<speaker>Bob</speaker>Hello.' },
          { type: 'tool', inline: true, name: 'speaker', arguments: '{"name":"Bob"}' }
        ]
      }
    }];
    const segments = app.messageSegments(app.messages[0], 0);
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker.name, 'Bob');
    assert.equal(segments[0].parts.map(part => part.text).join(''), 'Hello.');
  } finally {
    await harness.dispose();
  }
});

test('ignores ghosted messages for speaker flow in prompts and rendering', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
  app.characterCard = { id: 'alice', name: 'Alice', description: 'The host.' };
  app.chatHeader = {
    chat_metadata: {
      group: {
        characters: [
          { id: 'alice', name: 'Alice' },
          { id: 'bob', name: 'Bob' }
        ]
      }
    }
  };
  app.groupCards = {
    alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null },
    bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }
  };
  app.messages = [
    { name: 'Alice', is_user: false, is_system: false, mes: '<speaker>Alice</speaker> One.' },
    { name: 'Bob', is_user: false, is_system: false, mes: '<speaker>Bob</speaker> Two.', extra: { ghosted: true } },
    { name: 'Master', is_user: true, is_system: false, mes: 'Hi.' },
    { name: 'Bob', is_user: false, is_system: false, mes: '{{char}} continues.' }
  ];
  const handle = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    const built = await app.assemblePrompt({ mode: 'generation' });
    const system = built.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    assert.ok(system.includes('Current speaker: Alice'));
    assert.ok(!system.includes('Current speaker: Bob'));
    assert.ok(!built.messages.some(message => message.content === 'Two.'));
    assert.ok(built.messages.some(message => message.content === 'Alice continues.'));
    assert.equal(app.messageSpeakerChain[3].start.name, 'Alice');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('adds a character through the group endpoint and merges greetings', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice/chats', () => ({ chats: [] }));
  env.route('GET', '/api/characters/alice', () => ({ character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, first_mes: 'Alice says hi.' } }));
  env.route('GET', '/api/characters/bob', () => ({ character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, first_mes: 'Bob says hi.' } }));
  env.route('POST', '/api/characters/alice/chats/tavern/group', () => ({
    header: {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        },
        integrity: 'r2'
      }
    },
    revision: 'r2',
    participant: { id: 'bob', name: 'Bob' },
    dummyName: 'tavern'
  }));
  let saved = null;
  env.route('PUT', '/api/characters/alice/chats/tavern', request => {
    saved = request.json;
    return { revision: 'r3' };
  });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = { chat_metadata: {} };
    app.groupAddMode = true;
    app.messages = [{
      name: 'Alice',
      is_user: false,
      is_system: false,
      mes: 'Alice says hi.',
      swipes: ['Alice says hi.'],
      swipe_id: 0,
      swipe_info: [{ extra: { speaker: { id: 'alice', name: 'Alice' } } }]
    }];
    await app.addGroupCharacter({ id: 'bob', name: 'Bob', hasCard: true, hasAvatar: false, avatarUrl: null });
    assert.equal(app.isGroupChat, true);
    assert.deepEqual(app.groupParticipants.map(item => item.id), ['alice', 'bob']);
    assert.equal(app.messages[0].swipes.length, 2);
    assert.deepEqual(app.messages[0].swipe_info[1].extra.speaker, { id: 'bob', name: 'Bob' });
    assert.equal(saved.messages[0].swipes.length, 2);
    assert.equal(app.chatRevision, 'r3');
  } finally {
    await harness.dispose();
  }
});


test('generates in a group with the current speaker and group definitions', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice/chats', () => ({ chats: [] }));
  env.route('GET', '/api/characters/alice', () => ({ character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, description: 'The host.' } }));
  env.route('GET', '/api/characters/bob', () => ({ character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, description: 'The guest.' } }));
  env.route('PUT', '/api/characters/alice/chats/tavern', () => ({ revision: 'r2' }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: '<speaker>Bob</speaker> Bob answers.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'alice', name: 'Alice', description: 'The host.' };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    };
    app.groupCards = {};
    app.messages = [
      { name: 'Bob', is_user: false, mes: '<speaker>Bob</speaker> Bob was here.' },
      { name: 'Master', is_user: true, mes: 'Hello.' }
    ];
    await app.generateReply();
    await harness.settle();
    assert.equal(app.error, '');
    assert.equal(app.messages.length, 3);
    assert.equal(app.messages[2].name, 'Bob');
    assert.equal(app.messages[2].mes, '<speaker>Bob</speaker> Bob answers.');
    const request = harness.request('POST', '/api/generate');
    const systemText = request.json.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    assert.ok(systemText.includes('This is a group chat'));
    assert.ok(systemText.includes('Character: Bob'));
    assert.ok(systemText.includes('Current speaker: Bob'));
  } finally {
    await harness.dispose();
  }
});

test('selecting a group participant auto-opens its group dummy chat', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({
    chats: [{
      name: 'group dummy',
      messageCount: 2,
      lastMessage: 'Hello.',
      groupRef: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    }]
  }));
  env.route('GET', '/api/characters/bob/chats/group%20dummy', () => ({
    header: {
      chat_metadata: {
        group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] }
      }
    },
    revision: 'r1',
    messages: [{ name: 'Alice', is_user: false, mes: 'Hello.' }],
    imageMetadata: {},
    warnings: []
  }));
  env.route('GET', '/api/characters/bob', () => ({
    character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, first_mes: 'Bob waves.' }
  }));
  env.route('GET', '/api/characters/alice', () => ({
    character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, first_mes: '' }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.user = { id: 'u1', name: 'Master' };
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.selectedChat = { characterId: 'alice', characterName: 'Alice', name: 'tavern' };
    app.chatHeader = { chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } } };
    app.messages = [{ name: 'Alice', is_user: false, mes: 'Hello.' }];
    await app.selectCharacter({ id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }, true);
    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.isGroupChat, true);
    assert.equal(app.selectedChat.name, 'group dummy');
    assert.equal(app.selectedChat.draft, undefined);
    assert.equal(app.selectedChat.groupSource.characterId, 'alice');
  } finally {
    await harness.dispose();
  }
});


test('edits a group opening message without turning its text into stored parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.chatHeader = {
    chat_metadata: {
      group: {
        characters: [
          { id: 'iris', name: 'Iris' },
          { id: 'bob', name: 'Bob' }
        ]
      }
    }
  };
  app.groupCards = {
    iris: { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null },
    bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }
  };
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    mes: 'Opening.',
    extra: {},
    swipes: ['Opening.'],
    swipe_id: 0,
    swipe_info: [{ extra: { speaker: { id: 'iris', name: 'Iris' } } }]
  }];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  try {
    const segment = app.messageSegments(app.messages[0], 0)[0];
    assert.equal(segment.message.extra.parts, undefined);
    assert.equal(segment.message.mes, 'Opening.');

    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 0 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    body.methods.onInput.call({ hasPart: false }, { target: { value: 'Edited opening.' } });
    edit.methods.save.call({ index: 0 });
    await harness.settle();
    await harness.settle();

    assert.equal(app.messages[0].mes, 'Edited opening.');
    assert.equal(app.messages[0].swipes[0], 'Edited opening.');
    assert.deepEqual(app.messages[0].swipe_info[0].extra.speaker, { id: 'iris', name: 'Iris' });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});


test('streaming speaker cleanup keeps the rendered text stable', async () => {
  const unregister = registerSpeakerTool();
  setSpeakerParticipants(participants);
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.resetStreamState();
    app.appendStreamingText('Hello\n\n');
    app.appendStreamingText('<speaker>Bob</speaker>');
    app.appendStreamingText('\n\nWorld');
    const part = app.streamingParts[0];
    const expected = new MarkdownStreamParser({
      images: app.uiSettings.allowImages,
      html: app.uiSettings.renderChatHtml,
      imageMetadata: app.remoteImageMetadata
    }).feed('Hello\nWorld');
    assert.deepEqual(part.blocks, expected.newHtmlLines);
    assert.equal(part.draft, expected.currentLineHtml);
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('streaming builds live speaker segments around hidden speaker parts', async () => {
  const unregister = registerSpeakerTool();
  setSpeakerParticipants(participants);
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null },
      bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }
    };
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.appendStreamingText('<speaker>Bob</speaker>');
    app.pushStreamingTool({
      type: 'tool',
      inline: true,
      hidden: true,
      callId: 'speaker-1',
      name: 'speaker',
      arguments: '{"name":"Bob"}'
    });
    app.appendStreamingText('Hello');
    app.appendStreamingText(' world');
    app.appendStreamingText('<speaker>Cara</speaker> Again.');
    app.pushStreamingTool({
      type: 'tool',
      inline: true,
      hidden: true,
      callId: 'speaker-2',
      name: 'speaker',
      arguments: '{"name":"Cara"}'
    });
    const segments = app.streamingSpeakerSegments;
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Bob', 'Cara']);
    assert.equal(segments[0].parts.filter(part => part.type === 'text').length, 1);
    assert.ok(segments[0].parts[0].draft.includes('Hello world'));
    assert.ok(segments[1].parts.some(part => part.type === 'text' && String(part.draft).includes('Again.')));
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('attributes text after a leading speaker tag to the new speaker while streaming', async () => {
  const unregister = registerSpeakerTool();
  setSpeakerParticipants(participants);
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null },
      bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }
    };
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.appendStreamingText('<speaker>Bob</speaker>Hello');
    app.pushStreamingTool({
      type: 'tool',
      inline: true,
      hidden: true,
      callId: 'speaker-1',
      name: 'speaker',
      arguments: '{"name":"Bob"}'
    });
    app.appendStreamingText(' world');
    const segments = app.streamingSpeakerSegments;
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker.name, 'Bob');
    assert.ok(segments[0].parts.some(part => part.type === 'text' && String(part.draft).includes('Hello world')));
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('uses live speaker segments while a swipe streams', async () => {
  const unregister = registerSpeakerTool();
  setSpeakerParticipants(participants);
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: participants.map(participant => ({ ...participant }))
        }
      }
    };
    app.groupCards = Object.fromEntries(participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }]));
    app.messages = [{
      name: 'Alice',
      is_user: false,
      is_system: false,
      mes: '<speaker>Alice</speaker>One. <speaker>Bob</speaker>Two.',
      swipes: ['<speaker>Alice</speaker>One. <speaker>Bob</speaker>Two.', 'Old swipe.'],
      swipe_id: 0,
      swipe_info: [{ extra: {} }, { extra: {} }]
    }];
    app.swipeTargetIndex = 0;
    app.resetStreamState();
    app.swipeTargetIndex = 0;
    app.draftStartSpeaker = { id: 'bob', name: 'Bob' };
    app.draftSpeaker = { id: 'bob', name: 'Bob' };
    app.appendStreamingText('<speaker>Cara</speaker>Three.');
    const segments = app.messageRenderSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Cara']);
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('uses renamed character names while resolving older speaker tags', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'alice', name: 'Alice', description: '' };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null },
      bob: { id: 'bob', name: 'Robert', hasAvatar: false, avatarUrl: null }
    };
    app.messages = [
      { name: 'Robert', is_user: false, is_system: false, mes: '<speaker>Bob</speaker> One.' },
      { name: 'Master', is_user: true, is_system: false, mes: 'Hi.' },
      { name: 'Robert', is_user: false, is_system: false, mes: '{{char}} continues.' }
    ];
    assert.equal(app.messageSpeakerChain[0].end.name, 'Robert');
    const segments = app.messageSegments(app.messages[0], 0);
    assert.equal(segments[0].speaker.name, 'Robert');
    const built = await app.assemblePrompt({ mode: 'generation' });
    const system = built.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    assert.ok(system.includes('Current speaker: Robert'));
    assert.ok(!system.includes('Current speaker: Bob'));
    assert.ok(built.messages.some(message => message.content === 'Robert continues.'));
  } finally {
    await harness.dispose();
  }
});

test('renders the group field with every character and the group character wrapper', () => {
  const messages = [{ name: 'Master', is_user: true, mes: 'Hi.' }];
  const cards = {
    alice: { id: 'alice', name: 'Alice', description: 'The host.' },
    bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
  };
  const group = {
    participants,
    primaryId: 'alice',
    cards,
    preamble: { role: 'system', text: 'Custom group instructions.' },
    characterMessage: { before: '<GC>', after: '</GC>', role: 'user' },
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    merge: 'off',
    systemMessage: { before: '<System>', after: '</System>' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: 'group', kind: 'field', enabled: true, role: 'user', field: 'group', before: '', after: '', label: '', text: '' },
      { id: 'description', kind: 'field', enabled: true, role: 'user', field: 'character.description', before: '', after: '', label: '', text: '' },
      { id: 'persona', kind: 'field', enabled: true, role: 'user', field: 'persona', before: '', after: '', label: '', text: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments({ name: 'Alice', description: 'The host.' }, 'Master', messages, null, { group, layout });
  const contents = built.messages.map(message => message.content);
  assert.ok(contents.includes('Custom group instructions.'));
  assert.ok(contents.includes('<GC>Character: Alice\nDescription: The host.</GC>'));
  assert.ok(contents.includes('<GC>Character: Bob\nDescription: The guest.</GC>'));
  const text = contents.join('\n');
  assert.equal((text.match(/Description: The host\./g) || []).length, 1);
});

test('falls back to the group field right before chat history when it is missing', () => {
  const messages = [{ name: 'Master', is_user: true, mes: 'Hi.' }];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
    },
    preamble: { role: 'system', text: 'Group instructions.' },
    characterMessage: { before: '', after: '', role: 'system' },
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    merge: 'off',
    systemMessage: { before: '<System>', after: '</System>' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: 'persona', kind: 'field', enabled: true, role: 'user', field: 'persona', before: '', after: '', label: '', text: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, layout });
  const contents = built.messages.map(message => message.content);
  const groupIndex = contents.indexOf('Group instructions.');
  const historyIndex = contents.indexOf('Hi.');
  assert.ok(groupIndex >= 0);
  assert.ok(historyIndex > groupIndex);
  assert.ok(contents.some(content => content.includes('Character: Alice')));
  assert.ok(contents.some(content => content.includes('Character: Bob')));
});

test('uses editable group prompt overrides and wrapper settings', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'alice', name: 'Alice', description: 'The host.' };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, description: 'The guest.' }
    };
    app.contextDoc = createDefaultContext();
    app.contextDoc.groupCharacterMessage = { before: '<GC>', after: '</GC>', role: 'user' };
    app.contextDoc.prompts.group_preamble = { enabled: true, role: 'system', text: 'Custom group: {{group}}.' };
    app.contextDoc.prompts.group_current_speaker = { enabled: true, role: 'system', text: 'Next speaker: {{speaker}}.' };
    app.messages = [
      { name: 'Bob', is_user: false, mes: '<speaker>Bob</speaker> Bob was here.' },
      { name: 'Master', is_user: true, mes: 'Hi.' }
    ];
    const built = await app.assemblePrompt({ mode: 'generation' });
    const text = built.messages.map(message => message.content).join('\n');
    assert.ok(text.includes('Custom group: Alice, Bob.'));
    assert.ok(text.includes('Next speaker: Bob.'));
    assert.ok(text.includes('<GC>Character: Alice'));
    assert.ok(text.includes('<GC>Character: Bob'));
  } finally {
    await harness.dispose();
  }
});


test('opens the portrait for a non-primary group speaker', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    const bob = { id: 'bob', name: 'Bob', hasAvatar: true, avatarUrl: '/bob.png' };
    app.toggleSpeakerPortrait(bob);
    assert.equal(app.portraitTarget, 'speaker');
    assert.equal(app.portraitOpen, true);
    assert.equal(app.portraitEntity.name, 'Bob');
    app.toggleSpeakerPortrait(bob);
    assert.equal(app.portraitOpen, false);
  } finally {
    await harness.dispose();
  }
});


test('empty reply after ghosting continues from the last visible message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'A real reply.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [
      { name: 'Master', is_user: true, is_system: false, mes: 'Hi.' },
      { name: 'Iris', is_user: false, is_system: false, mes: 'Hidden.', extra: { ghosted: true } }
    ];
    app.draftMessage = '';
    await app.sendMessage();
    await harness.settle();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.ok(!request.json.messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT));
    assert.ok(request.json.messages.some(message => message.role === 'user' && message.content === 'Hi.'));
  } finally {
    await harness.dispose();
  }
});


test('context view ignores ghosted messages when deciding continuation', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [
      { name: 'Master', is_user: true, is_system: false, mes: 'Hi.' },
      { name: 'Iris', is_user: false, is_system: false, mes: 'Hidden.', extra: { ghosted: true } },
      { name: 'Iris', is_user: false, is_system: false, mes: 'New reply.' }
    ];
    const context = await app.extensionBuildMessageContext(2);
    assert.ok(!context.messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT));
    assert.ok(context.messages.some(message => message.role === 'user' && message.content === 'Hi.'));
  } finally {
    await harness.dispose();
  }
});

test('opens a group dummy chat without switching away from the viewing participant', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats/group%20dummy', () => ({
    header: {
      chat_metadata: {
        group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] }
      }
    },
    revision: 'r1',
    messages: [{ name: 'Alice', is_user: false, mes: 'Hello.' }],
    imageMetadata: {},
    warnings: [],
    groupSource: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
  }));
  env.route('GET', '/api/characters/alice', () => ({
    character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, first_mes: '' }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.user = { id: 'u1', name: 'Master' };
    app.selectedCharacter = { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'bob', name: 'Bob', description: '' };
    await app.openChat({ name: 'group dummy' });
    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.selectedChat.name, 'group dummy');
    assert.equal(app.selectedChat.groupSource.characterId, 'alice');
    assert.equal(app.selectedChat.groupSource.chatName, 'tavern');
    assert.equal(app.isGroupChat, true);
    assert.equal(app.groupOwnerId, 'alice');
  } finally {
    await harness.dispose();
  }
});

test('removing the viewing participant switches to the group owner', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/characters/bob/chats/group%20dummy/group/bob/remove', () => ({
    header: {
      chat_metadata: {
        group: { characters: [{ id: 'alice', name: 'Alice' }] }
      }
    },
    revision: 'r2',
    removed: true
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.user = { id: 'u1', name: 'Master' };
    app.selectedCharacter = { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null };
    app.selectedChat = {
      characterId: 'bob',
      name: 'group dummy',
      groupSource: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    };
    app.chatHeader = {
      chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } }
    };
    let switched = null;
    app.characterById = async id => (id === 'alice'
      ? { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null }
      : null);
    app.selectCharacter = async (character, openFirst, options) => {
      switched = { characterId: character.id, openFirst, options };
    };

    await app.removeGroupCharacter({ id: 'bob', name: 'Bob' });

    assert.deepEqual(switched, {
      characterId: 'alice',
      openFirst: false,
      options: { chatName: 'tavern', keepEmpty: true }
    });
  } finally {
    await harness.dispose();
  }
});

test('the group owner cannot remove itself through the participant action', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.selectedChat = { characterId: 'alice', name: 'tavern' };
    let switched = false;
    app.selectCharacter = async () => { switched = true; };
    await app.removeGroupCharacter({ id: 'alice', name: 'Alice' });
    assert.equal(switched, false);
    assert.equal(harness.env.requests.length, 0);
  } finally {
    await harness.dispose();
  }
});
