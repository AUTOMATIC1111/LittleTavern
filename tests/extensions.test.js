import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-extensions-'));
process.env.TAVERN_STORAGE = root;
const extensions = await import('../lib/extensions.js');
const settings = await import('../lib/settings.js');

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('lists installed extensions enabled by default', async () => {
  const list = await extensions.listExtensions(user);
  const ids = list.map(item => item.id).sort();
  const expected = ['aiedit', 'artifacts', 'authors-note', 'autosuggest', 'backend-llamacpp', 'backend-opencode-go', 'backend-vllm', 'backgrounds', 'cache-alert', 'context-compaction', 'dialogue-format', 'imagegen-a1111', 'imagegen-chat', 'local-history', 'logprobs', 'lorebooks', 'message-branch', 'message-context', 'message-continue', 'message-copy', 'message-editing', 'message-ghost', 'message-impersonate', 'message-massdelete', 'notes', 'phonon-voice', 'stats', 'strudel', 'tarot', 'tool-ask', 'tool-endchat', 'tool-js', 'tool-messagebox-placeholder', 'tool-roll', 'tool-web'];
  for (const id of expected) assert.ok(ids.includes(id), `missing extension ${id}`);
  assert.ok(list.every(item => item.enabled === true));
  assert.ok(list.every(item => item.clientUrl === null || item.clientUrl.endsWith('/client.js')));
  assert.equal(list.find(item => item.id === 'backend-llamacpp').clientUrl, null);
});

test('disables and re-enables an extension in user settings', async () => {
  const disabled = await extensions.setExtensionEnabled(user, 'local-history', false);
  const localHistory = disabled.find(item => item.id === 'local-history');
  assert.equal(localHistory.enabled, false);

  const stored = await settings.loadSettings(user);
  assert.equal(stored.extensions['local-history'], false);
  assert.equal(stored.extensions['message-editing'], undefined);

  const enabled = await extensions.setExtensionEnabled(user, 'local-history', true);
  assert.equal(enabled.find(item => item.id === 'local-history').enabled, true);
});

test('rejects unknown extensions and invalid enabled values', async () => {
  await assert.rejects(extensions.setExtensionEnabled(user, 'missing', true));
  await assert.rejects(extensions.setExtensionEnabled(user, 'local-history', 'yes'));
  await assert.rejects(extensions.setExtensionsEnabled(user, null));
  await assert.rejects(extensions.setExtensionsEnabled(user, { missing: true }));
  await assert.rejects(extensions.setExtensionsEnabled(user, { 'local-history': 'yes' }));
});

test('applies multiple extension changes in one write', async () => {
  const disableUpdates = {
    'aiedit': false,
    'artifacts': false,
    'authors-note': false,
    'autosuggest': false,
    'backend-llamacpp': false,
    'backend-opencode-go': false,
    'backend-vllm': false,
    'backgrounds': false,
    'cache-alert': false,
    'lorebooks': false,
    'imagegen-a1111': false,
    'imagegen-chat': false,
    'context-compaction': false,
    'dialogue-format': false,
    'local-history': false,
    'logprobs': false,
    'message-branch': false,
    'message-context': false,
    'message-continue': false,
    'message-copy': false,
    'message-editing': false,
    'message-ghost': false,
    'message-impersonate': false,
    'message-massdelete': false,
    'notes': false,
    'stats': false,
    'strudel': false,
    'tool-ask': false,
    'tool-endchat': false,
    'tool-js': false,
    'tool-messagebox-placeholder': false,
    'tarot': false,
    'tool-roll': false,
    'tool-web': false
  };
  const list = await extensions.setExtensionsEnabled(user, disableUpdates);
  for (const id of Object.keys(disableUpdates)) {
    assert.equal(list.find(item => item.id === id).enabled, false, id);
  }

  const stored = await settings.loadSettings(user);
  assert.equal(stored.extensions['backgrounds'], false);
  assert.equal(stored.extensions['imagegen-a1111'], false);
  assert.equal(stored.extensions['imagegen-chat'], false);
  assert.equal(stored.extensions['local-history'], false);
  assert.equal(stored.extensions['logprobs'], false);
  assert.equal(stored.extensions['message-context'], false);
  assert.equal(stored.extensions['message-continue'], false);
  assert.equal(stored.extensions['message-editing'], false);
  assert.equal(stored.extensions['message-ghost'], false);
  assert.equal(stored.extensions['message-impersonate'], false);

  const restoreUpdates = {
    'aiedit': true,
    'artifacts': true,
    'authors-note': true,
    'autosuggest': true,
    'backend-llamacpp': true,
    'backend-opencode-go': true,
    'backend-vllm': true,
    'backgrounds': true,
    'cache-alert': true,
    'lorebooks': true,
    'imagegen-a1111': true,
    'imagegen-chat': true,
    'context-compaction': true,
    'dialogue-format': true,
    'local-history': true,
    'logprobs': true,
    'message-branch': true,
    'message-context': true,
    'message-continue': true,
    'message-copy': true,
    'message-editing': true,
    'message-ghost': true,
    'message-impersonate': true,
    'message-massdelete': true,
    'notes': true,
    'stats': true,
    'strudel': true,
    'tool-ask': true,
    'tool-endchat': true,
    'tool-js': true,
    'tool-messagebox-placeholder': true,
    'tarot': true,
    'tool-roll': true,
    'tool-web': true
  };
  const restored = await extensions.setExtensionsEnabled(user, restoreUpdates);
  for (const id of Object.keys(restoreUpdates)) {
    assert.equal(restored.find(item => item.id === id).enabled, true, id);
  }
});

