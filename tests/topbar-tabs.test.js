import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { reactive } from 'vue';
import {
  TABS_DROPDOWN_ID,
  buildTabCatalog,
  resolveTopbarTabs,
  tabPlacementOptions
} from '../public/extension-core/tabs.js';
import { createAppHarness } from './support/app-harness.js';
import { registerTab, resolveTab } from '../public/extension-core/registry.js';
import { resetExtensionState } from './support/reset.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-topbar-tabs-'));
process.env.TAVERN_STORAGE = root;
const uiSettings = await import('../lib/ui-settings.js');
const settings = await import('../lib/settings.js');
const catalog = await import('../public/settings.js');

const user = { handle: 'tabs-reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function extensionTabs() {
  return [
    { id: 'notes.panel', place: 'right', label: 'Notes', icon: 'icon-notes', order: 10 },
    { id: 'logprobs', place: 'left', label: 'Logprobs', icon: 'icon-logprobs', order: 10 },
    { id: 'backgrounds', place: 'main', label: 'Backgrounds', icon: 'icon-tab-backgrounds', order: 10 }
  ];
}

function visible() {
  return true;
}

test('builds default tab catalog with fixed first chat and rightmost dropdown', () => {
  const rows = buildTabCatalog(extensionTabs(), { order: [], placements: {} });
  assert.equal(rows[0].id, 'chat');
  assert.equal(rows[0].locked, true);
  assert.equal(rows[rows.length - 1].id, TABS_DROPDOWN_ID);
  assert.equal(rows.find(row => row.id === TABS_DROPDOWN_ID).placement, 'right');
  assert.deepEqual(tabPlacementOptions(rows.find(row => row.id === 'settings')).map(option => option.id), ['middle', 'dropdown']);
  assert.deepEqual(tabPlacementOptions(rows.find(row => row.id === 'extensions')).map(option => option.id), ['middle', 'dropdown']);
  assert.deepEqual(tabPlacementOptions(rows.find(row => row.id === 'chat')).map(option => option.id), ['middle']);
  assert.deepEqual(tabPlacementOptions(rows.find(row => row.id === 'chats')).map(option => option.id), ['left', 'right', 'dropdown', 'hidden']);
  assert.deepEqual(tabPlacementOptions(rows.find(row => row.id === TABS_DROPDOWN_ID)).map(option => option.id), ['left', 'right']);
});

test('clamps locked and required placements and keeps chat first', () => {
  const rows = buildTabCatalog([], {
    order: ['settings', 'chat', 'chats'],
    placements: {
      chat: 'hidden',
      settings: 'hidden',
      extensions: 'left',
      chats: 'middle'
    }
  });
  assert.equal(rows[0].id, 'chat');
  assert.equal(rows[0].placement, 'middle');
  assert.equal(rows.find(row => row.id === 'settings').placement, 'middle');
  assert.equal(rows.find(row => row.id === 'extensions').placement, 'middle');
  assert.equal(rows.find(row => row.id === 'chats').placement, 'left');
});

test('resolves side placements, dropdown contents, and dropdown order', () => {
  const rows = buildTabCatalog(extensionTabs(), {
    order: [TABS_DROPDOWN_ID, 'toasts', 'characters'],
    placements: {
      [TABS_DROPDOWN_ID]: 'left',
      toasts: 'dropdown',
      characters: 'left',
      personas: 'hidden',
      tools: 'dropdown',
      'notes.panel': 'left'
    }
  });
  const layout = resolveTopbarTabs(rows, { isVisible: visible });
  assert.deepEqual(layout.left.map(item => item.id), [TABS_DROPDOWN_ID, 'characters', 'chats', 'quick', 'logprobs', 'notes.panel']);
  assert.equal(layout.left[0].kind, 'dropdown');
  assert.deepEqual(layout.left[0].items.map(item => item.id), ['toasts', 'tools']);
  assert.deepEqual(layout.middle.map(item => item.id), ['chat', 'character', 'connections', 'extensions', 'context-builder', 'templates', 'backgrounds', 'settings']);
  assert.equal(layout.dropdownPlacement, 'left');
  assert.equal(layout.dropdownVisible, true);
  assert.equal(layout.left.some(item => item.id === 'personas'), false);
  assert.equal(layout.right.some(item => item.id === 'notes.panel'), false);
});

