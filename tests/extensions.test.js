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

test('lists installed extensions with their manifest default enablement', async () => {
  const list = await extensions.listExtensions(user);
  const ids = list.map(item => item.id).sort();
  const expected = ['aiedit', 'artifacts', 'authors-note', 'autosuggest', 'backend-llamacpp', 'backend-opencode-go', 'backend-tabbyapi', 'backend-tabbyapi-text', 'backend-vllm', 'backgrounds', 'cache-alert', 'chat-stats', 'context-compaction', 'dialogue-format', 'emotions', 'imagegen-a1111', 'imagegen-chat', 'local-history', 'logprobs', 'lorebooks', 'message-branch', 'message-context', 'message-continue', 'message-copy', 'message-editing', 'message-ghost', 'message-guidance', 'message-impersonate', 'message-massdelete', 'notes', 'phonon-voice', 'scratchpad', 'stats', 'strudel', 'swipe-overview', 'tarot', 'tool-ask', 'tool-endchat', 'tool-js', 'tool-messagebox-placeholder', 'tool-roll', 'tool-web', 'tutorial-wisp', 'ui-inspect'];
  for (const id of expected) assert.ok(ids.includes(id), `missing extension ${id}`);
  assert.ok(list.every(item => item.enabled === (item.id !== 'autosuggest')));
  assert.ok(list.every(item => item.clientUrl === null || item.clientUrl.endsWith('/client.js')));
  assert.ok(list.every(item => Array.isArray(item.shortcuts)));
  assert.equal(list.find(item => item.id === 'backend-llamacpp').clientUrl, null);
});

test('honors a manifest disabled by default until the user enables it', async () => {
  assert.equal(extensions.isExtensionEnabled({ id: 'flag-test', enabledByDefault: false }, {}), false);
  assert.equal(extensions.isExtensionEnabled({ id: 'flag-test', enabledByDefault: false }, { extensions: { 'flag-test': true } }), true);
  assert.equal(extensions.isExtensionEnabled({ id: 'flag-test', enabledByDefault: false }, { extensions: { 'flag-test': false } }), false);
  assert.equal(extensions.isExtensionEnabled({ id: 'flag-test', enabledByDefault: true }, {}), true);

  const stored = await settings.loadSettings(user);
  assert.equal(stored.extensions, undefined);
  assert.equal((await extensions.listExtensions(user)).find(item => item.id === 'autosuggest').enabled, false);

  const enabled = await extensions.setExtensionEnabled(user, 'autosuggest', true);
  assert.equal(enabled.find(item => item.id === 'autosuggest').enabled, true);
  assert.equal((await settings.loadSettings(user)).extensions.autosuggest, true);

  const disabled = await extensions.setExtensionEnabled(user, 'autosuggest', false);
  assert.equal(disabled.find(item => item.id === 'autosuggest').enabled, false);
  assert.equal((await settings.loadSettings(user)).extensions.autosuggest, false);
});

test('collects manifest-declared extension defaults for new users', async () => {
  const manifests = await extensions.listExtensionManifests();
  assert.equal(manifests.find(item => item.id === 'autosuggest').enabledForNewUsers, false);
  assert.equal(manifests.find(item => item.id === 'cache-alert').enabledForNewUsers, false);
  assert.equal(manifests.find(item => item.id === 'backgrounds').enabledForNewUsers, null);
  assert.deepEqual(await extensions.newUserExtensionDefaults(), {
    autosuggest: false,
    'cache-alert': false
  });
  const seraphina = manifests.find(item => item.id === 'onboarding');
  assert.equal(seraphina.hidden, true);
  assert.deepEqual(seraphina.assets['seraphina.zip'], {
    url: 'https://github.com/user-attachments/files/36544948/Seraphina.zip',
    sha256: '94769c76ca98414cd6b5a4b1b4477f7584dace09bfa1affc7673cf50546c54b4',
    bytes: 675326,
    prefetch: true
  });
  assert.equal((await extensions.listExtensions(user)).some(item => item.id === 'onboarding'), false);
});

