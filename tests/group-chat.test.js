import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt as buildPromptCore, buildPromptWithSegments as buildPromptWithSegmentsCore } from '../public/prompt.js';
import { canonicalMessages,
  messageFixture,
  roundFixture,
  swipeFixture,
  swipeText,
  textSegment,
  textMessageFixture,
  toolFixture,
  userMessageFixture
} from './support/message-fixtures.js';

function buildPrompt(character, userName, messages, persona, options) {
  return buildPromptCore(character, userName, canonicalMessages(messages), persona, options);
}

function buildPromptWithSegments(character, userName, messages, persona, options) {
  return buildPromptWithSegmentsCore(character, userName, canonicalMessages(messages), persona, options);
}
import { createDefaultContext, EMPTY_CONTINUATION_PROMPT, GROUP_CHARACTERS_BLOCK_ID, GROUP_SPEAKER_BLOCK_ID, normalizeContextDocument } from '../public/context.js';
import {
  registerSpeakerTool,
  resolveSpeaker,
  setSpeakerParticipants,
  speakerChain as speakerChainCore,
  speakerSegments,
  speakerToolSchema,
  splitTextOnSpeaker
} from '../public/group-chat.js';
import { visibleInlineToolText } from '../public/inline-tools.js';
import { MarkdownStreamParser } from '../public/parser.js';
import { activeSwipeOf, messageDisplayText } from '../public/message-view.js';

const KEEP_MERGE = { adjacent: 'keep' };

function speakerChain(messages, options) {
  return speakerChainCore(canonicalMessages(messages), options);
}
import { registeredTools } from '../public/extension-core/tools.js';
import { createAppHarness } from './support/app-harness.js';
import { createBrowserEnvironment, jsonResponse, streamResponse } from './support/browser-environment.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import { actionButtons, messageBodyRenderers } from '../public/extension-core/registry.js';
import { readChatDraft, readLastChat, writeChatDraft, writeLastChat } from '../public/session-prefs.js';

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

test('resolves non-Latin speaker names and aliases', () => {
  assert.equal(resolveSpeaker('Вера', [{ id: 'vera', name: 'Вера' }]).id, 'vera');
  assert.equal(resolveSpeaker('小春', [{ id: 'haru', name: '小春' }]).id, 'haru');
  const aliases = [{ id: 'bob', name: 'Robert', aliases: ['Bob'] }];
  assert.equal(resolveSpeaker('Bob', aliases).id, 'bob');
  assert.equal(resolveSpeaker('Rovert', aliases).id, 'bob');
});

test('matches speaker names by whole tokens and rejects partial tokens', () => {
  assert.equal(resolveSpeaker('A', [{ id: 'bo', name: 'Bo' }]).id, '');
  assert.equal(resolveSpeaker('Narrator', [{ id: 'ra', name: 'Ra' }, { id: 'bob', name: 'Bob' }]).id, '');
  assert.equal(resolveSpeaker('Robot', [{ id: 'bo', name: 'Bo' }, { id: 'bob', name: 'Bob' }]).id, '');
  assert.equal(resolveSpeaker('O', [{ id: 'bob', name: 'Bob' }]).id, '');
  assert.equal(resolveSpeaker('Rob', [{ id: 'robert', name: 'Robert' }]).id, '');
  assert.equal(resolveSpeaker('Sir Robert', [{ id: 'robert', name: 'Robert' }]).id, 'robert');
  assert.equal(resolveSpeaker('Bob', [{ id: 'sirbob', name: 'Sir Bob' }]).id, 'sirbob');
  for (const name of ['Ben', 'Tom', 'Don', 'Doc']) {
    assert.equal(resolveSpeaker(name, [{ id: 'bob', name: 'Bob' }]).id, '');
  }
  for (const [tag, name] of [['Art', 'Bartender'], ['Eve', 'Stevie'], ['Ben', 'Benjamin'], ['Ann', 'Nanny']]) {
    assert.equal(resolveSpeaker(tag, [{ id: name.toLowerCase(), name }]).id, '');
  }
  assert.equal(resolveSpeaker('bbo', [{ id: 'bob', name: 'Bob' }]).id, 'bob');
});

test('prefers an id match over a duplicate participant name', () => {
  const roster = [
    { id: 'Nina (orig)', name: 'Nina' },
    { id: 'Nina', name: 'Nina (orig)' }
  ];
  assert.equal(resolveSpeaker('Nina', roster).id, 'Nina');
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
    textMessageFixture('<speaker>Bob</speaker> Hello.', { speaker: { name: 'Bob' } }),
    textMessageFixture('Hi.', { name: 'User', role: 'user' }),
    textMessageFixture('Still me.', { speaker: { name: 'Bob' } })
  ];
  const chain = speakerChain(messages, { participants });
  assert.equal(chain[0].end.name, 'Bob');
  assert.equal(chain[1].active.name, 'Bob');
  assert.equal(chain[2].start.name, 'Bob');
  assert.equal(chain[2].end.name, 'Bob');
});

test('lets a speaker tag change the speaker inside a message', () => {
  const message = textMessageFixture('<speaker>Alice</speaker> One. <speaker>Bob</speaker> Two.', { speaker: { name: 'Alice' } });
  const parts = splitTextOnSpeaker(messageDisplayText(message));
  const segments = speakerSegments(parts, participants[0], participants);
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
  assert.deepEqual(segments.map(segment => segment.parts.map(part => part.text).join('')), ['One.', 'Two.']);
});

test('keeps leading reasoning with the next speaker in stored parts', () => {
  const parts = [
    { type: 'reasoning', text: 'Thinking.' },
    { type: 'tool', inline: true, hidden: true, name: 'speaker', arguments: '{"name":"Bob"}' },
    { type: 'text', text: 'Hi.' }
  ];
  const segments = speakerSegments(parts, { id: 'alice', name: 'Alice' }, participants);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].speaker.name, 'Bob');
  assert.ok(segments[0].parts.some(part => part.type === 'reasoning'));
  assert.equal(segments[0].parts.filter(part => part.type === 'text').map(part => part.text).join(''), 'Hi.');
});

test('cleans whitespace around speaker tags for display', () => {
  const tools = new Map([['speaker', speakerToolSchema]]);
  assert.equal(visibleInlineToolText('Hello\n\n<speaker>Bob</speaker>\n\nWorld', tools), 'Hello\nWorld');
  assert.equal(visibleInlineToolText('\n\n<speaker>Bob</speaker>\n\nHello.', tools), 'Hello.');
  assert.equal(visibleInlineToolText('One.<speaker>Bob</speaker>Two.', tools), 'One.\nTwo.');
  assert.equal(visibleInlineToolText('Hello <speaker>Bob</speaker>', tools), 'Hello');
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
    textMessageFixture('<speaker>Bob</speaker> Hello.', { speaker: { name: 'Bob' } }),
    textMessageFixture('Hi.', { name: 'User', role: 'user' }),
    textMessageFixture('{{char}} waves.', { speaker: { name: 'Bob' } })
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
  assert.ok(system.includes('Character name="Bob"'));
  assert.ok(system.includes('Bob is Bob.'));
    const assistant = built.messages[built.messages.length - 1];
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, 'Bob waves.');
});

test('resolves the group macro with all non-user participants', () => {
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'Group members: {{group}}.' },
      bob: { id: 'bob', name: 'Bob' },
      cara: { id: 'cara', name: 'Cara' }
    },
    chain: []
  };
  const built = buildPromptWithSegments(
    { name: 'Alice', description: 'Group members: {{group}}.' },
    'Master',
    [],
    null,
    { group }
  );
  const text = built.messages.map(message => message.content).join('\n');
  assert.ok(text.includes('Group members: Alice, Bob, Cara.'));
  assert.ok(text.includes('multiple characters: Alice, Bob, Cara.'));
});

test('resolves the group macro in rendered group messages', async () => {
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
      alice: { id: 'alice', name: 'Alice' },
      bob: { id: 'bob', name: 'Bob' },
      cara: { id: 'cara', name: 'Cara' }
    };
    assert.equal(app.substituteNames('With {{group}}.'), 'With Alice, Bob, Cara.');
  } finally {
    await harness.dispose();
  }
});