test('hides an empty dropdown on desktop and keeps it on mobile for logout', () => {
  const rows = buildTabCatalog([], { order: [], placements: {} });
  const desktop = resolveTopbarTabs(rows, { isVisible: visible });
  assert.equal(desktop.dropdownVisible, false);
  assert.equal(desktop.right.some(item => item.kind === 'dropdown'), false);

  const mobile = resolveTopbarTabs(rows, { isVisible: visible, smallScreen: true, mobileMode: 'dropdown' });
  assert.equal(mobile.dropdownVisible, true);
  assert.deepEqual(mobile.left.map(item => item.id), ['chats']);
  assert.deepEqual(mobile.right.map(item => item.id), ['characters', TABS_DROPDOWN_ID]);
  assert.deepEqual(mobile.dropdown.map(item => item.id), ['quick', 'toasts', 'personas']);
});

test('mobile follow layout keeps configured side tabs inline', () => {
  const rows = buildTabCatalog([], {
    order: [],
    placements: {
      toasts: 'left',
      chats: 'hidden',
      personas: 'dropdown'
    }
  });
  const layout = resolveTopbarTabs(rows, { isVisible: visible, smallScreen: true, mobileMode: 'follow' });
  assert.deepEqual(layout.left.map(item => item.id), ['quick', 'toasts']);
  assert.deepEqual(layout.right.map(item => item.id), ['characters', TABS_DROPDOWN_ID]);
  assert.deepEqual(layout.dropdown.map(item => item.id), ['personas']);
  assert.equal(layout.left.some(item => item.id === 'chats'), false);
});

test('app settings catalog and layout change only the draft', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    const rows = app.settingsTabCatalog;
    const toasts = rows.find(row => row.id === 'toasts');
    app.setTopTabPlacement(toasts, 'dropdown');
    assert.equal(app.settingsDraft.tabs.placements.toasts, 'dropdown');
    assert.equal(app.uiSettings.tabs.placements.toasts, undefined);
    assert.equal(app.settingsTabChanged(app.settingsTabCatalog.find(row => row.id === 'toasts')), true);
    assert.equal(app.settingsTabChanged(app.settingsTabCatalog.find(row => row.id === 'characters')), false);

    const chatIndex = app.settingsTabCatalog.findIndex(row => row.id === 'chat');
    app.reorderTopTabs({ from: chatIndex, to: 5 });
    assert.equal(app.settingsTabCatalog[0].id, 'chat');
  } finally {
    await harness.dispose();
  }
});

test('app derives tab classes from each tab short label', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    const byId = id => app.tabCatalog.find(row => row.id === id);
    assert.equal(app.topbarTabClass(byId('connections')), 'tab-conn');
    assert.equal(app.topbarTabClass(byId('context-builder')), 'tab-cntx');
    assert.equal(app.topbarTabClass(byId('settings')), 'tab-cfg');
    assert.equal(app.topbarTabClass(byId('personas')), 'tab-pers');
    assert.equal(app.topbarTabClass(null), '');
  } finally {
    await harness.dispose();
  }
});

test('app hides a tab and falls back from an active hidden main tab', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    app.activeTab = 'tools';
    await harness.nextTick();
    app.uiSettings = {
      ...app.uiSettings,
      tabs: { order: [], placements: { tools: 'hidden' } }
    };
    await harness.nextTick();
    assert.equal(app.activeTab, 'chat');
    assert.equal(app.topbarMiddleTabs.some(tab => tab.id === 'tools'), false);
  } finally {
    await harness.dispose();
  }
});

