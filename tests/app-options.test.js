import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appOptions } from '../public/app-options.js';
import * as characters from '../public/app/characters.js';
import * as chat from '../public/app/chat.js';
import * as context from '../public/app/context.js';
import * as extensions from '../public/app/extensions.js';
import * as generation from '../public/app/generation.js';
import * as images from '../public/app/images.js';
import * as providers from '../public/app/providers.js';
import * as settings from '../public/app/settings.js';
import * as shortcuts from '../public/app/shortcuts.js';

const groups = [
  { name: 'characters', module: characters, computed: true, watch: true },
  { name: 'chat', module: chat, computed: true, watch: true },
  { name: 'context', module: context, computed: true, watch: true },
  { name: 'extensions', module: extensions, computed: true, watch: true },
  { name: 'generation', module: generation, computed: false, watch: false },
  { name: 'images', module: images, computed: true, watch: false },
  { name: 'providers', module: providers, computed: true, watch: true },
  { name: 'settings', module: settings, computed: true, watch: false },
  { name: 'shortcuts', module: shortcuts, computed: false, watch: true }
];

test('spreads every grouped method without collisions', () => {
  for (const group of groups) {
    const methods = group.module[`${group.name}Methods`];
    assert.ok(methods, `${group.name} methods are missing`);
    for (const [name, method] of Object.entries(methods)) {
      assert.equal(appOptions.methods[name], method, `${group.name} method was overwritten: ${name}`);
    }
  }
});

test('spreads every grouped computed property without collisions', () => {
  for (const group of groups) {
    const computed = group.module[`${group.name}Computed`];
    if (!group.computed) {
      assert.equal(computed, undefined, `${group.name} unexpectedly exports computed properties`);
      continue;
    }
    assert.ok(computed, `${group.name} computed properties are missing`);
    for (const [name, definition] of Object.entries(computed)) {
      assert.equal(appOptions.computed[name], definition, `${group.name} computed was overwritten: ${name}`);
    }
  }
});

test('spreads every grouped watch handler without collisions', () => {
  for (const group of groups) {
    const watch = group.module[`${group.name}Watch`];
    if (!group.watch) {
      assert.equal(watch, undefined, `${group.name} unexpectedly exports watch handlers`);
      continue;
    }
    assert.ok(watch, `${group.name} watch handlers are missing`);
    for (const [name, definition] of Object.entries(watch)) {
      assert.equal(appOptions.watch[name], definition, `${group.name} watch handler was overwritten: ${name}`);
    }
  }
});

test('provides the quick pin controller', () => {
  let toggled = '';
  const controller = appOptions.provide.call({
    isQuickPinned: id => id === 'ui:fontScale',
    toggleQuickPinned: id => { toggled = id; }
  }).quickPinController;
  assert.equal(controller.isPinned('ui:fontScale'), true);
  assert.equal(controller.isPinned('conn:model'), false);
  controller.toggle('conn:model');
  assert.equal(toggled, 'conn:model');
});

test('hides the full-size portrait outside chat unless the scope is all tabs', () => {
  const state = { uiSettings: { portraitTabs: 'chat' }, activeTab: 'chat' };
  assert.equal(appOptions.computed.portraitVisible.call(state), true);
  state.activeTab = 'settings';
  assert.equal(appOptions.computed.portraitVisible.call(state), false);
  state.uiSettings.portraitTabs = 'all';
  assert.equal(appOptions.computed.portraitVisible.call(state), true);
});

test('reasoning blocks follow the always mode until toggled', () => {
  const state = { openReasoning: [], uiSettings: { reasoningMode: 'streaming' } };
  state.isReasoningOpen = index => appOptions.methods.isReasoningOpen.call(state, index);
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), false);
  appOptions.methods.toggleReasoning.call(state, 0);
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), true);
  appOptions.methods.toggleReasoning.call(state, 0);
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), false);

  state.uiSettings.reasoningMode = 'always';
  state.openReasoning = [];
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), true);
  state.uiSettings.reasoningMode = 'hidden';
  state.openReasoning = [];
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), false);
});

test('toggling streaming reasoning overrides automatic open and close', () => {
  const state = { draftReasoningOpen: false, draftReasoningOverride: false };
  appOptions.methods.toggleStreamingReasoning.call(state);
  assert.equal(state.draftReasoningOpen, true);
  assert.equal(state.draftReasoningOverride, true);
  appOptions.methods.toggleStreamingReasoning.call(state);
  assert.equal(state.draftReasoningOpen, false);
  assert.equal(state.draftReasoningOverride, true);
});

