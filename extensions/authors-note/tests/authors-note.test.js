import { textMessageFixture } from '../../../tests/support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { authorNoteSources, sidebarTabs } from '../../../public/extension-core/registry.js';
import {
  CHAT_NOTE_DEFAULT_DEPTH,
  CHAT_NOTE_DEFAULT_ROLE,
  CHAT_NOTE_MAX_DEPTH,
  CHAT_NOTE_MAX_TEXT,
  characterAuthorNoteText,
  chatAuthorNotePlan,
  effectiveNoteMode,
  normalizeChatNote,
  normalizeChatNoteDepth,
  normalizeChatNoteRole
} from '../client.js';

test('normalizes chat author notes, modes, depth, and role', () => {
  const defaults = { text: '', mode: '', depth: CHAT_NOTE_DEFAULT_DEPTH, role: CHAT_NOTE_DEFAULT_ROLE };
  assert.deepEqual(normalizeChatNote(null), defaults);
  assert.deepEqual(normalizeChatNote({ text: 'Rule.', mode: 'both' }), { ...defaults, text: 'Rule.', mode: 'both' });
  assert.deepEqual(normalizeChatNote({ text: 'Rule.', mode: 'invalid' }), { ...defaults, text: 'Rule.' });
  assert.equal(normalizeChatNote({ text: 'x'.repeat(CHAT_NOTE_MAX_TEXT + 10) }).text.length, CHAT_NOTE_MAX_TEXT);
  assert.equal(normalizeChatNote({ text: 5 }).text, '');
  assert.equal(normalizeChatNoteDepth(-4), 0);
  assert.equal(normalizeChatNoteDepth(3.6), 4);
  assert.equal(normalizeChatNoteDepth(CHAT_NOTE_MAX_DEPTH + 50), CHAT_NOTE_MAX_DEPTH);
  assert.equal(normalizeChatNoteDepth('bad'), CHAT_NOTE_DEFAULT_DEPTH);
  assert.equal(normalizeChatNoteRole('assistant'), 'assistant');
  assert.equal(normalizeChatNoteRole('bad'), CHAT_NOTE_DEFAULT_ROLE);
});

test('reads character author notes only when enabled', () => {
  assert.equal(characterAuthorNoteText({ authorNote: { text: 'Stay tense.' } }), 'Stay tense.');
  assert.equal(characterAuthorNoteText({ authorNote: { enabled: false, text: 'Hidden.' } }), '');
  assert.equal(characterAuthorNoteText({}), '');
  assert.equal(characterAuthorNoteText({ authorNote: { text: 4 } }), '');
});

test('chooses an effective mode without overriding an explicit choice', () => {
  assert.equal(effectiveNoteMode({ text: '', mode: '' }, ''), 'chat');
  assert.equal(effectiveNoteMode({ text: '', mode: '' }, 'Character rule.'), 'character');
  assert.equal(effectiveNoteMode({ text: 'Chat rule.', mode: '' }, 'Character rule.'), 'chat');
  assert.equal(effectiveNoteMode({ text: 'Chat rule.', mode: 'character' }, 'Character rule.'), 'character');
  assert.equal(effectiveNoteMode({ text: '', mode: 'both' }, 'Character rule.'), 'both');
});

test('builds prompt notes and character suppression from chat metadata', () => {
  const character = { authorNote: { enabled: true, text: 'Character rule.', depth: 2, role: 'system' } };
  const chatNote = text => ({ authorsNote: { text, mode: '' } });

  assert.deepEqual(chatAuthorNotePlan({}, character), {
    mode: 'character',
    notes: [],
    suppressCharacter: false
  });

  const chatOnly = chatAuthorNotePlan({ authorsNote: { text: 'Chat rule.', mode: 'chat' } }, character);
  assert.equal(chatOnly.mode, 'chat');
  assert.equal(chatOnly.suppressCharacter, true);
  assert.deepEqual(chatOnly.notes, [{
    text: 'Chat rule.',
    depth: CHAT_NOTE_DEFAULT_DEPTH,
    role: CHAT_NOTE_DEFAULT_ROLE
  }]);

  const both = chatAuthorNotePlan({ authorsNote: { text: 'Chat rule.', mode: 'both' } }, character);
  assert.equal(both.mode, 'both');
  assert.equal(both.suppressCharacter, false);
  assert.deepEqual(both.notes, [{
    text: 'Chat rule.',
    depth: CHAT_NOTE_DEFAULT_DEPTH,
    role: CHAT_NOTE_DEFAULT_ROLE
  }]);

  const custom = chatAuthorNotePlan({ authorsNote: { text: 'Chat rule.', mode: 'chat', depth: 8, role: 'assistant' } }, character);
  assert.deepEqual(custom.notes, [{ text: 'Chat rule.', depth: 8, role: 'assistant' }]);

  const implicitChat = chatAuthorNotePlan(chatNote('Chat rule.'), character);
  assert.equal(implicitChat.mode, 'chat');
  assert.equal(implicitChat.suppressCharacter, true);

  const noCharacter = chatAuthorNotePlan({ authorsNote: { text: 'Chat rule.', mode: 'character' } }, {});
  assert.equal(noCharacter.mode, 'chat');
  assert.equal(noCharacter.notes.length, 1);
});