test('uses the active speaker for stored message parts', () => {
  const messages = [textMessageFixture('{{char}} waves.', { speaker: { name: 'Bob' } })];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice' },
      bob: { id: 'bob', name: 'Bob' }
    },
    chain: speakerChain(messages, { participants })
  };
  const built = buildPromptWithSegments(
    { name: 'Alice' },
    'Master',
    messages,
    null,
    { group }
  );
  const assistant = built.messages[built.messages.length - 1];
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
    app.messages = [textMessageFixture('<speaker>Alice</speaker> One. <speaker>Bob</speaker> Two.', { speaker: { name: 'Alice' } })];
    const segments = app.messageSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
    assert.equal(segments[0].isLast, false);
    assert.equal(segments[1].isLast, true);
    assert.deepEqual(app.messageSpeakerChain[0].end, { id: 'bob', name: 'Bob', raw: 'Bob' });
  } finally {
    await harness.dispose();
  }
});

test('drops deleted group members so speaker names resolve to the live character', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'sophie', name: 'Sophie', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'sophie', name: 'Sophie', description: 'The host.', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: [
            { id: 'sophie', name: 'Sophie' },
            { id: 'Nina (orig)', name: 'Nina' },
            { id: 'Nina', name: 'Nina (orig)' }
          ]
        }
      }
    };
    harness.env.route('GET', /^\/api\/characters\/Nina%20\(orig\)$/, () => (
      jsonResponse({ error: 'Character not found' }, { status: 404 })
    ));
    harness.env.route('GET', '/api/characters/Nina', () => ({
      character: { id: 'Nina', name: 'Nina (orig)', hasAvatar: true, avatarUrl: '/api/characters/Nina/avatar' }
    }));

    await app.ensureGroupCards();
    assert.deepEqual(app.groupParticipants.map(participant => participant.id), ['sophie', 'Nina']);

    app.messages = [textMessageFixture('<speaker>Nina</speaker> Hello.', { speaker: { name: 'Nina (orig)' } })];
    const [segment] = app.messageSegments(app.messages[0], 0);
    assert.equal(segment.speaker.id, 'Nina');
    assert.equal(app.segmentAvatarUrl(segment), '/api/characters/Nina/avatar');
  } finally {
    await harness.dispose();
  }
});

test('splits stored text speaker tags without inline tool parts', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.messages = [textMessageFixture('<speaker>Bob</speaker> Bob speaks.', { speaker: { name: 'Bob' } })];

    const display = app.messageDisplayParts(app.messages[0]);
    assert.ok(display.some(part => part.type === 'tool' && part.name === 'speaker'));
    const segments = app.messageSegments(app.messages[0], 0);
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker.name, 'Bob');
  } finally {
    await harness.dispose();
  }
});

test('keeps hidden stored speaker parts so portraits follow each speaker', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: true, avatarUrl: '/alice.png' };
    app.chatHeader = {
      chat_metadata: {
        group: {
          characters: participants.map(participant => ({ ...participant }))
        }
      }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', hasAvatar: true, avatarUrl: '/alice.png' },
      bob: { id: 'bob', name: 'Bob', hasAvatar: true, avatarUrl: '/bob.png' },
      cara: { id: 'cara', name: 'Cara', hasAvatar: false, avatarUrl: null }
    };
    app.messages = [textMessageFixture('<speaker>Alice</speaker> One. <speaker>Bob</speaker> Two.', { speaker: { name: 'Alice' } })];

    const segments = app.messageSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
    assert.deepEqual(segments.map(segment => app.segmentAvatarUrl(segment)), ['/alice.png', '/bob.png']);
  } finally {
    await harness.dispose();
  }
});

test('does not let the stored speaker override text before the first speaker tag', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.messages = [
      textMessageFixture('Alice was here.', { speaker: { id: 'alice', name: 'Alice' } }),
      textMessageFixture('Alice waves. <speaker>Bob</speaker> Hi.', { speaker: { id: 'bob', name: 'Bob' } })
    ];

    const chain = app.messageSpeakerChain;
    assert.equal(chain[1].start.name, 'Alice');
    assert.equal(chain[1].first.name, 'Alice');
    assert.equal(chain[1].end.name, 'Bob');

    const segments = app.messageSegments(app.messages[1], 1);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
    assert.deepEqual(
      segments.map(segment => segment.parts.filter(part => part.type === 'text').map(part => part.text).join('')),
      ['Alice waves.', 'Hi.']
    );
  } finally {
    await harness.dispose();
  }
});

test('splits speaker tags into visual segments in single-character chats', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.' };
    app.messages = [textMessageFixture('Hello there. <speaker>Aaa</speaker> How are you?', { speaker: { name: 'Iris' } })];
    const segments = app.messageSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Iris', 'Aaa']);
    assert.equal(segments[0].speaker.id, 'iris');
    assert.equal(segments[1].speaker.id, '');
    assert.equal(segments[0].isLast, false);
    assert.equal(segments[1].isLast, true);
    assert.deepEqual(
      segments.map(segment => segment.parts.filter(part => part.type === 'text').map(part => part.text).join('').trim()),
      ['Hello there.', 'How are you?']
    );
    assert.equal(app.segmentIsPrimary(segments[1]), false);
    assert.equal(app.segmentAvatarUrl(segments[1]), null);
  } finally {
    await harness.dispose();
  }
});

test('keeps untagged single-character messages as one legacy segment', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [textMessageFixture('Just talking.', { speaker: { name: 'Iris' } })];
    const segments = app.messageSegments(app.messages[0], 0);
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker, null);
    assert.equal(segments[0].parts, null);
    assert.equal(segments[0].message, app.messages[0]);
    assert.equal(segments[0].isLast, true);
  } finally {
    await harness.dispose();
  }
});

test('resolves a tag matching the character name to the character in single-character chats', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl: '/iris.png' };
    app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.', hasAvatar: true, avatarUrl: '/iris.png' };
    app.messages = [textMessageFixture('<speaker>Iris</speaker> Speaking as myself.', { speaker: { name: 'Iris' } })];
    const segments = app.messageSegments(app.messages[0], 0);
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker.id, 'iris');
    assert.equal(segments[0].speaker.name, 'Iris');
    assert.equal(app.segmentIsPrimary(segments[0]), true);
    assert.equal(app.segmentAvatarUrl(segments[0]), '/iris.png');
  } finally {
    await harness.dispose();
  }
});

test('pins the stored speaker to the character while live segments show the tag', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.' };
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'iris', name: 'Iris' };
    app.draftSpeaker = { id: 'iris', name: 'Iris' };
    app.appendStreamingText('<speaker>Aaa</speaker> Hello.');
    const live = app.streamingSpeakerSegments.find(segment => segment.parts.length > 0);
    assert.equal(live.speaker.name, 'Aaa');
    assert.equal(app.draftSpeaker.id, 'iris');
    assert.equal(app.draftSpeaker.name, 'Iris');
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
    app.messages = [textMessageFixture('<speaker>Bob</speaker>Hello.', { speaker: { name: 'Bob' } })];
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
    messageFixture({ swipes: [{ speaker: { id: 'alice', name: 'Alice' }, rounds: [{ segments: [textSegment('<speaker>Alice</speaker> One.')] }] }] }),
    messageFixture({
      swipes: [{ speaker: { id: 'bob', name: 'Bob' }, rounds: [{ segments: [textSegment('<speaker>Bob</speaker> Two.')] }] }],
      extensions: { 'message-ghost': { ghosted: true } }
    }),
    userMessageFixture('Hi.', { name: 'Master' }),
    messageFixture({ name: 'Bob', swipes: [{ rounds: [{ segments: [textSegment('{{char}} continues.')] }] }] })
  ];
  const handle = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    const built = await app.assemblePrompt({ mode: 'generation' });
    const system = built.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n');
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
    participant: { id: 'bob', name: 'Bob' }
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
    app.messages = [textMessageFixture('Alice says hi.', { speaker: { id: 'alice', name: 'Alice' } })];
    await app.addGroupCharacter({ id: 'bob', name: 'Bob', hasCard: true, hasAvatar: false, avatarUrl: null });
    assert.equal(app.isGroupChat, true);
    assert.deepEqual(app.groupParticipants.map(item => item.id), ['alice', 'bob']);
    assert.equal(app.messages[0].swipes.length, 2);
    assert.deepEqual(app.messages[0].swipes[1].speaker, { id: 'bob', name: 'Bob' });
    assert.equal(saved.messages[0].swipes.length, 2);
    assert.equal(app.chatRevision, 'r3');
  } finally {
    await harness.dispose();
  }
});


