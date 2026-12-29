import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-ui-settings-'));
process.env.TAVERN_STORAGE = root;
const uiSettings = await import('../lib/ui-settings.js');
const settings = await import('../lib/settings.js');
const schema = await import('../public/ui-settings-schema.js');
const catalog = await import('../public/settings.js');

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('validates exported card spec setting', async () => {
  assert.equal(catalog.isValidCoreSettingValue('cardExportSpec', 'keep'), true);
  assert.equal(catalog.isValidCoreSettingValue('cardExportSpec', 'ccv2'), true);
  assert.equal(catalog.isValidCoreSettingValue('cardExportSpec', 'ccv3'), true);
  assert.equal(catalog.isValidCoreSettingValue('cardExportSpec', 'ccv4'), false);
  const specUser = { handle: 'card-export-spec-user' };
  const saved = await uiSettings.saveUiSettings(specUser, { cardExportSpec: 'ccv2' });
  assert.equal(saved.cardExportSpec, 'ccv2');
  assert.equal((await uiSettings.loadUiSettings(specUser)).settings.cardExportSpec, 'ccv2');
  await assert.rejects(uiSettings.saveUiSettings(specUser, { cardExportSpec: 'sometimes' }));
});

test('normalizes font subsets to canonical order', () => {
  assert.deepEqual(schema.normalizeFontSubsets(['latin-ext', 'latin']), ['latin', 'latin-ext']);
  assert.deepEqual(schema.normalizeFontSubsets(['runic', 'latin', 'greek']), ['latin', 'greek', 'runic']);
  assert.deepEqual(schema.normalizeFontSubsets(['latin', 'latin', 'runic']), ['latin', 'runic']);
  assert.deepEqual(schema.normalizeFontSubsets(['nope', 'latin']), ['latin']);
});

test('normalizes font family overrides', () => {
  assert.deepEqual(schema.normalizeFontOverrides({ ' Caveat ': ' Playwrite AU SA ', Empty: '' }), {
    Caveat: 'Playwrite AU SA'
  });
  assert.deepEqual(schema.normalizeFontOverrides(null), {});
  assert.deepEqual(schema.normalizeFontOverrides(['Caveat']), {});
  assert.equal(schema.isValidFontOverrides({ Caveat: 'Playwrite AU SA' }), true);
  assert.equal(schema.isValidFontOverrides({ Caveat: '' }), true);
  assert.equal(schema.isValidFontOverrides({ Caveat: 4 }), false);
  assert.equal(schema.isValidFontOverrides([]), false);
});

test('parses fractional text colors', () => {
  assert.deepEqual(schema.parseTextColor('#ff000080'), { r: 255, g: 0, b: 0, a: 128 / 255 });
  assert.equal(schema.textColorWithAlpha('#ff0000', 0.5), '#ff000080');
  assert.equal(schema.textColorWithAlpha('#ff0000', 1), '#ff0000');
  assert.equal(schema.isTextColor('#abc'), true);
  assert.equal(schema.isTextColor('red'), false);
});

test('returns defaults when nothing is stored', async () => {
  const { SHORTCUT_COMMANDS } = await import('../public/shortcuts.js');
  const extensions = await import('../lib/extensions.js');
  const commands = [...SHORTCUT_COMMANDS, ...(await extensions.listExtensionShortcutCommands())];
  const result = await uiSettings.loadUiSettings(user);
  assert.deepEqual(result, { settings: uiSettings.normalizeUiSettings(null, commands), stored: false });
  assert.equal(result.settings.allowDisruptiveContext, false);
  assert.equal(result.settings.chatSearchMode, 'latest');
  assert.equal(result.settings.portraitTabs, 'chat');
  assert.equal(result.settings.tokenCounting, 'backend');
  assert.equal(result.settings.maxContextDepth, 4);
  assert.equal(result.settings.sendReasoningBack, true);
  assert.equal(result.settings.maxToolRounds, 100);
  assert.equal(result.settings.toolCalling, 'enabled');
  assert.equal(result.settings.inlineMacros, 'with-fallbacks');
  assert.equal(result.settings.chatboxMaxButtons, 4);
  assert.equal(result.settings.messageMaxButtons, 10);
  assert.equal(result.settings.animations, 'system');
  assert.equal(result.settings.settingExplanation, 'question');
  assert.equal(result.settings.prefillProgress, 'full');
  assert.equal(result.settings.continueWithoutPrefill, 'message');
  assert.equal(result.settings.archivedChatRetentionDays, 7);
  assert.equal(result.settings.minMountedMessages, 120);
  assert.equal(result.settings.cardExportSpec, 'keep');
  assert.equal(result.settings.cardImportMaxCardMb, 32);
  assert.equal(result.settings.cardImportResizeAvatar, true);
  assert.equal(result.settings.cardImportKeepDisabledLorebook, true);
  assert.equal(result.settings.cardImportOpenAfterImport, true);
  assert.equal(result.settings.cardImportShowSummary, 'warnings');
  assert.equal(result.settings.cardImportDuplicateNames, 'rename');
});

