import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import {
  actionButtons,
  flushHandlers,
  messageBodyRenderers,
  promptTransforms,
  rightSidebarTabs,
  settingsPanels
} from '../../../public/extension-core/registry.js';
import {
  messageDisplayText,
  messageExtensionValue
} from '../../../public/message-view.js';
import {
  messageFixture,
  textSegment,
  userMessageFixture
} from '../../../tests/support/message-fixtures.js';
import {
  DEFAULT_STYLE_NAME,
  NOTE_STYLES,
  createCanonicalNoteMessage,
  displayStyleName,
  isNote,
  normalizeDefaultStyle,
  noteKey,
  styleByName,
  styleClassFor
} from '../client.js';

function assistantMessage(text = 'Hello.') {
  return messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [textSegment(text)] }]
    }]
  });
}

function noteMessage(text = 'Note.', noteId = 'note-1') {
  return messageFixture({
    role: 'user',
    name: 'Reader',
    swipes: [{ rounds: [{ segments: [textSegment(text)] }] }],
    extensions: { notes: { note: true, noteId } }
  });
}

test('lists unique note styles with a default and safe fallbacks', () => {
  assert.equal(NOTE_STYLES.length, 36);
  assert.equal(DEFAULT_STYLE_NAME, 'Deep Peeling Corner (True Polygon Cut)');
  assert.equal(styleByName(DEFAULT_STYLE_NAME).cls, 'note-style-deep-peeling-corner');
  assert.equal(new Set(NOTE_STYLES.map(style => style.name)).size, NOTE_STYLES.length);
  assert.equal(new Set(NOTE_STYLES.map(style => style.cls)).size, NOTE_STYLES.length);
  assert.equal(styleByName('Missing style'), null);
  assert.equal(normalizeDefaultStyle('Missing style'), DEFAULT_STYLE_NAME);
  assert.equal(styleClassFor('Thermal Paper Receipt', DEFAULT_STYLE_NAME), 'note-style-thermal-paper-receipt');
  assert.equal(styleClassFor('Missing style', 'Thermal Paper Receipt'), 'note-style-thermal-paper-receipt');
  assert.equal(styleClassFor('Missing style', 'Also missing'), 'note-style-deep-peeling-corner');
  assert.equal(displayStyleName('Missing style', 'Thermal Paper Receipt'), 'Thermal Paper Receipt');
});

test('builds note messages with note, ghost, and identity extensions', () => {
  const note = createCanonicalNoteMessage('Reader', 'note-1', '2026-01-02T03:04:05.000Z');
  assert.equal(note.role, 'user');
  assert.equal(note.name, 'Reader');
  assert.equal(note.createdAt, '2026-01-02T03:04:05.000Z');
  assert.equal(messageDisplayText(note), '');
  assert.deepEqual(messageExtensionValue(note, 'notes'), { note: true, noteId: 'note-1' });
  assert.deepEqual(messageExtensionValue(note, 'message-ghost'), { ghosted: true });
  assert.equal(isNote(note), true);
  assert.equal(isNote(messageFixture({ role: 'user' })), false);
  assert.equal(noteKey(note, 0), 'note-1');

  const dated = messageFixture({
    role: 'user',
    createdAt: 's1',
    swipes: [{ createdAt: 's1', rounds: [{ segments: [textSegment('')] }] }],
    extensions: { notes: { note: true } }
  });
  assert.equal(noteKey(dated, 3), 'date:s1');
  assert.equal(noteKey({
    role: 'user',
    activeSwipeId: 'missing',
    swipes: [],
    extensions: { notes: { note: true } }
  }, 3), 'index:3');
});

test('registers note body, panel, action, flush, and prompt filtering', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    userMessageFixture('Hi', { name: 'Reader' }),
    assistantMessage('Hello.')
  ];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['notes.add']);
    assert.equal(actionButtons[0].scope, 'last');
    assert.equal(actionButtons[0].menu, true);
    assert.equal(actionButtons[0].defaultPlacement, 'chatboxMenu');

    assert.deepEqual(messageBodyRenderers.map(item => item.id), ['notes.body']);
    assert.equal(messageBodyRenderers[0].when(noteMessage()), true);
    assert.equal(messageBodyRenderers[0].when(assistantMessage()), false);

    assert.deepEqual(rightSidebarTabs.map(item => item.id), ['notes.panel']);
    assert.equal(rightSidebarTabs[0].label, 'Notes');
    assert.equal(rightSidebarTabs[0].when(), false);

    assert.deepEqual(flushHandlers.map(item => item.id), ['notes.flush']);

    assert.equal(settingsPanels.length, 1);
    assert.equal(settingsPanels[0].id, 'extension:notes');
    assert.equal(settingsPanels[0].label, 'Notes');

    const transform = promptTransforms.find(item => item.id === 'notes.prompt');
    const filtered = transform.apply([
      userMessageFixture('One', { name: 'Reader' }),
      noteMessage('Note.'),
      userMessageFixture('Two', { name: 'Reader' })
    ]);
    assert.deepEqual(filtered.map(messageDisplayText), ['One', 'Two']);
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(rightSidebarTabs.length, 0);
  assert.equal(flushHandlers.length, 0);
  assert.equal(settingsPanels.length, 0);
  assert.equal(promptTransforms.length, 0);
  await harness.dispose();
});

