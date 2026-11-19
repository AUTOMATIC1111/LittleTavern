import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-ui-settings-'));
process.env.TAVERN_STORAGE = root;
const uiSettings = await import('../lib/ui-settings.js');
const settings = await import('../lib/settings.js');

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('returns defaults when nothing is stored', async () => {
  const result = await uiSettings.loadUiSettings(user);
  assert.deepEqual(result, { settings: uiSettings.DEFAULT_UI_SETTINGS, stored: false });
});

test('saves, merges, and reloads UI settings', async () => {
  const saved = await uiSettings.saveUiSettings(user, {
    fontScale: 1.2,
    chatWidth: 62,
    autoLoadLastChat: false,
    allowImages: false,
    hideMessageButtons: false,
    reasoningMode: 'always',
    characterPageSize: 50,
    customCss: 'body { color: red; }',
    personaId: 'Vale',
    quoteColor: '#ABCDEF',
    italicColor: '#123456',
    actionButtons: {
      order: ['message-context.button', 'core.regenerate', 'message-editing.edit'],
      placements: {
        'message-context.button': 'message',
        'core.regenerate': 'messageMenu',
        'message-editing.edit': 'hidden'
      }
    },
    toastDuration: 6,
    toastAnimation: 240
  });

  assert.equal(saved.fontScale, 1.2);
  assert.equal(saved.chatWidth, 62);
  assert.equal(saved.autoLoadLastChat, false);
  assert.equal(saved.allowImages, false);
  assert.equal(saved.hideMessageButtons, false);
  assert.equal(saved.reasoningMode, 'always');
  assert.equal(saved.characterPageSize, 50);
  assert.equal(saved.customCss, 'body { color: red; }');
  assert.equal(saved.personaId, 'Vale');
  assert.equal(saved.quoteColor, '#abcdef');
  assert.equal(saved.italicColor, '#123456');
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

  const loaded = await uiSettings.loadUiSettings(user);
  assert.equal(loaded.stored, true);
  assert.deepEqual(loaded.settings, saved);

  const partial = await uiSettings.saveUiSettings(user, { hideMessageButtons: true });
  assert.equal(partial.hideMessageButtons, true);
  assert.equal(partial.fontScale, 1.2);
  assert.equal(partial.chatWidth, 62);
  assert.equal(partial.reasoningMode, 'always');
});

test('clamps stored values while reading', async () => {
  await settings.saveSettings(user, {
    ui: { fontScale: 3, chatWidth: 500, characterPageSize: 500, customCss: 42, toastDuration: 90, toastAnimation: 5 }
  });

  const loaded = await uiSettings.loadUiSettings(user);
  assert.equal(loaded.settings.fontScale, 1.4);
  assert.equal(loaded.settings.chatWidth, 80);
  assert.equal(loaded.settings.characterPageSize, 200);
  assert.equal(loaded.settings.customCss, '');
  assert.equal(loaded.settings.toastDuration, 30);
  assert.equal(loaded.settings.toastAnimation, 40);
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

test('rejects invalid values', async () => {
  await assert.rejects(uiSettings.saveUiSettings(user, { fontScale: 2 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatWidth: 20 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatWidth: 81 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { chatWidth: 55.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { toastDuration: 0 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { toastAnimation: 39 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { autoLoadLastChat: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { allowImages: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { hideMessageButtons: 1 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { reasoningMode: true }));
  await assert.rejects(uiSettings.saveUiSettings(user, { reasoningMode: 'sometimes' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { characterPageSize: 4 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { characterPageSize: 201 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { characterPageSize: 20.5 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { customCss: 'x'.repeat(200001) }));
  await assert.rejects(uiSettings.saveUiSettings(user, { personaId: 42 }));
  await assert.rejects(uiSettings.saveUiSettings(user, { quoteColor: 'red' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { italicColor: '#fff' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: 'core.regenerate' }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: { order: 'core.regenerate', placements: {} } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: { order: ['bad id'], placements: {} } }));
  await assert.rejects(uiSettings.saveUiSettings(user, { actionButtons: { order: ['core.regenerate'], placements: { 'core.regenerate': 'nowhere' } } }));
  await assert.rejects(uiSettings.saveUiSettings(user, null));
});
