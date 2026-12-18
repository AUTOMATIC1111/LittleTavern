import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addMessageImage,
  buildGenerationExtra,
  cleanParts,
  cloneMessages,
  collectMessageImages,
  mergeNumericObjects,
  mergeTimings,
  messageChangeOps,
  needsStoredParts,
  normalizeToolOutput,
  removeMessageImageRecord,
  withGreetingSwipes,
  withGroupGreetingSwipes,
  withSwipeIndex,
  withSwipeMessage
} from '../public/chat-messages.js';
import { createGreetingMessage } from '../public/greetings.js';

test('clones nested message data without sharing references', () => {
  const messages = [{ mes: 'Hi', extra: { parts: [{ type: 'text', text: 'Hi' }] } }];
  const cloned = cloneMessages(messages);
  assert.deepEqual(cloned, messages);
  assert.notEqual(cloned, messages);
  assert.notEqual(cloned[0].extra, messages[0].extra);
  assert.notEqual(cloned[0].extra.parts, messages[0].extra.parts);
});

test('collects, adds, and removes message images', () => {
  const message = { extra: { images: [{ id: 'a', path: '/images/a.png' }] } };
  const image = { id: 'b', path: '/images/b.png', mime: 'image/png' };
  addMessageImage(message, image);
  assert.deepEqual([...collectMessageImages([message]).keys()], ['a', 'b']);

  removeMessageImageRecord(message, 'a');
  assert.deepEqual(message.extra.images, [image]);

  removeMessageImageRecord(message, 'b');
  assert.equal(message.extra.images, undefined);
});

test('cleans streaming parts and keeps only storable data', () => {
  const data = { query: 'ivy' };
  const parts = cleanParts([
    { type: 'reasoning', text: 'Think.', signature: 'sig-1', pending: true, blocks: ['ignored'] },
    { type: 'reasoning', text: '', signature: 'sig-empty' },
    { type: 'text', text: '' },
    { type: 'unknown', text: 'Ignored.' },
    {
      type: 'tool',
      callId: 'call_1',
      name: 'lookup',
      arguments: '{"query":"ivy"}',
      result: 'ok',
      display: 'found',
      error: '',
      data,
      hidden: true,
      round: 2,
      pending: true
    }
  ]);

  assert.deepEqual(parts, [
    { type: 'reasoning', text: 'Think.', signature: 'sig-1' },
    { type: 'reasoning', text: '', signature: 'sig-empty' },
    {
      type: 'tool',
      callId: 'call_1',
      name: 'lookup',
      arguments: '{"query":"ivy"}',
      result: 'ok',
      display: 'found',
      error: '',
      data: { query: 'ivy' },
      hidden: true,
      round: 2
    }
  ]);
  assert.notEqual(parts[1].data, data);
});

test('decides when parts must be stored separately', () => {
  assert.equal(needsStoredParts([{ type: 'text', text: 'One.' }]), false);
  assert.equal(needsStoredParts([
    { type: 'reasoning', text: 'One.' },
    { type: 'reasoning', text: 'Two.' }
  ]), true);
  assert.equal(needsStoredParts([
    { type: 'text', text: 'One.' },
    { type: 'text', text: 'Two.' }
  ]), true);
  assert.equal(needsStoredParts([
    { type: 'reasoning', text: 'One.' },
    { type: 'text', text: 'Two.' }
  ]), false);
  assert.equal(needsStoredParts([
    { type: 'reasoning', text: 'One.', signature: 'sig-1' },
    { type: 'text', text: 'Two.' }
  ]), true);
  assert.equal(needsStoredParts([
    { type: 'reasoning', text: '', signature: 'sig-empty' },
    { type: 'text', text: 'Two.' }
  ]), true);
  assert.equal(needsStoredParts([
    { type: 'text', text: 'One.', pending: true }
  ]), false);
  assert.equal(needsStoredParts([
    { type: 'tool', callId: 'call_1' }
  ]), true);
});