test('app includes extension tabs and uses configured order', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    registerTab('main', { id: 'backgrounds', label: 'Backgrounds', icon: 'icon-tab-backgrounds', order: 10 });
    resolveTab('main', 'backgrounds', { component: {} });
    registerTab('left', { id: 'logprobs', label: 'Logprobs', icon: 'icon-logprobs', order: 10 });
    resolveTab('left', 'logprobs', { component: {} });
    await harness.nextTick();
    app.uiSettings = {
      ...app.uiSettings,
      tabs: { order: ['logprobs', 'chats'], placements: { logprobs: 'right', chats: 'hidden' } }
    };
    await harness.nextTick();
    assert.equal(app.topbarRightEntries.some(tab => tab.id === 'logprobs'), true);
    assert.equal(app.topbarLeftEntries.some(tab => tab.id === 'chats'), false);
    assert.equal(app.topbarMiddleTabs.some(tab => tab.id === 'backgrounds'), true);
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('hides the toasts tab until there is toast history and hides an otherwise empty dropdown', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    assert.equal(app.topbarTabVisible(app.tabCatalog.find(item => item.id === 'toasts')), false);
    assert.equal(app.topbarRightEntries.some(item => item.id === 'toasts'), false);
    app.uiSettings = {
      ...app.uiSettings,
      tabs: { order: [], placements: { toasts: 'dropdown' } }
    };
    await harness.nextTick();
    assert.equal(app.dropdownVisible, false);
    assert.equal(app.topbarRightEntries.some(item => item.kind === 'dropdown'), false);

    app.showToast({ title: 'Saved', message: 'Done.' });
    await harness.nextTick();
    assert.equal(app.topbarTabVisible(app.tabCatalog.find(item => item.id === 'toasts')), true);
    assert.equal(app.dropdownVisible, true);
    assert.deepEqual(app.dropdownTabs.map(item => item.id), ['toasts']);
    assert.equal(app.tabCatalog.find(item => item.id === 'toasts').placement, 'dropdown');
  } finally {
    await harness.dispose();
  }
});

test('hides the dropdown when its only item is an unavailable extension tab', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  app.user = user;
  try {
    const shown = reactive({ value: false });
    registerTab('right', { id: 'notes.panel', label: 'Notes', when: () => shown.value });
    resolveTab('right', 'notes.panel', { component: {}, when: () => shown.value });
    app.uiSettings = {
      ...app.uiSettings,
      tabs: { order: [], placements: { 'notes.panel': 'dropdown' } }
    };
    await harness.nextTick();
    assert.equal(app.dropdownVisible, false);
    assert.equal(app.topbarRightEntries.some(item => item.kind === 'dropdown'), false);

    shown.value = true;
    await harness.nextTick();
    assert.equal(app.dropdownVisible, true);
    assert.deepEqual(app.dropdownTabs.map(item => item.id), ['notes.panel']);
  } finally {
    resetExtensionState();
    await harness.dispose();
  }
});

test('saves, normalizes, and validates top tab layout and mobile mode', async () => {
  const saved = await uiSettings.saveUiSettings(user, {
    tabs: {
      order: ['settings', 'chats', 'settings'],
      placements: {
        settings: 'dropdown',
        toasts: 'left'
      }
    },
    mobileTabs: 'follow'
  });
  assert.deepEqual(saved.tabs, {
    order: ['settings', 'chats'],
    placements: {
      settings: 'dropdown',
      toasts: 'left'
    }
  });
  assert.equal(saved.mobileTabs, 'follow');
  assert.equal(uiSettings.DEFAULT_UI_SETTINGS.mobileTabs, 'dropdown');
  assert.equal(catalog.isValidCoreSettingValue('mobileTabs', 'follow'), true);
  assert.equal(catalog.isValidCoreSettingValue('mobileTabs', 'dropdown'), true);
  assert.equal(catalog.isValidCoreSettingValue('mobileTabs', 'current'), false);

  await settings.saveSettings(user, {
    ui: {
      tabs: {
        order: ['settings', 'settings', 7, 'chats'],
        placements: {
          settings: 'dropdown',
          chats: 'nowhere'
        }
      },
      mobileTabs: 'sometimes'
    }
  });
  const loaded = await uiSettings.loadUiSettings(user);
  assert.deepEqual(loaded.settings.tabs, {
    order: ['settings', 'chats'],
    placements: { settings: 'dropdown' }
  });
  assert.equal(loaded.settings.mobileTabs, 'dropdown');

  await assert.rejects(uiSettings.saveUiSettings(user, { tabs: 'chats' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { tabs: { order: 'chats', placements: {} } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { tabs: { order: [], placements: { chats: 'nowhere' } } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { tabs: { order: ['bad id'], placements: {} } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { mobileTabs: 'sometimes' }));
});
