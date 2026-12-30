import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBrowserEnvironment, jsonResponse, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes } from './support/chat-fixture.js';
import { begin as beginActivity, end as endActivity } from '../public/extension-core/activity.js';
import { readChatDraft, writeChatDraft } from '../public/session-prefs.js';
import { messageDisplayText, messageGenerationOf, messageIsUser, messageReasoningText } from '../public/message-view.js';
import { messageFixture, textSegment } from './support/message-fixtures.js';

function sessionEnvironment() {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/me', () => ({ user: { id: 'u1', name: 'Master' } }));
  env.route('GET', '/api/users', () => ({ users: [{ id: 'u1', name: 'Master' }] }));
  env.route('GET', '/api/ui-settings', () => ({
    settings: { autoLoadLastChat: false, characterPageSize: 20 },
    stored: true
  }));
  env.route('GET', '/api/context', () => ({ contexts: [{ name: 'default', context: null }], active: 'default' }));
  env.route('GET', '/api/tools', () => ({ tools: {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));
  env.route('GET', '/api/characters', () => ({
    characters: [],
    personas: [],
    total: 0,
    allTotal: 0,
    page: 1,
    pageCount: 1
  }));
  return env;
}

test('loads a full session without a browser', async () => {
  const env = sessionEnvironment();
  const harness = createAppHarness({ environment: env });
  await harness.ready;
  await harness.settle();

  assert.equal(harness.app.user.id, 'u1');
  assert.equal(harness.app.loading, false);
  assert.equal(harness.app.error, '');
  assert.equal(harness.app.uiSettings.autoLoadLastChat, false);
  assert.ok(harness.request('GET', '/api/me'));
  assert.ok(harness.request('GET', '/api/tools'));
  assert.ok(harness.request('GET', '/api/characters'));
  assert.ok(env.requests.some(request => request.path === '/api/generate') === false);

  await harness.dispose();
});

test('defaults the character list to Updated newest and preselects the first character when no last chat exists', async () => {
  const env = sessionEnvironment();
  env.route('GET', '/api/ui-settings', () => ({
    settings: { autoLoadLastChat: true, characterPageSize: 20 },
    stored: true
  }));
  env.route('GET', '/api/characters', () => ({
    characters: [
      { id: 'first', name: 'First', hasCard: true, hasAvatar: false, avatarUrl: null },
      { id: 'second', name: 'Second', hasCard: true, hasAvatar: false, avatarUrl: null }
    ],
    personas: [],
    total: 2,
    allTotal: 2,
    page: 1,
    pageCount: 1,
    deletedCount: 0
  }));
  env.route('GET', '/api/characters/first/chats', () => ({ chats: [], archivedCount: 0 }));
  env.route('GET', '/api/characters/first', () => ({
    character: { id: 'first', name: 'First', first_mes: '', alternate_greetings: [] }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    await app.refreshSession();
    await harness.settle();
    assert.equal(app.characterSort, 'updated-desc');
    assert.equal(harness.request('GET', '/api/characters').search.get('sort'), 'updated-desc');
    assert.equal(app.selectedCharacter?.id, 'first');
    assert.equal(app.selectedChat?.draft, true);
    assert.equal(app.selectedChat?.characterId, 'first');
  } finally {
    await harness.dispose();
  }
});

test('sends a message and stores a streamed reply', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/tools', () => ({ tools: {} }));
  chatRoutes(env);
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'start', model: 'test-model' },
    { type: 'reasoning', text: 'She considers the radio.' },
    { type: 'delta', text: 'Hello ' },
    { type: 'delta', text: 'there.' },
    { type: 'done', finishReason: 'stop', usage: { prompt_tokens: 12, completion_tokens: 4 } }
  ]));

  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'tavern' };
  app.chatRevision = 'r1';
  app.chatHeader = { name: 'Iris' };
  app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.' };
  app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Static hisses.')] }] }] })];
  app.draftMessage = 'Hello there';

  await app.sendMessage();
  await harness.settle();

  assert.equal(app.error, '');
  assert.equal(app.isGenerating, false);
  assert.deepEqual(app.messages.map(message => [messageIsUser(message), messageDisplayText(message)]), [
    [false, 'Static hisses.'],
    [true, 'Hello there'],
    [false, 'Hello there.']
  ]);

  const reply = app.messages[2];
  assert.equal(app.openReasoning[2], undefined);
  assert.equal(app.isReasoningOpen(2), false);
  assert.equal(messageReasoningText(reply), 'She considers the radio.');
  const generationMeta = messageGenerationOf(reply);
  assert.equal(generationMeta.model, 'test-model');
  assert.equal(generationMeta.finishReason, 'stop');
  assert.deepEqual(generationMeta.usage, { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 });

  const saves = harness.requests('PUT', '/api/characters/iris/chats/tavern');
  assert.equal(saves.length, 2);
  assert.equal(saves[0].json.messages.length, 2);
  assert.equal(saves[1].json.messages.length, 3);

  const generation = harness.request('POST', '/api/generate');
  assert.ok(generation);
  assert.equal(generation.json.messages.at(-1).content, 'Hello there');

  await harness.dispose();
});