test('loads the stored default note style and normalizes missing names', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });

  let handle = await setupExtension(harness, 'notes', {
    name: 'Notes',
    storage: { defaultNoteStyle: 'Thermal Paper Receipt' }
  });
  try {
    const panel = settingsPanels.find(item => item.id === 'extension:notes');
    assert.equal(panel.settings.applied.defaultStyle, 'Thermal Paper Receipt');
  } finally {
    await handle.close();
  }

  handle = await setupExtension(harness, 'notes', {
    name: 'Notes',
    storage: { defaultNoteStyle: 'Missing style' }
  });
  try {
    const panel = settingsPanels.find(item => item.id === 'extension:notes');
    assert.equal(panel.settings.applied.defaultStyle, DEFAULT_STYLE_NAME);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('adds an empty note as the last user message', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = [assistantMessage('Hello.')];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });

  try {
    const button = actionButtons.find(item => item.id === 'notes.add');
    await button.component.methods.add.call({ disabled: false });

    assert.equal(app.messages.length, 2);
    const note = app.messages[1];
    assert.equal(note.role, 'user');
    assert.equal(messageDisplayText(note), '');
    assert.equal(isNote(note), true);
    const notesExtension = messageExtensionValue(note, 'notes');
    assert.equal(notesExtension.note, true);
    assert.equal(typeof notesExtension.noteId, 'string');
    assert.ok(notesExtension.noteId.length > 0);
    assert.deepEqual(messageExtensionValue(note, 'message-ghost'), { ghosted: true });
    assert.equal(note.name, 'User');

    const panel = rightSidebarTabs.find(item => item.id === 'notes.panel');
    assert.equal(panel.when(), true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('message replace and remove can skip chat scrolling', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = [
    assistantMessage('Hello.'),
    noteMessage('Note.', 'n1')
  ];
  let scrolls = 0;
  app.scrollMessagesToBottom = () => {
    scrolls += 1;
  };

  await app.extensionReplaceMessages(app.messages, { source: 'test', scroll: false });
  assert.equal(scrolls, 0);

  await app.extensionReplaceMessages(app.messages, { source: 'test', scroll: true });
  assert.equal(scrolls, 1);

  await app.extensionRemoveMessage(1, { source: 'test', scroll: false });
  assert.equal(scrolls, 1);
  assert.equal(app.messages.length, 1);

  await harness.dispose();
});

test('removing an edited note saves the chat only once', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const note = noteMessage('Original.', 'note-1');
  app.messages = [
    assistantMessage('Hello.'),
    note
  ];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });
  const editor = messageBodyRenderers.find(item => item.id === 'notes.body').component;
  const context = {
    message: note,
    index: 1,
    noteKey: 'note-1',
    sourceId: 1,
    $refs: { editor: { innerText: 'Edited before delete.' } }
  };

  try {
    editor.methods.onInput.call(context);
    await editor.methods.remove.call(context);
    await harness.settle();

    assert.equal(app.messages.length, 1);
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('saves a focused note when its editor unmounts', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  const note = noteMessage('Original.', 'note-1');
  app.messages = [
    assistantMessage('Hello.'),
    note
  ];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });
  const editor = messageBodyRenderers.find(item => item.id === 'notes.body').component;
  const context = {
    message: note,
    index: 1,
    noteKey: 'note-1',
    sourceId: 1,
    focused: true,
    outsideClick() {},
    escapeKey() {},
    $refs: { editor: { innerText: 'Typed before close.' } }
  };

  try {
    editor.methods.onInput.call(context);
    editor.beforeUnmount.call(context);
    await harness.settle();
    await harness.settle();

    assert.equal(messageDisplayText(app.messages[1]), 'Typed before close.');
    assert.equal(harness.requests('PUT', '/api/characters/iris/chats/tavern').length, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
