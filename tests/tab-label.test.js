import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classForLabel, normalizeShortLabel, shortTabLabel, tabShortClass } from '../public/tab-label.js';
import EditTab from '../public/components/edit-tab.js';
import SettingsField from '../public/components/settings-field.js';
import SettingsToggle from '../public/components/settings-toggle.js';

test('normalizes declared short labels', () => {
  assert.equal(normalizeShortLabel(' auth '), 'AUTH');
  assert.equal(normalizeShortLabel('aiedit'), 'AIEDIT');
  assert.equal(normalizeShortLabel('AB1'), 'AB1');
  assert.equal(normalizeShortLabel('TOOLONG8'), '');
  assert.equal(normalizeShortLabel('A B'), '');
  assert.equal(normalizeShortLabel('-'), '');
  assert.equal(normalizeShortLabel(''), '');
  assert.equal(normalizeShortLabel('   '), '');
  assert.equal(normalizeShortLabel(7), '');
  assert.equal(normalizeShortLabel(null), '');
});

test('declared short labels win over the fallback', () => {
  assert.equal(shortTabLabel("Author's Note", 'AUTH'), 'AUTH');
  assert.equal(shortTabLabel("Author's Note", ' auth '), 'AUTH');
  assert.equal(shortTabLabel("Author's Note", 'too long'), 'AUTHO');
  assert.equal(shortTabLabel('Character', 'CHR'), 'CHR');
  assert.equal(shortTabLabel('Context builder'), 'CONTE');
  assert.equal(shortTabLabel('Message branch'), 'MESSA');
  assert.equal(shortTabLabel('  '), '');
  assert.equal(shortTabLabel(undefined), '');
});

test('derives tab classes from the shortened text', () => {
  assert.equal(tabShortClass('Connections', 'CONN'), 'tab-conn');
  assert.equal(tabShortClass('Connections', ' conn '), 'tab-conn');
  assert.equal(tabShortClass('Context builder'), 'tab-conte');
  assert.equal(tabShortClass('Settings', 'CFG'), 'tab-cfg');
  assert.equal(tabShortClass('', ''), '');
  assert.equal(tabShortClass(undefined), '');
});

test('builds label classes for tabs and settings categories', () => {
  assert.equal(classForLabel('edit-tab', 'Context layout'), 'edit-tab-context-layout');
  assert.equal(classForLabel('edit-tab', 'Prompt overrides'), 'edit-tab-prompt-overrides');
  assert.equal(classForLabel('edit-tab', 'Preview'), 'edit-tab-preview');
  assert.equal(classForLabel('settings-category', 'Card export'), 'settings-category-card-export');
  assert.equal(classForLabel('edit-tab', ''), '');
  assert.equal(EditTab.computed.tabClass.call({ label: 'Context layout' }), 'edit-tab-context-layout');
  assert.equal(SettingsField.computed.settingClass.call({ settingId: 'ui:fontScale', label: 'Font scale' }), 'settings-field-ui-font-scale');
  assert.equal(SettingsField.computed.settingClass.call({ settingId: '', label: 'Custom CSS' }), 'settings-field-custom-css');
  assert.equal(SettingsToggle.computed.settingClass.call({ settingId: '', label: 'Wrap with newlines' }), 'settings-toggle-wrap-with-newlines');
});

test('every core tab button declares its short label', async () => {
  const views = ['../public/views/topbar.html', '../public/views/character/header.html'];
  for (const view of views) {
    const html = await readFile(new URL(view, import.meta.url), 'utf8');
    for (const match of html.matchAll(/<tab-button\b[^>]*>/g)) {
      const tag = match[0];
      assert.match(tag, /\sshort-label=|:short-label=|class="tab-temporary"/, `Missing short label: ${tag.slice(0, 120)}`);
    }
  }
});