test('resolves the animations setting against the system preference', () => {
  assert.equal(catalog.isValidCoreSettingValue('animations', 'allow'), true);
  assert.equal(catalog.isValidCoreSettingValue('animations', 'suppress'), true);
  assert.equal(catalog.isValidCoreSettingValue('animations', 'system'), true);
  assert.equal(catalog.isValidCoreSettingValue('animations', 'sometimes'), false);
  assert.equal(catalog.isValidCoreSettingValue('prefillProgress', 'off'), true);
  assert.equal(catalog.isValidCoreSettingValue('prefillProgress', 'percent'), true);
  assert.equal(catalog.isValidCoreSettingValue('prefillProgress', 'full'), true);
  assert.equal(catalog.isValidCoreSettingValue('prefillProgress', 'sometimes'), false);
  assert.equal(schema.resolveFreeze('allow', true), false);
  assert.equal(schema.resolveFreeze('suppress', false), true);
  assert.equal(schema.resolveFreeze('suppress', true), true);
  assert.equal(schema.resolveFreeze('system', true), true);
  assert.equal(schema.resolveFreeze('system', false), false);
});

test('validates the portrait tab scope', () => {
  assert.equal(catalog.isValidCoreSettingValue('portraitTabs', 'chat'), true);
  assert.equal(catalog.isValidCoreSettingValue('portraitTabs', 'all'), true);
  assert.equal(catalog.isValidCoreSettingValue('portraitTabs', 'speaker'), false);
  assert.equal(catalog.isValidCoreSettingValue('portraitTabs', true), false);
});

test('distinguishes integer and fractional numeric core settings', () => {
  assert.equal(catalog.coreSettingByPath('chatWidth').type, 'integer');
  assert.equal(catalog.coreSettingByPath('fontScale').type, 'number');
  assert.equal(catalog.isValidCoreSettingValue('chatWidth', 56), true);
  assert.equal(catalog.isValidCoreSettingValue('chatWidth', 56.5), false);
  assert.equal(catalog.isValidCoreSettingValue('fontScale', 1.25), true);
});

test('validates the token counting mode', () => {
  assert.equal(catalog.isValidCoreSettingValue('tokenCounting', 'backend'), true);
  assert.equal(catalog.isValidCoreSettingValue('tokenCounting', 'approximate'), true);
  assert.equal(catalog.isValidCoreSettingValue('tokenCounting', 'off'), false);
  assert.equal(catalog.isValidCoreSettingValue('tokenCounting', true), false);
});

test('validates the setting entry explanation mode', () => {
  const field = catalog.coreSettingByPath('settingExplanation');
  for (const option of field.options) assert.equal(catalog.isValidCoreSettingValue('settingExplanation', option.id), true);
  assert.equal(schema.DEFAULT_UI_SETTINGS.settingExplanation, field.default);
  assert.equal(catalog.isValidCoreSettingValue('settingExplanation', 'tooltip'), true);
  assert.equal(catalog.isValidCoreSettingValue('settingExplanation', 'question'), true);
  assert.equal(catalog.isValidCoreSettingValue('settingExplanation', 'below'), true);
  assert.equal(catalog.isValidCoreSettingValue('settingExplanation', 'hover'), false);
  assert.equal(catalog.isValidCoreSettingValue('settingExplanation', true), false);
});

