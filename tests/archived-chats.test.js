import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-archived-chats-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const archivedChats = await import('../lib/archived-chats.js');
const diagnostics = await import('../lib/diagnostics.js');

const user = { handle: 'alice' };
const day = 24 * 60 * 60 * 1000;

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function ageArchivedChat(character, chatName, days) {
  const target = path.join(root, 'users', 'alice', 'characters', character, 'archived-chats', `${chatName}.jsonl`);
  const time = new Date(Date.now() - days * day);
  await fs.utimes(target, time, time);
}

test('normalizes archive retention days', () => {
  assert.equal(archivedChats.normalizeArchiveDays('12'), 12);
  assert.equal(archivedChats.normalizeArchiveDays(12.7), 12);
  assert.equal(archivedChats.normalizeArchiveDays(99), 30);
  assert.equal(archivedChats.normalizeArchiveDays(-4), 0);
  assert.equal(archivedChats.normalizeArchiveDays('nope'), 7);
  assert.equal(archivedChats.normalizeArchiveDays(undefined), 7);
  assert.equal(archivedChats.normalizeArchiveDays(null), 7);
  assert.equal(archivedChats.normalizeArchiveDays(''), 7);
});

test('lists and deletes only archived chats older than the cutoff', async () => {
  for (const name of ['old chat', 'fresh chat']) {
    await storage.saveChat(user, 'Mira', name, { messages: [] }, { expectedRevision: null, backupThrottleMs: 0 });
    await diagnostics.writeDiagnosticsSnapshot(user, 'Mira', name, {
      ref: name === 'old chat' ? 'diag_old' : 'diag_fresh',
      messageId: 'msg_diag',
      swipeId: 'sw_diag',
      payload: { messages: [] }
    });
    await storage.archiveChat(user, 'Mira', name);
  }
  await ageArchivedChat('Mira', 'old chat', 10);

  assert.deepEqual((await archivedChats.listOldArchivedChats(user, 2)).map(chat => chat.name), ['old chat']);
  assert.deepEqual((await archivedChats.listOldArchivedChats(user, 7)).map(chat => chat.name), ['old chat']);
  assert.deepEqual(await archivedChats.listOldArchivedChats(user, 12), []);

  const deleted = await archivedChats.deleteOldArchivedChats(user, 7);
  assert.equal(deleted.deleted, 1);
  assert.deepEqual((await storage.listArchivedChats(user, 'Mira')).map(chat => chat.name), ['fresh chat']);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(user, 'Mira', 'old chat', 'diag_old', { archived: true }), null);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(user, 'Mira', 'fresh chat', 'diag_fresh'), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(user, 'Mira', 'fresh chat', 'diag_fresh', { archived: true }));

  assert.deepEqual((await archivedChats.listOldArchivedChats(user, 0)).map(chat => chat.name), ['fresh chat']);
  assert.equal((await archivedChats.deleteOldArchivedChats(user, 0)).deleted, 1);
  assert.deepEqual(await storage.listArchivedChats(user, 'Mira'), []);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(user, 'Mira', 'fresh chat', 'diag_fresh', { archived: true }), null);
});
