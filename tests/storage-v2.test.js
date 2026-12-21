import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-storage-v2-'));
process.env.TAVERN_STORAGE = root;
const storage = await import('../lib/storage.js');
const schema = await import('../public/message-schema.js');
const search = await import('../lib/chat-search.js');
const diagnostics = await import('../lib/diagnostics.js');
const characters = await import('../lib/characters.js');
const { prepareChatImport } = await import('../lib/chat-legacy.js');

const alice = { handle: 'alice' };
const mirage = 'Mira';

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function textSegment(id, raw, tokens) {
  return schema.createTextSegment(raw, { id, ...(tokens ? { tokens } : {}) });
}

function token(token, logprob) {
  return schema.createTokenEntry({ token, logprob });
}

function inlineRound() {
  return schema.createRound({
    segments: [textSegment('seg_t', 'Hi <emotion>joy</emotion>there', [token('Hi', -0.1), token(' <emotion>joy</emotion>', -0.2), token('there', -0.3)])],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      arguments: { label: 'joy' },
      anchor: { start: { segmentId: 'seg_t', offset: 3 }, end: { segmentId: 'seg_t', offset: 25 } },
      stripFromDisplay: true,
      stripFromHistory: true
    }]
  });
}

function canonicalMessage(id, raw = 'Hello there.') {
  return schema.createMessage({
    id,
    role: 'assistant',
    createdAt: '2026-02-01T00:00:00.000Z',
    activeSwipeId: 'sw_1',
    swipes: [{
      id: 'sw_1',
      speaker: { id: 'mira', name: 'Mira' },
      createdAt: '2026-02-01T00:00:00.000Z',
      rounds: [{ segments: [textSegment('seg_1', raw, [token(raw, -0.1)])] }],
      generation: { model: 'example', finishReason: 'stop' }
    }]
  });
}

test('rejects legacy chats on load and save without converting them', async () => {
  const target = storage.chatFilePath(alice, mirage, 'legacy chat');
  await fs.mkdir(path.dirname(target), { recursive: true });
  const lines = [
    JSON.stringify({ user_name: 'unused', character_name: 'unused', chat_metadata: { integrity: 'rev-legacy', title: 'Old' } }),
    JSON.stringify({
      name: 'Traveler',
      is_user: true,
      is_system: false,
      send_date: '2026-01-01T00:00:00.000Z',
      mes: 'Look.',
      extra: {
        promptContext: { messages: [{ role: 'user', content: 'Hi' }], tools: [] },
        lorebookKeywords: ['lamp']
      }
    })
  ];
  const original = lines.join('\n');
  await fs.writeFile(target, original, 'utf8');
  await assert.rejects(storage.loadChat(alice, mirage, 'legacy chat'), storage.CorruptChatError);
  await assert.rejects(
    storage.saveChat(alice, mirage, 'legacy chat', {
      header: storage.createChatHeader({}),
      messages: [canonicalMessage('msg_new')]
    }, { expectedRevision: 'rev-legacy', backupThrottleMs: 0 }),
    storage.CorruptChatError
  );
  assert.equal(await fs.readFile(target, 'utf8'), original);
});