test('validates the continuation fallback mode', () => {
  assert.equal(catalog.isValidCoreSettingValue('continueWithoutPrefill', 'message'), true);
  assert.equal(catalog.isValidCoreSettingValue('continueWithoutPrefill', 'tool'), true);
  assert.equal(catalog.isValidCoreSettingValue('continueWithoutPrefill', 'prefill'), false);
  assert.equal(catalog.isValidCoreSettingValue('continueWithoutPrefill', true), false);
  assert.equal(schema.DEFAULT_UI_SETTINGS.continueWithoutPrefill, 'message');
});

test('validates tool calling and inline macro modes', () => {
  assert.equal(catalog.isValidCoreSettingValue('toolCalling', 'enabled'), true);
  assert.equal(catalog.isValidCoreSettingValue('toolCalling', 'disabled'), true);
  assert.equal(catalog.isValidCoreSettingValue('toolCalling', 'off'), false);
  assert.equal(catalog.isValidCoreSettingValue('inlineMacros', 'with-fallbacks'), true);
  assert.equal(catalog.isValidCoreSettingValue('inlineMacros', 'without-fallbacks'), true);
  assert.equal(catalog.isValidCoreSettingValue('inlineMacros', 'disabled'), true);
  assert.equal(catalog.isValidCoreSettingValue('inlineMacros', 'sometimes'), false);
});

test('saves, merges, and reloads UI settings', async () => {
  const saved = await uiSettings.saveUiSettings(user, {
    fontScale: 1.2,
    chatWidth: 62,
    minMountedMessages: 150,
    autoLoadLastChat: false,
    allowImages: false,
    hideMessageButtons: false,
    lorebooksEnabled: false,
    allowDisruptiveContext: true,
    maxContextDepth: 8,
    sendReasoningBack: true,
    maxToolRounds: 12,
    toolCalling: 'disabled',
    inlineMacros: 'without-fallbacks',
    chatboxMaxButtons: 3,
    messageMaxButtons: 4,
    reasoningMode: 'always',
    prefillProgress: 'percent',
    continueWithoutPrefill: 'tool',
    portraitTabs: 'all',
    tokenCounting: 'approximate',
    textStyles: {
      quoted: { color: '#ABCDEF', background: '#123456', monospace: true, italic: false, bold: true },
      italic: { color: '#111111', bold: false }
    },
    fontSubsets: ['latin', 'runic'],
    fontOverrides: { ' Caveat ': ' Playwrite AU SA ' },
    characterPageSize: 25,
    archivedChatRetentionDays: 0,
    customCss: 'body { color: red; }',
    personaId: 'Vale',
    actionButtons: {
      order: ['message-context.button', 'core.regenerate', 'message-editing.edit'],
      placements: {
        'message-context.button': 'message',
        'core.regenerate': 'messageMenu',
        'message-editing.edit': 'hidden'
      }
    },
    toastDuration: 6,
    toastAnimation: 240,
    settingExplanation: 'below',
    animations: 'suppress'
  });

  assert.equal(saved.fontScale, 1.2);
  assert.equal(saved.chatWidth, 62);
  assert.equal(saved.minMountedMessages, 150);
  assert.equal(saved.autoLoadLastChat, false);
  assert.equal(saved.allowImages, false);
  assert.equal(saved.hideMessageButtons, false);
  assert.equal(saved.lorebooksEnabled, false);
  assert.equal(saved.allowDisruptiveContext, true);
  assert.equal(saved.maxContextDepth, 8);
  assert.equal(saved.sendReasoningBack, true);
  assert.equal(saved.maxToolRounds, 12);
  assert.equal(saved.toolCalling, 'disabled');
  assert.equal(saved.inlineMacros, 'without-fallbacks');
  assert.equal(saved.chatboxMaxButtons, 3);
  assert.equal(saved.messageMaxButtons, 4);
  assert.equal(saved.reasoningMode, 'always');
  assert.equal(saved.prefillProgress, 'percent');
  assert.equal(saved.continueWithoutPrefill, 'tool');
  assert.equal(saved.portraitTabs, 'all');
  assert.equal(saved.tokenCounting, 'approximate');
  assert.deepEqual(saved.fontSubsets, ['latin', 'runic']);
  assert.deepEqual(saved.fontOverrides, { Caveat: 'Playwrite AU SA' });
  assert.equal(saved.characterPageSize, 25);
  assert.equal(saved.archivedChatRetentionDays, 0);
  assert.equal(saved.customCss, 'body { color: red; }');
  assert.equal(saved.personaId, 'Vale');
  assert.equal(saved.textStyles.quoted.color, '#ABCDEF');
  assert.equal(saved.textStyles.quoted.background, '#123456');
  assert.equal(saved.textStyles.quoted.monospace, true);
  assert.equal(saved.textStyles.quoted.italic, false);
  assert.equal(saved.textStyles.quoted.bold, true);
  assert.equal(saved.textStyles.italic.color, '#111111');
  assert.equal(saved.textStyles.plain.color, '#e6e9ef');
  assert.deepEqual(saved.actionButtons, {
    order: ['message-context.button', 'core.regenerate', 'message-editing.edit'],
    placements: {
      'message-context.button': 'message',
      'core.regenerate': 'messageMenu',
      'message-editing.edit': 'hidden'
    }
  });
  assert.equal(saved.toastDuration, 6);
  assert.equal(saved.toastAnimation, 240);
  assert.equal(saved.settingExplanation, 'below');
  assert.equal(saved.animations, 'suppress');

  const loaded = await uiSettings.loadUiSettings(user);
  assert.equal(loaded.stored, true);
  assert.deepEqual(loaded.settings, saved);

  const partial = await uiSettings.saveUiSettings(user, { hideMessageButtons: true });
  assert.equal(partial.hideMessageButtons, true);
  assert.equal(partial.fontScale, 1.2);
  assert.equal(partial.chatWidth, 62);
  assert.equal(partial.minMountedMessages, 150);
  assert.equal(partial.allowDisruptiveContext, true);
  assert.equal(partial.maxContextDepth, 8);
  assert.equal(partial.sendReasoningBack, true);
  assert.equal(partial.maxToolRounds, 12);
  assert.equal(partial.toolCalling, 'disabled');
  assert.equal(partial.inlineMacros, 'without-fallbacks');
  assert.equal(partial.chatboxMaxButtons, 3);
  assert.equal(partial.messageMaxButtons, 4);
  assert.equal(partial.reasoningMode, 'always');
  assert.equal(partial.prefillProgress, 'percent');
  assert.equal(partial.continueWithoutPrefill, 'tool');
  assert.equal(partial.portraitTabs, 'all');
  assert.equal(partial.tokenCounting, 'approximate');
});