test('groups settings categories in fixed order and sorts them inside groups', () => {
  const state = {
    settingsGroups: [
      { id: 'main', label: 'Main app' },
      { id: 'imagegen', label: 'Image generation' },
      { id: 'extensions', label: 'Extensions' }
    ],
    settingsCategories: [
      { id: 'toast', group: 'main', label: 'Toast' },
      { id: 'chat', group: 'main', label: 'Chat' },
      { id: 'buttons', group: 'main', label: 'Buttons' },
      { id: 'interface', group: 'main', label: 'User interface' },
      { id: 'imagegen', group: 'imagegen', label: 'Profiles' }
    ],
    extensionSettingsCategories: [
      { id: 'extension:message-copy', label: 'Message copy' },
      { id: 'extension:imagegen-chat', label: 'Generation', group: 'imagegen' },
      { id: 'extension:backgrounds', label: 'Backgrounds' }
    ],
    settingsSearch: ''
  };
  state.allSettingsCategories = appOptions.computed.allSettingsCategories.call(state);
  state.visibleSettingsCategories = appOptions.computed.visibleSettingsCategories.call(state);

  const groups = appOptions.computed.visibleSettingsGroups.call(state);
  assert.deepEqual(groups.map(group => group.label), ['Main app', 'Image generation', 'Extensions']);
  assert.deepEqual(groups.map(group => group.categories.map(category => category.label)), [
    ['Buttons', 'Chat', 'Toast', 'User interface'],
    ['Generation', 'Profiles'],
    ['Backgrounds', 'Message copy']
  ]);

  state.settingsSearch = 'profiles';
  state.visibleSettingsCategories = appOptions.computed.visibleSettingsCategories.call(state);
  const filtered = appOptions.computed.visibleSettingsGroups.call(state);
  assert.deepEqual(filtered.map(group => group.label), ['Image generation']);
  assert.deepEqual(filtered[0].categories.map(category => category.label), ['Profiles']);
});

test('adds routing search keywords from the request type catalog', () => {
  const state = {
    settingsCategories: [{ id: 'routing', group: 'main', label: 'Model routing', keywords: 'model routing' }],
    extensionSettingsPanels: [],
    extensionSettingsCategories: [],
    requestTypes: [
      { id: 'compaction', owners: [{ name: 'Context compaction', description: 'Summarizes earlier chat messages.' }] },
      { id: 'direction', owners: [] }
    ]
  };
  const categories = appOptions.computed.allSettingsCategories.call(state);
  const routing = categories.find(category => category.id === 'routing');
  assert.match(routing.keywords, /compaction/);
  assert.match(routing.keywords, /context compaction/i);
  assert.match(routing.keywords, /summarizes earlier chat messages/i);
  assert.match(routing.keywords, /direction/);
});

test('updates text style settings in the settings draft without applying them', () => {
  const appliedStyle = { color: '#e18a24', background: '', monospace: false, italic: false, bold: false };
  const state = {
    applied: 0,
    saved: false,
    uiSettings: {
      textStyles: {
        quoted: { ...appliedStyle }
      }
    },
    settingsBaseline: {
      textStyles: {
        quoted: { ...appliedStyle }
      }
    },
    settingsDraft: {
      textStyles: {
        quoted: { ...appliedStyle }
      }
    },
    applyUiSettings() {
      this.applied += 1;
    },
    saveUiSettings() {
      this.saved = true;
    }
  };
  state.setTextStyleField = (...args) => appOptions.methods.setTextStyleField.call(state, ...args);

  appOptions.methods.setTextStyleColor.call(state, 'quoted', 'color', '#ABCDEF');
  assert.equal(state.settingsDraft.textStyles.quoted.color, '#ABCDEF');
  assert.equal(state.uiSettings.textStyles.quoted.color, '#e18a24');
  assert.equal(appOptions.methods.textStylePreviewColor.call(state, '#ABCDEF'), '#ABCDEF');
  assert.equal(appOptions.computed.settingsHasCoreChanges.call(state), true);
  assert.equal(state.applied, 0);

  appOptions.methods.setTextStyleColor.call(state, 'quoted', 'background', 'not-a-color');
  assert.equal(state.settingsDraft.textStyles.quoted.background, 'not-a-color');
  assert.equal(appOptions.methods.textStylePreviewColor.call(state, 'not-a-color'), 'transparent');

  appOptions.methods.toggleTextStyle.call(state, 'quoted', 'bold');
  assert.equal(state.settingsDraft.textStyles.quoted.bold, true);
  assert.equal(state.saved, false);
  assert.equal(state.applied, 0);
  assert.equal(appOptions.computed.settingsHasCoreChanges.call(state), true);
});