test('writes canonical v2 files, preserves tokens and anchors, and appends new messages in place', async () => {
  const first = canonicalMessage('msg_1', 'Hello there.');
  const saved = await storage.saveChat(alice, mirage, 'v2 chat', {
    header: storage.createChatHeader({ title: 'Canonical' }),
    messages: [first]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const text = await fs.readFile(saved.path, 'utf8');
  const lines = text.split('\n');
  assert.equal(lines.length, 2);
  const header = JSON.parse(lines[0]);
  assert.equal(header.format, schema.CHAT_FORMAT);
  assert.equal(header.version, schema.CHAT_FORMAT_VERSION);
  assert.equal(header.chat_metadata.integrity, saved.revision);
  const parsed = JSON.parse(lines[1]);
  assert.equal(parsed.id, 'msg_1');
  assert.equal(parsed.swipes[0].rounds[0].segments[0].raw, 'Hello there.');
  assert.equal(parsed.swipes[0].rounds[0].segments[0].tokens.length, 1);
  assert.equal('mes' in parsed, false);
  assert.equal('extra' in parsed, false);

  const second = canonicalMessage('msg_2', 'Second message.');
  const appended = await storage.saveChat(alice, mirage, 'v2 chat', {
    header: saved.header,
    messages: [first, second]
  }, { expectedRevision: saved.revision, backupThrottleMs: 0 });
  assert.equal(appended.appended, true);
  const reloaded = await storage.loadChat(alice, mirage, 'v2 chat');
  assert.equal(reloaded.messages.length, 2);
  assert.equal(reloaded.messages[1].swipes[0].rounds[0].segments[0].raw, 'Second message.');
  assert.equal(reloaded.messages[0].swipes[0].rounds[0].segments[0].tokens[0].token, 'Hello there.');
  assert.equal(reloaded.revision, appended.revision);

  const inserted = await storage.saveChat(alice, mirage, 'v2 chat', {
    header: saved.header
  }, {
    expectedRevision: appended.revision,
    backupThrottleMs: 0,
    ops: [{ index: 1, delete: 0, insert: [canonicalMessage('msg_mid', 'Middle.')] }],
    baseCount: 2
  });
  assert.equal(inserted.revision !== appended.revision, true);
  const patched = await storage.loadChat(alice, mirage, 'v2 chat');
  assert.deepEqual(patched.messages.map(message => message.id), ['msg_1', 'msg_mid', 'msg_2']);
});

test('rejects legacy saves while the SillyTavern import adapter converts before createChat', async () => {
  const legacy = {
    name: 'Mira',
    is_user: false,
    is_system: false,
    send_date: '2026-01-02T00:00:00.000Z',
    mes: 'Hello there.',
    extra: {
      model: 'm',
      finish_reason: 'stop',
      promptContext: { messages: [{ role: 'user', content: 'Hi' }], tools: [] },
      lorebookKeywords: ['lamp']
    },
    swipes: ['Hello there.'],
    swipe_id: 0,
    swipe_info: [{ extra: { model: 'm', finish_reason: 'stop' } }]
  };
  await assert.rejects(
    storage.saveChat(alice, mirage, 'rejected chat', {
      header: storage.createChatHeader({}),
      messages: [legacy]
    }, { expectedRevision: null, backupThrottleMs: 0 }),
    storage.InvalidChatError
  );
  await fs.mkdir(path.join(root, 'users', 'alice', 'characters', mirage), { recursive: true });
  await fs.writeFile(path.join(root, 'users', 'alice', 'characters', mirage, 'card.json'), JSON.stringify({ data: { name: mirage } }), 'utf8');
  await assert.rejects(
    characters.createChat(alice, mirage, { name: 'rejected import', messages: [legacy] }),
    /canonical format/
  );
  const imported = prepareChatImport({ messages: [legacy] });
  await characters.createChat(alice, mirage, { ...imported, name: 'converted chat' });
  const loaded = await storage.loadChat(alice, mirage, 'converted chat');
  assert.equal(loaded.messages[0].role, 'assistant');
  assert.equal(loaded.messages[0].swipes[0].rounds[0].segments[0].raw, 'Hello there.');
  const ref = loaded.messages[0].swipes[0].diagnosticsRef;
  assert.equal(typeof ref, 'string');
  const snap = await diagnostics.readDiagnosticsSnapshot(alice, mirage, 'converted chat', ref);
  assert.equal(snap.payload.lorebookKeywords[0], 'lamp');
  assert.equal(snap.payload.messages[0].content, 'Hi');
});

test('searches display-projected text so hidden raw tags are not matched', async () => {
  const message = schema.createMessage({
    id: 'msg_inline',
    role: 'assistant',
    createdAt: '2026-03-01T00:00:00.000Z',
    activeSwipeId: 'sw_i',
    swipes: [{ id: 'sw_i', rounds: [inlineRound()] }]
  });
  await storage.saveChat(alice, mirage, 'search chat', {
    header: storage.createChatHeader({}),
    messages: [message]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const visible = (await search.searchChats(alice, mirage, 'there')).find(row => row.name === 'search chat');
  assert.ok(visible);
  assert.equal(visible.matches, 1);
  assert.equal(visible.firstIndex, 0);
  const hiddenTag = await search.searchChats(alice, mirage, 'emotion');
  assert.deepEqual(hiddenTag, []);
  const hiddenWord = await search.searchChats(alice, mirage, 'joy');
  assert.deepEqual(hiddenWord, []);
});

test('round trips canonical extension state and inline artifact data through v2 disk storage', async () => {
  const raw = '<emotion>joy</emotion> <artifact>receipt: thermal\nBody</artifact>';
  const message = schema.createMessage({
    id: 'msg_extensions',
    role: 'assistant',
    createdAt: '2026-04-01T00:00:00.000Z',
    activeSwipeId: 'sw_extensions',
    swipes: [{
      id: 'sw_extensions',
      speaker: { id: 'mira', name: 'Mira' },
      createdAt: '2026-04-01T00:00:00.000Z',
      rounds: [schema.createRound({
        segments: [textSegment('seg_text', raw)],
        inlineExecutions: [
          {
            id: 'ie_emotion',
            name: 'emotion',
            arguments: { emotion: 'joy' },
            anchor: { start: { segmentId: 'seg_text', offset: 0 }, end: { segmentId: 'seg_text', offset: 22 } },
            stripFromDisplay: true,
            stripFromHistory: true
          },
          {
            id: 'ie_artifact',
            name: 'artifact',
            arguments: { content: 'receipt: thermal\nBody' },
            anchor: { start: { segmentId: 'seg_text', offset: 23 }, end: { segmentId: 'seg_text', offset: 65 } },
            stripFromDisplay: true,
            stripFromHistory: false,
            data: { artifactSkin: 'receipt-burnt' }
          }
        ]
      })],
      extensions: {
        emotions: [{ id: 'mira', name: 'Mira', label: 'joy', source: 'user' }],
        autosuggest: ['run', 'hide']
      }
    }]
  });
  const saved = await storage.saveChat(alice, mirage, 'extension chat', {
    header: storage.createChatHeader({}),
    messages: [message]
  }, { expectedRevision: null, backupThrottleMs: 0 });
  const loaded = await storage.loadChat(alice, mirage, 'extension chat');
  const swipe = loaded.messages[0].swipes[0];
  assert.deepEqual(swipe.extensions, {
    emotions: [{ id: 'mira', name: 'Mira', label: 'joy', source: 'user' }],
    autosuggest: ['run', 'hide']
  });
  const emotion = swipe.rounds[0].inlineExecutions.find(execution => execution.id === 'ie_emotion');
  const artifact = swipe.rounds[0].inlineExecutions.find(execution => execution.id === 'ie_artifact');
  assert.equal(emotion.stripFromHistory, true);
  assert.equal(artifact.stripFromHistory, false);
  assert.deepEqual(artifact.data, { artifactSkin: 'receipt-burnt' });
  assert.equal(loaded.revision, saved.revision);
});

test('moves and deletes diagnostics with their chat', async () => {
  const message = schema.createMessage({
    id: 'msg_diag',
    role: 'assistant',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_diag',
    swipes: [{
      id: 'sw_diag',
      diagnosticsRef: 'diag_test',
      rounds: [{ segments: [textSegment('seg_diag', 'Diagnostic.')] }]
    }]
  });
  const saved = await storage.saveChat(alice, mirage, 'diag chat', {
    header: storage.createChatHeader({}),
    messages: [message]
  }, {
    expectedRevision: null,
    backupThrottleMs: 0,
    diagnostics: [{
      ref: 'diag_test',
      messageId: 'msg_diag',
      swipeId: 'sw_diag',
      payload: { messages: [{ role: 'user', content: 'Hi' }] }
    }]
  });
  const ref = 'diag_test';
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, mirage, 'diag chat', ref));
  await storage.renameChat(alice, mirage, 'diag chat', 'renamed chat');
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, mirage, 'diag chat', ref), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, mirage, 'renamed chat', ref));
  const archived = await storage.archiveChat(alice, mirage, 'renamed chat');
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, mirage, archived.name, ref), null);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, mirage, archived.name, ref, { archived: true }));
  const restored = await storage.restoreChat(alice, mirage, archived.name);
  assert.ok(await diagnostics.readDiagnosticsSnapshot(alice, mirage, restored.name, ref));
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, mirage, restored.name, ref, { archived: true }), null);
  await storage.deleteChat(alice, mirage, restored.name);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, mirage, restored.name, ref), null);
  assert.equal(saved.revision.length > 0, true);
});

test('prunes stale diagnostics snapshots on save', async () => {
  const message = schema.createMessage({
    id: 'msg_stale',
    role: 'assistant',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeSwipeId: 'sw_stale',
    swipes: [{
      id: 'sw_stale',
      diagnosticsRef: 'diag_keep',
      rounds: [{ segments: [textSegment('seg_stale', 'Keep.')] }]
    }]
  });
  await storage.saveChat(alice, mirage, 'stale chat', {
    header: storage.createChatHeader({}),
    messages: [message]
  }, {
    expectedRevision: null,
    backupThrottleMs: 0,
    diagnostics: [
      { ref: 'diag_keep', messageId: 'msg_stale', swipeId: 'sw_stale', payload: { messages: [] } },
      { ref: 'diag_orphan', messageId: 'msg_old', swipeId: 'sw_old', payload: { messages: [] } }
    ]
  });
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, mirage, 'stale chat', 'diag_keep') !== null, true);
  assert.equal(await diagnostics.readDiagnosticsSnapshot(alice, mirage, 'stale chat', 'diag_orphan'), null);
});
