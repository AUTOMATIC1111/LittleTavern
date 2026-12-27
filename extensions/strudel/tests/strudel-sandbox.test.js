import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createSandboxWorkerSource } from '../../../public/sandbox.js';
import { buildScoreHandler } from '../player.js';
import { sanitizeScore } from '../score.js';

const rouladePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'roulade.js');

function waitForMessage(worker, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.off('message', onMessage);
      reject(new Error('worker test timed out'));
    }, timeoutMs);
    const onMessage = data => {
      if (!predicate(data)) return;
      clearTimeout(timer);
      worker.off('message', onMessage);
      resolve(data);
    };
    worker.on('message', onMessage);
  });
}

test('sanitized scores keep only plain score data', () => {
  const value = JSON.parse('{"s":"bd","gain":1,"flags":[true,2.5],"bad":{"nested":true},"__proto__":{"polluted":true}}');
  const score = sanitizeScore({
    version: 4,
    cps: 2,
    loopDuration: 1,
    musicalLength: 1,
    sounds: ['bd'],
    events: [{ t: 0, d: 0.5, value, loc: [[0, 2], [3, 'x']] }]
  });
  assert.equal(score.eventCount, 1);
  assert.deepEqual(score.events[0].value, { s: 'bd', gain: 1, flags: [true, 2.5] });
  assert.deepEqual(score.events[0].loc, [[0, 2]]);
  assert.equal(Object.prototype.polluted, undefined);
  assert.throws(() => sanitizeScore({ version: 4, cps: 0, loopDuration: 0, musicalLength: 0, events: [], sounds: [] }));
  assert.throws(() => sanitizeScore({ version: 4, cps: 1, loopDuration: 1, musicalLength: 1, events: [{ t: -1, d: 0, value: {} }], sounds: [] }));
  const base = { version: 4, cps: 1, loopDuration: 1, musicalLength: 1, sounds: [] };
  assert.throws(
    () => sanitizeScore({ ...base, events: [{ t: 0, d: 1, value: { flags: Array.from({ length: 257 }, () => 1) } }] }),
    /oversized event value/
  );
  const manyKeys = {};
  for (let index = 0; index < 65; index += 1) manyKeys[`key${index}`] = index;
  assert.throws(
    () => sanitizeScore({ ...base, events: [{ t: 0, d: 1, value: manyKeys }] }),
    /oversized event value/
  );
  assert.throws(
    () => sanitizeScore({ ...base, events: [{ t: 0, d: 1, value: {}, loc: Array.from({ length: 1025 }, () => [0, 1]) }] }),
    /oversized event location list/
  );
  assert.throws(
    () => sanitizeScore({ ...base, events: [{ t: 0, d: 1, value: { s: 'x'.repeat(4097) } }] }),
    /oversized event value/
  );
  assert.throws(
    () => sanitizeScore({ ...base, events: [{ t: 0, d: 1, value: { ['k'.repeat(257)]: 1 } }] }),
    /oversized event value/
  );
  assert.throws(
    () => sanitizeScore({ ...base, sounds: ['s'.repeat(4097)], events: [] }),
    /oversized sound name/
  );
  const bigArray = Array.from({ length: 256 }, () => 'y'.repeat(4096));
  assert.throws(
    () => sanitizeScore({
      ...base,
      events: [
        { t: 0, d: 1, value: { flags: bigArray } },
        { t: 0, d: 1, value: { flags: bigArray } }
      ]
    }),
    /oversized score/
  );
});

test('score handler rejects oversized strings before returning to the main thread', () => {
  const original = globalThis.Roulade.buildScore;
  const base = { version: 4, cps: 1, loopDuration: 1, musicalLength: 1, eventCount: 1, sounds: ['triangle'] };
  try {
    globalThis.Roulade.buildScore = () => ({
      ...base,
      events: [{ t: 0, d: 1, value: { s: 'x'.repeat(4097) }, loc: [] }]
    });
    assert.throws(() => buildScoreHandler('setcpm(120)'), /oversized event value/);
    globalThis.Roulade.buildScore = () => ({
      ...base,
      events: [{ t: 0, d: 1, value: { ['k'.repeat(257)]: 1 }, loc: [] }]
    });
    assert.throws(() => buildScoreHandler('setcpm(120)'), /oversized event value/);
    globalThis.Roulade.buildScore = () => ({
      ...base,
      events: [{ t: 0, d: 1, value: {}, loc: [] }],
      sounds: ['s'.repeat(4097)]
    });
    assert.throws(() => buildScoreHandler('setcpm(120)'), /oversized sound name/);
  } finally {
    globalThis.Roulade.buildScore = original;
  }
});

test('Strudel score handler runs through the shared sandbox worker', async () => {
  const source = await fs.readFile(rouladePath, 'utf8');
  const channel = 'strudel-test';
  const shim = [
    "const { parentPort } = require('node:worker_threads');",
    "globalThis.addEventListener = (type, handler) => { if (type === 'message') parentPort.on('message', data => handler({ data })); };",
    'globalThis.postMessage = data => parentPort.postMessage(data);',
    'globalThis.close = () => process.exit(0);'
  ].join('\n');
  const worker = new Worker(`${shim}\n${createSandboxWorkerSource({ channel, handler: buildScoreHandler, prelude: source })}`, { eval: true });
  try {
    const ready = await waitForMessage(worker, data => data?.type === 'sandbox-worker-ready');
    assert.equal(ready.channel, channel);

    worker.postMessage({
      type: 'sandbox-run',
      channel,
      id: 'ok',
      input: 'setcpm(120)\nnote("c4 e4").s("triangle")'
    });
    const success = await waitForMessage(worker, data => data?.id === 'ok');
    assert.equal(success.ok, true);
    assert.equal(success.value.eventCount, 2);
    assert.deepEqual(success.value.sounds, ['triangle']);

    worker.postMessage({ type: 'sandbox-run', channel, id: 'compile', input: 's("bd".gain(' });
    const compileError = await waitForMessage(worker, data => data?.id === 'compile');
    assert.equal(compileError.ok, false);
    assert.equal(compileError.error.stage, 'compile');

    worker.postMessage({
      type: 'sandbox-run',
      channel,
      id: 'escape',
      input: '(() => { const run = Math["constructor"]["constructor"]("try { fetch(\\"http://127.0.0.1:1\\"); } catch (error) { throw new Error(\\"blocked \\" + error.message); }"); run(); return note("c3"); })()'
    });
    const escapeError = await waitForMessage(worker, data => data?.id === 'escape');
    assert.equal(escapeError.ok, false);
    assert.match(escapeError.error.message, /Network access is disabled in the sandbox/);
  } finally {
    await worker.terminate();
  }
});
