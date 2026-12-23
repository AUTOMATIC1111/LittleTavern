import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRaw } from 'vue';
import { attachDeclaredTabs, declareExtensionTabs } from '../public/extension-core/loader.js';
import {
  registerTab,
  resolveTab,
  removeTab,
  rightSidebarTabs,
  sidebarTabs,
  uiTabs
} from '../public/extension-core/registry.js';
import { tabSlot } from '../public/extension-core/tab-slot.js';
import { resetExtensionState } from './support/reset.js';

function fakeApi(chat = { current: null }) {
  return { chat: { get: () => chat.current } };
}

function backgroundsExtension(overrides = {}) {
  return {
    id: 'backgrounds',
    enabled: true,
    tabs: [{
      id: 'backgrounds',
      place: 'main',
      label: 'Backgrounds',
      icon: 'icon-tab-backgrounds',
      order: 10,
      exportName: 'backgroundsTab',
      ...overrides
    }]
  };
}

test('a declared tab fills its content in place and keeps manifest metadata', () => {
  try {
    registerTab('main', {
      id: 'backgrounds',
      label: 'Backgrounds',
      shortLabel: 'BG',
      icon: 'icon-tab-backgrounds',
      order: 10
    });
    assert.equal(uiTabs.length, 1);
    assert.equal(uiTabs[0].component.name, 'ExtensionTabLoading');

    const component = {};
    resolveTab('main', 'backgrounds', { component });

    assert.equal(uiTabs.length, 1);
    assert.equal(toRaw(uiTabs[0].component), component);
    assert.equal(uiTabs[0].label, 'Backgrounds');
    assert.equal(uiTabs[0].shortLabel, 'BG');
    assert.equal(uiTabs[0].icon, 'icon-tab-backgrounds');
    assert.equal(uiTabs[0].order, 10);
  } finally {
    resetExtensionState();
  }
});

test('a tab keeps its manifest condition when the content supplies none', () => {
  try {
    const early = () => true;
    registerTab('left', { id: 'logprobs', label: 'Logprobs', when: early });
    resolveTab('left', 'logprobs', { component: {} });
    assert.equal(sidebarTabs[0].when, early);
  } finally {
    resetExtensionState();
  }
});

test('content conditions replace the manifest condition', () => {
  try {
    const early = () => true;
    const live = () => false;
    registerTab('right', { id: 'notes.panel', label: 'Notes', when: early });
    resolveTab('right', 'notes.panel', { component: {}, when: live });
    assert.equal(rightSidebarTabs[0].when, live);
  } finally {
    resetExtensionState();
  }
});

test('resolving an undeclared tab fails', () => {
  try {
    assert.throws(
      () => resolveTab('main', 'backgrounds', { component: {} }),
      /Tab not found/
    );
  } finally {
    resetExtensionState();
  }
});

test('a declared tab stays until its content arrives', async () => {
  try {
    const backgrounds = backgroundsExtension();
    declareExtensionTabs(fakeApi(), [backgrounds]);
    const slot = tabSlot();
    const pending = attachDeclaredTabs({ backgroundsTab: slot }, backgrounds, { alive: true });

    await Promise.resolve();
    assert.equal(uiTabs.length, 1);
    assert.equal(uiTabs[0].component.name, 'ExtensionTabLoading');

    const component = {};
    slot.provide({ component });
    await Promise.all(pending);

    assert.equal(uiTabs.length, 1);
    assert.equal(toRaw(uiTabs[0].component), component);
  } finally {
    resetExtensionState();
  }
});

test('a tab is removed when the module does not export its slot', () => {
  try {
    declareExtensionTabs(fakeApi(), [backgroundsExtension()]);
    assert.equal(uiTabs.length, 1);
    attachDeclaredTabs({}, backgroundsExtension(), { alive: true });
    assert.equal(uiTabs.length, 0);
  } finally {
    resetExtensionState();
  }
});

test('a tab can only be filled or removed by the extension that declared it', () => {
  try {
    declareExtensionTabs(fakeApi(), [backgroundsExtension()]);
    assert.throws(
      () => resolveTab('main', 'backgrounds', { component: {} }, 'other'),
      /Tab not found/
    );
    removeTab('main', 'backgrounds', 'other');
    assert.equal(uiTabs.length, 1);

    removeTab('main', 'backgrounds', 'backgrounds');
    assert.equal(uiTabs.length, 0);
  } finally {
    resetExtensionState();
  }
});

test('declaring tabs returns disposers for the extension', () => {
  try {
    const declared = declareExtensionTabs(fakeApi(), [backgroundsExtension()]);
    assert.equal(uiTabs.length, 1);
    for (const disposeTab of declared.get('backgrounds')) disposeTab();
    assert.equal(uiTabs.length, 0);
  } finally {
    resetExtensionState();
  }
});