test('persists the first greeting when adding a participant to an empty group chat', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice/chats', () => ({ chats: [] }));
  env.route('GET', '/api/characters/alice', () => ({ character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, first_mes: '' } }));
  env.route('GET', '/api/characters/bob', () => ({ character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, first_mes: 'Bob says hi.', alternate_greetings: ['Bob again.'] } }));
  env.route('POST', '/api/characters/alice/chats/tavern/group', () => ({
    header: {
      chat_metadata: {
        group: {
          characters: [
            { id: 'alice', name: 'Alice' },
            { id: 'bob', name: 'Bob' }
          ]
        }
      }
    },
    revision: 'r2',
    participant: { id: 'bob', name: 'Bob' }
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
    app.messages = [];
    await app.addGroupCharacter({ id: 'bob', name: 'Bob', hasCard: true, hasAvatar: false, avatarUrl: null });
    assert.equal(app.messages.length, 1);
    assert.deepEqual([0, 1].map(index => swipeText(app.messages[0], index)), ['Bob says hi.', 'Bob again.']);
    assert.ok(saved);
    assert.deepEqual([0, 1].map(index => swipeText(saved.messages[0], index)), ['Bob says hi.', 'Bob again.']);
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
      textMessageFixture('<speaker>Bob</speaker> Bob was here.', { speaker: { name: 'Bob' } }),
      textMessageFixture('Hello.', { name: 'Master', role: 'user' })
    ];
    await app.generateReply();
    await harness.settle();
    assert.equal(app.error, '');
    assert.equal(app.messages.length, 3);
    assert.equal(activeSwipeOf(app.messages[2]).speaker.name, 'Bob');
    assert.equal(messageDisplayText(app.messages[2]), '<speaker>Bob</speaker> Bob answers.');
    const request = harness.request('POST', '/api/generate');
    const systemText = request.json.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n');
    assert.ok(systemText.includes('This is a group chat'));
    assert.ok(systemText.includes('Character name="Bob"'));
    assert.ok(systemText.includes('Current speaker: Bob'));
  } finally {
    await harness.dispose();
  }
});

test('empty send in a group chat adds a new reply message with the empty input prompt', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice/chats', () => ({ chats: [] }));
  env.route('GET', '/api/characters/alice', () => ({ character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, description: 'The host.' } }));
  env.route('GET', '/api/characters/bob', () => ({ character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, description: 'The guest.' } }));
  env.route('PUT', '/api/characters/alice/chats/tavern', () => ({ revision: 'r2' }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Bob continues.' },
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
      textMessageFixture('Alice was here.', { speaker: { name: 'Alice' } }),
      textMessageFixture('Bob was here.', { speaker: { name: 'Bob' } })
    ];
    app.draftMessage = '';

    await app.sendMessage();
    await harness.settle();

    assert.equal(app.messages.length, 3);
    assert.equal(app.messages[1].swipes.length, 1);
    assert.equal(activeSwipeOf(app.messages[2]).speaker.name, 'Bob');
    assert.equal(messageDisplayText(app.messages[2]), 'Bob continues.');
    const request = harness.request('POST', '/api/generate');
    assert.equal(request.json.messages.at(-1).role, 'user');
    assert.equal(request.json.messages.at(-1).content.includes(EMPTY_CONTINUATION_PROMPT), true);
  } finally {
    await harness.dispose();
  }
});

test('records the first speaking character when the reply starts with a speaker switch', async () => {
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
      textMessageFixture('Alice was here.', { speaker: { name: 'Alice' } }),
      textMessageFixture('Hello.', { name: 'Master', role: 'user' })
    ];
    await app.generateReply();
    await harness.settle();
    assert.equal(app.error, '');
    assert.equal(app.messages.length, 3);
    assert.equal(activeSwipeOf(app.messages[2]).speaker.name, 'Bob');
    assert.deepEqual(activeSwipeOf(app.messages[2]).speaker, { id: 'bob', name: 'Bob' });
  } finally {
    await harness.dispose();
  }
});

test('records the switched speaker when reasoning precedes the reply', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice/chats', () => ({ chats: [] }));
  env.route('GET', '/api/characters/alice', () => ({ character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, description: 'The host.' } }));
  env.route('GET', '/api/characters/bob', () => ({ character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, description: 'The guest.' } }));
  env.route('PUT', '/api/characters/alice/chats/tavern', () => ({ revision: 'r2' }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'reasoning', text: 'Thinking.' },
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
      textMessageFixture('Alice was here.', { speaker: { name: 'Alice' } }),
      textMessageFixture('Hello.', { name: 'Master', role: 'user' })
    ];
    await app.generateReply();
    await harness.settle();
    assert.equal(app.error, '');
    assert.equal(app.messages.length, 3);
    assert.equal(activeSwipeOf(app.messages[2]).speaker.name, 'Bob');
    assert.deepEqual(activeSwipeOf(app.messages[2]).speaker, { id: 'bob', name: 'Bob' });
  } finally {
    await harness.dispose();
  }
});

test('selecting a group participant auto-opens the group chat from the owner', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({
    chats: [{
      name: 'tavern',
      messageCount: 2,
      lastMessage: 'Hello.',
      groupRef: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    }]
  }));
  env.route('GET', '/api/characters/alice/chats/tavern', () => ({
    header: {
      chat_metadata: {
        group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] }
      }
    },
    revision: 'r1',
    messages: [textMessageFixture('Hello.', { speaker: { name: 'Alice' } })],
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
    app.messages = [textMessageFixture('Hello.', { speaker: { name: 'Alice' } })];
    await app.selectCharacter({ id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }, true);
    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.isGroupChat, true);
    assert.equal(app.selectedChat.name, 'tavern');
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
  app.messages = [textMessageFixture('Opening.', { speaker: { id: 'iris', name: 'Iris' } })];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  try {
    const segment = app.messageSegments(app.messages[0], 0)[0];
    assert.equal(activeSwipeOf(app.messages[0]).rounds[0].segments.length, 1);
    assert.equal(messageDisplayText(segment.message), 'Opening.');

    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 0 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    body.methods.onBlockInput.call({}, { key: '0' }, { target: { value: 'Edited opening.' } });
    edit.methods.save.call({ index: 0 });
    await harness.settle();
    await harness.settle();

    assert.equal(messageDisplayText(app.messages[0]), 'Edited opening.');
    assert.equal(swipeText(app.messages[0], 0), 'Edited opening.');
    assert.deepEqual(activeSwipeOf(app.messages[0]).speaker, { id: 'iris', name: 'Iris' });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});


