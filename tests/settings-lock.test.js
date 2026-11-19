import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-settings-lock-'));
process.env.TAVERN_STORAGE = root;
const settings = await import('../lib/settings.js');

const user = { handle: 'lock-user' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('serializes concurrent settings updates for the same user', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, index) => settings.updateSettings(user, current => {
    current[`value${index}`] = index;
  })));

  const stored = await settings.loadSettings(user);
  for (let index = 0; index < 20; index += 1) {
    assert.equal(stored[`value${index}`], index);
  }
});

test('serializes settings updates across domains', async () => {
  await Promise.all([
    settings.updateSettings(user, current => {
      current.one = { enabled: true };
    }),
    settings.updateSettings(user, current => {
      current.two = { enabled: true };
    })
  ]);

  const stored = await settings.loadSettings(user);
  assert.deepEqual(stored.one, { enabled: true });
  assert.deepEqual(stored.two, { enabled: true });
});
