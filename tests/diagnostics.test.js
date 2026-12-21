import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-diagnostics-'));
process.env.TAVERN_STORAGE = root;
const diagnostics = await import('../lib/diagnostics.js');

const alice = { handle: 'alice' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function snapshot(ref, overrides = {}) {
  return {
    ref,
    messageId: 'msg_1',
    swipeId: 'sw_1',
    createdAt: '2026-01-01T00:00:00.000Z',
    payload: {
      messages: [{ role: 'user', content: 'Hi' }],
      segments: [{ category: 'user', text: 'Hi' }],
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
      lorebook: { entries: [{ id: 'entry', content: 'Lore' }] },
      lorebookKeywords: ['lore']
    },
    ...overrides
  };
}

test('stores inline snapshots per ref and reconstructs payloads', async () => {
  const first = await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'chat one', snapshot('diag_1'));
  const second = await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'chat one', snapshot('diag_2', {
    messageId: 'msg_2',
    swipeId: 'sw_2',
    createdAt: '2026-01-01T00:00:01.000Z',
    payload: {
      messages: [{ role: 'user', content: 'Second' }],
      lorebook: { entries: [{ content: 'Lore', id: 'entry' }] },
      lorebookKeywords: ['lore']
    }
  }));
  assert.equal(first.ref, 'diag_1');
  assert.equal(second.ref, 'diag_2');

  const readOne = await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'chat one', 'diag_1');
  assert.equal(readOne.chat, 'chat one');
  assert.deepEqual(readOne.payload.tools, [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }]);
  assert.deepEqual(readOne.payload.lorebook, { entries: [{ id: 'entry', content: 'Lore' }] });
  assert.deepEqual(readOne.payload.lorebookKeywords, ['lore']);
  assert.deepEqual(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'chat one', 'missing'), null);
  assert.deepEqual(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'chat one', '../bad'), null);
});

test('enforces snapshot retention and byte limits per chat', async () => {
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'retained chat', snapshot('diag_a', {
    createdAt: '2026-01-01T00:00:00.000Z',
    payload: { messages: [{ role: 'user', content: 'A' }] }
  }), { maxSnapshots: 2 });
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'retained chat', snapshot('diag_b', {
    createdAt: '2026-01-01T00:00:01.000Z',
    payload: { messages: [{ role: 'user', content: 'B' }] }
  }), { maxSnapshots: 2 });
  const third = await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'retained chat', snapshot('diag_3', {
    createdAt: '2026-01-01T00:00:02.000Z',
    payload: { messages: [{ role: 'user', content: 'C' }] }
  }), { maxSnapshots: 2 });
  assert.deepEqual(third.pruned.removed, ['diag_a']);
  assert.deepEqual(third.pruned.kept, ['diag_b', 'diag_3']);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'retained chat', 'diag_a'), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'retained chat', 'diag_b'));
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'retained chat', 'diag_3'));

  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'other chat', snapshot('diag_other'));
  const big = snapshot('diag_1', {
    payload: { messages: [{ role: 'user', content: 'x'.repeat(2000) }] }
  });
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'byte chat', big, { maxBytes: 0 });
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'byte chat', 'diag_1'), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'other chat', 'diag_other'));
});

test('prunes stale refs and deletes and renames diagnostics with their chat', async () => {
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'old name', snapshot('diag_move'));
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'old name', snapshot('diag_second'));
  assert.equal(await diagnostics.renameChatDiagnostics(alice, 'Mira', 'old name', 'new name'), true);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'old name', 'diag_move'), null);
  const moved = await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'new name', 'diag_move');
  assert.equal(moved.chat, 'new name');
  assert.equal(moved.payload.tools[0].function.name, 'lookup');

  const removed = await diagnostics.pruneStaleDiagnostics(alice, 'Mira', 'new name', new Set(['diag_second']));
  assert.deepEqual(removed, ['diag_move']);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'new name', 'diag_move'), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'new name', 'diag_second'));
  assert.deepEqual(await diagnostics.pruneStaleDiagnostics(alice, 'Mira', 'new name', new Set()), ['diag_second']);

  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'remove me', snapshot('diag_remove'));
  await diagnostics.deleteChatDiagnostics(alice, 'Mira', 'remove me');
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'remove me', 'diag_remove'), null);
});

test('keeps active and archived diagnostics separate for chats with the same name', async () => {
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'shared', snapshot('diag_active', {
    payload: { messages: [{ role: 'user', content: 'Active' }] }
  }));
  await diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'shared', snapshot('diag_archived', {
    payload: { messages: [{ role: 'user', content: 'Archived' }] }
  }), { archived: true });

  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_active'));
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_archived'), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_archived', { archived: true }));
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_active', { archived: true }), null);

  await diagnostics.pruneStaleDiagnostics(alice, 'Mira', 'shared', new Set(['diag_active']));
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_archived', { archived: true }));

  assert.equal(await diagnostics.renameChatDiagnostics(alice, 'Mira', 'shared', 'shared archived', { toArchived: true }), true);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_active'), null);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared archived', 'diag_active'), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared archived', 'diag_active', { archived: true }));
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_archived', { archived: true }));

  assert.equal(await diagnostics.renameChatDiagnostics(alice, 'Mira', 'shared archived', 'restored', { fromArchived: true }), true);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'restored', 'diag_active'));
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared archived', 'diag_active', { archived: true }), null);

  await diagnostics.deleteChatDiagnostics(alice, 'Mira', 'shared', { archived: true });
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'shared', 'diag_archived', { archived: true }), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, 'Mira', 'restored', 'diag_active'));
});

test('write validates ref and payload inputs', async () => {
  await assert.rejects(
    diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'chat', { ref: '../bad', messageId: 'm', swipeId: 's', payload: {} }),
    /Invalid diagnostics reference/
  );
  await assert.rejects(
    diagnostics.writeDiagnosticsSnapshot(alice, 'Mira', 'chat', { ref: 'ok', messageId: 'm', swipeId: 's', payload: [] }),
    /payload/
  );
});
