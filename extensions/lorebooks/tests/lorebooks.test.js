import { textMessageFixture } from '../../../tests/support/message-fixtures.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  activateLorebooks,
  exportSillyTavernLorebook,
  importSillyTavernLorebook
} from '../../../public/lorebook.js';
import { buildPromptWithSegments } from '../../../public/prompt.js';
import { createDefaultContext } from '../../../public/context.js';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { flushHandlers, rightSidebarTabs, uiTabs } from '../../../public/extension-core/registry.js';
import { LorebookEditor, LorebookTempEditor, LorebooksChatPanel, normalizeChatSelection, pruneChatSelection } from '../client.js';

let storageRoot = '';
let previousStorage = '';
let handler = null;
let characters = null;
let dataDir = '';
const user = { id: 'reader', handle: 'reader', name: 'Reader' };

before(async () => {
  previousStorage = process.env.TAVERN_STORAGE ?? '';
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tavern-lorebooks-'));
  process.env.TAVERN_STORAGE = storageRoot;
  handler = (await import('../server.js')).default;
  characters = await import('../../../lib/characters.js');
  dataDir = path.join(storageRoot, 'users', 'reader', 'extensions', 'lorebooks');
  await characters.createCharacter(user, { name: 'Iris' });
});

after(async () => {
  if (previousStorage) process.env.TAVERN_STORAGE = previousStorage;
  else delete process.env.TAVERN_STORAGE;
  if (storageRoot) await fs.rm(storageRoot, { recursive: true, force: true });
});

function requestContext(routePath, method = 'GET', body = null) {
  return {
    dataDir,
    user,
    extension: { id: 'lorebooks' },
    path: routePath,
    method,
    query: new URLSearchParams(),
    readJson: async () => body
  };
}

function stWorld() {
  return {
    name: 'World',
    description: 'World description',
    scan_depth: 6,
    token_budget: 120,
    recursive_scanning: true,
    entries: {
      0: {
        uid: 0,
        key: ['gate'],
        keysecondary: ['key'],
        comment: 'Gate',
        content: 'The gate is locked.',
        constant: false,
        selective: true,
        selectiveLogic: 1,
        order: 10,
        position: 4,
        disable: false,
        depth: 2,
        role: 2,
        caseSensitive: true,
        displayIndex: 0
      },
      1: {
        uid: 1,
        key: [],
        comment: 'Always',
        content: 'Always here.',
        constant: true,
        position: 0,
        disable: true,
        displayIndex: 1
      },
      2: {
        uid: 2,
        key: ['lore'],
        keysecondary: ['ignored'],
        comment: 'Outlet',
        content: 'Outlet text.',
        position: 7,
        order: 5,
        selective: false,
        displayIndex: 2
      }
    }
  };
}

test('imports SillyTavern world info and round-trips its export shape', () => {
  const book = importSillyTavernLorebook(stWorld());
  assert.equal(book.name, 'World');
  assert.equal(book.description, 'World description');
  assert.equal(book.scanDepth, 6);
  assert.equal(book.tokenBudget, 120);
  assert.equal(book.recursiveScanning, true);
  assert.equal(book.entries.length, 3);
  assert.deepEqual(book.entries[0], {
    id: 0,
    name: 'Gate',
    comment: 'Gate',
    keys: ['gate'],
    secondaryKeys: ['key'],
    content: 'The gate is locked.',
    enabled: true,
    constant: false,
    selective: true,
    insertionOrder: 0,
    position: 'depth:assistant',
    depth: 2,
    logic: 'not-all',
    caseSensitive: true
  });
  assert.equal(book.entries[1].enabled, false);
  assert.equal(book.entries[1].constant, true);
  assert.equal(book.entries[1].position, 'before_char');
  assert.equal(book.entries[2].selective, false);
  assert.deepEqual(book.entries[2].secondaryKeys, []);
  assert.equal(book.entries[2].position, '7');

  const exported = exportSillyTavernLorebook(book);
  assert.equal(exported.name, 'World');
  assert.equal(exported.scan_depth, 6);
  assert.equal(exported.token_budget, 120);
  assert.equal(exported.recursive_scanning, true);
  assert.equal(exported.entries['0'].key[0], 'gate');
  assert.deepEqual(exported.entries['0'].keysecondary, ['key']);
  assert.equal(exported.entries['0'].selectiveLogic, 1);
  assert.equal(exported.entries['0'].position, 4);
  assert.equal(exported.entries['0'].depth, 2);
  assert.equal(exported.entries['0'].role, 2);
  assert.equal(exported.entries['0'].caseSensitive, true);
  assert.equal(exported.entries['1'].disable, true);
  assert.equal(exported.entries['1'].constant, true);
  assert.equal(exported.entries['2'].position, 7);
  assert.equal(exported.entries['2'].displayIndex, 2);

  const roundtrip = importSillyTavernLorebook(JSON.stringify(exported));
  assert.deepEqual(roundtrip, book);
});