test('declares tabs only for enabled extensions', () => {
  try {
    declareExtensionTabs(fakeApi(), [
      backgroundsExtension(),
      {
        id: 'disabled',
        enabled: false,
        tabs: [{ id: 'disabled.tab', place: 'main', label: 'Disabled', exportName: 'disabledTab' }]
      }
    ]);

    assert.deepEqual(uiTabs.map(tab => tab.id), ['backgrounds']);
  } finally {
    resetExtensionState();
  }
});

test('populates declared tabs from extension slots', async () => {
  try {
    const backgrounds = backgroundsExtension();
    const strudel = {
      id: 'strudel',
      enabled: true,
      data: { showSoundTab: true },
      tabs: [{
        id: 'strudel.sounds',
        place: 'right',
        label: 'SOUND',
        icon: 'icon-strudel-tab',
        order: 20,
        exportName: 'strudelSoundsTab',
        when: { option: 'showSoundTab', default: false }
      }]
    };
    declareExtensionTabs(fakeApi(), [backgrounds, strudel]);

    const backgroundsSlot = tabSlot();
    const soundSlot = tabSlot();
    const backgroundsComponent = {};
    const soundComponent = {};
    const liveWhen = () => false;

    const backgroundsPending = attachDeclaredTabs({ backgroundsTab: backgroundsSlot }, backgrounds, { alive: true });
    const soundPending = attachDeclaredTabs({ strudelSoundsTab: soundSlot }, strudel, { alive: true });

    backgroundsSlot.provide({ component: backgroundsComponent });
    soundSlot.provide({ component: soundComponent, when: liveWhen });
    await Promise.all([...backgroundsPending, ...soundPending]);

    assert.equal(toRaw(uiTabs.find(tab => tab.id === 'backgrounds').component), backgroundsComponent);
    const soundTab = rightSidebarTabs.find(tab => tab.id === 'strudel.sounds');
    assert.equal(toRaw(soundTab.component), soundComponent);
    assert.equal(soundTab.when, liveWhen);
    assert.equal(soundTab.when(), false);
  } finally {
    resetExtensionState();
  }
});

test('a tab slot can only be provided once', () => {
  const slot = tabSlot();
  slot.provide({ component: {} });
  assert.throws(() => slot.provide({ component: {} }), /already provided/);
});

test('declared tab options follow stored data and defaults', () => {
  try {
    declareExtensionTabs(fakeApi(), [
      {
        id: 'strudel',
        enabled: true,
        data: {},
        tabs: [{
          id: 'strudel.sounds',
          place: 'right',
          label: 'SOUND',
          exportName: 'strudelSoundsTab',
          when: { option: 'showSoundTab', default: false }
        }]
      }
    ]);
    assert.equal(rightSidebarTabs[0].when(), false);
  } finally {
    resetExtensionState();
  }
});

test('a named tab condition follows app state', () => {
  try {
    const chat = { current: null };
    declareExtensionTabs(fakeApi(chat), [
      {
        id: 'logprobs',
        enabled: true,
        tabs: [{ id: 'logprobs', place: 'left', label: 'Logprobs', exportName: 'logprobsTab', when: 'isChatOpen' }]
      }
    ]);
    const tab = sidebarTabs.find(item => item.id === 'logprobs');
    assert.equal(tab.when(), false);
    chat.current = { id: 'chat' };
    assert.equal(tab.when(), true);
  } finally {
    resetExtensionState();
  }
});

test('a named text completion condition follows the active backend kind', () => {
  try {
    const state = { text: false };
    const api = {
      chat: { get: () => null },
      providers: { activeIsText: () => state.text }
    };
    declareExtensionTabs(api, [
      {
        id: 'scratchpad',
        enabled: true,
        tabs: [{ id: 'scratchpad', place: 'main', label: 'Scratchpad', exportName: 'scratchpadTab', when: 'isTextCompletion' }]
      }
    ]);
    const tab = uiTabs.find(item => item.id === 'scratchpad');
    assert.equal(tab.when(), false);
    state.text = true;
    assert.equal(tab.when(), true);
  } finally {
    resetExtensionState();
  }
});

test('a declared tab can use a visibility function', () => {
  try {
    let visible = false;
    declareExtensionTabs(fakeApi(), [
      {
        id: 'custom',
        enabled: true,
        tabs: [{ id: 'custom.tab', place: 'main', label: 'Custom', exportName: 'customTab', when: () => visible }]
      }
    ]);
    assert.equal(uiTabs[0].when(), false);
    visible = true;
    assert.equal(uiTabs[0].when(), true);
  } finally {
    resetExtensionState();
  }
});
