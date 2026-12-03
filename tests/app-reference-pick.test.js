import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';

function characterRoute(env) {
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'hana', name: 'Hana', hasAvatar: false, creatorNotes: 'A cook.', hasCard: true }],
    total: 1,
    allTotal: 1,
    page: 1,
    pageCount: 1,
    deletedCount: 0,
    personas: []
  }));
  env.route('GET', '/api/characters/hana/chats', () => ({
    chats: [
      { name: 'Campfire', messageCount: 2, lastMessage: 'Hello there.' },
      { name: 'Kitchen', messageCount: 1, lastMessage: 'Baking.' }
    ]
  }));
}

test('picks a reference chat through the sidebars and restores them', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    harness.app.characterPanelOpen = false;
    harness.app.chatPanelOpen = false;
    harness.app.sidebarTab = 'authors-note';
    harness.app.groupAddMode = true;

    const picking = harness.app.extensionPickCharacterChat();
    assert.equal(harness.app.referencePickMode, 'character');
    assert.equal(harness.app.characterPanelOpen, true);
    assert.equal(harness.app.chatPanelOpen, true);
    assert.equal(harness.app.sidebarTab, 'chats');
    assert.equal(harness.app.groupAddMode, false);

    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    assert.equal(harness.app.referencePickMode, 'chat');
    assert.deepEqual(harness.app.referenceChats.map(chat => chat.name), ['Campfire', 'Kitchen']);

    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    const selection = await picking;
    assert.equal(selection.character.id, 'hana');
    assert.equal(selection.chat.name, 'Campfire');
    assert.equal(harness.app.referencePickMode, '');
    assert.deepEqual(harness.app.referenceChats, []);
    assert.equal(harness.app.characterPanelOpen, false);
    assert.equal(harness.app.chatPanelOpen, false);
    assert.equal(harness.app.sidebarTab, 'authors-note');
  } finally {
    await harness.dispose();
  }
});

test('switches between the reference sidebars on small screens', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    harness.env.window.matchMedia = () => ({
      matches: true,
      media: '(max-width: 900px)',
      addEventListener() {},
      removeEventListener() {}
    });
    harness.app.characterPanelOpen = false;
    harness.app.chatPanelOpen = false;

    const picking = harness.app.extensionPickCharacterChat();
    assert.equal(harness.app.referencePickMode, 'character');
    assert.equal(harness.app.characterPanelOpen, true);
    assert.equal(harness.app.chatPanelOpen, false);

    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    assert.equal(harness.app.referencePickMode, 'chat');
    assert.equal(harness.app.characterPanelOpen, false);
    assert.equal(harness.app.chatPanelOpen, true);

    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    const selection = await picking;
    assert.equal(selection.chat.name, 'Campfire');
    assert.equal(harness.app.characterPanelOpen, false);
    assert.equal(harness.app.chatPanelOpen, false);
  } finally {
    await harness.dispose();
  }
});

test('cancels the reference pick from the sidebars', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    const picking = harness.app.extensionPickCharacterChat();
    harness.app.cancelReferencePick();
    assert.equal(await picking, null);
    assert.equal(harness.app.referencePickMode, '');
  } finally {
    await harness.dispose();
  }
});

test('picks a character without opening the chat step', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    harness.app.characterPanelOpen = false;
    harness.app.chatPanelOpen = false;
    const picking = harness.app.extensionPickCharacterChat({ characterOnly: true });
    assert.equal(harness.app.referencePickMode, 'character');
    assert.equal(harness.app.referencePickCharacterOnly, true);
    assert.equal(harness.app.characterPanelOpen, true);
    assert.equal(harness.app.chatPanelOpen, false);

    await harness.app.loadCharacters();
    harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    const selection = await picking;
    assert.equal(selection.character.id, 'hana');
    assert.equal(selection.chat, null);
    assert.equal(harness.app.referencePickMode, '');
    assert.equal(harness.app.referencePickCharacterOnly, false);
    assert.equal(harness.app.characterPanelOpen, false);
    assert.equal(harness.app.chatPanelOpen, false);
  } finally {
    await harness.dispose();
  }
});

test('closing a panel cancels the reference pick', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    const picking = harness.app.extensionPickCharacterChat();
    harness.app.toggleRightPanel('characters');
    assert.equal(await picking, null);
    assert.equal(harness.app.referencePickMode, '');
  } finally {
    await harness.dispose();
  }
});

test('switching main tabs cancels the reference pick', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    harness.app.activeTab = 'character';
    const picking = harness.app.extensionPickCharacterChat();
    await harness.app.selectTab('chat');
    assert.equal(await picking, null);
    assert.equal(harness.app.referencePickMode, '');
  } finally {
    await harness.dispose();
  }
});

test('restores the sidebar and list state after a reference pick', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    harness.app.personaPanelOpen = true;
    harness.app.toastPanelOpen = true;
    harness.app.rightExtensionPanelId = 'notes';
    harness.app.groupAddMode = true;
    harness.app.characterSearch = 'hana';
    harness.app.characterPage = 2;

    const picking = harness.app.extensionPickCharacterChat();
    assert.equal(harness.app.personaPanelOpen, false);
    assert.equal(harness.app.toastPanelOpen, false);
    assert.equal(harness.app.rightExtensionPanelId, '');
    assert.equal(harness.app.characterSearch, '');
    assert.equal(harness.app.characterPage, 1);

    harness.app.cancelReferencePick();
    assert.equal(harness.app.referencePickMode, '');
    assert.equal(harness.app.personaPanelOpen, true);
    assert.equal(harness.app.toastPanelOpen, true);
    assert.equal(harness.app.rightExtensionPanelId, 'notes');
    assert.equal(harness.app.groupAddMode, true);
    assert.equal(harness.app.characterSearch, 'hana');
    assert.equal(harness.app.characterPage, 2);
    assert.equal(await picking, null);
    await harness.settle();
  } finally {
    await harness.dispose();
  }
});

test('switching character edit tabs cancels the reference pick', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    harness.app.characterEditTab = 'greetings';
    const picking = harness.app.extensionPickCharacterChat();
    assert.equal(harness.app.referencePickMode, 'character');
    harness.app.selectCharacterEditTab('main');
    assert.equal(await picking, null);
    assert.equal(harness.app.referencePickMode, '');
    assert.equal(harness.app.characterEditTab, 'main');
  } finally {
    await harness.dispose();
  }
});

test('ignores deleted characters while picking', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    characterRoute(harness.env);
    const picking = harness.app.extensionPickCharacterChat();
    const selection = await harness.app.chooseReferenceCharacter({ id: 'gone', name: 'Gone', deleted: true });
    assert.deepEqual(selection, []);
    assert.equal(harness.app.referencePickCharacter, null);
    harness.app.cancelReferencePick();
    assert.equal(await picking, null);
  } finally {
    await harness.dispose();
  }
});
