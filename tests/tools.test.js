import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-tools-'));
process.env.TAVERN_STORAGE = root;
const tools = await import('../lib/tools.js');
const settings = await import('../lib/settings.js');
const characterSettings = await import('../lib/character-settings.js');
const paths = await import('../lib/paths.js');

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const user = { handle: 'tool-user' };
const characterId = 'hero';

await fs.mkdir(path.join(paths.charactersRoot(user), characterId), { recursive: true });

test('starts with no enabled tools', async () => {
  const state = await tools.loadToolStates(user);
  assert.deepEqual(state, { tools: {}, groups: {} });
});

test('saves and loads enabled tool states', async () => {
  const saved = await tools.saveToolStates(user, { roll: true, lookup: false });
  assert.deepEqual(saved, { tools: { roll: true, lookup: false }, groups: {} });

  const loaded = await tools.loadToolStates(user);
  assert.deepEqual(loaded, { tools: { roll: true, lookup: false }, groups: {} });

  const stored = await settings.loadSettings(user);
  assert.deepEqual(stored.tools, { roll: true, lookup: false });
  assert.equal(stored.toolGroups, undefined);
});

test('replaces the whole tool map on save', async () => {
  await tools.saveToolStates(user, { roll: true, lookup: true });
  const saved = await tools.saveToolStates(user, { roll: false });
  assert.deepEqual(saved, { tools: { roll: false }, groups: {} });
});

test('rejects invalid tool settings', async () => {
  await assert.rejects(tools.saveToolStates(user, null));
  await assert.rejects(tools.saveToolStates(user, { 'Bad Id': true }));
  await assert.rejects(tools.saveToolStates(user, { roll: 'yes' }));
});

test('saves and loads tool group states', async () => {
  const groups = {
    stats: { enabled: true, individual: true },
    web: { enabled: false, individual: false }
  };
  const saved = await tools.saveToolStates(user, { roll: true }, groups);
  assert.deepEqual(saved, { tools: { roll: true }, groups });

  const loaded = await tools.loadToolStates(user);
  assert.deepEqual(loaded, { tools: { roll: true }, groups });

  const stored = await settings.loadSettings(user);
  assert.deepEqual(stored.toolGroups, groups);

  const cleared = await tools.saveToolStates(user, { roll: true }, {});
  assert.deepEqual(cleared.groups, {});
  const storedAfter = await settings.loadSettings(user);
  assert.equal(storedAfter.toolGroups, undefined);
});

test('rejects invalid tool group states', async () => {
  await assert.rejects(tools.saveToolStates(user, {}, null));
  await assert.rejects(tools.saveToolStates(user, {}, { 'Bad Id': { enabled: true, individual: false } }));
  await assert.rejects(tools.saveToolStates(user, {}, { stats: null }));
  await assert.rejects(tools.saveToolStates(user, {}, { stats: { enabled: 'yes', individual: false } }));
  await assert.rejects(tools.saveToolStates(user, {}, { stats: { enabled: true, individual: 'yes' } }));
});

test('loads tool overrides from the character settings file', async () => {
  const loaded = await tools.loadToolOverrides(user, characterId);
  assert.deepEqual(loaded, { overrides: {} });
});

test('saves and loads tool overrides', async () => {
  const saved = await tools.saveToolOverrides(user, characterId, {
    'group:stats': false,
    'tool:roll': true
  });
  assert.deepEqual(saved, {
    overrides: {
      'group:stats': false,
      'tool:roll': true
    }
  });

  const loaded = await tools.loadToolOverrides(user, characterId);
  assert.deepEqual(loaded, saved);

  const stored = await characterSettings.loadCharacterSettings(user, characterId);
  assert.deepEqual(stored.tools, {
    overrides: {
      'group:stats': false,
      'tool:roll': true
    }
  });
});

test('replaces overrides and removes empty core data', async () => {
  await tools.saveToolOverrides(user, characterId, { 'tool:roll': true });
  const saved = await tools.saveToolOverrides(user, characterId, {});
  assert.deepEqual(saved, { overrides: {} });

  const stored = await characterSettings.loadCharacterSettings(user, characterId);
  assert.equal(stored.tools, undefined);
});

test('rejects invalid tool overrides', async () => {
  await assert.rejects(tools.saveToolOverrides(user, characterId, null));
  await assert.rejects(tools.saveToolOverrides(user, characterId, { 'bad key': true }));
  await assert.rejects(tools.saveToolOverrides(user, characterId, { 'tool:roll': 'yes' }));
});

test('rejects overrides for a missing character', async () => {
  await assert.rejects(tools.saveToolOverrides(user, 'missing', {}), error => error.status === 404);
});