test('imports V2 character book lorebooks', () => {
  const book = importSillyTavernLorebook({
    data: {
      name: 'Card',
      character_book: {
        name: 'Card book',
        scan_depth: 3,
        entries: [{
          id: 7,
          name: 'Gate',
          keys: ['gate'],
          secondary_keys: ['key'],
          content: 'Old gate.',
          enabled: true,
          constant: false,
          insertion_order: 25,
          position: 'before_char',
          extensions: {
            position: 4,
            depth: 2,
            role: 1,
            selectiveLogic: 3,
            case_sensitive: false
          }
        }]
      }
    }
  });
  assert.equal(book.name, 'Card book');
  assert.equal(book.scanDepth, 3);
  assert.equal(book.entries[0].position, 'depth:user');
  assert.equal(book.entries[0].depth, 2);
  assert.equal(book.entries[0].logic, 'and-all');
  assert.equal(book.entries[0].caseSensitive, false);
  assert.equal(book.entries[0].insertionOrder, 25);
});

test('activates multiple books together and respects the character book toggle', () => {
  const bookA = {
    id: 'book-a',
    name: 'Book A',
    enabled: true,
    entries: [{
      id: 1,
      name: 'A entry',
      comment: '',
      keys: ['radio'],
      secondaryKeys: [],
      content: 'Radio lore.',
      enabled: true,
      constant: false,
      position: 'before_char',
      depth: 4,
      logic: 'and-any',
      caseSensitive: null,
      insertionOrder: 0
    }]
  };
  const bookB = {
    id: 'book-b',
    name: 'Book B',
    enabled: true,
    entries: [{
      id: 2,
      name: 'B entry',
      comment: '',
      keys: ['radio'],
      secondaryKeys: [],
      content: 'Signal lore.',
      enabled: true,
      constant: false,
      position: 'after_char',
      depth: 4,
      logic: 'and-any',
      caseSensitive: null,
      insertionOrder: 0
    }]
  };
  const messages = [textMessageFixture('The radio hums.', {})];
  const activated = activateLorebooks([bookA, bookB], messages);
  assert.deepEqual(activated.entries.map(entry => entry.content), ['Radio lore.', 'Signal lore.']);
  assert.equal(activated.entries[0].bookId, 'book-a');
  assert.equal(activated.entries[0].bookName, 'Book A');
  assert.equal(activated.entries[1].bookId, 'book-b');
  assert.equal(activated.totalTokens, 6);
  assert.equal(activated.books.length, 2);

  const character = {
    name: 'Iris',
    description: 'Operator.',
    lorebook: {
      name: 'Iris book',
      enabled: true,
      entries: [{
        id: 9,
        name: 'Character entry',
        keys: [],
        secondaryKeys: [],
        content: 'Character lore.',
        enabled: true,
        constant: true,
        position: 'before_char',
        depth: 4,
        logic: 'and-any',
        caseSensitive: null,
        insertionOrder: 0
      }]
    }
  };
  const baseOptions = {
    layout: createDefaultContext(),
    merge: { adjacent: 'keep' },
    inputIndex: -1,
    extensionLorebooks: [bookB]
  };
  const withCharacter = buildPromptWithSegments(character, 'Reader', messages, null, baseOptions);
  const contents = withCharacter.messages.map(message => message.content);
  assert.ok(contents.includes('Character lore.'));
  assert.ok(contents.includes('Signal lore.'));
  assert.equal(withCharacter.lorebook.entries.length, 2);

  const withoutCharacter = buildPromptWithSegments(character, 'Reader', messages, null, {
    ...baseOptions,
    characterBookEnabled: false
  });
  const filtered = withoutCharacter.messages.map(message => message.content);
  assert.equal(filtered.includes('Character lore.'), false);
  assert.ok(filtered.includes('Signal lore.'));
  assert.equal(withoutCharacter.lorebook.entries.length, 1);
});