test('streaming speaker cleanup keeps rendered text stable in the view layer', async () => {
  const unregister = registerSpeakerTool();
  setSpeakerParticipants(participants);
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.resetStreamState();
    app.appendStreamingText('Hello\n\n');
    app.appendStreamingText('<speaker>Bob</speaker>');
    app.appendStreamingText('\n\nWorld');
    assert.equal(app.streamingParts[0].blocks, undefined);
    assert.equal(app.streamingParts[0].draft, undefined);
    const rendered = app.streamingSpeakerSegments
      .flatMap(segment => segment.parts)
      .filter(part => part.type === 'text');
    assert.deepEqual(rendered.map(part => part.text), ['Hello', 'World']);
    const settings = {
      images: app.uiSettings.allowImages,
      html: app.uiSettings.renderChatHtml,
      imageMetadata: app.remoteImageMetadata
    };
    const hello = new MarkdownStreamParser(settings).feed('Hello');
    const world = new MarkdownStreamParser(settings).feed('World');
    assert.deepEqual(rendered[0].blocks, hello.newHtmlLines);
    assert.equal(rendered[0].draft, hello.currentLineHtml);
    assert.deepEqual(rendered[1].blocks, world.newHtmlLines);
    assert.equal(rendered[1].draft, world.currentLineHtml);
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('keeps streaming whitespace consistent with finalized speaker segments', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    const setupStream = () => {
      app.resetStreamState();
      app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
      app.draftSpeaker = { id: 'alice', name: 'Alice' };
    };
    const textOf = segment => segment.parts
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join('');

    setupStream();
    app.appendStreamingText('Hello');
    app.pushStreamingTool({ type: 'tool', inline: false, callId: 'c1', name: 'note', arguments: '{}' });
    app.appendStreamingText(' world<speaker>Bob</speaker> Hi.');
    let segments = app.streamingSpeakerSegments;
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
    assert.equal(textOf(segments[0]), 'Hello world');
    assert.equal(textOf(segments[1]), 'Hi.');

    setupStream();
    app.appendStreamingText('<speaker>Bob</speaker>');
    app.pushStreamingTool({
      type: 'tool',
      inline: true,
      hidden: true,
      callId: 'speaker-1',
      name: 'speaker',
      arguments: '{"name":"Bob"}'
    });
    app.appendStreamingText('\n\nHello');
    segments = app.streamingSpeakerSegments;
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Bob']);
    assert.equal(textOf(segments[0]), 'Hello');
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('keeps newlines between repeated same-speaker tags while streaming', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.appendStreamingText('One.<speaker>Alice</speaker> Two.<speaker>Alice</speaker> Three.');

    const segments = app.streamingSpeakerSegments;
    assert.equal(segments.length, 1);
    const text = segments[0].parts
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join('');
    assert.equal(text, 'One.\nTwo.\nThree.');
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('uses the selected character as the streaming speaker in single-character chats', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl: '/api/characters/iris/avatar' };
    app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.', hasAvatar: true, avatarUrl: '/api/characters/iris/avatar' };
    app.resetStreamState();
    app.appendStreamingText('Hello');
    const segments = app.streamingSpeakerSegments;
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker.id, 'iris');
    assert.equal(segments[0].speaker.name, 'Iris');
    assert.equal(segments[0].speaker.hasAvatar, true);
    assert.equal(segments[0].speaker.avatarUrl, '/api/characters/iris/avatar');
  } finally {
    await harness.dispose();
  }
});

test('keeps incremental text rendering when a thinking block precedes the reply', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    let renders = 0;
    const renderMarkdown = app.renderMarkdown.bind(app);
    app.renderMarkdown = text => {
      renders += 1;
      return renderMarkdown(text);
    };
    app.appendStreamingReasoning('Thinking');
    app.appendStreamingText('Hello');
    const first = app.streamingSpeakerSegments;
    assert.equal(first[0].parts[0].type, 'reasoning');
    assert.equal(first[0].parts[1].type, 'text');
    assert.ok(first[0].parts[1].draft.includes('Hello'));
    app.appendStreamingText(' world');
    const second = app.streamingSpeakerSegments;
    assert.ok(second[0].parts[1].draft.includes('Hello world'));
    assert.equal(renders, 0);
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('clears the streaming render cache when stream state resets', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    let cleared = 0;
    app.resetStreamingRenderCache = () => {
      cleared += 1;
    };
    app.resetStreamState();
    assert.equal(cleared, 1);
  } finally {
    await harness.dispose();
  }
});

test('invalidates the streaming render cache when render settings change', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.uiSettings = { ...app.uiSettings, allowImages: true, renderChatHtml: false };
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.appendStreamingText('<speaker>Alice</speaker> See ![](https://example.com/image.png)');

    const html = segments => segments
      .flatMap(segment => segment.parts)
      .filter(part => part.type === 'text')
      .map(part => [...(part.blocks || []), part.draft || ''].join(''))
      .join('');
    assert.ok(html(app.streamingSpeakerSegments).includes('<img'));
    app.uiSettings = { ...app.uiSettings, allowImages: false };
    const withoutImages = html(app.streamingSpeakerSegments);
    assert.ok(!withoutImages.includes('<img'));
    assert.ok(withoutImages.includes('![]('));
  } finally {
    await harness.dispose();
    unregister();
    setSpeakerParticipants([]);
  }
});

test('keeps leading reasoning with the first speaking character while streaming', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.appendStreamingReasoning('Thinking.');
    app.appendStreamingText('<speaker>Bob</speaker> Hi.');

    const segments = app.streamingSpeakerSegments;
    assert.equal(segments.length, 1);
    assert.equal(segments[0].speaker.name, 'Bob');
    assert.ok(segments[0].parts.some(part => part.type === 'reasoning'));
    assert.ok(segments[0].parts.some(part => part.type === 'text'));
    assert.equal(app.draftSpeaker.name, 'Alice');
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

test('keeps streaming tool indexes tied to streaming parts across speaker segments', async () => {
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
    app.groupCards = Object.fromEntries(
      participants.map(participant => [participant.id, { ...participant, hasAvatar: false, avatarUrl: null }])
    );
    app.resetStreamState();
    app.draftStartSpeaker = { id: 'alice', name: 'Alice' };
    app.draftSpeaker = { id: 'alice', name: 'Alice' };
    app.appendStreamingText('Alice speaks.');
    app.pushStreamingTool({ type: 'tool', inline: false, callId: 'c1', name: 'note', arguments: '{}' });
    app.appendStreamingText('<speaker>Bob</speaker> Bob speaks.');
    app.pushStreamingTool({ type: 'tool', inline: false, callId: 'c2', name: 'note', arguments: '{}' });

    const segments = app.streamingSpeakerSegments;
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Alice', 'Bob']);
    const aliceTool = segments[0].parts.find(part => part.type === 'tool');
    const bobTool = segments[1].parts.find(part => part.type === 'tool');
    assert.equal(aliceTool.streamingIndex, 1);
    assert.equal(bobTool.streamingIndex, 3);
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
    app.messages = [messageFixture({
      activeSwipeId: 'sw_alice',
      swipes: [
        swipeFixture({
          id: 'sw_alice',
          speaker: { name: 'Alice' },
          rounds: [roundFixture({ segments: [textSegment('<speaker>Alice</speaker>One. <speaker>Bob</speaker>Two.')] })]
        }),
        swipeFixture({
          id: 'sw_bob',
          speaker: { name: 'Alice' },
          rounds: [roundFixture({ segments: [textSegment('Old swipe.')] })]
        })
      ]
    })];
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
      textMessageFixture('<speaker>Bob</speaker> One.', { speaker: { name: 'Robert' } }),
      textMessageFixture('Hi.', { name: 'Master', role: 'user' }),
      textMessageFixture('{{char}} continues.', { speaker: { name: 'Robert' } })
    ];
    assert.equal(app.messageSpeakerChain[0].end.name, 'Robert');
    const segments = app.messageSegments(app.messages[0], 0);
    assert.equal(segments[0].speaker.name, 'Robert');
    const built = await app.assemblePrompt({ mode: 'generation' });
    const system = built.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n');
    assert.ok(system.includes('Current speaker: Robert'));
    assert.ok(!system.includes('Current speaker: Bob'));
    assert.ok(built.messages.some(message => message.content === 'Robert continues.'));
  } finally {
    await harness.dispose();
  }
});