test('stores extension data per user', async () => {
  const saved = await extensions.saveExtensionData(user, 'backgrounds', { background: 'warm tavern interior with wooden tables and a fireplace.jpg' });
  assert.deepEqual(saved, { background: 'warm tavern interior with wooden tables and a fireplace.jpg' });

  const loaded = await extensions.loadExtensionData(user, 'backgrounds');
  assert.deepEqual(loaded, { background: 'warm tavern interior with wooden tables and a fireplace.jpg' });

  const stored = await settings.loadSettings(user);
  assert.deepEqual(stored.extensionData.backgrounds, { background: 'warm tavern interior with wooden tables and a fireplace.jpg' });

  await assert.rejects(extensions.saveExtensionData(user, 'missing', {}));
  await assert.rejects(extensions.saveExtensionData(user, 'backgrounds', null));
  await assert.rejects(extensions.loadExtensionData(user, 'Bad Id'));
});

test('includes stored data only for enabled extensions in the list', async () => {
  const data = { background: 'warm tavern interior with wooden tables and a fireplace.jpg' };
  await extensions.saveExtensionData(user, 'backgrounds', data);
  const enabledList = await extensions.listExtensions(user);
  assert.deepEqual(enabledList.find(item => item.id === 'backgrounds').data, data);

  await extensions.setExtensionEnabled(user, 'backgrounds', false);
  const disabledList = await extensions.listExtensions(user);
  assert.equal(Object.hasOwn(disabledList.find(item => item.id === 'backgrounds'), 'data'), false);

  await extensions.setExtensionEnabled(user, 'backgrounds', true);
});

test('collects shared font declarations from installed extensions', async () => {
  const fonts = await extensions.listFontDeclarations();
  assert.ok(fonts.some(font => font.family === 'Caveat'));
  assert.ok(fonts.some(font => font.family === 'Allerta Stencil'));
  assert.deepEqual(fonts.find(font => font.family === 'Noto Sans Runic').subsets, ['runic']);
  assert.equal(fonts.some(font => font.url), false);
});

test('concatenates extension styles with source comments', async () => {
  const styles = await extensions.readExtensionStyles(user);
  const ids = styles.map(style => style.id).sort();
  assert.deepEqual(ids, ['aiedit', 'artifacts', 'authors-note', 'autosuggest', 'backgrounds', 'cache-alert', 'context-compaction', 'dialogue-format', 'imagegen-chat', 'local-history', 'logprobs', 'lorebooks', 'message-branch', 'message-context', 'message-continue', 'message-copy', 'message-editing', 'message-ghost', 'message-impersonate', 'message-massdelete', 'notes', 'phonon-voice', 'stats', 'strudel', 'tarot', 'tool-ask', 'tool-endchat', 'tool-roll']);
  assert.ok(styles.every(style => style.source.endsWith('/style.css')));
  assert.ok(styles.every(style => style.content.length > 0));

  await extensions.setExtensionEnabled(user, 'local-history', false);
  const filtered = await extensions.readExtensionStyles(user);
  assert.ok(!filtered.some(style => style.id === 'local-history'));
  await extensions.setExtensionEnabled(user, 'local-history', true);
});
