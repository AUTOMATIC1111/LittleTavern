import { test } from 'node:test';
import assert from 'node:assert/strict';
import { charactersComputed, charactersMethods } from '../public/app/characters.js';
import { declareCharacterExportFormats } from '../public/extension-core/exports.js';
import { uiSettingsPayload } from '../public/app/settings.js';
import { DEFAULT_UI_SETTINGS } from '../public/ui-settings-schema.js';

function summaryApp(mode) {
  const toasts = [];
  return {
    ...charactersMethods,
    uiSettings: { cardImportShowSummary: mode },
    showToast: toast => toasts.push(toast),
    toasts
  };
}

function importSummary(overrides = {}) {
  return {
    format: 'PNG',
    bytes: 2048,
    greetings: 2,
    lorebook: { entries: 3, disabled: 1 },
    tokens: 1234,
    avatar: {
      imported: true,
      width: 512,
      height: 768,
      originalWidth: 1024,
      originalHeight: 1536,
      resized: true
    },
    ...overrides
  };
}

test('import summary toast honors the show summary mode', () => {
  const warnings = importSummary({
    media: { total: 3, imported: 2, unused: 1, unsupported: 0, overLimit: 0, failed: 0 }
  });
  const clean = importSummary({
    media: { total: 3, imported: 3, unused: 0, unsupported: 0, overLimit: 0, failed: 0 }
  });
  const warningOnly = importSummary();

  const defaults = summaryApp('warnings');
  defaults.showCharacterImportSummary(warnings, 'warnings');
  defaults.showCharacterImportSummary(warningOnly, 'warnings');
  assert.equal(defaults.toasts.length, 1);
  assert.equal(defaults.toasts[0].title, 'Card imported with warnings');
  assert.match(defaults.toasts[0].message, /PNG, 2 KB/);
  assert.match(defaults.toasts[0].message, /2 greetings, 3 lorebook entries \(1 disabled\), ~1,234 tokens/);
  assert.match(defaults.toasts[0].message, /Avatar: 1024x1536 resized to 512x768/);
  assert.match(defaults.toasts[0].message, /Images: 2 of 3 imported \(1 unused skipped\)/);

  const always = summaryApp('always');
  always.showCharacterImportSummary(warnings, 'always');
  always.showCharacterImportSummary(clean, 'always');
  assert.equal(always.toasts.length, 2);
  assert.equal(always.toasts[0].title, 'Card imported with warnings');
  assert.equal(always.toasts[1].title, 'Card imported');
  assert.match(always.toasts[1].message, /Images: 3 of 3 imported/);

  const never = summaryApp('never');
  never.showCharacterImportSummary(warnings, 'never');
  assert.equal(never.toasts.length, 0);
});

test('import summary toast describes kept, missing, and media-less avatars', () => {
  const app = summaryApp('always');
  app.showCharacterImportSummary(importSummary({
    icon: true,
    avatar: { imported: true, width: 400, height: 800, originalWidth: 400, originalHeight: 800, resized: false }
  }), 'always');
  assert.match(app.toasts[0].message, /Avatar: 400x800, original kept/);

  app.showCharacterImportSummary(importSummary({
    avatar: { imported: true, width: null, height: null, originalWidth: null, originalHeight: null, resized: false }
  }), 'always');
  assert.match(app.toasts[1].message, /Avatar: imported/);

  app.showCharacterImportSummary(importSummary({
    avatar: { imported: false, width: null, height: null, originalWidth: null, originalHeight: null, resized: false },
    media: { total: 0, imported: 0, unused: 0, unsupported: 0, overLimit: 0, failed: 0 }
  }), 'always');
  assert.match(app.toasts[2].message, /Avatar: none/);
  assert.match(app.toasts[2].message, /Images: none/);
});

test('character export formats publish enabled declarations in declared order', () => {
  declareCharacterExportFormats([
    { id: 'disabled', enabled: false, characterExports: [{ id: 'hidden', label: 'HIDDEN' }] },
    {
      id: 'charx',
      enabled: true,
      characterExports: [{ id: 'charx', label: 'CHARX', title: 'Export as .charx', order: 10 }]
    },
    {
      id: 'duplicate',
      enabled: true,
      characterExports: [{ id: 'charx', label: 'DUPLICATE', title: 'Duplicate', order: 5 }]
    },
    {
      id: 'other',
      enabled: true,
      characterExports: [{ id: 'alt', order: 20 }]
    },
    {
      id: 'reserved',
      enabled: true,
      characterExports: [{ id: 'png', label: 'PNG' }, { id: 'json', label: 'JSON' }]
    }
  ]);
  assert.deepEqual(charactersComputed.characterExportFormats.call({}), [
    { extensionId: 'charx', id: 'charx', label: 'CHARX', title: 'Export as .charx', order: 10 },
    { extensionId: 'other', id: 'alt', label: 'ALT', title: 'Export as alt', order: 20 }
  ]);
});

test('UI settings payload includes card import settings', () => {
  const payload = uiSettingsPayload({
    ...DEFAULT_UI_SETTINGS,
    cardImportMaxCardMb: 64,
    cardImportResizeAvatar: false,
    cardImportKeepDisabledLorebook: false,
    cardImportOpenAfterImport: false,
    cardImportShowSummary: 'always',
    cardImportDuplicateNames: 'ask',
    cardExportSpec: 'ccv3'
  });
  assert.equal(payload.cardExportSpec, 'ccv3');
  assert.equal(payload.cardImportMaxCardMb, 64);
  assert.equal(payload.cardImportResizeAvatar, false);
  assert.equal(payload.cardImportKeepDisabledLorebook, false);
  assert.equal(payload.cardImportOpenAfterImport, false);
  assert.equal(payload.cardImportShowSummary, 'always');
  assert.equal(payload.cardImportDuplicateNames, 'ask');
});