test('applies and reverts UI settings as a draft', async () => {
  const env = sessionEnvironment();
  env.route('PUT', '/api/ui-settings', request => ({ settings: request.json }));
  const harness = createAppHarness({ environment: env });
  await harness.ready;
  await harness.settle();

  const app = harness.app;
  assert.equal(app.settingsHasChanges, false);

  app.coreSettingsController.setValue('reasoningMode', 'always');
  app.coreSettingsController.setValue('fontScale', 1.2);
  app.coreSettingsController.setValue('portraitTabs', 'all');
  app.coreSettingsController.setValue('tokenCounting', 'approximate');
  app.coreSettingsController.setValue('minMountedMessages', 147);
  app.coreSettingsController.setValue('minMountedMessages', '');
  assert.equal(app.settingsDraft.reasoningMode, 'always');
  assert.equal(app.settingsDraft.fontScale, 1.2);
  assert.equal(app.settingsDraft.portraitTabs, 'all');
  assert.equal(app.settingsDraft.tokenCounting, 'approximate');
  assert.equal(app.settingsDraft.minMountedMessages, 145);
  assert.equal(app.uiSettings.reasoningMode, 'streaming');
  assert.equal(app.uiSettings.fontScale, 1);
  assert.equal(app.uiSettings.portraitTabs, 'chat');
  assert.equal(app.uiSettings.minMountedMessages, 120);
  assert.equal(app.settingsHasChanges, true);
  assert.equal(harness.requests('PUT', '/api/ui-settings').length, 0);

  await app.applySettings();
  await harness.settle();
  assert.equal(app.uiSettings.reasoningMode, 'always');
  assert.equal(app.uiSettings.fontScale, 1.2);
  assert.equal(app.uiSettings.portraitTabs, 'all');
  assert.equal(app.uiSettings.tokenCounting, 'approximate');
  assert.equal(app.uiSettings.minMountedMessages, 145);
  assert.equal(app.settingsHasChanges, false);
  assert.equal(app.settingsDraft.reasoningMode, 'always');

  const save = harness.request('PUT', '/api/ui-settings');
  assert.equal(save.json.reasoningMode, 'always');
  assert.equal(save.json.fontScale, 1.2);
  assert.equal(save.json.portraitTabs, 'all');
  assert.equal(save.json.tokenCounting, 'approximate');
  assert.equal(save.json.minMountedMessages, 145);

  app.coreSettingsController.setValue('fontScale', 1.4);
  assert.equal(app.settingsHasChanges, true);
  app.revertSettings();
  assert.equal(app.settingsDraft.fontScale, 1.2);
  assert.equal(app.settingsHasChanges, false);

  await harness.dispose();
});