test('applies text style settings to css variables', () => {
  const previous = globalThis.document;
  const properties = {};
  globalThis.document = {
    documentElement: {
      style: {
        setProperty(name, value) {
          properties[name] = value;
        }
      }
    }
  };
  const state = {
    uiSettings: {
      fontScale: 1,
      chatWidth: 56,
      textStyles: {
        plain: { color: '#e6e9ef', background: '', monospace: false, italic: false, bold: false },
        quoted: { color: '#e18a24', background: '', monospace: false, italic: false, bold: false },
        italic: { color: '#a6a6a6', background: '', monospace: false, italic: true, bold: false },
        bold: { color: '', background: '', monospace: false, italic: false, bold: true },
        code: { color: '', background: '#232a348c', monospace: true, italic: false, bold: false },
        strikethrough: { color: '', background: '', monospace: false, italic: false, bold: false }
      }
    },
    applyCustomCss() {}
  };

  try {
    appOptions.methods.applyUiSettings.call(state);
    assert.equal(properties['--tavern-style-plain-color'], '#e6e9ef');
    assert.equal(properties['--tavern-style-plain-weight'], '500');
    assert.equal(properties['--tavern-style-bold-color'], 'inherit');
    assert.equal(properties['--tavern-style-bold-weight'], '700');
    assert.equal(properties['--tavern-style-code-background'], '#232a348c');
    assert.equal(properties['--tavern-style-code-family'], 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace');
    assert.equal(properties['--tavern-style-italic-style'], 'italic');

    state.uiSettings.textStyles.bold.bold = false;
    state.uiSettings.textStyles.code.monospace = false;
    appOptions.methods.applyUiSettings.call(state);
    assert.equal(properties['--tavern-style-bold-weight'], '500');
    assert.equal(properties['--tavern-style-code-family'], "'Noto Sans', system-ui, -apple-system, 'Segoe UI', sans-serif");
  } finally {
    globalThis.document = previous;
  }
});

test('hides tool parts whose registered tool is hidden', () => {
  const ctx = {
    availableTools: [
      { name: 'fetch_url', hidden: true },
      { name: 'visible_tool', hidden: false }
    ]
  };
  const hidden = appOptions.methods.toolPartHidden;
  assert.equal(hidden.call(ctx, { type: 'tool', name: 'fetch_url' }), true);
  assert.equal(hidden.call(ctx, { type: 'tool', name: 'visible_tool' }), false);
  assert.equal(hidden.call(ctx, { type: 'tool', name: 'unknown_tool' }), true);
  assert.equal(hidden.call(ctx, { type: 'tool', name: 'fetch_url', hidden: true }), true);
  assert.equal(hidden.call(ctx, { type: 'text', name: 'fetch_url' }), false);
  assert.equal(hidden.call(ctx, null), false);

  ctx.toolPartHidden = hidden;
  ctx.extensionToolBodyRenderers = [];
  const component = { name: 'FetchBody' };
  ctx.availableTools = [{ name: 'fetch_url', hidden: true, component }];
  assert.equal(appOptions.methods.resolveToolBody.call(ctx, { type: 'tool', name: 'fetch_url' }, null, 0), null);
  assert.equal(appOptions.methods.resolveToolBody.call(ctx, { type: 'tool', name: 'fetch_url', pending: true }, null, 0), component);

  const editor = { name: 'ToolEditor' };
  ctx.extensionToolBodyRenderers = [{ when: (message, index, part) => part.name === 'fetch_url', component: editor }];
  assert.equal(appOptions.methods.resolveToolBody.call(ctx, { type: 'tool', name: 'fetch_url' }, null, 0), editor);

  const shows = appOptions.methods.inlineToolPartShowsContent;
  ctx.availableTools = [{ name: 'roll', inline: true, hidden: false }];
  assert.equal(shows.call(ctx, { type: 'tool', name: 'roll', inline: true }), true);
  assert.equal(shows.call(ctx, { type: 'tool', name: 'roll', inline: true, hidden: true }), false);
  assert.equal(shows.call(ctx, { type: 'tool', name: 'gone_tool', inline: true }), false);
});

test('collapses long tool results until they are shown', () => {
  const ctx = { toolResultExpanded: {} };
  for (const name of ['toolResultKey', 'toolResultText', 'toolResultLong', 'toolResultOpen', 'toolResultShown', 'toolResultToggleLabel', 'toggleToolResult']) {
    ctx[name] = appOptions.methods[name];
  }
  const long = { callId: 'a', result: 'x'.repeat(5120) };
  const short = { callId: 'b', result: 'ok' };
  const withDisplay = { callId: 'c', display: 'summary', result: 'x'.repeat(9000) };

  assert.equal(appOptions.methods.toolResultText.call(ctx, withDisplay), 'summary');
  assert.equal(appOptions.methods.toolResultLong.call(ctx, long), true);
  assert.equal(appOptions.methods.toolResultLong.call(ctx, short), false);
  assert.equal(appOptions.methods.toolResultShown.call(ctx, long, 3, 1), '');
  assert.equal(appOptions.methods.toolResultShown.call(ctx, short, 3, 2), 'ok');
  assert.equal(appOptions.methods.toolResultToggleLabel.call(ctx, long, 3, 1), 'Show 5 KB');

  appOptions.methods.toggleToolResult.call(ctx, 3, long, 1);
  assert.equal(appOptions.methods.toolResultShown.call(ctx, long, 3, 1), long.result);
  assert.equal(appOptions.methods.toolResultToggleLabel.call(ctx, long, 3, 1), 'Show less');

  appOptions.methods.toggleToolResult.call(ctx, 3, long, 1);
  assert.equal(appOptions.methods.toolResultShown.call(ctx, long, 3, 1), '');
});