test('stores, updates, exports, imports, and transfers library books', async () => {
  let result = await handler(requestContext('/books'));
  assert.deepEqual(result.json.books, []);

  result = await handler(requestContext('/books', 'POST', {
    book: {
      name: 'Library Book',
      description: 'Stored in the library.',
      scanDepth: 2,
      tokenBudget: 50,
      recursiveScanning: true,
      enabled: true,
      entries: [{
        id: 1,
        name: 'Gate',
        comment: 'Gate',
        keys: ['gate', 'door'],
        secondaryKeys: ['key'],
        content: 'Gate text.',
        enabled: true,
        constant: false,
        position: 'depth:assistant',
        depth: 3,
        logic: 'not-all',
        caseSensitive: true
      }]
    }
  }));
  assert.equal(result.status, 201);
  const bookId = result.json.book.id;
  assert.match(bookId, /^lorebook-/);
  assert.equal(result.json.book.name, 'Library Book');
  assert.equal(result.json.book.scanDepth, 2);
  assert.equal(result.json.book.tokenBudget, 50);
  assert.equal(result.json.book.recursiveScanning, true);
  assert.equal(result.json.book.enabled, false);
  assert.equal(result.json.book.entries[0].position, 'depth:assistant');
  assert.equal(result.json.book.entries[0].logic, 'not-all');
  assert.equal(result.json.book.entries[0].caseSensitive, true);

  result = await handler(requestContext(`/books/${bookId}`, 'PUT', {
    book: {
      ...result.json.book,
      name: 'Renamed Book',
      enabled: true,
      entries: [{ ...result.json.book.entries[0], content: 'Updated gate text.' }]
    }
  }));
  assert.equal(result.json.book.name, 'Renamed Book');
  assert.equal(result.json.book.enabled, true);
  assert.equal(result.json.book.entries[0].content, 'Updated gate text.');

  result = await handler(requestContext(`/books/${bookId}/export`));
  const exported = JSON.parse(result.body);
  assert.equal(exported.name, 'Renamed Book');
  assert.deepEqual(exported.entries['0'].key, ['gate', 'door']);
  assert.equal(exported.entries['0'].position, 4);
  assert.equal(exported.entries['0'].depth, 3);
  assert.equal(exported.entries['0'].role, 2);
  assert.match(result.headers['Content-Disposition'], /Renamed Book\.json/);

  result = await handler(requestContext('/import', 'POST', {
    text: JSON.stringify({
      entries: {
        0: {
          uid: 0,
          key: ['star'],
          comment: 'Star',
          content: 'The star is bright.',
          position: 0
        }
      }
    }),
    fileName: 'night-sky.json'
  }));
  assert.equal(result.status, 201);
  assert.equal(result.json.book.name, 'night sky');
  assert.equal(result.json.book.enabled, false);
  assert.equal(result.json.book.entries[0].keys[0], 'star');

  await assert.rejects(
    () => handler(requestContext('/from-character', 'POST', { characterId: 'Iris' })),
    error => error.status === 400
  );
  await characters.updateCharacter(user, 'Iris', {
    name: 'Iris',
    lorebook: {
      name: 'Iris notes',
      entries: [{ name: 'Tower', keys: ['tower'], content: 'The tower stands.' }]
    }
  });
  result = await handler(requestContext('/from-character', 'POST', { characterId: 'Iris' }));
  assert.equal(result.status, 201);
  assert.equal(result.json.book.name, 'Iris notes');
  assert.equal(result.json.book.enabled, false);
  assert.equal(result.json.book.entries[0].content, 'The tower stands.');

  result = await handler(requestContext(`/books/${bookId}/send`, 'POST', { characterId: 'Iris' }));
  assert.equal(result.json.character.name, 'Iris');
  assert.equal(result.json.character.lorebook.name, 'Renamed Book');
  assert.equal(result.json.character.lorebook.entries[0].content, 'Updated gate text.');
  const updated = await characters.getCharacterCard(user, 'Iris');
  assert.equal(updated.lorebook.entries[0].content, 'Updated gate text.');

  result = await handler(requestContext(`/books/${bookId}`, 'DELETE'));
  assert.equal(result.json.deleted, bookId);
  const list = await handler(requestContext('/books'));
  assert.equal(list.json.books.some(book => book.id === bookId), false);
});