test('renders the group characters block with every character and its item wrapper', () => {
  const messages = [textMessageFixture('Hi.', { name: 'Master', role: 'user' })];
  const cards = {
    alice: { id: 'alice', name: 'Alice', description: 'The host.' },
    bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
  };
  const group = {
    participants,
    primaryId: 'alice',
    cards,
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    systemMessage: { before: '<System>', after: '</System>' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', label: '', field: '', before: '<Group>\nCustom group instructions.', after: '</Group>', text: '', itemBefore: '<GC>\n<Character name="{{char}}">\n', itemAfter: '\n</Character>\n</GC>' },
      { id: 'description', kind: 'field', enabled: true, role: 'user', field: 'character.description', before: '', after: '', label: '', text: '' },
      { id: 'persona', kind: 'field', enabled: true, role: 'user', field: 'persona', before: '', after: '', label: '', text: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments({ name: 'Alice', description: 'The host.' }, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });
  const contents = built.messages.map(message => message.content);
  assert.ok(contents.some(content => content.includes('Custom group instructions.')));
  assert.ok(contents.some(content => content.includes('<GC>\n<Character name="Alice">\nDescription: The host.\n</Character>\n</GC>')));
  assert.ok(contents.some(content => content.includes('<GC>\n<Character name="Bob">\nDescription: The guest.\n</Character>\n</GC>')));
  const text = contents.join('\n');
  assert.equal((text.match(/Description: The host\./g) || []).length, 1);
});

test('merges adjacent group definitions into one system message', () => {
  const messages = [textMessageFixture('Hi.', { name: 'Master', role: 'user' })];
  const cards = {
    alice: { id: 'alice', name: 'Alice', description: 'The host.' },
    bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
  };
  const group = {
    participants,
    primaryId: 'alice',
    cards,
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    systemMessage: { before: '', after: '' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: 'Identity.' },
      { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', label: '', field: '', after: '', text: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments({ name: 'Alice', description: 'The host.' }, 'Master', messages, null, { group, layout });
  const systems = built.messages.filter(message => message.role === 'system');
  assert.equal(systems.length, 1);
  assert.ok(systems[0].content.includes('Identity.'));
  assert.ok(systems[0].content.includes('This is a group chat'));
  assert.ok(systems[0].content.includes('Character name="Alice"'));
  assert.ok(systems[0].content.includes('Character name="Bob"'));
});

test('honors enabled, disabled, and deleted character blocks in group definitions', () => {
  const messages = [textMessageFixture('Hi.', { name: 'Master', role: 'user' })];
  const cards = {
    alice: {
      id: 'alice',
      name: 'Alice',
      system_prompt: 'Be Alice.',
      description: 'The host.',
      personality: 'Warm.',
      scenario: 'A tavern.'
    }
  };
  const group = {
    participants,
    primaryId: 'alice',
    cards,
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    systemMessage: { before: '', after: '' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: 'description', kind: 'field', enabled: true, role: 'system', field: 'character.description', before: '', after: '', label: '', text: '' },
      { id: 'personality', kind: 'field', enabled: true, role: 'system', field: 'character.personality', before: '', after: '', label: '', text: '' },
      { id: 'scenario', kind: 'field', enabled: false, role: 'system', field: 'character.scenario', before: '', after: '', label: '', text: '' },
      { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', label: '', field: '', before: '', after: '', text: '', itemBefore: '', itemAfter: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });
  const text = built.messages.map(message => message.content).join('\n');
  assert.ok(text.includes('Description: The host.'));
  assert.ok(text.includes('Personality: Warm.'));
  assert.ok(!text.includes('Scenario: A tavern.'));
  assert.ok(!text.includes('System prompt: Be Alice.'));
});

test('renders group post-history instructions at their block instead of in definitions', () => {
  const messages = [
    textMessageFixture('Hello.', { speaker: { name: 'Alice' } }),
    textMessageFixture('Hi.', { name: 'Master', role: 'user' })
  ];
  const cards = {
    alice: { id: 'alice', name: 'Alice', description: 'The host.', post_history_instructions: 'Stay as Alice.' },
    bob: { id: 'bob', name: 'Bob', description: 'The guest.', post_history_instructions: 'Stay as Bob.' }
  };
  const group = {
    participants,
    primaryId: 'alice',
    cards,
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    systemMessage: { before: '', after: '' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', label: '', field: '', before: '', after: '', text: '', itemBefore: '', itemAfter: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' },
      { id: 'post-history', kind: 'field', enabled: true, role: 'system', field: 'character.post_history_instructions', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments(cards.alice, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });

  assert.ok(!built.messages.some(message => message.content.includes('Post-history instructions:')));
  const postHistory = built.messages.filter(message => message.content.includes('Stay as'));
  assert.equal(postHistory.length, 1);
  assert.equal(postHistory[0].content, 'Stay as Alice.');
  assert.equal(built.messages[built.messages.length - 1], postHistory[0]);
});

test('uses the default group preamble as the characters block before text and an empty text suppresses it', () => {
  const messages = [textMessageFixture('Hi.', { name: 'Master', role: 'user' })];
  const build = before => {
    const layout = {
      systemMessage: { before: '', after: '' },
      lorebookMessage: { before: '', after: '', role: 'system' },
      blocks: [
        { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', label: '', field: '', before, after: '', text: '', itemBefore: '', itemAfter: '' },
        { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
        { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
      ],
      prompts: {}
    };
    const group = {
      participants,
      primaryId: 'alice',
      cards: {},
      chain: speakerChain(messages, { participants })
    };
    return buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });
  };

  const empty = build('');
  const emptyText = empty.messages.map(message => message.content).join('\n');
  assert.ok(!emptyText.includes('This is a group chat'));

  const omitted = build(undefined);
  const omittedText = omitted.messages.map(message => message.content).join('\n');
  assert.ok(omittedText.includes('This is a group chat'));
});

test('renders the group characters before text and current speaker at their block positions', () => {
  const messages = [
    textMessageFixture('Hi.', { name: 'Master', role: 'user' })
  ];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {},
    currentSpeaker: 'Bob',
    chain: speakerChain(messages, { participants })
  };
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', role: 'system', text: 'Identity.' },
      { kind: 'chat', enabled: true },
      { kind: GROUP_SPEAKER_BLOCK_ID, enabled: true, role: 'system', text: 'Speaking: {{speaker}}.' },
      { kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', before: 'Group: {{group}}.' },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });
  const contents = built.messages.map(message => message.content);
  const historyIndex = contents.indexOf('Hi.');
  const speakerIndex = contents.findIndex(content => typeof content === 'string' && content.includes('Speaking: Bob.'));
  const preambleIndex = contents.findIndex(content => typeof content === 'string' && content.includes('Group: Alice, Bob, Cara.'));
  assert.ok(historyIndex >= 0);
  assert.ok(speakerIndex > historyIndex);
  assert.ok(preambleIndex > speakerIndex);
});

test('appends the current speaker when its block is missing and skips group blocks outside group chats', () => {
  const messages = [textMessageFixture('Hi.', { name: 'Master', role: 'user' })];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {},
    currentSpeaker: 'Bob',
    chain: speakerChain(messages, { participants })
  };
  const layout = normalizeContextDocument({
    blocks: [
      { kind: 'text', role: 'system', text: 'Identity.' },
      { kind: 'field', enabled: true, role: 'user', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });
  const contents = built.messages.map(message => message.content);
  assert.ok(String(contents[contents.length - 1]).includes('Current speaker: Bob. Use <speaker> macro when it\'s time for another character to speak.'));

  const soloLayout = normalizeContextDocument({
    blocks: [
      { kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', before: 'Group only.' },
      { kind: GROUP_SPEAKER_BLOCK_ID, enabled: true, role: 'system', text: 'Speaker only.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const solo = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { layout: soloLayout, merge: KEEP_MERGE });
  const soloText = solo.messages.map(message => message.content).join('\n');
  assert.ok(!soloText.includes('Group only.'));
  assert.ok(!soloText.includes('Speaker only.'));
});

test('falls back to the group characters right before chat history when they are missing', () => {
  const messages = [textMessageFixture('Hi.', { name: 'Master', role: 'user' })];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
    },
    chain: speakerChain(messages, { participants })
  };
  const layout = {
    systemMessage: { before: '<System>', after: '</System>' },
    lorebookMessage: { before: '', after: '', role: 'system' },
    blocks: [
      { id: 'persona', kind: 'field', enabled: true, role: 'user', field: 'persona', before: '', after: '', label: '', text: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', label: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', label: '', text: '' }
    ],
    prompts: {}
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, layout, merge: KEEP_MERGE });
  const contents = built.messages.map(message => message.content);
  const groupIndex = contents.findIndex(content => content.includes('This is a group chat'));
  const historyIndex = contents.indexOf('Hi.');
  assert.ok(groupIndex >= 0);
  assert.ok(historyIndex > groupIndex);
  assert.ok(contents.some(content => content.includes('Character name="Alice"')));
  assert.ok(contents.some(content => content.includes('Character name="Bob"')));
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
    const groupCharacters = app.contextDoc.blocks.find(block => block.kind === GROUP_CHARACTERS_BLOCK_ID);
    groupCharacters.before = 'Custom group: {{group}}.';
    groupCharacters.itemBefore = '<GC>\n<Character name="{{char}}">\n';
    groupCharacters.itemAfter = '\n</Character>\n</GC>';
    groupCharacters.role = 'user';
    app.contextDoc.blocks.find(block => block.kind === GROUP_SPEAKER_BLOCK_ID).text = 'Next speaker: {{speaker}}.';
    app.messages = [
      textMessageFixture('<speaker>Bob</speaker> Bob was here.', { speaker: { name: 'Bob' } }),
      textMessageFixture('Hi.', { name: 'Master', role: 'user' })
    ];
    const built = await app.assemblePrompt({ mode: 'generation' });
    const text = built.messages.map(message => message.content).join('\n');
    assert.ok(text.includes('Custom group: Alice, Bob.'));
    assert.ok(text.includes('Next speaker: Bob.'));
    assert.ok(text.includes('<GC>\n<Character name="Alice">'));
    assert.ok(text.includes('<GC>\n<Character name="Bob">'));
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
  const ghost = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    const app = prepareChat(harness);
    app.messages = [
      textMessageFixture('Hi.', { name: 'Master', role: 'user' }),
      textMessageFixture('Hidden.', { speaker: { name: 'Iris' }, extensions: { 'message-ghost': { ghosted: true } } })
    ];
    app.draftMessage = '';
    await app.sendMessage();
    await harness.settle();
    const request = harness.request('POST', '/api/generate');
    assert.ok(request);
    assert.ok(!request.json.messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT));
    assert.ok(request.json.messages.some(message => message.role === 'user' && typeof message.content === 'string' && message.content.endsWith('Hi.')));
  } finally {
    await ghost.close();
    await harness.dispose();
  }
});


test('context view ignores ghosted messages when deciding continuation', async () => {
  const harness = createAppHarness({ mount: false });
  const ghost = await setupExtension(harness, 'message-ghost', { name: 'Message Ghost' });
  try {
    const app = prepareChat(harness);
    app.messages = [
      textMessageFixture('Hi.', { name: 'Master', role: 'user' }),
      textMessageFixture('Hidden.', { speaker: { name: 'Iris' }, extensions: { 'message-ghost': { ghosted: true } } }),
      textMessageFixture('New reply.', { speaker: { name: 'Iris' } })
    ];
    const context = await app.extensionBuildMessageContext(2);
    assert.ok(!context.messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT));
    assert.ok(context.messages.some(message => message.role === 'user' && typeof message.content === 'string' && message.content.endsWith('Hi.')));
  } finally {
    await ghost.close();
    await harness.dispose();
  }
});

test('context view trusts an explicit continuation decision', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [
      messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('One.')] }], generation: { continuation: false } }] }),
      messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Two.')] }], generation: { continuation: false } }] })
    ];
    const context = await app.extensionBuildMessageContext(1);
    assert.ok(!context.messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT));

    const continuedMessage = JSON.parse(JSON.stringify(app.messages[1]));
    continuedMessage.swipes[0].generation.continuation = true;
    app.messages = [app.messages[0], continuedMessage];
    const continued = await app.extensionBuildMessageContext(1);
    assert.ok(continued.messages.some(message => message.content === EMPTY_CONTINUATION_PROMPT));
  } finally {
    await harness.dispose();
  }
});