test('clamps stored values while reading', async () => {
  const { SHORTCUT_COMMANDS } = await import('../public/shortcuts.js');
  const extensions = await import('../lib/extensions.js');
  const commands = [...SHORTCUT_COMMANDS, ...(await extensions.listExtensionShortcutCommands())];
  await settings.saveSettings(user, {
    ui: { fontScale: 3, chatWidth: 500, minMountedMessages: 500, characterPageSize: 500, archivedChatRetentionDays: 500, maxContextDepth: 5000, maxToolRounds: 500, toolCalling: 'off', inlineMacros: 'sometimes', prefillProgress: 'sometimes', continueWithoutPrefill: 'sometimes', portraitTabs: 'sometimes', tokenCounting: 'sometimes', chatboxMaxButtons: 500, messageMaxButtons: 500, customCss: 42, toastDuration: 90, toastAnimation: 5, animations: 'sometimes', settingExplanation: 'sometimes', shortcuts: { 'nav.chats': 'mod+w', 'nav.characters': 'not a binding' } }
  });

  const loaded = await uiSettings.loadUiSettings(user);
  assert.equal(loaded.settings.fontScale, 1.4);
  assert.equal(loaded.settings.chatWidth, 80);
  assert.equal(loaded.settings.minMountedMessages, 300);
  assert.equal(loaded.settings.characterPageSize, 25);
  assert.equal(loaded.settings.archivedChatRetentionDays, 30);
  assert.equal(loaded.settings.maxContextDepth, 10);
  assert.equal(loaded.settings.maxToolRounds, 100);
  assert.equal(loaded.settings.toolCalling, 'enabled');
  assert.equal(loaded.settings.inlineMacros, 'with-fallbacks');
  assert.equal(loaded.settings.chatboxMaxButtons, 10);
  assert.equal(loaded.settings.messageMaxButtons, 10);
  assert.equal(loaded.settings.customCss, '');
  assert.equal(loaded.settings.toastDuration, 30);
  assert.equal(loaded.settings.toastAnimation, 40);
  assert.equal(loaded.settings.animations, 'system');
  assert.equal(loaded.settings.settingExplanation, 'question');
  assert.equal(loaded.settings.prefillProgress, 'full');
  assert.equal(loaded.settings.continueWithoutPrefill, 'message');
  assert.equal(loaded.settings.portraitTabs, 'chat');
  assert.equal(loaded.settings.tokenCounting, 'backend');
  assert.deepEqual(loaded.settings.shortcuts, uiSettings.normalizeUiSettings(null, commands).shortcuts);
});