test('every chat settings view handler exists on the app', async () => {
  const harness = createAppHarness({ environment: sessionEnvironment(), mount: false });
  try {
    const view = await readFile(new URL('../public/views/settings/chat.html', import.meta.url), 'utf8');
    assert.match(view, /<settings-fields :settings="coreSettingsController" category="chat">/);
    const handlers = [...new Set([...view.matchAll(/@[a-zA-Z:.-]+="([A-Za-z_$][\w$]*)/g)].map(match => match[1]))];
    assert.ok(handlers.includes('setTextStyleColor'));
    for (const handler of handlers) {
      assert.equal(typeof harness.app[handler], 'function', `${handler} is missing`);
    }
  } finally {
    await harness.dispose();
  }
});

test('remembers unsent composer text per chat', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris', () => ({
    character: { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] }
  }));
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: [],
    warnings: []
  }));
  env.route('GET', '/api/characters/iris/chats/attic', () => ({
    header: { chat_metadata: {} },
    revision: 'r2',
    messages: [],
    warnings: []
  }));

  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.user = { id: 'u1', name: 'Master' };
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };

  try {
    await app.openChat({ name: 'tavern' });
    app.draftMessage = 'Half-written';
    await harness.settle();

    await app.openChat({ name: 'attic' });
    assert.equal(app.draftMessage, '');
    app.draftMessage = 'Second draft';
    await harness.settle();

    await app.openChat({ name: 'tavern' });
    assert.equal(app.draftMessage, 'Half-written');

    await app.openChat({ name: 'attic' });
    assert.equal(app.draftMessage, 'Second draft');
  } finally {
    await harness.dispose();
  }
});


