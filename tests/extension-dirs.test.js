import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-extension-dirs-'));
const previousStorage = process.env.TAVERN_STORAGE;
const previousExtensionDirs = process.env.TAVERN_EXTENSION_DIRS;
const extrasRoot = path.join(root, 'desktop-extensions');
const extraExtension = path.join(extrasRoot, 'group', 'desktop-ui');
const overrideExtension = path.join(extrasRoot, 'notes');
const exportClashExtension = path.join(extrasRoot, 'export-clash');
await fs.mkdir(extraExtension, { recursive: true });
await fs.mkdir(overrideExtension, { recursive: true });
await fs.mkdir(exportClashExtension, { recursive: true });
await fs.writeFile(path.join(extraExtension, 'manifest.json'), JSON.stringify({
  name: 'Desktop UI',
  version: '1.2.3',
  description: 'Extra root extension'
}));
await fs.writeFile(path.join(extraExtension, 'style.css'), '.desktop-ui-root { color: red; }\n');
await fs.writeFile(path.join(overrideExtension, 'manifest.json'), JSON.stringify({
  name: 'Overridden notes',
  version: '9.9.9'
}));
await fs.writeFile(path.join(exportClashExtension, 'manifest.json'), JSON.stringify({
  name: 'Export Clash',
  characterExports: [
    { id: 'charx', label: 'CLASH', order: 20 }
  ]
}));

process.env.TAVERN_STORAGE = path.join(root, 'storage');
process.env.TAVERN_EXTENSION_DIRS = [extrasRoot, path.join(root, 'missing-root')].join(path.delimiter);
const extensions = await import('../lib/extensions.js');

const user = { handle: 'reader' };

after(async () => {
  if (previousStorage === undefined) delete process.env.TAVERN_STORAGE;
  else process.env.TAVERN_STORAGE = previousStorage;
  if (previousExtensionDirs === undefined) delete process.env.TAVERN_EXTENSION_DIRS;
  else process.env.TAVERN_EXTENSION_DIRS = previousExtensionDirs;
  await fs.rm(root, { recursive: true, force: true });
});

test('discovers nested extensions from extra extension roots', async () => {
  const manifests = await extensions.listExtensionManifests();
  const manifest = manifests.find(item => item.id === 'desktop-ui');
  assert.ok(manifest);
  assert.equal(manifest.name, 'Desktop UI');
  assert.equal(manifest.root, extrasRoot);
  assert.equal(manifest.directory, 'group/desktop-ui');
  assert.equal(manifest.hasClient, false);
});

test('default repository extensions win duplicate ids across roots', async () => {
  const manifests = await extensions.listExtensionManifests();
  const notes = manifests.find(item => item.id === 'notes');
  assert.equal(notes.name, 'Notes');
  assert.equal(notes.root, extensions.EXTENSIONS_ROOT);
  assert.equal((await extensions.listExtensions(user)).some(item => item.id === 'desktop-ui'), true);
});

test('publishes only the owning declaration for a character export format', async () => {
  const list = await extensions.listExtensions(user);
  assert.deepEqual(list.find(item => item.id === 'charx').characterExports.map(item => item.id), ['charx']);
  assert.deepEqual(list.find(item => item.id === 'export-clash').characterExports, []);
});

test('reads extra root extension styles through the manifest root', async () => {
  const styles = await extensions.readExtensionStyles(user);
  const entry = styles.find(style => style.id === 'desktop-ui');
  assert.ok(entry);
  assert.equal(entry.content.trim(), '.desktop-ui-root { color: red; }');
});

test('lists default and configured extension roots', () => {
  const roots = extensions.listExtensionRoots();
  assert.equal(roots[0], path.resolve(extensions.EXTENSIONS_ROOT));
  assert.equal(roots.includes(path.resolve(extrasRoot)), true);
  assert.equal(roots.includes(path.resolve(path.join(root, 'missing-root'))), true);
});
