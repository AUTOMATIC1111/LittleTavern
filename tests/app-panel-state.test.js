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

test('leaves no sidebar selected when the saved sidebar tab never appears', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    writePanelState(panelStorage(harness), user, { chat: true, sidebarTab: 'logprobs' });
    app.restorePanelState();
    registerTab('left', { id: 'authors-note', label: "Author's Note" });
    app.settlePanelState();
    assert.equal(app.sidebarTab, '');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.sidebarTabReturn, 'logprobs');
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('deselects a hidden extension after settling and restores it when it returns', async () => {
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
    assert.equal(app.sidebarTab, '');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.sidebarTabReturn, 'authors-note');

    addTab('left', { id: 'authors-note', label: "Author's Note" });
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'authors-note');
    assert.equal(app.chatPanelOpen, true);
    assert.equal(app.sidebarTabReturn, '');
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

test('returns to a selected extension sidebar tab when it becomes visible again', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    const panel = reactive({ logprobs: true });
    addTab('left', {
      id: 'logprobs',
      label: 'Logprobs',
      when: () => panel.logprobs
    });
    addTab('left', { id: 'other', label: 'Other' });
    app.chatPanelOpen = true;
    app.sidebarTab = 'logprobs';
    app.panelStateSettled = true;
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'logprobs');

    panel.logprobs = false;
    await harness.nextTick();
    assert.equal(app.sidebarTab, '');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.sidebarTabReturn, 'logprobs');

    panel.logprobs = true;
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'logprobs');
    assert.equal(app.chatPanelOpen, true);
    assert.equal(app.sidebarTabReturn, '');

    panel.logprobs = false;
    await harness.nextTick();
    assert.equal(app.sidebarTab, '');
    app.toggleSidebarTab('other');
    panel.logprobs = true;
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'other');
    assert.equal(app.chatPanelOpen, true);

    app.sidebarTab = 'logprobs';
    app.chatPanelOpen = true;
    panel.logprobs = false;
    await harness.nextTick();
    assert.equal(app.sidebarTab, '');
    app.toggleSidebarTab('chats');
    panel.logprobs = true;
    await harness.nextTick();
    assert.equal(app.sidebarTab, 'chats');
    assert.equal(app.chatPanelOpen, true);
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('leaves no right sidebar selected when hidden and restores it when it returns', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    const panel = reactive({ notes: true });
    addTab('right', {
      id: 'notes',
      label: 'Notes',
      when: () => panel.notes
    });
    app.panelStateSettled = true;
    app.selectRightPanelId('notes');
    await harness.nextTick();
    assert.equal(app.rightExtensionPanelId, 'notes');

    panel.notes = false;
    await harness.nextTick();
    assert.equal(app.selectedRightPanelId(), '');
    assert.equal(app.rightPanelReturn, 'notes');

    panel.notes = true;
    await harness.nextTick();
    assert.equal(app.rightExtensionPanelId, 'notes');
    assert.equal(app.rightPanelReturn, '');

    panel.notes = false;
    await harness.nextTick();
    app.toggleRightPanel('characters');
    panel.notes = true;
    await harness.nextTick();
    assert.equal(app.characterPanelOpen, true);
    assert.equal(app.rightExtensionPanelId, '');
    assert.equal(app.rightPanelReturn, '');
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

test('mobile panel menu toggles, reflects menu panels, and closes all panels', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    app.chatPanelOpen = true;
    app.sidebarTab = 'chats';
    assert.equal(app.panelMenuPanelOpen, false);

    app.sidebarTab = 'logprobs';
    assert.equal(app.panelMenuPanelOpen, true);

    app.sidebarTab = 'quick';
    assert.equal(app.panelMenuPanelOpen, true);

    app.chatPanelOpen = false;
    app.rightExtensionPanelId = 'notes';
    assert.equal(app.panelMenuPanelOpen, true);

    app.togglePanelMenu();
    assert.equal(app.panelMenuOpen, true);
    app.closePanelMenu();
    assert.equal(app.panelMenuOpen, false);

    app.togglePanelMenu();
    app.characterPanelOpen = true;
    app.personaPanelOpen = true;
    app.toastPanelOpen = true;
    assert.equal(app.mobilePanelOpen, true);

    app.closeMobilePanels();
    assert.equal(app.panelMenuOpen, false);
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.characterPanelOpen, false);
    assert.equal(app.personaPanelOpen, false);
    assert.equal(app.toastPanelOpen, false);
    assert.equal(app.rightExtensionPanelId, '');
    assert.equal(app.mobilePanelOpen, false);
  } finally {
    await harness.dispose();
  }
});

test('tracks when the main tabs can scroll in each direction', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  try {
    app.$refs.tabsEl = { scrollWidth: 400, clientWidth: 300, scrollLeft: 0 };
    app.updateTabsScrollState();
    assert.equal(app.tabsCanScrollLeft, false);
    assert.equal(app.tabsCanScrollRight, true);

    app.$refs.tabsEl.scrollLeft = 50;
    app.updateTabsScrollState();
    assert.equal(app.tabsCanScrollLeft, true);
    assert.equal(app.tabsCanScrollRight, true);

    app.$refs.tabsEl.scrollLeft = 100;
    app.updateTabsScrollState();
    assert.equal(app.tabsCanScrollLeft, true);
    assert.equal(app.tabsCanScrollRight, false);

    app.$refs.tabsEl = { scrollWidth: 300, clientWidth: 300, scrollLeft: 0 };
    app.updateTabsScrollState();
    assert.equal(app.tabsCanScrollLeft, false);
    assert.equal(app.tabsCanScrollRight, false);
  } finally {
    await harness.dispose();
  }
});