test('clicking the open chat again does not reload it', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris', () => ({
    character: { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] }
  }));
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: [],
    warnings: []
  }));
  env.route('GET', '/api/characters/iris/chats/attic', () => ({
    header: { chat_metadata: {} },
    revision: 'r2',
    messages: [],
    warnings: []
  }));

  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.user = { id: 'u1', name: 'Master' };
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };

  try {
    await app.openChat({ name: 'tavern' });
    const tavernLoads = harness.requests('GET', '/api/characters/iris/chats/tavern').length;
    await app.openChatItem({ name: 'tavern' });
    assert.equal(harness.requests('GET', '/api/characters/iris/chats/tavern').length, tavernLoads);

    await app.openChatItem({ name: 'attic' });
    assert.equal(harness.requests('GET', '/api/characters/iris/chats/attic').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('clears drafts by original id when purging a deleted character', async () => {
  const env = createBrowserEnvironment();
  env.route('DELETE', '/api/trash/characters/2026-01-01-00-00-00-Alice-2', () => ({
    deleted: '2026-01-01-00-00-00-Alice-2',
    found: true
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.user = { id: 'u1', name: 'Master' };
  app.selectedCharacter = {
    id: '2026-01-01-00-00-00-Alice-2',
    originalId: 'Alice',
    name: 'Alice',
    deleted: true
  };
  app.clearSelection = () => {};
  app.loadCharacters = async () => {};
  writeChatDraft(env.storage, app.user, 'Alice', 'tavern', 'Half-written');

  try {
    await app.purgeSelectedCharacter();
    assert.equal(readChatDraft(env.storage, app.user, 'Alice', 'tavern'), '');
  } finally {
    await harness.dispose();
  }
});


test('guards chat rename and archive while generating', async () => {
  const env = createBrowserEnvironment();
  let prompts = 0;
  let confirms = 0;
  env.window.prompt = () => {
    prompts += 1;
    return 'Renamed';
  };
  env.window.confirm = () => {
    confirms += 1;
    return true;
  };
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.selectedCharacter = { id: 'iris', name: 'Iris' };
  app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'tavern' };

  try {
    app.isGenerating = true;
    await app.renameChat({ name: 'tavern' });
    await app.archiveChat({ name: 'tavern' });
    assert.equal(prompts, 0);
    assert.equal(confirms, 0);
    assert.equal(env.requests.length, 0);

    app.isGenerating = false;
    beginActivity('test');
    try {
      await app.renameChat({ name: 'tavern' });
      await app.archiveChat({ name: 'tavern' });
      assert.equal(prompts, 0);
      assert.equal(confirms, 0);
      assert.equal(env.requests.length, 0);
    } finally {
      endActivity('test');
    }
  } finally {
    await harness.dispose();
  }
});

test('composer Enter sends on desktop and inserts a newline on touch', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;

  try {
    let prevented = 0;
    let sent = 0;
    app.sendMessage = async () => {
      sent += 1;
    };

    app.composerEnter({ preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1);
    assert.equal(sent, 1);

    env.window.matchMedia = query => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener() {},
      removeEventListener() {}
    });

    app.composerEnter({ preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1);
    assert.equal(sent, 1);
  } finally {
    await harness.dispose();
  }
});


test('prompts for passwords on protected profiles and creates protected profiles', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/users/select', request => {
    if (request.json.password !== 'secret') return jsonResponse({ error: 'Incorrect password' }, { status: 401 });
    return { user: { id: 'u1', name: 'Locked', hasPassword: true } };
  });
  env.route('POST', '/api/users', request => ({
    user: { id: 'u2', name: request.json.name, hasPassword: true }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    const profile = { id: 'u1', name: 'Locked', hasPassword: true };
    await app.selectUser(profile);
    assert.equal(app.profileLoginOpen, true);
    assert.equal(app.profileLoginProfileId, 'u1');
    assert.equal(app.profileLoginName, 'Locked');
    assert.equal(app.profileLoginPassword, '');
    assert.equal(harness.requests('POST', '/api/users/select').length, 0);

    app.profileLoginPassword = 'wrong';
    await app.submitProfileLogin();
    assert.equal(app.profileLoginError, 'Incorrect password');
    assert.equal(app.profileLoginPassword, '');
    assert.equal(env.reloads(), 0);

    app.profileLoginPassword = 'secret';
    await app.submitProfileLogin();
    assert.deepEqual(harness.requests('POST', '/api/users/select').at(-1).json, {
      userId: 'u1',
      password: 'secret'
    });
    assert.equal(env.reloads(), 1);

    app.closeProfileLogin();
    assert.equal(app.profileLoginOpen, false);
    assert.equal(app.profileLoginProfileId, '');
    assert.equal(app.profileLoginName, '');
    assert.equal(app.profileLoginPassword, '');

    app.newUserName = 'New profile';
    app.newUserPassword = 'first';
    app.newUserPasswordConfirm = 'second';
    await app.createUser();
    assert.equal(app.error, 'Passwords do not match');
    assert.equal(harness.requests('POST', '/api/users').length, 0);

    app.newUserPasswordConfirm = 'first';
    await app.createUser();
    assert.equal(harness.request('POST', '/api/users').json.password, 'first');
    assert.equal(harness.request('POST', '/api/users').json.addSeraphina, true);
    assert.equal(harness.request('POST', '/api/users').json.addTutorialWisp, true);
    assert.equal(env.reloads(), 2);
  } finally {
    await harness.dispose();
  }
});

test('sends the Seraphina checkbox choice when creating a profile', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/users', request => ({
    user: { id: 'u2', name: request.json.name, hasPassword: false }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    app.allowNewProfiles = true;
    app.openCreateProfile();
    assert.equal(app.newUserAddSeraphina, true);
    assert.equal(app.newUserAddTutorialWisp, true);
    app.newUserName = 'Default card';
    await app.createUser();
    assert.equal(harness.requests('POST', '/api/users')[0].json.addSeraphina, true);
    assert.equal(harness.requests('POST', '/api/users')[0].json.addTutorialWisp, true);

    app.openCreateProfile();
    app.newUserName = 'No card';
    app.newUserAddSeraphina = false;
    app.newUserAddTutorialWisp = false;
    await app.createUser();
    assert.equal(harness.requests('POST', '/api/users')[1].json.addSeraphina, false);
    assert.equal(harness.requests('POST', '/api/users')[1].json.addTutorialWisp, false);
    app.closeCreateProfile();
    assert.equal(app.newUserAddSeraphina, true);
    assert.equal(app.newUserAddTutorialWisp, true);
  } finally {
    await harness.dispose();
  }
});