test('validates and migrates the import summary setting', async () => {
  assert.equal(catalog.isValidCoreSettingValue('cardImportShowSummary', 'always'), true);
  assert.equal(catalog.isValidCoreSettingValue('cardImportShowSummary', 'warnings'), true);
  assert.equal(catalog.isValidCoreSettingValue('cardImportShowSummary', 'never'), true);
  assert.equal(catalog.isValidCoreSettingValue('cardImportShowSummary', true), false);

  const saved = await uiSettings.saveUiSettings(user, { cardImportShowSummary: 'always' });
  assert.equal(saved.cardImportShowSummary, 'always');
  assert.equal((await uiSettings.loadUiSettings(user)).settings.cardImportShowSummary, 'always');

  await settings.saveSettings(user, { ui: { cardImportShowSummary: false } });
  assert.equal((await uiSettings.loadUiSettings(user)).settings.cardImportShowSummary, 'never');
  await settings.saveSettings(user, { ui: { cardImportShowSummary: true } });
  assert.equal((await uiSettings.loadUiSettings(user)).settings.cardImportShowSummary, 'warnings');
});

test('normalizes stored action button layout', async () => {
  await settings.saveSettings(user, {
    ui: {
      actionButtons: {
        order: ['core.regenerate', 'core.regenerate', 7, 'message-context.button'],
        placements: {
          'core.regenerate': 'chatbox',
          'message-context.button': 'nowhere',
          'message-copy.button': 'messageMenu'
        }
      }
    }
  });

  const loaded = await uiSettings.loadUiSettings(user);
  assert.deepEqual(loaded.settings.actionButtons, {
    order: ['core.regenerate', 'message-context.button'],
    placements: {
      'core.regenerate': 'chatbox',
      'message-copy.button': 'messageMenu'
    }
  });
});

test('saves and normalizes shortcut bindings', async () => {
  const saved = await uiSettings.saveUiSettings(user, {
    shortcuts: { 'nav.chats': 'Mod+Shift+L', 'chat.focusComposer': '' }
  });
  assert.equal(saved.shortcuts['nav.chats'], 'mod+shift+l');
  assert.equal(saved.shortcuts['chat.focusComposer'], '');
  assert.equal(saved.shortcuts['nav.characters'], uiSettings.DEFAULT_UI_SETTINGS.shortcuts['nav.characters']);

  const loaded = await uiSettings.loadUiSettings(user);
  assert.deepEqual(loaded.settings.shortcuts, saved.shortcuts);
});

test('keeps duplicate shortcut bindings instead of resolving them on save', async () => {
  const saved = await uiSettings.saveUiSettings(user, {
    shortcuts: { 'nav.chats': 'mod+alt+digit1', 'nav.characters': 'mod+alt+digit1' }
  });
  assert.equal(saved.shortcuts['nav.chats'], 'mod+alt+digit1');
  assert.equal(saved.shortcuts['nav.characters'], 'mod+alt+digit1');

  const loaded = await uiSettings.loadUiSettings(user);
  assert.equal(loaded.settings.shortcuts['nav.chats'], 'mod+alt+digit1');
  assert.equal(loaded.settings.shortcuts['nav.characters'], 'mod+alt+digit1');
});