test('the library list stays visible while chat selection refreshes', () => {
  assert.equal(LorebooksChatPanel.computed.loaded.call({ libraryLoaded: false }), false);
  assert.equal(LorebooksChatPanel.computed.loaded.call({ libraryLoaded: true, chatState: { loaded: false } }), true);
  assert.equal(LorebooksChatPanel.computed.loaded.call({ libraryLoaded: true, chatState: { loaded: true } }), true);
});

test('library sidebar shows the empty lorebook placeholder', () => {
  assert.match(
    LorebooksChatPanel.template,
    /<empty-state v-else icon="icon-char-lorebook">No lorebooks yet\.<\/empty-state>/
  );
});

test('library rows show a fallback description line', () => {
  assert.equal(LorebooksChatPanel.methods.bookDescription.call({}, { description: '' }), 'No description');
  assert.equal(LorebooksChatPanel.methods.bookDescription.call({}, { description: '  ' }), 'No description');
  assert.equal(LorebooksChatPanel.methods.bookDescription.call({}, { description: ' World notes ' }), 'World notes');
});

test('new library lorebook drafts stay unsaved and start off by default', () => {
  const state = LorebookTempEditor.data.call({ book: null });
  assert.equal(state.bookId, '');
  assert.equal(state.draft.enabled, false);
  assert.equal(state.baseline.enabled, false);
  assert.equal(state.draft.entries.length, 1);
  assert.equal(LorebookTempEditor.computed.hasChanges.call({ draft: state.draft, baseline: state.baseline }), false);
});

test('temp editor summarizes always-on and conditional lorebook tokens', () => {
  const draft = {
    entries: [
      { content: 'one two', constant: true, enabled: true },
      { content: 'one two three', constant: false, enabled: true },
      { content: 'ignored constant', constant: true, enabled: false },
      { content: 'ignored variable', constant: false, enabled: false }
    ]
  };
  assert.equal(LorebookTempEditor.computed.constantTokens.call({ draft }), 2);
  assert.equal(LorebookTempEditor.computed.variableTokens.call({ draft }), 3);
  assert.equal(LorebookTempEditor.computed.constantTokenLabel.call({ constantTokens: 2 }), '2 constant tokens');
  assert.equal(LorebookTempEditor.computed.constantTokenLabel.call({ constantTokens: 1 }), '1 constant token');
  assert.equal(LorebookTempEditor.computed.variableTokenLabel.call({ variableTokens: 3 }), '3 variable tokens');
  assert.equal(LorebookTempEditor.computed.variableTokenLabel.call({ variableTokens: 1 }), '1 variable token');
  assert.match(LorebookTempEditor.template, /These tokens are always inserted into context\./);
  assert.match(LorebookTempEditor.template, /These tokens are inserted into context depending on scanned text\./);
});