test('merges numeric usage and timing objects', () => {
  assert.deepEqual(
    mergeNumericObjects({ prompt: 2, nested: { a: 1 } }, { prompt: 3, nested: { a: 2, b: 1 }, model: 'x' }),
    { prompt: 5, nested: { a: 3, b: 1 }, model: 'x' }
  );

  assert.deepEqual(
    mergeTimings(
      { prompt_n: 10, prompt_ms: 500, predicted_n: 5, predicted_ms: 250, cache_n: 2 },
      { prompt_n: 10, prompt_ms: 500, predicted_n: 5, predicted_ms: 250, cache_n: 3, total_n: 30 }
    ),
    {
      prompt_n: 20,
      prompt_ms: 1000,
      predicted_n: 10,
      predicted_ms: 500,
      cache_n: 5,
      total_n: 30,
      prompt_per_second: 20,
      predicted_per_second: 20
    }
  );
});

test('normalizes tool output shapes', () => {
  assert.deepEqual(normalizeToolOutput('ok'), {
    content: 'ok',
    display: 'ok',
    error: '',
    data: null,
    images: []
  });

  assert.deepEqual(normalizeToolOutput({
    content: { value: 1 },
    data: { rows: 2 },
    error: '',
    images: [
      { base64: 'abc', mime: 'image/jpeg', width: 4, height: 5 },
      { base64: '' },
      { mime: 'image/png' }
    ]
  }), {
    content: '{"value":1}',
    display: '{"value":1}',
    error: '',
    data: { rows: 2 },
    images: [{ base64: 'abc', mime: 'image/jpeg', width: 4, height: 5 }]
  });

  assert.deepEqual(normalizeToolOutput({ error: 'Nope' }), {
    content: 'Error: Nope',
    display: 'Nope',
    error: 'Nope',
    data: null,
    images: []
  });
});

test('builds generation extras and lets generation options override metadata', () => {
  const extra = buildGenerationExtra('Think.', {
    model: 'test-model',
    finishReason: 'stop',
    usage: { total_tokens: 10 },
    usageTotal: { total_tokens: 25 },
    startUsage: { total_tokens: 5 },
    timings: { total_n: 10 },
    timingsTotal: { total_n: 25 },
    startTimings: { total_n: 5 },
    logprobs: [{ token: 'a' }],
    continuation: true
  }, { custom: 1, logprobs: undefined });

  assert.equal(extra.reasoning, 'Think.');
  assert.equal(extra.model, 'test-model');
  assert.equal(extra.finish_reason, 'stop');
  assert.deepEqual(extra.usage, { total_tokens: 10 });
  assert.deepEqual(extra.usageTotal, { total_tokens: 25 });
  assert.deepEqual(extra.startUsage, { total_tokens: 5 });
  assert.deepEqual(extra.timingsTotal, { total_n: 25 });
  assert.deepEqual(extra.startTimings, { total_n: 5 });
  assert.equal(extra.continuation, true);
  assert.equal(extra.custom, 1);
  assert.equal('logprobs' in extra, false);
});

test('records the empty continuation decision on generated extras and swipes', () => {
  assert.equal(buildGenerationExtra('', { continuation: false }).continuation, false);
  assert.equal(buildGenerationExtra('', { continuation: true }).continuation, true);
  assert.equal('continuation' in buildGenerationExtra('', {}), false);

  const message = { mes: 'First.', extra: {}, swipes: ['First.'], swipe_id: 0, swipe_info: [{ extra: {} }] };
  const snapshot = { text: 'Second.', reasoning: '', parts: [], startedAt: 'start', finishedAt: 'finish' };
  const next = withSwipeMessage(message, snapshot, { continuation: false }, null);
  assert.equal(next.extra.continuation, false);
  assert.equal(next.swipe_info[1].extra.continuation, false);
  assert.equal(withSwipeIndex(next, 0).extra.continuation, undefined);
  assert.equal(withSwipeIndex(next, 1).extra.continuation, false);
});