test('groups recent profiles, opens login dialogs, and hides profiles from the list', async () => {
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/me/login-visibility', request => ({
    user: { id: 'u1', name: 'Master', hiddenFromLogin: request.json.hiddenFromLogin }
  }));
  env.route('POST', '/api/users/select', () => ({
    user: { id: 'hidden', name: 'Hidden', hasPassword: true }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    app.users = [
      { id: 'a', name: 'Alpha', hasPassword: false, createdAt: '2026-01-01T00:00:00Z', lastLoginAt: '2026-01-01T00:00:00Z' },
      { id: 'b', name: 'Beta', hasPassword: true, createdAt: '2026-01-02T00:00:00Z', lastLoginAt: '2026-01-02T00:00:00Z' },
      { id: 'c', name: 'Gamma', hasPassword: false, createdAt: '2026-01-03T00:00:00Z', lastLoginAt: '2026-01-03T00:00:00Z' },
      { id: 'd', name: 'Delta', hasPassword: false, createdAt: '2026-01-04T00:00:00Z', lastLoginAt: '2026-01-04T00:00:00Z' },
      { id: 'hidden', name: 'Hidden', hasPassword: true, hiddenFromLogin: true, createdAt: '2026-01-05T00:00:00Z', lastLoginAt: '2026-01-05T00:00:00Z' }
    ];
    assert.deepEqual(app.profileUsersSorted.map(profile => profile.name), ['Delta', 'Gamma', 'Beta', 'Alpha']);
    assert.equal(app.hasHiddenProfiles, true);

    await app.selectUser(app.profileUsersSorted[0]);
    assert.equal(env.reloads(), 1);

    await app.selectUser(app.profileUsersSorted[2]);
    assert.equal(app.profileLoginOpen, true);
    assert.equal(app.profileLoginProfileId, 'b');
    assert.equal(app.profileLoginName, 'Beta');
    assert.equal(app.profileLoginPassword, '');
    assert.equal(harness.requests('POST', '/api/users/select').length, 1);
    app.closeProfileLogin();
    assert.equal(app.profileLoginOpen, false);

    app.newUserName = 'stale';
    app.newUserPassword = 'first';
    app.allowNewProfiles = true;
    app.openCreateProfile();
    assert.equal(app.createProfileOpen, true);
    assert.equal(app.newUserName, '');
    assert.equal(app.newUserPassword, '');
    assert.equal(app.newUserAddSeraphina, true);
    assert.equal(app.newUserAddTutorialWisp, true);
    app.closeCreateProfile();

    app.openOtherProfile();
    assert.equal(app.profileLoginOpen, true);
    assert.equal(app.profileLoginProfileId, '');
    assert.equal(app.profileLoginName, '');
    app.profileLoginName = 'Hidden';
    app.profileLoginPassword = 'secret';
    await app.submitProfileLogin();
    assert.deepEqual(harness.requests('POST', '/api/users/select').at(-1).json, {
      username: 'Hidden',
      password: 'secret'
    });
    assert.equal(env.reloads(), 2);
  } finally {
    await harness.dispose();
  }
});