test('lorebook editor uses a token budget and segmented recursive scanning control', () => {
  const data = LorebookEditor.data.call({});
  assert.deepEqual(data.recursiveOptions.map(option => option.label), ['Enabled', 'Disabled']);
  assert.match(LorebookEditor.template, /<span>Token budget<\/span>/);
  assert.match(LorebookEditor.template, /Maximum approximate tokens that keyword-activated entries can add to the prompt\./);
  assert.match(LorebookEditor.template, /<segmented-control/);
  assert.doesNotMatch(LorebookEditor.template, />Word budget</);
});

test('chat override lists only keep values that differ from defaults', () => {
  const books = [
    { id: 'default-on', enabled: true },
    { id: 'default-off', enabled: false }
  ];
  assert.deepEqual(normalizeChatSelection({ enabled: ['a'], disabled: ['a', 'b'] }), {
    enabled: ['a'],
    disabled: ['b']
  });
  assert.deepEqual(pruneChatSelection({ enabled: ['default-on'], disabled: [] }, books, true), {
    enabled: [],
    disabled: []
  });
  assert.deepEqual(pruneChatSelection({
    enabled: ['default-off', 'missing'],
    disabled: ['default-on', 'character', 'missing']
  }, books, true), {
    enabled: ['default-off'],
    disabled: ['default-on', 'character']
  });
  assert.deepEqual(pruneChatSelection({ enabled: ['character'], disabled: [] }, books, false), {
    enabled: ['character'],
    disabled: []
  });
});