test('fills extension shortcut defaults into normalized settings', async () => {
  const { SHORTCUT_COMMANDS, parseBinding } = await import('../public/shortcuts.js');
  const commands = [
    ...SHORTCUT_COMMANDS,
    {
      id: 'demo.undo',
      label: 'Undo',
      group: 'Demo',
      description: '',
      defaultBinding: 'mod+shift+z',
      extensionId: 'demo'
    },
    {
      id: 'demo.redo',
      label: 'Redo',
      group: 'Demo',
      description: '',
      defaultBinding: '',
      extensionId: 'demo'
    }
  ];

  const fresh = uiSettings.normalizeUiSettings(null, commands);
  assert.equal(fresh.shortcuts['demo.undo'], 'mod+shift+z');
  assert.equal(fresh.shortcuts['demo.redo'], '');
  assert.deepEqual(fresh.shortcuts, {
    ...uiSettings.DEFAULT_UI_SETTINGS.shortcuts,
    'demo.undo': 'mod+shift+z',
    'demo.redo': ''
  });

  const stored = uiSettings.normalizeUiSettings({ shortcuts: { 'demo.undo': 'ctrl+alt+z' } }, commands);
  assert.equal(stored.shortcuts['demo.undo'], parseBinding('ctrl+alt+z'));
  assert.equal(stored.shortcuts['demo.redo'], '');
});

test('rejects invalid values', async () => {
  await assert.rejects(uiSettings.saveUiSettings(user, { fontScale: 2 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatWidth: 20 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatWidth: 81 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatWidth: 55.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { minMountedMessages: 4 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { minMountedMessages: 301 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { minMountedMessages: 40.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { toastDuration: 0 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { toastAnimation: 39 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { autoLoadLastChat: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { allowImages: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { hideMessageButtons: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { lorebooksEnabled: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { allowDisruptiveContext: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { maxContextDepth: 0 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { maxContextDepth: 11 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { maxContextDepth: 4.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { maxToolRounds: -1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { maxToolRounds: 101 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { maxToolRounds: 4.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { toolCalling: 'off' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { toolCalling: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { inlineMacros: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { inlineMacros: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatboxMaxButtons: 0 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatboxMaxButtons: 11 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatboxMaxButtons: 2.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { messageMaxButtons: 0 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { reasoningMode: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { reasoningMode: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { prefillProgress: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { prefillProgress: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { continueWithoutPrefill: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { continueWithoutPrefill: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { animations: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { animations: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { settingExplanation: 'hover' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { settingExplanation: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { portraitTabs: 'speaker' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { portraitTabs: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { tokenCounting: 'off' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { tokenCounting: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { cardImportShowSummary: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { cardImportShowSummary: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { fontSubsets: 'latin' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { fontSubsets: ['latin', 'nope'] }));
  await assert.rejects(uiSettings.saveUiSettings(user, { fontSubsets: ['latin', 'latin'] }));
  await assert.rejects(uiSettings.saveUiSettings(user, { fontOverrides: { Caveat: 4 } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { fontOverrides: [] }));
  await assert.rejects(uiSettings.saveUiSettings(user, { characterPageSize: 4 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { characterPageSize: 26 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { characterPageSize: 20.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { archivedChatRetentionDays: 31 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { archivedChatRetentionDays: -1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { archivedChatRetentionDays: 4.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { customCss: 'x'.repeat(200001) }));
  await assert.rejects(uiSettings.saveUiSettings(user, { personaId: 42 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { textStyles: { quoted: { monospace: 'yes' } } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { textStyles: { unknown: { color: '#ffffff' } } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: 'core.regenerate' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: { order: 'core.regenerate', placements: {} } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: { order: ['bad id'], placements: {} } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: { order: ['core.regenerate'], placements: { 'core.regenerate': 'nowhere' } } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { shortcuts: 'mod+k' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { shortcuts: { unknown: 'mod+k' } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { shortcuts: { 'nav.chats': 'mod+w' } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { shortcuts: { 'nav.chats': 4 } }));
  await assert.rejects(uiSettings.saveUiSettings(user, null));
});