test('opens a participant group chat without switching away from the viewing participant', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice/chats/tavern', () => ({
    header: {
      chat_metadata: {
        group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] }
      }
    },
    revision: 'r1',
    messages: [textMessageFixture('Hello.', { speaker: { name: 'Alice' } })],
    imageMetadata: {},
    warnings: []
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
    app.chats = [{
      name: 'tavern',
      messageCount: 1,
      groupRef: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    }];
    await app.openChat({ name: 'tavern' });
    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.selectedChat.name, 'tavern');
    assert.equal(app.selectedChat.groupSource.characterId, 'alice');
    assert.equal(app.selectedChat.groupSource.chatName, 'tavern');
    assert.equal(app.isGroupChat, true);
    assert.equal(app.groupOwnerId, 'alice');
    assert.equal(app.promptCharacter.id, 'alice');
    assert.equal(app.chatInfo().groupSource.characterId, 'alice');
    assert.equal(app.chatInfo().groupSource.chatName, 'tavern');
  } finally {
    await harness.dispose();
  }
});

test('removing the viewing participant switches to the group owner', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/characters/alice/chats/tavern/group/bob/remove', () => ({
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
      name: 'tavern',
      groupSource: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    };
    app.chatHeader = {
      chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } }
    };
    let loadedCharacter = '';
    app.characterById = async id => (id === 'alice'
      ? { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null }
      : null);
    app.loadChats = async character => {
      loadedCharacter = character.id;
      app.chats = [];
    };
    app.loadCharacterEditor = async () => {};

    await app.removeGroupCharacter({ id: 'bob', name: 'Bob' });

    assert.equal(loadedCharacter, 'alice');
    assert.equal(app.selectedCharacter.id, 'alice');
    assert.equal(app.selectedChat, null);
  } finally {
    await harness.dispose();
  }
});

test('closes the speaker portrait when the displayed participant is removed', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/characters/alice/chats/tavern/group/bob/remove', () => ({
    header: { chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }] } } },
    revision: 'r2',
    removed: true
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.selectedChat = { characterId: 'alice', name: 'tavern' };
    app.chatHeader = {
      chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } }
    };
    app.chatRevision = 'r1';
    app.loadChats = async () => {};
    app.loadGroupChats = async () => {};
    app.scrollMessagesToBottom = () => {};
    app.toggleSpeakerPortrait({ id: 'bob', name: 'Bob', hasAvatar: true, avatarUrl: '/bob.png' });
    assert.equal(app.portraitOpen, true);

    await app.removeGroupCharacter({ id: 'bob', name: 'Bob' });

    assert.equal(app.portraitTarget, 'character');
    assert.equal(app.portraitSpeaker, null);
    assert.equal(app.portraitOpen, false);
    assert.equal(harness.env.requests.at(-1).json.expectedRevision, 'r1');
  } finally {
    await harness.dispose();
  }
});

test('keeps group cards in sync when the selected character card changes', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } }
    };
    app.groupCards = {
      alice: { id: 'alice', name: 'Alice', description: 'Old.', hasAvatar: false, avatarUrl: null },
      bob: { id: 'bob', name: 'Bob', description: 'Guest.', hasAvatar: false, avatarUrl: null }
    };
    app.characterCard = {
      id: 'alice',
      name: 'Alicia',
      description: 'New.',
      hasAvatar: true,
      avatarUrl: '/alicia.png'
    };
    await harness.settle();

    assert.equal(app.groupCards.alice.name, 'Alicia');
    assert.equal(app.groupCards.alice.description, 'New.');
    assert.equal(app.speakerInfo({ id: 'alice' }).name, 'Alicia');
    assert.equal(app.speakerInfo({ id: 'alice' }).hasAvatar, true);
  } finally {
    await harness.dispose();
  }
});

