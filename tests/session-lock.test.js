import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runExclusiveChatAction, sessionReadinessError } from '../public/app/session-lock.js';

function createApp(overrides = {}) {
  const app = {
    selectedCharacter: { id: 'iris' },
    selectedChat: { characterId: 'iris', name: 'tavern' },
    chatConflict: null,
    isGenerating: false,
    chatLoading: false,
    sendingMessage: false,
    extensionBusy: false,
    flushCalls: 0,
    async runExtensionFlushes() {
      this.flushCalls += 1;
    },
    ...overrides
  };
  return app;
}

test('runs one exclusive action at a time and rejects concurrent calls', async () => {
  const app = createApp();
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const first = runExclusiveChatAction(app, {
    kind: 'first',
    flush: false,
    busy: 'ignore',
    busyResult: false
  }, async () => {
    await gate;
    return 'first-result';
  });
  await Promise.resolve();
  const second = await runExclusiveChatAction(app, {
    kind: 'second',
    flush: false,
    busy: 'ignore',
    busyResult: false
  }, async () => 'second-result');
  assert.equal(second, false);
  release();
  assert.equal(await first, 'first-result');
  assert.equal(await runExclusiveChatAction(app, { kind: 'third', flush: false }, async () => 'third-result'), 'third-result');
});

test('throws configured messages when the session is blocked', async () => {
  const app = createApp({ isGenerating: true });
  await assert.rejects(
    runExclusiveChatAction(app, { kind: 'write', writable: true, flush: false, busy: 'throw' }, async () => 'never'),
    /Cannot change messages while generating/
  );
  await assert.rejects(
    runExclusiveChatAction(app, {
      kind: 'write',
      writable: true,
      flush: false,
      busy: 'throw'
    }, async () => 'never'),
    /Cannot change messages while generating/
  );
});

test('reports readiness reasons in the documented order', () => {
  assert.equal(sessionReadinessError(createApp({ selectedChat: null })).code, 'noChat');
  assert.equal(sessionReadinessError(createApp({ selectedChat: { archived: true } })).code, 'archived');
  assert.equal(sessionReadinessError(createApp({ chatConflict: { message: 'conflict' } })).code, 'conflict');
  assert.equal(sessionReadinessError(createApp({ isGenerating: true })).code, 'generating');
  assert.equal(sessionReadinessError(createApp({ isGenerating: true }), { writable: true }).code, 'generatingWritable');
  assert.equal(sessionReadinessError(createApp({ chatLoading: true })).code, 'loading');
  assert.equal(sessionReadinessError(createApp({ sendingMessage: true })).code, 'sending');
  assert.equal(sessionReadinessError(createApp({ extensionBusy: true })).code, 'extensionBusy');

  assert.equal(sessionReadinessError(createApp({ selectedChat: { archived: true } }), { allowArchived: true }), null);
  assert.equal(sessionReadinessError(createApp({ chatConflict: { message: 'conflict' } }), { allowConflict: true }), null);
  assert.equal(sessionReadinessError(createApp({ chatLoading: true }), { allowLoading: true }), null);
  assert.equal(sessionReadinessError(createApp({ extensionBusy: true }), { allowExtensionBusy: true }), null);
  assert.equal(sessionReadinessError(createApp({ selectedChat: null }), { requireChat: false }), null);
});

test('does not bypass the active lock with a reentry option', async () => {
  const app = createApp();
  const result = await runExclusiveChatAction(app, { kind: 'outer', flush: true }, async () => {
    const blocked = await runExclusiveChatAction(app, {
      kind: 'inner',
      reentry: true,
      flush: false,
      busy: 'ignore',
      busyResult: false
    }, async () => 'never');
    assert.equal(blocked, false);
    return 'outer-result';
  });
  assert.equal(result, 'outer-result');
  assert.equal(app.flushCalls, 1);
});

test('flushes before locking and rechecks readiness after the flush', async () => {
  const app = createApp();
  let ran = false;
  let beforeFlushRan = false;
  const result = await runExclusiveChatAction(app, {
    kind: 'action',
    flush: true,
    busy: 'ignore',
    busyResult: false,
    beforeFlush: async () => {
      await Promise.resolve();
      beforeFlushRan = true;
      app.extensionBusy = true;
    }
  }, async () => {
    ran = true;
    return 'ran';
  });
  assert.equal(beforeFlushRan, true);
  assert.equal(app.flushCalls, 1);
  assert.equal(ran, false);
  assert.equal(result, false);
});

test('serializes flushes and blocks the second action once the first holds the lock', async () => {
  const app = createApp();
  let releaseTask;
  const taskGate = new Promise(resolve => {
    releaseTask = resolve;
  });
  let activeFlushes = 0;
  let maxFlushes = 0;
  app.runExtensionFlushes = async function runFlush() {
    this.flushCalls += 1;
    activeFlushes += 1;
    maxFlushes = Math.max(maxFlushes, activeFlushes);
    await new Promise(resolve => setTimeout(resolve, 5));
    activeFlushes -= 1;
  };
  let signalFirstStarted;
  const firstStarted = new Promise(resolve => {
    signalFirstStarted = resolve;
  });
  const first = runExclusiveChatAction(app, { kind: 'first', busy: 'ignore', busyResult: false }, async () => {
    signalFirstStarted();
    await taskGate;
    return 'first';
  });
  const second = runExclusiveChatAction(app, { kind: 'second', busy: 'ignore', busyResult: false }, async () => 'second');
  await firstStarted;
  assert.equal(await second, false);
  const concurrent = await runExclusiveChatAction(app, {
    kind: 'concurrent',
    flush: false,
    busy: 'ignore',
    busyResult: false
  }, async () => 'never');
  assert.equal(concurrent, false);
  releaseTask();
  assert.equal(await first, 'first');
  assert.equal(maxFlushes, 1);
  assert.ok(app.flushCalls >= 1 && app.flushCalls <= 2);
});

test('releases the lock after a task throws', async () => {
  const app = createApp();
  await assert.rejects(
    runExclusiveChatAction(app, { kind: 'throws', flush: false }, async () => {
      throw new Error('boom');
    }),
    /boom/
  );
  assert.equal(await runExclusiveChatAction(app, { kind: 'after', flush: false }, async () => 'ok'), 'ok');
});