test('normalizes declared character export formats', async () => {
  assert.deepEqual(extensions.normalizeCharacterExportDeclarations(null), []);
  assert.deepEqual(extensions.normalizeCharacterExportDeclarations([
    { id: ' charx ', label: ' CHARX ', title: ' Export as .charx ', order: 10 },
    { id: 'charx', label: 'Duplicate' },
    { id: 'png', label: 'PNG' },
    { id: 'json', label: 'JSON' },
    { id: 'bad id', label: 'Invalid' },
    { id: 'fallback' },
    'not a format'
  ]), [
    { id: 'charx', label: 'CHARX', title: 'Export as .charx', order: 10 },
    { id: 'fallback', label: 'FALLBACK', title: 'Export as FALLBACK' }
  ]);
  const list = await extensions.listExtensions(user);
  assert.deepEqual(list.find(item => item.id === 'charx').characterExports, [
    { id: 'charx', label: 'CHARX', title: 'Export as .charx', order: 10 }
  ]);
});

test('assigns each character export format to one enabled extension', () => {
  const declaration = (id, label, order) => ({ id, label, title: `Export as ${label}`, order });
  const manifests = [
    { id: 'zeta', enabledByDefault: true, hasServer: true, characterExports: [declaration('charx', 'ZETA', 20), declaration('other', 'OTHER', 1)] },
    { id: 'alpha', enabledByDefault: true, hasServer: true, characterExports: [declaration('charx', 'ALPHA', 20)] },
    { id: 'early', enabledByDefault: true, hasServer: true, characterExports: [declaration('charx', 'EARLY', 5)] },
    { id: 'off', enabledByDefault: true, hasServer: true, characterExports: [declaration('charx', 'OFF', 1)] }
  ];
  const owners = extensions.characterExportOwners(manifests, { extensions: { off: false } });
  assert.equal(owners.get('charx').manifest.id, 'early');
  assert.equal(owners.get('other').manifest.id, 'zeta');
  const tied = extensions.characterExportOwners(manifests.slice(0, 2), {});
  assert.equal(tied.get('charx').manifest.id, 'alpha');
  const fallback = extensions.characterExportOwners(manifests, { extensions: { early: false, off: false, zeta: false } });
  assert.equal(fallback.get('charx').manifest.id, 'alpha');
  assert.equal(fallback.has('other'), false);
  const unavailable = [
    { id: 'hidden', enabledByDefault: true, hidden: true, hasServer: true, characterExports: [declaration('charx', 'HIDDEN', 1)] },
    { id: 'noserver', enabledByDefault: true, hasServer: false, characterExports: [declaration('charx', 'NO SERVER', 2)] },
    { id: 'working', enabledByDefault: true, hasServer: true, characterExports: [declaration('charx', 'WORKING', 10)] }
  ];
  const availableOwners = extensions.characterExportOwners(unavailable, {});
  assert.equal(availableOwners.get('charx').manifest.id, 'working');
});

test('normalizes declared extension tabs', () => {
  assert.deepEqual(extensions.normalizeTabDeclarations(null), []);
  assert.deepEqual(extensions.normalizeTabDeclarations([
    { id: ' panel ', label: ' Panel ', place: 'right', icon: ' icon-panel ', order: 7, exportName: 'panelTab', when: { option: ' shown ', default: true } },
    { id: 'panel', label: 'Duplicate', exportName: 'duplicateTab' },
    { id: 'chat', label: 'Reserved main', exportName: 'chatTab' },
    { id: 'chats', label: 'Reserved left', place: 'left', exportName: 'chatsTab' },
    { id: 'left-panel', label: 'Left panel', place: 'left', exportName: 'leftPanelTab' },
    { id: 'typo-panel', label: 'Wrong place', place: 'rightt', exportName: 'typoPanelTab' },
    { id: 'missing-export', label: 'Missing export' },
    { id: 'bad-export', label: 'Bad export', exportName: 'bad export' },
    { id: '', label: 'Missing id', exportName: 'missingIdTab' },
    { id: 'bad id', label: 'Bad id', exportName: 'badIdTab' },
    { id: 'short-panel', label: 'Short panel', exportName: 'shortPanelTab', shortLabel: ' shp ' },
    { id: 'long-short', label: 'Long short', exportName: 'longShortTab', shortLabel: 'too long' },
    'not a tab'
  ]), [
    { id: 'panel', place: 'right', label: 'Panel', exportName: 'panelTab', icon: 'icon-panel', order: 7, when: { option: 'shown', default: true } },
    { id: 'left-panel', place: 'left', label: 'Left panel', exportName: 'leftPanelTab' },
    { id: 'short-panel', place: 'main', label: 'Short panel', exportName: 'shortPanelTab', shortLabel: 'SHP' },
    { id: 'long-short', place: 'main', label: 'Long short', exportName: 'longShortTab' }
  ]);
  assert.deepEqual(extensions.normalizeTabDeclarations([{ id: 'chat-only', label: 'Chat', exportName: 'chatOnlyTab', when: 'isChatOpen' }]), [
    { id: 'chat-only', place: 'main', label: 'Chat', exportName: 'chatOnlyTab', when: 'isChatOpen' }
  ]);
  assert.deepEqual(extensions.normalizeTabDeclarations([{ id: 'bad-condition', label: 'Bad', exportName: 'badConditionTab', when: 'not a name' }]), [
    { id: 'bad-condition', place: 'main', label: 'Bad', exportName: 'badConditionTab' }
  ]);
});