test('retries transient group card fetch failures', async () => {
  const env = createBrowserEnvironment();
  let bobCalls = 0;
  env.route('GET', '/api/characters/bob', () => {
    bobCalls += 1;
    if (bobCalls === 1) return env.json({ error: 'temporary' }, { status: 500 });
    return {
      character: { id: 'bob', name: 'Bob', description: 'The guest.', hasAvatar: false, avatarUrl: null }
    };
  });
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'alice', name: 'Alice', description: 'The host.', hasAvatar: false, avatarUrl: null };
    app.chatHeader = {
      chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } }
    };
    app.groupCards = {};

    const first = await app.ensureGroupCards();
    assert.equal(first.find(card => card.id === 'bob').description, '');
    assert.equal(app.groupCards.bob, undefined);

    const second = await app.ensureGroupCards();
    assert.equal(second.find(card => card.id === 'bob').description, 'The guest.');
    assert.equal(app.groupCards.bob.description, 'The guest.');
    assert.equal(bobCalls, 2);
  } finally {
    await harness.dispose();
  }
});

test('blocks participant removal while the chat is generating', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null };
    app.selectedChat = { characterId: 'alice', name: 'tavern' };
    app.chatHeader = {
      chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } }
    };
    app.isGenerating = true;

    await app.removeGroupCharacter({ id: 'bob', name: 'Bob' });

    assert.equal(harness.env.requests.length, 0);
    assert.equal(app.groupAdding, false);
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

test('resolves character and user macro speaker tags in one message', () => {
  const parts = splitTextOnSpeaker('<speaker>{{char}}</speaker> One. <speaker>{{user}}</speaker> Two. <speaker>{{char}}</speaker> Three.');
  const segments = speakerSegments(parts, { id: 'iris', name: 'Iris' }, [], {
    userSpeaker: { id: 'p1', name: 'Master', user: true },
    characterSpeaker: { id: 'iris', name: 'Iris' },
    userName: 'Master'
  });
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Iris', 'Master', 'Iris']);
  assert.deepEqual(segments.map(segment => Boolean(segment.speaker.user)), [false, true, false]);
  assert.deepEqual(
    segments.map(segment => segment.parts.filter(part => part.type === 'text').map(part => part.text).join('')),
    ['One.', 'Two.', 'Three.']
  );
});

test('keeps user speaker tags out of the group speaker chain', () => {
  const messages = [
    textMessageFixture('<speaker>{{char}}</speaker> One. <speaker>{{user}}</speaker> Two. <speaker>{{char}}</speaker> Three.', { speaker: { name: 'Alice' } }),
    textMessageFixture('<speaker>{{user}}</speaker> Four.', { speaker: { name: 'Alice' } })
  ];
  const chain = speakerChain(messages, {
    participants,
    initialSpeaker: participants[0],
    userSpeaker: { id: 'p1', name: 'Master', user: true }
  });
  assert.equal(chain[0].first.name, 'Alice');
  assert.equal(chain[0].end.name, 'Alice');
  assert.equal(chain[1].start.name, 'Alice');
  assert.equal(chain[1].end.name, 'Alice');
});

test('ignores speaker tags inside display-hidden inline tags in the group speaker chain', () => {
  const raw = '<speaker>Alice</speaker>One. <artifact><speaker>Bob</speaker></artifact>';
  const open = raw.indexOf('<artifact>');
  const message = messageFixture({
    id: 'msg_hidden_speaker',
    swipes: [{
      id: 'sw_hidden_speaker',
      speaker: { id: 'alice', name: 'Alice' },
      rounds: [{
        segments: [textSegment(raw, { id: 'seg_hidden_speaker' })],
        inlineExecutions: [{
          id: 'ie_hidden_speaker',
          name: 'artifact',
          arguments: { content: 'x' },
          anchor: { start: { segmentId: 'seg_hidden_speaker', offset: open }, end: { segmentId: 'seg_hidden_speaker', offset: raw.length } },
          stripFromDisplay: true
        }]
      }]
    }]
  });
  const chain = speakerChain([message], { participants, initialSpeaker: participants[0] });
  assert.equal(chain[0].end.name, 'Alice');
  assert.equal(chain[0].speakers.some(speaker => speaker.name === 'Bob'), false);
});

test('sends macro speaker blocks as alternating prompt roles', () => {
  const messages = [textMessageFixture('<speaker>{{char}}</speaker> Hello.\n\n<speaker>{{user}}</speaker> Hi.\n\n<speaker>{{char}}</speaker> {{char}} again.', { speaker: { name: 'Iris' } })];
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', messages);
  assert.deepEqual(prompt.slice(1), [
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: 'Hi.' },
    { role: 'assistant', content: 'Iris again.' }
  ]);
});

test('resolves macro speaker roles in group prompts', () => {
  const messages = [textMessageFixture('<speaker>{{char}}</speaker> Hello. <speaker>{{user}}</speaker> Hi.', { speaker: { name: 'Alice' } })];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
    },
    chain: speakerChain(messages, {
      participants,
      initialSpeaker: participants[0],
      userSpeaker: { id: 'p1', name: 'Master', user: true }
    })
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, merge: KEEP_MERGE });
  const assistantIndex = built.messages.findIndex(message => (
    message.role === 'assistant' && message.content === '<speaker>Alice</speaker>\nHello.'
  ));
  const userIndex = built.messages.findIndex(message => message.role === 'user' && message.content === 'Hi.');
  assert.ok(assistantIndex >= 0);
  assert.equal(userIndex, assistantIndex + 1);
});

test('preserves explicit character speaker tags in group chat prompts', () => {
  const messages = [textMessageFixture('<speaker>Alice</speaker>\nFirst line.\n\n<speaker>Bob</speaker>\nSecond line.', { speaker: { name: 'Alice' } })];
  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
    },
    chain: speakerChain(messages, { participants, initialSpeaker: participants[0] })
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, { group, merge: KEEP_MERGE });
  const assistant = built.messages.filter(message => message.role === 'assistant').map(message => message.content);
  assert.deepEqual(assistant, [
    '<speaker>Alice</speaker>\nFirst line.',
    '<speaker>Bob</speaker>\nSecond line.'
  ]);

  const stored = buildPromptWithSegments({ name: 'Alice' }, 'Master', [
    textMessageFixture('<speaker>Alice</speaker>\nFirst line.\n\n<speaker>Bob</speaker>\nSecond line.', { speaker: { name: 'Alice' } })
  ], null, { group, merge: KEEP_MERGE });
  const storedAssistant = stored.messages.filter(message => message.role === 'assistant').map(message => message.content);
  assert.deepEqual(storedAssistant, [
    '<speaker>Alice</speaker>\nFirst line.',
    '<speaker>Bob</speaker>\nSecond line.'
  ]);
});

test('renders macro user turns in a greeting and prompts them as user roles', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.contextDoc = normalizeContextDocument({ blocks: [{ kind: 'chat', enabled: true }, { kind: 'input', enabled: true, role: 'user' }] });
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.personas = [{ id: 'p1', name: 'Master', hasAvatar: true, avatarUrl: '/master.png' }];
    app.uiSettings = { ...app.uiSettings, personaId: 'p1' };
    app.messages = [textMessageFixture('<speaker>{{char}}</speaker> Hello.\n\n<speaker>{{user}}</speaker> Hi.\n\n<speaker>{{char}}</speaker> Again.', { speaker: { name: 'Iris' } })];

    const segments = app.messageSegments(app.messages[0], 0);
    assert.deepEqual(segments.map(segment => segment.speaker.name), ['Iris', 'Master', 'Iris']);
    assert.equal(app.segmentIsUser(segments[1]), true);
    assert.equal(app.segmentIsPrimary(segments[1]), false);
    assert.equal(app.segmentAvatarUrl(segments[1]), '/master.png');
    assert.equal(app.messageSpeakerChain[0].end.name, 'Iris');

    const built = await app.assemblePrompt({ mode: 'generation' });
    const history = built.messages.filter(message => message.role !== 'system');
    assert.deepEqual(history.map(message => message.role), ['assistant', 'user', 'assistant']);
    assert.deepEqual(history.map(message => message.content), ['Hello.', 'Hi.', 'Again.']);
  } finally {
    await harness.dispose();
  }
});