test('appends a generated swipe without copying chat images into swipe info', () => {
  const message = {
    mes: 'First.',
    extra: { images: [{ id: 'a', path: '/images/a.png' }] },
    swipes: ['First.'],
    swipe_id: 0,
    swipe_info: [{ extra: { send_date: 'one' } }]
  };
  const snapshot = {
    text: 'Second.',
    reasoning: 'Think.',
    parts: [{ type: 'text', text: 'Second.' }],
    startedAt: 'start',
    finishedAt: 'finish'
  };

  const next = withSwipeMessage(message, snapshot, { model: 'test-model' }, { custom: true });

  assert.deepEqual(next.swipes, ['First.', 'Second.']);
  assert.equal(next.swipe_id, 1);
  assert.equal(next.mes, 'Second.');
  assert.equal(next.gen_started, 'start');
  assert.equal(next.gen_finished, 'finish');
  assert.equal(next.extra.reasoning, 'Think.');
  assert.equal(next.extra.model, 'test-model');
  assert.equal(next.extra.custom, true);
  assert.deepEqual(next.extra.parts, snapshot.parts);
  assert.deepEqual(next.extra.images, message.extra.images);
  assert.equal(next.swipe_info.length, 2);
  assert.equal(next.swipe_info[1].extra.reasoning, 'Think.');
  assert.equal('images' in next.swipe_info[1].extra, false);
});

test('switches swipe index and restores per-swipe extras', () => {
  const message = {
    mes: 'First.',
    send_date: 's0',
    gen_started: 'old-start',
    gen_finished: 'old-finish',
    extra: { reasoning: 'Old.', model: 'old-model', images: [{ id: 'a', path: '/images/a.png' }], custom: 'old' },
    swipes: ['First.', 'Second.'],
    swipe_id: 0,
    swipe_info: [
      { extra: { reasoning: 'First reason.', model: 'first-model' } },
      {
        send_date: 's2',
        gen_started: 'start-2',
        gen_finished: 'finish-2',
        extra: {
          reasoning_content: 'Second reason.',
          model: 'second-model',
          usage: { total_tokens: 4 },
          parts: [{ type: 'text', text: 'Second.' }],
          custom: 'new'
        }
      }
    ]
  };

  const next = withSwipeIndex(message, 1, ['custom']);
  assert.equal(next.mes, 'Second.');
  assert.equal(next.swipe_id, 1);
  assert.equal(next.send_date, 's2');
  assert.equal(next.gen_started, 'start-2');
  assert.equal(next.gen_finished, 'finish-2');
  assert.equal(next.extra.reasoning, 'Second reason.');
  assert.equal(next.extra.model, 'second-model');
  assert.deepEqual(next.extra.usage, { total_tokens: 4 });
  assert.deepEqual(next.extra.parts, [{ type: 'text', text: 'Second.' }]);
  assert.equal(next.extra.custom, 'new');
  assert.deepEqual(next.extra.images, message.extra.images);

  assert.equal(withSwipeIndex(message, 9).swipe_id, 1);
  assert.equal(withSwipeIndex(message, -5).swipe_id, 0);
  assert.equal(withSwipeIndex({ mes: 'Only.' }, 0).mes, 'Only.');

  const cleared = withSwipeIndex(message, 0, ['custom']);
  assert.equal(cleared.mes, 'First.');
  assert.equal(cleared.send_date, undefined);
  assert.equal(cleared.gen_started, undefined);
  assert.equal(cleared.gen_finished, undefined);
  assert.equal(cleared.extra.reasoning, 'First reason.');
  assert.equal(cleared.extra.model, 'first-model');
  assert.equal('usage' in cleared.extra, false);
  assert.equal('parts' in cleared.extra, false);
  assert.equal('custom' in cleared.extra, false);
});

test('moves greeting variants into swipes', () => {
  const message = { is_user: false, is_system: false, mes: 'First.', swipes: ['First.'], swipe_id: 0, swipe_info: [] };
  const migrated = withGreetingSwipes([message], { first_mes: 'First.', alternate_greetings: ['Second.', 'First.'] });

  assert.deepEqual(migrated[0].swipes, ['First.', 'Second.']);
  assert.equal(migrated[0].swipe_id, 0);
  assert.equal(migrated[0].swipe_info.length, 2);
  assert.equal(withGreetingSwipes([message, message], { first_mes: 'First.' }), null);
  assert.equal(withGreetingSwipes([{ ...message, is_user: true }], { first_mes: 'First.' }), null);
  assert.equal(withGreetingSwipes([message], { first_mes: 'First.' }), null);
});