test('declares the raw prompt tab type as a public completion request type', async () => {
  const list = await extensions.listExtensions(user);
  assert.deepEqual(list.find(item => item.id === 'scratchpad').tabs, [
    { id: 'scratchpad', place: 'main', label: 'Scratchpad', exportName: 'scratchpadTab', shortLabel: 'PAD', icon: 'icon-tab-scratchpad', order: 20, when: 'isTextCompletion' }
  ]);
  assert.deepEqual(list.find(item => item.id === 'scratchpad').llmRequestTypes, {
    scratchpad: { description: 'Continues freeform text in the Scratchpad tab.' }
  });
});

test('publishes declared tabs for installed extensions', async () => {
  const list = await extensions.listExtensions(user);
  assert.deepEqual(list.find(item => item.id === 'authors-note').tabs, [
    { id: 'authors-note', place: 'left', label: "Author's Note", exportName: 'authorsNoteTab', shortLabel: 'NOTE', icon: 'icon-authors-note', order: 20, when: 'isChatOpen' }
  ]);
  assert.deepEqual(list.find(item => item.id === 'backgrounds').tabs, [
    { id: 'backgrounds', place: 'main', label: 'Backgrounds', exportName: 'backgroundsTab', shortLabel: 'BG', icon: 'icon-tab-backgrounds', order: 10 }
  ]);
  assert.deepEqual(list.find(item => item.id === 'strudel').tabs, [
    {
      id: 'strudel.sounds',
      place: 'right',
      label: 'SOUND',
      exportName: 'strudelSoundsTab',
      icon: 'icon-strudel-tab',
      order: 20,
      when: { option: 'showSoundTab', default: false }
    }
  ]);
  assert.deepEqual(list.find(item => item.id === 'notes').tabs, [
    { id: 'notes.panel', place: 'right', label: 'Notes', exportName: 'notesTab', icon: 'icon-notes', order: 10, when: 'isChatOpen' }
  ]);
  assert.deepEqual(list.find(item => item.id === 'logprobs').tabs, [
    { id: 'logprobs', place: 'left', label: 'Logprobs', exportName: 'logprobsTab', shortLabel: 'PROBS', icon: 'icon-logprobs', order: 10, when: 'isChatOpen' }
  ]);
});

