import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { setupExtension } from './support/extension-harness.js';
import {
  actionButtons,
  flushHandlers,
  messageBodyRenderers,
  promptTransforms,
  rightSidebarTabs
} from '../public/extension-core/registry.js';
import { createNoteMessage, isNote, noteKey } from '../extensions/notes/client.js';

test('builds note messages with note, ghost, and identity flags', () => {
  const note = createNoteMessage('Reader', 'note-1', '2026-01-02T03:04:05.000Z');
  assert.deepEqual(note, {
    name: 'Reader',
    is_user: true,
    is_system: false,
    send_date: '2026-01-02T03:04:05.000Z',
    mes: '',
    extra: { note: true, ghosted: true, noteId: 'note-1' }
  });
  assert.equal(isNote(note), true);
  assert.equal(isNote({ extra: {} }), false);
  assert.equal(noteKey(note, 0), 'note-1');
  assert.equal(noteKey({ send_date: 's1', extra: { note: true } }, 3), 'date:s1');
  assert.equal(noteKey({ extra: { note: true } }, 3), 'index:3');
});

test('registers note body, panel, action, flush, and prompt filtering', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    { name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} },
    { name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }
  ];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['notes.add']);
    assert.equal(actionButtons[0].scope, 'last');
    assert.equal(actionButtons[0].menu, true);
    assert.equal(actionButtons[0].defaultPlacement, 'chatboxMenu');

    assert.deepEqual(messageBodyRenderers.map(item => item.id), ['notes.body']);
    assert.equal(messageBodyRenderers[0].when({ extra: { note: true } }), true);
    assert.equal(messageBodyRenderers[0].when({ extra: {} }), false);

    assert.deepEqual(rightSidebarTabs.map(item => item.id), ['notes.panel']);
    assert.equal(rightSidebarTabs[0].label, 'Notes');
    assert.equal(rightSidebarTabs[0].when(), false);

    assert.deepEqual(flushHandlers.map(item => item.id), ['notes.flush']);

    const transform = promptTransforms.find(item => item.id === 'notes.prompt');
    const filtered = transform.apply([
      { mes: 'One', extra: {} },
      { mes: 'Note', extra: { note: true } },
      { mes: 'Two', extra: {} }
    ]);
    assert.deepEqual(filtered.map(message => message.mes), ['One', 'Two']);
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(rightSidebarTabs.length, 0);
  assert.equal(flushHandlers.length, 0);
  assert.equal(promptTransforms.length, 0);
  await harness.dispose();
});

test('adds an empty note as the last user message', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  chatRoutes(env);
  app.messages = [
    { name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} }
  ];
  const handle = await setupExtension(harness, 'notes', { name: 'Notes' });

  try {
    const button = actionButtons.find(item => item.id === 'notes.add');
    await button.component.methods.add.call({ disabled: false });

    assert.equal(app.messages.length, 2);
    const note = app.messages[1];
    assert.equal(note.is_user, true);
    assert.equal(note.is_system, false);
    assert.equal(note.mes, '');
    assert.equal(note.extra.note, true);
    assert.equal(note.extra.ghosted, true);
    assert.equal(typeof note.extra.noteId, 'string');
    assert.ok(note.extra.noteId.length > 0);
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
    { name: 'Iris', is_user: false, is_system: false, mes: 'Hello.', extra: {} },
    { name: 'Reader', is_user: true, is_system: false, mes: 'Note.', extra: { note: true, noteId: 'n1' } }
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