test('registers the sidebar tab, prompt provider, and stores chat data beside the chat', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  prepareChat(harness);
  let storedData = {};
  env.route('GET', '/api/characters/iris/chats/tavern/data', () => ({ data: storedData }));
  env.route('PATCH', '/api/characters/iris/chats/tavern/data', request => {
    storedData = { ...storedData, [request.json.key]: request.json.value };
    return { data: request.json.value };
  });
  const handle = await setupExtension(harness, 'authors-note', { name: "Author's Note" });

  try {
    assert.deepEqual(sidebarTabs.map(item => item.id), ['authors-note']);
    assert.equal(sidebarTabs[0].label, "Author's Note");
    assert.equal(sidebarTabs[0].icon, 'icon-authors-note');
    assert.equal(sidebarTabs[0].when(), true);
    assert.equal(authorNoteSources.length, 1);

    assert.equal(handle.api.chat.character().name, 'Iris');
    await handle.api.chat.setData({ text: 'Chat rule.', mode: 'chat' });
    assert.deepEqual(storedData['authors-note'], { text: 'Chat rule.', mode: 'chat' });
    assert.deepEqual(await handle.api.chat.data(), { text: 'Chat rule.', mode: 'chat' });
    assert.equal(harness.request('PUT', '/api/characters/iris/chats/tavern'), null);

    const panel = sidebarTabs[0].component;
    panel.computed.chatText.set.call({}, 'Edited rule.');
    panel.methods.save();
    await harness.settle();
    assert.equal(storedData['authors-note'].text, 'Edited rule.');
    assert.equal(storedData['authors-note'].depth, CHAT_NOTE_DEFAULT_DEPTH);
    assert.equal(storedData['authors-note'].role, CHAT_NOTE_DEFAULT_ROLE);
  } finally {
    await handle.close();
    await harness.dispose();
  }

  assert.equal(sidebarTabs.length, 0);
  assert.equal(authorNoteSources.length, 0);
});

test('adds the chat author note to assembled prompts by mode', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  let note = { text: '', mode: '' };
  env.route('GET', '/api/characters/iris/chats/tavern/data', () => ({ data: { 'authors-note': note } }));
  const handle = await setupExtension(harness, 'authors-note');
  app.characterCard.authorNote = { enabled: true, text: 'Character rule.', depth: 1, role: 'system' };
  app.messages = [
    textMessageFixture('One.', { speaker: { name: 'Iris' } }),
    textMessageFixture('Two.', { name: 'Reader', role: 'user' })
  ];

  async function noteTexts(mode, text) {
    note = { text, mode };
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [] });
    await harness.settle();
    const built = await app.assemblePrompt({ mode: 'inspect' });
    return built.segments.filter(segment => segment.category === 'author-note').map(segment => segment.text);
  }

  try {
    assert.deepEqual(await noteTexts('', ''), ['Character rule.']);
    assert.deepEqual(await noteTexts('character', 'Chat rule.'), ['Character rule.']);
    assert.deepEqual(await noteTexts('chat', 'Chat rule.'), ['Chat rule.']);
    assert.deepEqual((await noteTexts('both', 'Chat rule.')).sort(), ['Character rule.', 'Chat rule.']);
    assert.deepEqual(await noteTexts('', 'Chat rule.'), ['Chat rule.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
