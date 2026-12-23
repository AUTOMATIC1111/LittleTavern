import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, WRITABLE_FILES, normalizeSettings, settingsFields } from '../settings.js';

test('defaults every card file to writable except the lorebook', () => {
  assert.deepEqual(DEFAULT_SETTINGS.writable, Object.fromEntries(
    WRITABLE_FILES.map(file => [file.id, file.id !== 'lorebook'])
  ));
  assert.equal(DEFAULT_SETTINGS.extraInstructions, '');
  assert.equal(DEFAULT_SETTINGS.maxToolRounds, 50);
  assert.equal(DEFAULT_SETTINGS.sourceChars, 60000);
  assert.equal(DEFAULT_SETTINGS.toolResultChars, 8000);
  assert.equal(DEFAULT_SETTINGS.avatarDefault, 'on');
});

test('fills missing writable keys from the defaults', () => {
  const value = normalizeSettings({ writable: { description: false, lorebook: true } });
  assert.equal(value.writable.description, false);
  assert.equal(value.writable.lorebook, true);
  assert.equal(value.writable.name, true);
  assert.equal(value.writable.tags, true);
});

test('clamps minimums, keeps values above slider max, and keeps the avatar choice', () => {
  const low = normalizeSettings({ maxToolRounds: 0, sourceChars: 5, toolResultChars: 1 });
  assert.equal(low.maxToolRounds, 1);
  assert.equal(low.sourceChars, 10000);
  assert.equal(low.toolResultChars, 5000);
  const high = normalizeSettings({ maxToolRounds: 500, sourceChars: 900000, toolResultChars: 90000 });
  assert.equal(high.maxToolRounds, 500);
  assert.equal(high.sourceChars, 900000);
  assert.equal(high.toolResultChars, 90000);
  assert.equal(normalizeSettings({ maxToolRounds: '75' }).maxToolRounds, 75);
  assert.equal(normalizeSettings({ maxToolRounds: 12.6 }).maxToolRounds, 13);
  assert.equal(normalizeSettings({ avatarDefault: 'off' }).avatarDefault, 'off');
  assert.equal(normalizeSettings({ avatarDefault: 'other' }).avatarDefault, 'on');
});

test('ignores malformed input', () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings('nope'), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ writable: 'nope' }).writable, DEFAULT_SETTINGS.writable);
});

test('declares the settings fields', () => {
  const fields = settingsFields();
  assert.deepEqual(fields.map(field => field.path), [
    'writable', 'extraInstructions', 'maxToolRounds', 'sourceChars', 'toolResultChars', 'avatarDefault'
  ]);
  const rounds = fields.find(field => field.path === 'maxToolRounds');
  assert.equal(rounds.min, 1);
  assert.equal(rounds.max, 100);
  assert.equal(rounds.step, 1);
  assert.equal(rounds.softMax, true);
  assert.equal(rounds.description, undefined);
  assert.equal(rounds.tooltip, 'How many tool call rounds one reply may run before it stops.');
  const source = fields.find(field => field.path === 'sourceChars');
  assert.equal(source.label, 'Attached source size');
  assert.equal(source.min, 10000);
  assert.equal(source.max, 100000);
  assert.equal(source.step, 5000);
  assert.equal(source.softMax, true);
  assert.equal(source.unit, 'ch');
  assert.equal(source.unitTitle, 'characters');
  assert.equal(source.description, undefined);
  assert.equal(source.tooltip, 'Characters kept per attached chat or text source when it is attached or refreshed. Older chat lines or trailing text beyond this are omitted.');
  const results = fields.find(field => field.path === 'toolResultChars');
  assert.equal(results.min, 5000);
  assert.equal(results.max, 20000);
  assert.equal(results.step, 1000);
  assert.equal(results.softMax, true);
  assert.equal(results.unit, 'ch');
  assert.equal(results.unitTitle, 'characters');
  assert.equal(results.description, undefined);
  assert.equal(results.tooltip, 'Longer tool results are truncated in later requests and in stored history.');
  const avatar = fields.find(field => field.path === 'avatarDefault');
  assert.equal(avatar.label, 'Show avatar to model');
  assert.equal(avatar.control, 'segmented');
  assert.equal(avatar.description, undefined);
  assert.deepEqual(avatar.options.map(option => option.label), ['Enabled by default', 'Disabled by default']);
  assert.equal(fields.find(field => field.path === 'writable').canPin, false);
});

test('leaves the writable and extra instruction fields without descriptions', () => {
  const fields = settingsFields();
  assert.equal(fields.find(field => field.path === 'writable').description, undefined);
  assert.equal(fields.find(field => field.path === 'extraInstructions').description, undefined);
});