test('merges group greeting swipes only when they add or change swipes', () => {
  const groups = [
    { speaker: { id: 'alice', name: 'Alice' }, greetings: ['One.'] },
    { speaker: { id: 'bob', name: 'Bob' }, greetings: ['Two.'] }
  ];
  const message = {
    name: 'Alice',
    is_user: false,
    is_system: false,
    mes: 'One.',
    swipes: ['One.'],
    swipe_id: 0,
    swipe_info: [{ extra: { speaker: { id: 'alice', name: 'Alice' } } }]
  };
  const merged = withGroupGreetingSwipes([message], groups);
  assert.deepEqual(merged[0].swipes, ['One.', 'Two.']);
  assert.deepEqual(merged[0].swipe_info[1].extra.speaker, { id: 'bob', name: 'Bob' });
  assert.equal(withGroupGreetingSwipes(merged, groups), null);
});

test('skips group greeting merging when the message has stored parts', () => {
  const groups = [{ speaker: { id: 'bob', name: 'Bob' }, greetings: ['Two.'] }];
  const message = {
    is_user: false,
    is_system: false,
    mes: 'One.',
    swipes: ['One.'],
    swipe_id: 0,
    swipe_info: [{ extra: {} }],
    extra: { parts: [{ type: 'text', text: 'One.' }] }
  };
  assert.equal(withGroupGreetingSwipes([message], groups), null);
});

test('creates a draft greeting message with swipe metadata', () => {
  const message = createGreetingMessage('Iris', ['Hello.', 'Again.']);
  assert.equal(message.name, 'Iris');
  assert.equal(message.mes, 'Hello.');
  assert.deepEqual(message.swipes, ['Hello.', 'Again.']);
  assert.equal(message.swipe_id, 0);
  assert.equal(message.swipe_info.length, 2);
  assert.equal(message.swipe_info[0].send_date, message.send_date);
});

test('builds index operations for a changed message in place', () => {
  const baseline = Array.from({ length: 5 }, (_, index) => ({
    name: index % 2 === 0 ? 'Iris' : 'Master',
    is_user: index % 2 === 1,
    mes: `Message ${index}`,
    extra: {}
  }));
  const current = cloneMessages(baseline);
  current[2].mes = 'Changed message';

  const ops = messageChangeOps(baseline, current);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].index, 2);
  assert.equal(ops[0].delete, 1);
  assert.deepEqual(ops[0].insert, [current[2]]);
});

test('builds separate operations for scattered changes of equal length', () => {
  const baseline = Array.from({ length: 6 }, (_, index) => ({ mes: `Message ${index}`, extra: {} }));
  const current = cloneMessages(baseline);
  current[1].mes = 'Changed one';
  current[4].mes = 'Changed four';

  const ops = messageChangeOps(baseline, current);
  assert.deepEqual(ops.map(op => op.index), [1, 4]);
  assert.deepEqual(ops.map(op => op.insert[0].mes), ['Changed one', 'Changed four']);
  assert.ok(ops.every(op => op.delete === 1));
});

test('builds delete and insert operations when the message count changes', () => {
  const baseline = [{ mes: 'One', extra: {} }, { mes: 'Two', extra: {} }, { mes: 'Three', extra: {} }];

  const deleted = messageChangeOps(baseline, [baseline[0], baseline[2]]);
  assert.deepEqual(deleted, [{ index: 1, delete: 1, insert: [] }]);

  const inserted = messageChangeOps(baseline, [baseline[0], { mes: 'New', extra: {} }, baseline[1], baseline[2]]);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].index, 1);
  assert.equal(inserted[0].delete, 0);
  assert.equal(inserted[0].insert[0].mes, 'New');

  assert.deepEqual(messageChangeOps(baseline, cloneMessages(baseline)), []);
});
