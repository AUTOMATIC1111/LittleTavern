import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-tools-'));
process.env.TAVERN_STORAGE = root;
const tools = await import('../lib/tools.js');
const settings = await import('../lib/settings.js');

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const user = { handle: 'tool-user' };

test('starts with no enabled tools', async () => {
  const state = await tools.loadToolStates(user);
  assert.deepEqual(state, { tools: {} });
});

test('saves and loads enabled tool states', async () => {
  const saved = await tools.saveToolStates(user, { roll: true, lookup: false });
  assert.deepEqual(saved, { tools: { roll: true, lookup: false } });

  const loaded = await tools.loadToolStates(user);
  assert.deepEqual(loaded, { tools: { roll: true, lookup: false } });

  const stored = await settings.loadSettings(user);
  assert.deepEqual(stored.tools, { roll: true, lookup: false });
});

test('replaces the whole tool map on save', async () => {
  await tools.saveToolStates(user, { roll: true, lookup: true });
  const saved = await tools.saveToolStates(user, { roll: false });
  assert.deepEqual(saved, { tools: { roll: false } });
});

test('rejects invalid tool settings', async () => {
  await assert.rejects(tools.saveToolStates(user, null));
  await assert.rejects(tools.saveToolStates(user, { 'Bad Id': true }));
  await assert.rejects(tools.saveToolStates(user, { roll: 'yes' }));
});
