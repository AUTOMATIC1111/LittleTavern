import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTimeoutSignal } from '../lib/net.js';
import { readSseData } from '../lib/sse.js';

test('timeout signal resets while data arrives', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const control = createTimeoutSignal(null, 1000);

  t.mock.timers.tick(900);
  control.reset();
  t.mock.timers.tick(900);
  assert.equal(control.signal.aborted, false);
  assert.equal(control.timedOut(), false);

  t.mock.timers.tick(100);
  assert.equal(control.signal.aborted, true);
  assert.equal(control.timedOut(), true);

  control.reset();
  assert.equal(control.timedOut(), true);
  control.cleanup();
});

test('timeout signal reports external abort and ignores later resets', () => {
  const external = new AbortController();
  const control = createTimeoutSignal(external.signal, 1000);

  external.abort();
  assert.equal(control.signal.aborted, true);
  assert.equal(control.timedOut(), false);

  control.reset();
  assert.equal(control.signal.aborted, true);
  control.cleanup();
});

test('SSE reads report activity for every received chunk', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    ': keepalive\n\n',
    'data: {"one":1}\n\n',
    'data: [DONE]\n\n'
  ];
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  });

  let activity = 0;
  const payloads = [];
  for await (const payload of readSseData(body, () => { activity += 1; })) {
    payloads.push(payload);
  }

  assert.equal(activity, chunks.length);
  assert.deepEqual(payloads, ['{"one":1}', '[DONE]']);
});
