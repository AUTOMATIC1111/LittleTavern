import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReasoningSplitter, splitReasoningEvents } from '../lib/reasoning-stream.js';

function collect(splitter, chunks) {
  const events = [];
  for (const chunk of chunks) events.push(...splitter.push(chunk));
  events.push(...splitter.flush());
  return events.reduce((merged, event) => {
    const last = merged[merged.length - 1];
    if (last && last.type === event.type) {
      merged[merged.length - 1] = { ...last, text: last.text + event.text };
      return merged;
    }
    merged.push(event);
    return merged;
  }, []);
}

test('splits reasoning markers across streamed chunks', () => {
  const splitter = createReasoningSplitter({ start: ' Rim ', end: ' done ' });
  const events = collect(splitter, ['Hello', ' Rim th', 'inking', ' done ', 'World']);

  assert.deepEqual(events, [
    { type: 'delta', text: 'Hello' },
    { type: 'reasoning', text: 'thinking' },
    { type: 'delta', text: 'World' }
  ]);
});

test('holds back a partial marker and flushes it as text', () => {
  const splitter = createReasoningSplitter({ start: '<|think|>', end: '<|/think|>' });
  const events = collect(splitter, ['Hello <|thi', 'nk', ' no marker']);

  assert.deepEqual(events, [{ type: 'delta', text: 'Hello <|think no marker' }]);
});

test('treats output before an end marker as reasoning when no start marker is set', () => {
  const splitter = createReasoningSplitter({ end: ' END ' });
  const events = collect(splitter, ['Plan', ' more END ', 'Answer']);

  assert.deepEqual(events, [
    { type: 'reasoning', text: 'Plan more' },
    { type: 'delta', text: 'Answer' }
  ]);
});

test('keeps all trailing output as reasoning when only a start marker is set', () => {
  const splitter = createReasoningSplitter({ start: ' THINK ' });
  const events = collect(splitter, ['Hi THINK ', 'all', ' of this']);

  assert.deepEqual(events, [
    { type: 'delta', text: 'Hi' },
    { type: 'reasoning', text: 'all of this' }
  ]);
});

test('passes text through unchanged without markers', () => {
  const splitter = createReasoningSplitter();
  assert.deepEqual(collect(splitter, ['Hello', ' world']), [{ type: 'delta', text: 'Hello world' }]);
});

test('splits events from an async stream before done', async () => {
  const splitter = createReasoningSplitter({ start: '[r]', end: '[/r]' });
  async function* source() {
    yield { type: 'start', model: 'm' };
    yield { type: 'delta', text: 'A[r]B' };
    yield { type: 'delta', text: '[/r]C' };
    yield { type: 'done', finishReason: 'stop' };
  }

  const events = [];
  for await (const event of splitReasoningEvents(source(), splitter)) events.push(event);

  assert.deepEqual(events, [
    { type: 'start', model: 'm' },
    { type: 'delta', text: 'A' },
    { type: 'reasoning', text: 'B' },
    { type: 'delta', text: 'C' },
    { type: 'done', finishReason: 'stop' }
  ]);
});