test('registers the chat sidebar panel, adds library books to prompts, and saves chat overrides', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.characterCard.lorebook = {
    name: 'Iris lore',
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: false,
    enabled: true,
    entries: [{
      id: 1,
      name: 'Character entry',
      comment: '',
      keys: [],
      secondaryKeys: [],
      content: 'Character lore.',
      enabled: true,
      constant: true,
      position: 'before_char',
      depth: 4,
      logic: 'and-any',
      caseSensitive: null,
      selective: false,
      insertionOrder: 0
    }]
  };
  const books = [
    {
      id: 'book-a',
      name: 'Book A',
      description: '',
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: false,
      enabled: true,
      entries: [{
        id: 1,
        name: 'A',
        comment: 'A',
        keys: [],
        secondaryKeys: [],
        content: 'Global A.',
        enabled: true,
        constant: true,
        position: 'before_char',
        depth: 4,
        logic: 'and-any',
        caseSensitive: null,
        selective: false,
        insertionOrder: 0
      }]
    },
    {
      id: 'book-b',
      name: 'Book B',
      description: '',
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: false,
      enabled: false,
      entries: [{
        id: 2,
        name: 'B',
        comment: 'B',
        keys: [],
        secondaryKeys: [],
        content: 'Global B.',
        enabled: true,
        constant: true,
        position: 'before_char',
        depth: 4,
        logic: 'and-any',
        caseSensitive: null,
        selective: false,
        insertionOrder: 0
      }]
    }
  ];
  env.route('GET', '/api/extensions/lorebooks/books', () => ({ books: structuredClone(books) }));
  let storedData = {};
  env.route('GET', '/api/characters/iris/chats/tavern/data', () => ({ data: storedData }));
  env.route('PATCH', '/api/characters/iris/chats/tavern/data', request => {
    storedData = { ...storedData, [request.json.key]: request.json.value };
    return { data: request.json.value };
  });
  const handle = await setupExtension(harness, 'lorebooks', { name: 'Lorebooks' });

  try {
    await harness.settle();
    assert.equal(uiTabs.some(tab => tab.id === 'lorebooks.library'), false);
    assert.ok(rightSidebarTabs.some(tab => tab.id === 'lorebooks.chat'));
    assert.deepEqual(handle.module.libraryState.books.map(book => book.id), ['book-a', 'book-b']);

    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [] });
    await harness.settle();
    let contents = (await app.assemblePrompt({ mode: 'inspect' })).messages.map(message => message.content).join('\n');
    assert.ok(contents.includes('Character lore.'));
    assert.ok(contents.includes('Global A.'));
    assert.equal(contents.includes('Global B.'), false);

    const panel = rightSidebarTabs.find(tab => tab.id === 'lorebooks.chat').component;
    const vm = {
      get ready() {
        return handle.module.chatState.loaded;
      },
      get libraryBooks() {
        return handle.module.libraryState.books;
      },
      get hasCharacterBook() {
        return Boolean(app.characterCard?.lorebook);
      },
      get characterDefault() {
        return app.characterCard?.lorebook ? app.characterCard.lorebook.enabled !== false : null;
      }
    };
    const bookA = handle.module.libraryState.books.find(book => book.id === 'book-a');
    const bookB = handle.module.libraryState.books.find(book => book.id === 'book-b');
    panel.methods.toggleBook.call(vm, bookB);
    panel.methods.toggleCharacter.call(vm);
    await flushHandlers.find(item => item.id === 'lorebooks.flush').flush();
    await harness.settle();
    assert.deepEqual(storedData.lorebooks, {
      enabled: ['book-b'],
      disabled: ['character']
    });

    contents = (await app.assemblePrompt({ mode: 'inspect' })).messages.map(message => message.content).join('\n');
    assert.equal(contents.includes('Character lore.'), false);
    assert.ok(contents.includes('Global A.'));
    assert.ok(contents.includes('Global B.'));

    panel.methods.resetOverrides.call(vm);
    await flushHandlers.find(item => item.id === 'lorebooks.flush').flush();
    await harness.settle();
    assert.deepEqual(storedData.lorebooks, { enabled: [], disabled: [] });
    contents = (await app.assemblePrompt({ mode: 'inspect' })).messages.map(message => message.content).join('\n');
    assert.ok(contents.includes('Character lore.'));
    assert.ok(contents.includes('Global A.'));
    assert.equal(contents.includes('Global B.'), false);

    panel.methods.toggleBook.call(vm, bookA);
    await flushHandlers.find(item => item.id === 'lorebooks.flush').flush();
    assert.deepEqual(storedData.lorebooks, { enabled: [], disabled: ['book-a'] });
    panel.methods.toggleBook.call(vm, bookA);
    await flushHandlers.find(item => item.id === 'lorebooks.flush').flush();
    assert.deepEqual(storedData.lorebooks, { enabled: [], disabled: [] });

    app.characterCard.lorebook.enabled = false;
    storedData = { lorebooks: { enabled: [], disabled: [] } };
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [] });
    await harness.settle();
    contents = (await app.assemblePrompt({ mode: 'inspect' })).messages.map(message => message.content).join('\n');
    assert.equal(contents.includes('Character lore.'), false);
    assert.ok(contents.includes('Global A.'));
    panel.methods.toggleCharacter.call(vm);
    await flushHandlers.find(item => item.id === 'lorebooks.flush').flush();
    await harness.settle();
    assert.deepEqual(storedData.lorebooks, { enabled: ['character'], disabled: [] });
    contents = (await app.assemblePrompt({ mode: 'inspect' })).messages.map(message => message.content).join('\n');
    assert.ok(contents.includes('Character lore.'));
    panel.methods.toggleCharacter.call(vm);
    await flushHandlers.find(item => item.id === 'lorebooks.flush').flush();
    assert.deepEqual(storedData.lorebooks, { enabled: [], disabled: [] });
    contents = (await app.assemblePrompt({ mode: 'inspect' })).messages.map(message => message.content).join('\n');
    assert.equal(contents.includes('Character lore.'), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('row clicks select one temp editor tab and guard unsaved changes', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.characterCard.lorebook = { name: 'Iris lore', description: '', scanDepth: null, tokenBudget: null, recursiveScanning: false, enabled: true, entries: [] };
  const books = [
    { id: 'book-1', name: 'One', description: '', scanDepth: null, tokenBudget: null, recursiveScanning: false, enabled: false, entries: [] },
    { id: 'book-2', name: 'Two', description: '', scanDepth: null, tokenBudget: null, recursiveScanning: false, enabled: false, entries: [] }
  ];
  env.route('GET', '/api/extensions/lorebooks/books', () => ({ books: structuredClone(books) }));
  env.route('GET', '/api/characters/iris', () => ({ character: app.characterCard }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));
  const handle = await setupExtension(harness, 'lorebooks', { name: 'Lorebooks' });
  try {
    await harness.settle();
    const panel = rightSidebarTabs.find(tab => tab.id === 'lorebooks.chat').component;
    const vm = {
      get hasCharacterBook() {
        return Boolean(app.characterCard?.lorebook);
      }
    };
    panel.methods.openBook.call(vm, handle.module.libraryState.books[0]);
    await harness.settle();
    assert.equal(app.temporaryTab.label, 'Lorebook');
    assert.equal(app.temporaryTab.props.book.id, 'book-1');
    assert.equal(app.activeTab, 'temporary');
    assert.equal(handle.module.editorSession.openKey, 'lorebooks:book-1');
    const firstTabId = app.temporaryTab.id;

    app.activeTab = 'chat';
    env.state.confirmResult = false;
    panel.methods.openBook.call(vm, handle.module.libraryState.books[0]);
    assert.equal(app.activeTab, 'temporary');
    assert.equal(app.temporaryTab.id, firstTabId);

    handle.module.editorSession.dirty = true;
    panel.methods.openBook.call(vm, handle.module.libraryState.books[1]);
    assert.equal(app.temporaryTab.id, firstTabId);
    assert.equal(handle.module.editorSession.openKey, 'lorebooks:book-1');
    assert.equal(app.closeTemporaryTab(), false);
    assert.equal(app.temporaryTab.id, firstTabId);

    env.state.confirmResult = true;
    panel.methods.openBook.call(vm, handle.module.libraryState.books[1]);
    await harness.settle();
    assert.equal(app.temporaryTab.props.book.id, 'book-2');
    assert.notEqual(app.temporaryTab.id, firstTabId);
    assert.equal(handle.module.editorSession.openKey, 'lorebooks:book-2');
    assert.equal(app.closeTemporaryTab(), true);
    assert.equal(app.temporaryTab, null);
    assert.equal(handle.module.editorSession.openKey, '');

    await panel.methods.openCharacterBook.call(vm);
    await harness.settle();
    assert.equal(app.activeTab, 'character');
    assert.equal(app.characterEditTab, 'lorebook');
    assert.equal(handle.module.editorSession.openKey, 'character');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('sends a book to a character through the character lorebook API', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.characterEditId = null;
  env.route('GET', '/api/extensions/lorebooks/books', () => ({ books: [] }));
  let received = null;
  const updated = {
    id: 'iris',
    name: 'Iris',
    lorebookEntries: 1,
    lorebook: { name: 'Sent book', entries: [{ id: 1, name: 'Entry', content: 'Sent text.' }] }
  };
  env.route('PUT', '/api/characters/iris/lorebook', request => {
    received = request.json.lorebook;
    return { character: updated };
  });
  const handle = await setupExtension(harness, 'lorebooks', { name: 'Lorebooks' });
  try {
    const payload = {
      name: 'Sent book',
      description: '',
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: false,
      enabled: true,
      entries: [{ name: 'Entry', keys: ['sent'], content: 'Sent text.' }]
    };
    const result = await handle.api.characters.setLorebook('iris', payload);
    assert.deepEqual(received, payload);
    assert.equal(result.lorebook.name, 'Sent book');
    assert.equal(app.selectedCharacter.lorebookEntries, 1);
    assert.equal(app.characterCard.lorebook.name, 'Sent book');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