test('uses the server hidden profile flag without receiving hidden profile records', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/me', () => ({ user: null }));
  env.route('GET', '/api/users', () => ({
    users: [{ id: 'visible', name: 'Visible', hasPassword: true, hiddenFromLogin: false }],
    hasHiddenProfiles: true
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    await app.refreshSession();
    assert.deepEqual(app.users.map(profile => profile.id), ['visible']);
    assert.equal(app.hiddenProfilesPresent, true);
    assert.equal(app.hasHiddenProfiles, true);
  } finally {
    await harness.dispose();
  }
});

test('stages admin role changes and profile creation in profile settings', async () => {
  const env = sessionEnvironment();
  const users = [
    { id: 'u1', name: 'Master', handle: 'master', role: 'admin' },
    { id: 'u2', name: 'Beta', handle: 'beta', role: 'user' },
    { id: 'u3', name: 'Gamma', handle: 'gamma', role: 'user' }
  ];
  env.route('GET', '/api/me', () => ({ user: users[0] }));
  env.route('GET', '/api/users', () => ({ users, hasHiddenProfiles: false, allowNewProfiles: true }));
  env.route('GET', '/api/admin/users', () => ({ users, deletedUsers: [], allowNewProfiles: true }));
  env.route('PUT', /^\/api\/admin\/users\/[^/]+\/role$/, request => ({
    user: { ...users.find(user => request.path.includes(`/${user.id}/`)), role: request.json.role }
  }));
  env.route('PUT', '/api/admin/settings', request => ({ allowNewProfiles: request.json.allowNewProfiles }));
  env.route('DELETE', '/api/admin/users/u2', () => ({
    user: { id: 'u2', name: 'Beta', handle: 'beta' },
    deletedUser: { handle: 'beta', name: 'Beta' }
  }));
  const harness = createAppHarness({ environment: env });
  await harness.ready;
  await harness.settle();

  const app = harness.app;
  try {
    assert.equal(app.isAdmin, true);
    assert.deepEqual(app.managedAdminProfiles.map(profile => profile.id), ['u2', 'u3']);
    const beta = app.managedAdminProfiles[0];

    app.toggleAdminProfile(beta);
    assert.equal(app.adminProfileRole(beta), 'admin');
    assert.equal(app.adminProfileChanged(beta.id), true);
    assert.equal(app.settingsHasChanges, true);
    app.toggleAdminProfile(beta);
    assert.equal(app.adminProfileRole(beta), 'user');
    assert.equal(app.adminProfileChanged(beta.id), false);
    assert.equal(app.settingsHasChanges, false);

    app.toggleAdminProfile(beta);
    app.setAllowNewProfiles(false);
    assert.equal(app.allowNewProfilesValue, false);
    assert.equal(app.allowNewProfilesChanged, true);
    app.revertSettings();
    assert.equal(app.adminProfileRole(beta), 'user');
    assert.equal(app.allowNewProfilesValue, true);
    assert.equal(app.settingsHasChanges, false);

    app.toggleAdminProfile(beta);
    app.setAllowNewProfiles(false);
    assert.equal(await app.applySettings(), true);
    assert.deepEqual(harness.request('PUT', '/api/admin/users/u2/role').json, { role: 'admin' });
    assert.deepEqual(harness.request('PUT', '/api/admin/settings').json, { allowNewProfiles: false });
    assert.equal(app.adminUsers.find(profile => profile.id === 'u2').role, 'admin');
    assert.equal(app.allowNewProfiles, false);
    assert.equal(app.settingsHasChanges, false);

    await app.deleteAdminProfile(app.adminUsers.find(profile => profile.id === 'u2'));
    assert.ok(harness.request('DELETE', '/api/admin/users/u2'));
    assert.equal(app.adminUsers.some(profile => profile.id === 'u2'), false);
    assert.deepEqual(app.adminDeletedUsers, [{ handle: 'beta', name: 'Beta' }]);
  } finally {
    await harness.dispose();
  }
});

test('restores deleted profiles and permanently deletes them from the Users list', async () => {
  const env = sessionEnvironment();
  const users = [
    { id: 'u1', name: 'Master', handle: 'master', role: 'admin' },
    { id: 'u2', name: 'Beta', handle: 'beta', role: 'user' }
  ];
  env.route('GET', '/api/me', () => ({ user: users[0] }));
  env.route('GET', '/api/users', () => ({ users, hasHiddenProfiles: false, allowNewProfiles: true }));
  env.route('GET', '/api/admin/users', () => ({
    users,
    deletedUsers: [{ handle: 'legacy', name: 'Legacy' }],
    allowNewProfiles: true
  }));
  env.route('POST', '/api/admin/deleted-users/legacy/restore', () => ({
    user: { id: 'u3', name: 'Legacy', handle: 'legacy', role: 'user' }
  }));
  env.route('DELETE', '/api/admin/deleted-users/legacy', () => ({ ok: true, handle: 'legacy' }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    await app.refreshSession();
    await app.loadAdminUsers();
    assert.deepEqual(app.managedAdminRows.map(profile => [profile.name, profile.deleted]), [
      ['Beta', false],
      ['Legacy', true]
    ]);

    const legacy = app.managedAdminRows.find(profile => profile.deleted);
    await app.restoreAdminProfile(legacy);
    assert.ok(harness.request('POST', '/api/admin/deleted-users/legacy/restore'));
    assert.equal(app.adminDeletedUsers.length, 0);
    assert.equal(app.adminUsers.some(profile => profile.id === 'u3'), true);
    assert.equal(app.managedAdminRows.some(profile => profile.deleted), false);

    app.openAdminPermanentDelete({ deleted: true, handle: 'legacy', name: 'Legacy' });
    assert.deepEqual(app.adminPermanentDeleteProfile, { handle: 'legacy', name: 'Legacy' });
    app.closeAdminPermanentDeleteDialog();
    assert.equal(app.adminPermanentDeleteProfile, null);

    app.adminDeletedUsers = [{ handle: 'legacy', name: 'Legacy' }];
    app.openAdminPermanentDelete({ deleted: true, handle: 'legacy', name: 'Legacy' });
    await app.confirmAdminPermanentDelete();
    assert.ok(harness.request('DELETE', '/api/admin/deleted-users/legacy'));
    assert.equal(app.adminDeletedUsers.length, 0);
    assert.equal(app.adminDeletedBusy, '');
    assert.equal(app.adminPermanentDeleteProfile, null);

    env.route('DELETE', '/api/admin/deleted-users/legacy', () => jsonResponse({ error: 'Permanent delete failed' }, { status: 500 }));
    app.adminDeletedUsers = [{ handle: 'legacy', name: 'Legacy' }];
    app.openAdminPermanentDelete({ deleted: true, handle: 'legacy', name: 'Legacy' });
    await app.confirmAdminPermanentDelete();
    assert.equal(app.adminDeletedBusy, '');
    assert.equal(app.adminPermanentDeleteError, 'Permanent delete failed');
    assert.deepEqual(app.adminPermanentDeleteProfile, { handle: 'legacy', name: 'Legacy' });
    assert.equal(app.adminDeletedUsers.length, 1);
    app.closeAdminPermanentDeleteDialog();
    assert.equal(app.adminPermanentDeleteProfile, null);
    assert.equal(app.adminPermanentDeleteError, '');
  } finally {
    await harness.dispose();
  }
});

test('hides profile creation from the picker when disabled', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/me', () => ({ user: null }));
  env.route('GET', '/api/users', () => ({ users: [], hasHiddenProfiles: false, allowNewProfiles: false }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    await app.refreshSession();
    assert.equal(app.profileCreationAllowed, false);
    app.openCreateProfile();
    assert.equal(app.createProfileOpen, false);
  } finally {
    await harness.dispose();
  }
});

test('sets, changes, and removes the profile password from settings', async () => {
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/me/password', () => ({
    user: { id: 'u1', name: 'Master', hasPassword: true }
  }));
  env.route('DELETE', '/api/me/password', request => ({
    user: { id: 'u1', name: 'Master', hasPassword: false },
    currentPassword: request.json.currentPassword
  }));
  env.route('PUT', '/api/me/login-visibility', request => ({
    user: { id: 'u1', name: 'Master', hasPassword: false, hiddenFromLogin: request.json.hiddenFromLogin }
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  try {
    app.user = { id: 'u1', name: 'Master', hasPassword: false };
    assert.ok(app.settingsCategories.some(category => category.id === 'profile'));

    app.profilePasswordNew = 'secret';
    app.profilePasswordConfirm = 'other';
    await app.setProfilePassword();
    assert.equal(app.profilePasswordError, 'Passwords do not match');
    assert.equal(harness.requests('PUT', '/api/me/password').length, 0);

    app.profilePasswordConfirm = 'secret';
    await app.setProfilePassword();
    assert.equal(harness.requests('PUT', '/api/me/password').length, 0);
    assert.equal(app.user.hasPassword, false);
    assert.equal(app.profilePasswordDraft.action, 'set');
    assert.equal(app.profilePasswordStatus, 'Password will be set');
    assert.equal(app.settingsHasChanges, true);
    assert.equal(await app.applySettings(), true);
    assert.deepEqual(harness.request('PUT', '/api/me/password').json, { password: 'secret' });
    assert.equal(app.user.hasPassword, true);
    assert.equal(app.profilePasswordDraft, null);
    assert.equal(app.profilePasswordStatus, 'Password set');
    assert.equal(app.settingsHasChanges, false);

    app.profilePasswordCurrent = 'secret';
    app.profilePasswordNew = 'next';
    app.profilePasswordConfirm = 'next';
    await app.setProfilePassword();
    assert.equal(harness.requests('PUT', '/api/me/password').length, 1);
    assert.equal(app.profilePasswordDraft.action, 'change');
    await app.applySettings();
    assert.deepEqual(harness.requests('PUT', '/api/me/password')[1].json, {
      currentPassword: 'secret',
      password: 'next'
    });
    assert.equal(app.profilePasswordDraft, null);

    app.profilePasswordCurrent = 'next';
    await app.removeProfilePassword();
    assert.equal(harness.requests('DELETE', '/api/me/password').length, 0);
    assert.equal(app.profilePasswordDraft.action, 'remove');
    assert.equal(app.profilePasswordStatus, 'Password will be removed');
    app.revertSettings();
    assert.equal(app.profilePasswordDraft, null);
    assert.equal(app.user.hasPassword, true);
    assert.equal(harness.requests('DELETE', '/api/me/password').length, 0);

    app.profilePasswordCurrent = 'next';
    await app.removeProfilePassword();
    await app.applySettings();
    assert.deepEqual(harness.request('DELETE', '/api/me/password').json, { currentPassword: 'next' });
    assert.equal(app.user.hasPassword, false);
    assert.equal(app.profilePasswordError, '');

    await app.openProfileSettings();
    assert.equal(app.activeTab, 'settings');
    assert.equal(app.settingsCategory, 'profile');

    app.user = { id: 'u1', name: 'Master', hasPassword: true };
    app.profilePasswordCurrent = 'leaked';
    app.profilePasswordNew = 'leaked-new';
    app.profilePasswordConfirm = 'leaked-confirm';
    app.profilePasswordError = 'old error';
    app.openProfilePasswordDialog();
    assert.equal(app.profilePasswordDialog, 'change');
    assert.equal(app.profilePasswordCurrent, '');
    assert.equal(app.profilePasswordNew, '');
    assert.equal(app.profilePasswordConfirm, '');
    assert.equal(app.profilePasswordError, '');
    app.profilePasswordCurrent = 'again';
    app.closeProfilePasswordDialog();
    assert.equal(app.profilePasswordDialog, '');
    assert.equal(app.profilePasswordCurrent, '');

    app.user = { id: 'u1', name: 'Master', hasPassword: false, hiddenFromLogin: false };
    app.openProfilePasswordDialog();
    assert.equal(app.profilePasswordDialog, 'set');
    app.closeProfilePasswordDialog();
    app.openRemoveProfilePasswordDialog();
    assert.equal(app.profilePasswordDialog, 'remove');
    app.closeProfilePasswordDialog();

    app.setHiddenFromLogin(true);
    assert.equal(app.profileHiddenFromLogin, true);
    assert.equal(app.user.hiddenFromLogin, false);
    assert.equal(app.settingsHasChanges, true);
    assert.equal(harness.requests('PUT', '/api/me/login-visibility').length, 0);
    app.revertSettings();
    assert.equal(app.profileHiddenFromLogin, false);
    assert.equal(app.settingsHasChanges, false);
    app.setHiddenFromLogin(true);
    assert.equal(await app.applySettings(), true);
    assert.equal(app.user.hiddenFromLogin, true);
    assert.equal(app.profileHiddenDraft, null);
    assert.deepEqual(harness.request('PUT', '/api/me/login-visibility').json, { hiddenFromLogin: true });

    app.profilePasswordCurrent = 'draft-current';
    app.profilePasswordNew = 'draft-new';
    app.profilePasswordConfirm = 'draft-confirm';
    app.profilePasswordError = 'draft-error';
    app.selectSettingsCategory('interface');
    assert.equal(app.profilePasswordCurrent, '');
    assert.equal(app.profilePasswordNew, '');
    assert.equal(app.profilePasswordConfirm, '');
    assert.equal(app.profilePasswordError, '');

    app.selectSettingsCategory('profile');
    app.profilePasswordNew = 'draft-new';
    app.profilePasswordConfirm = 'draft-confirm';
    app.profilePasswordError = 'draft-error';
    await app.selectTab('chat');
    assert.equal(app.profilePasswordNew, '');
    assert.equal(app.profilePasswordConfirm, '');
    assert.equal(app.profilePasswordError, '');
    assert.equal(app.activeTab, 'chat');
  } finally {
    await harness.dispose();
  }
});
