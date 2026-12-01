import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reactive } from 'vue';
import { createAppHarness } from './support/app-harness.js';
import { resetExtensionState } from './support/reset.js';
import { registerTab, resolveTab } from '../public/extension-core/registry.js';
import { writePanelState } from '../public/session-prefs.js';

const user = { id: 'u1' };

function panelStorage(harness) {
  return harness.env.storage;
}

function addTab(placement, tab) {
  registerTab(placement, tab);
  resolveTab(placement, tab.id, { component: {}, when: tab.when });
}

test('keeps a saved extension sidebar tab selected until tabs are settled', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    writePanelState(panelStorage(harness), user, { chat: true, sidebarTab: 'authors-note' });
    app.restorePanelState();
    assert.equal(app.sidebarTab, 'authors-note');

    const panel = reactive({ chatOpen: false });
    addTab('left', {
      id: 'authors-note',
      label: "Author's Note",
      when: () => panel.chatOpen
    });
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'authors-note');

    panel.chatOpen = true;
    await harness.nextTick();
    app.settlePanelState();
    assert.equal(app.sidebarTab, 'authors-note');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('falls back to chats when the saved sidebar tab never appears', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    writePanelState(panelStorage(harness), user, { chat: true, sidebarTab: 'logprobs' });
    app.restorePanelState();
    registerTab('left', { id: 'authors-note', label: "Author's Note" });
    app.settlePanelState();
    assert.equal(app.sidebarTab, 'chats');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('falls back from a hidden extension after settling', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    registerTab('left', { id: 'authors-note', label: "Author's Note" });
    writePanelState(panelStorage(harness), user, { chat: true, sidebarTab: 'authors-note' });
    app.restorePanelState();
    app.settlePanelState();
    assert.equal(app.sidebarTab, 'authors-note');

    resetExtensionState();
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'chats');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('keeps a saved right sidebar tab until tabs are settled', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    writePanelState(panelStorage(harness), user, { chat: true, extensionRight: 'notes' });
    app.restorePanelState();
    assert.equal(app.rightExtensionPanelId, 'notes');

    const panel = reactive({ notesVisible: false });
    addTab('right', {
      id: 'notes',
      label: 'Notes',
      when: () => panel.notesVisible
    });
    await harness.nextTick();
    assert.equal(app.rightExtensionPanelId, 'notes');

    panel.notesVisible = true;
    await harness.nextTick();
    app.settlePanelState();
    assert.equal(app.rightExtensionPanelId, 'notes');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('returns to chat when a selected main tab is removed', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    addTab('main', { id: 'backgrounds', label: 'Backgrounds' });
    await harness.nextTick();
    app.activeTab = 'backgrounds';
    await harness.nextTick();
    assert.equal(app.activeTab, 'backgrounds');

    resetExtensionState();
    await harness.nextTick();
    assert.equal(app.activeTab, 'chat');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('returns to chat when a selected main tab becomes hidden', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    const panel = reactive({ chatOpen: true });
    addTab('main', { id: 'backgrounds', label: 'Backgrounds', when: () => panel.chatOpen });
    await harness.nextTick();
    app.activeTab = 'backgrounds';
    await harness.nextTick();
    assert.equal(app.activeTab, 'backgrounds');

    panel.chatOpen = false;
    await harness.nextTick();
    assert.equal(app.activeTab, 'chat');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});