test('normalizes public extension paths and rejects private names', () => {
  assert.deepEqual(extensions.normalizePublicDeclarations(null), []);
  assert.deepEqual(extensions.normalizePublicDeclarations([
    ' cards/ ',
    'cards',
    'fonts\\cinzel.woff2',
    './cards',
    '../outside',
    'node_modules/pkg/index.js',
    'captures',
    'tests/file.js',
    'books/file.txt',
    '.hidden',
    'pkg/package.json',
    'pkg/package-lock.json',
    'server.js',
    '/absolute',
    'cards//file.png',
    42
  ]), ['cards', 'fonts/cinzel.woff2']);

  const manifest = { publicPaths: ['cards', 'fonts', 'conversation.js'] };
  assert.equal(extensions.isExtensionPublicPath(manifest, 'client.js'), true);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'style.css'), true);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'cards/00-the-fool.png'), true);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'fonts/cinzel.woff2'), true);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'conversation.js'), true);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'cards-extra/file.png'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'manifest.json'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'cards/package.json'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'node_modules/pkg/index.js'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'cards/../package.json'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'cards/.hidden'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'captures/log.jsonl'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'tests/test.js'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'books/book.txt'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'server.js'), false);
  assert.equal(extensions.isExtensionPublicPath(manifest, ''), false);
});

test('declares the lazy ask theme stylesheets as public assets', async () => {
  const manifests = await extensions.listExtensionManifests();
  const manifest = manifests.find(item => item.id === 'tool-ask');
  assert.ok(manifest);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'styles/default.css'), true);
  assert.equal(extensions.isExtensionPublicPath(manifest, 'styles/ask-group-krisa.css'), true);
});

test('declares every browser module reachable from a client entry', async () => {
  const manifests = await extensions.listExtensionManifests();
  const importPattern = /\b(?:import|export)\b[^;]*?\bfrom\s*['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/gs;
  for (const manifest of manifests) {
    if (!manifest.hasClient) continue;
    const root = path.join(manifest.root, manifest.directory);
    const seen = new Set();
    const pending = ['client.js'];
    while (pending.length) {
      const relative = pending.pop();
      if (seen.has(relative)) continue;
      seen.add(relative);
      const source = await fs.readFile(path.join(root, relative), 'utf8');
      for (const match of source.matchAll(importPattern)) {
        const specifier = match[1] || match[2];
        const target = path.resolve(root, path.dirname(relative), specifier);
        const targetRelative = path.relative(root, target).split(path.sep).join('/');
        assert.equal(extensions.isExtensionPublicPath(manifest, targetRelative), true, `${manifest.id} does not declare ${targetRelative}`);
        pending.push(targetRelative);
      }
    }
  }
});

test('normalizes declared card extension fields through manifests', async () => {
  const list = await extensions.listExtensions(user);
  const strudel = list.find(item => item.id === 'strudel');
  assert.equal('cardExtensionAliases' in strudel, false);
});

test('publishes declared request types for installed extensions', async () => {
  const list = await extensions.listExtensions(user);
  assert.deepEqual(list.find(item => item.id === 'autosuggest').llmRequestTypes, {
    suggest: { description: 'Writes optional next-step suggestions under a reply.' },
    direction: { description: 'Writes a reply from a suggestion the user picks.' }
  });
  assert.deepEqual(list.find(item => item.id === 'context-compaction').llmRequestTypes, {
    compaction: { description: 'Summarizes earlier chat messages when the context fills up.' }
  });
  assert.deepEqual(list.find(item => item.id === 'emotions').llmRequestTypes, {
    'image-prompt': { description: 'Writes an image generation prompt from chat context or a reference image.' }
  });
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
  assert.deepEqual(ids, ['aiedit', 'artifacts', 'authors-note', 'autosuggest', 'backgrounds', 'bookquotes', 'cache-alert', 'chat-stats', 'context-compaction', 'dialogue-format', 'emotions', 'imagegen-chat', 'local-history', 'logprobs', 'lorebooks', 'mcp', 'message-branch', 'message-context', 'message-continue', 'message-copy', 'message-editing', 'message-ghost', 'message-guidance', 'message-impersonate', 'message-massdelete', 'notes', 'phonon-voice', 'scratchpad', 'stats', 'strudel', 'swipe-overview', 'tarot', 'tool-ask', 'tool-endchat', 'tool-roll', 'tutorial-wisp']);
  assert.ok(styles.every(style => style.source.endsWith('/style.css')));
  assert.ok(styles.every(style => style.content.length > 0));

  await extensions.setExtensionEnabled(user, 'local-history', false);
  const filtered = await extensions.readExtensionStyles(user);
  assert.ok(!filtered.some(style => style.id === 'local-history'));
  await extensions.setExtensionEnabled(user, 'local-history', true);
});