test('keeps a greeting that ends on a user turn as the last user role', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = prepareChat(harness);
    app.contextDoc = normalizeContextDocument({ blocks: [{ kind: 'chat', enabled: true }, { kind: 'input', enabled: true, role: 'user' }] });
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.messages = [textMessageFixture('<speaker>{{char}}</speaker> Hello.\n\n<speaker>{{user}}</speaker> Hi.', { speaker: { name: 'Iris' } })];

    assert.equal(app.messageSpeakerChain[0].end.name, 'Iris');
    const built = await app.assemblePrompt({ mode: 'generation' });
    const history = built.messages.filter(message => message.role !== 'system');
    assert.deepEqual(history.map(message => message.role), ['assistant', 'user']);
    assert.equal(history[1].content, 'Hi.');
  } finally {
    await harness.dispose();
  }
});

test('splits macro user speaker turns in prompt parts', () => {
  const messages = [messageFixture({
    swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('<speaker>{{char}}</speaker> Hello. <speaker>{{user}}</speaker> Hi.')] }] }]
  })];
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', messages);
  assert.deepEqual(prompt.slice(1), [
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: 'Hi.' }
  ]);
});
test('resolves speaker macro tags case-insensitively', () => {
  const parts = splitTextOnSpeaker('<speaker>{{Char}}</speaker> One. <speaker>{{USER}}</speaker> Two.');
  const segments = speakerSegments(parts, { id: 'iris', name: 'Iris' }, [], {
    userSpeaker: { id: 'p1', name: 'Master', user: true },
    characterSpeaker: { id: 'iris', name: 'Iris' },
    userName: 'Master'
  });
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Iris', 'Master']);
  assert.deepEqual(segments.map(segment => Boolean(segment.speaker.user)), [false, true]);
});

test('resolves the character macro to the message character in a group greeting', () => {
  const messages = [textMessageFixture('<speaker>{{char}}</speaker> Bob here.', { speaker: { name: 'Bob' } })];
  const chain = speakerChain(messages, {
    participants,
    initialSpeaker: participants[0],
    userSpeaker: { id: 'p1', name: 'Master', user: true }
  });
  assert.equal(chain[0].start.name, 'Alice');
  assert.equal(chain[0].end.name, 'Bob');

  const group = {
    participants,
    primaryId: 'alice',
    cards: {
      alice: { id: 'alice', name: 'Alice', description: 'The host.' },
      bob: { id: 'bob', name: 'Bob', description: 'The guest.' }
    },
    chain
  };
  const built = buildPromptWithSegments({ name: 'Bob' }, 'Master', messages, null, {
    group,
    includeNames: true,
    merge: KEEP_MERGE
  });
  const entry = built.messages.find(message => message.role === 'assistant' && message.content === 'Bob here.');
  assert.ok(entry);
  assert.equal(entry.name, 'Bob');
});

test('names function tool calls after the character following a user turn', () => {
  const messages = [messageFixture({
    swipes: [{
      speaker: { name: 'Alice' },
      rounds: [roundFixture({
        segments: [textSegment('<speaker>{{char}}</speaker> First.<speaker>{{user}}</speaker>Question.')],
        tools: [toolFixture({ name: 'lookup', arguments: '{"q":"x"}', result: 'found' })]
      })]
    }]
  })];
  const chain = speakerChain(messages, {
    participants,
    initialSpeaker: participants[0],
    userSpeaker: { id: 'p1', name: 'Master', user: true }
  });
  const group = {
    participants,
    primaryId: 'alice',
    cards: { alice: { id: 'alice', name: 'Alice', description: 'The host.' } },
    chain
  };
  const built = buildPromptWithSegments({ name: 'Alice' }, 'Master', messages, null, {
    group,
    includeNames: true,
    merge: KEEP_MERGE
  });
  const call = built.messages.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
  assert.ok(call);
  assert.equal(call.name, 'Alice');
});

test('keeps a group draft under its owner chat when display names shift', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.user = { id: 'u1', name: 'Master' };
  app.selectedCharacter = { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null };
  const groupSource = { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' };
  try {
    app.selectedChat = { characterId: 'bob', characterName: 'Bob', name: 'tavern 3', groupSource };
    writeChatDraft(env.storage, app.user, 'bob', 'tavern 3', 'Old viewer draft');
    writeChatDraft(env.storage, app.user, 'alice', 'tavern', 'Half-written');
    app.restoreChatDraft();
    assert.equal(app.draftMessage, 'Half-written');
    assert.equal(readChatDraft(env.storage, app.user, 'bob', 'tavern 3'), 'Old viewer draft');

    app.draftMessage = 'Kept across the shift';
    app.saveChatDraft();
    app.selectedChat = { characterId: 'bob', characterName: 'Bob', name: 'tavern 2', groupSource };
    app.restoreChatDraft();
    assert.equal(app.draftMessage, 'Kept across the shift');

    writeChatDraft(env.storage, app.user, 'alice', 'tavern', '');
    writeChatDraft(env.storage, app.user, 'bob', 'tavern', 'Own chat draft');
    app.restoreChatDraft();
    assert.equal(app.draftMessage, '');
    assert.equal(readChatDraft(env.storage, app.user, 'bob', 'tavern'), 'Own chat draft');
  } finally {
    await harness.dispose();
  }
});

test('remembers and restores the last group chat through its owner reference', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.user = { id: 'u1', name: 'Master' };
  app.selectedCharacter = { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null };
  const groupSource = { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' };
  try {
    app.selectedChat = { characterId: 'bob', characterName: 'Bob', name: 'tavern 3', groupSource };
    app.rememberLastChat();
    assert.deepEqual(readLastChat(env.storage, app.user), {
      characterId: 'bob',
      name: 'tavern 3',
      group: { characterId: 'alice', chatName: 'tavern' }
    });
  } finally {
    await harness.dispose();
  }

  const restoreEnv = createBrowserEnvironment();
  const restoreHarness = createAppHarness({ environment: restoreEnv, mount: false });
  const restoreApp = prepareChat(restoreHarness);
  restoreApp.user = { id: 'u1', name: 'Master' };
  writeLastChat(restoreEnv.storage, restoreApp.user, 'bob', 'tavern 3', {
    characterId: 'alice',
    chatName: 'tavern'
  });
  let captured = null;
  restoreApp.characterById = async () => ({ id: 'bob', name: 'Bob' });
  restoreApp.selectCharacter = async (character, openFirst, options) => {
    captured = { character, openFirst, options };
    restoreApp.selectedChat = { name: 'tavern 2' };
  };
  try {
    assert.equal(await restoreApp.restoreLastChat(), true);
    assert.deepEqual(captured.options.chatRef, { characterId: 'alice', chatName: 'tavern' });
    assert.equal(captured.options.chatName, 'tavern 3');
    assert.equal(captured.openFirst, false);
  } finally {
    await restoreHarness.dispose();
  }
});

test('opens a participant group row by owner reference when its name changed', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({
    chats: [{
      name: 'tavern 2',
      messageCount: 1,
      lastMessage: 'Hello.',
      groupRef: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    }]
  }));
  env.route('GET', '/api/characters/alice/chats/tavern', () => ({
    header: {
      chat_metadata: {
        group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] }
      }
    },
    revision: 'r1',
    messages: [textMessageFixture('Hello.', { speaker: { name: 'Alice' } })],
    imageMetadata: {},
    warnings: []
  }));
  env.route('GET', '/api/characters/bob', () => ({
    character: { id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null, first_mes: '' }
  }));
  env.route('GET', '/api/characters/alice', () => ({
    character: { id: 'alice', name: 'Alice', hasAvatar: false, avatarUrl: null, first_mes: '' }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.user = { id: 'u1', name: 'Master' };
    await app.selectCharacter({ id: 'bob', name: 'Bob', hasAvatar: false, avatarUrl: null }, false, {
      chatRef: { characterId: 'alice', chatName: 'tavern' },
      keepEmpty: true
    });
    assert.equal(app.selectedCharacter.id, 'bob');
    assert.equal(app.selectedChat.name, 'tavern 2');
    assert.equal(app.selectedChat.groupSource.characterId, 'alice');
    assert.equal(app.selectedChat.groupSource.chatName, 'tavern');
  } finally {
    await harness.dispose();
  }
});
