import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activateLorebook } from '../public/lorebook.js';
import { messageFixture, roundFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';

function book(entries) {
  return {
    name: 'Tome',
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: false,
    enabled: true,
    entries
  };
}

function entry(overrides = {}) {
  return {
    id: 1,
    name: 'Entry',
    comment: '',
    keys: [],
    secondaryKeys: [],
    content: 'Content.',
    enabled: true,
    constant: false,
    position: 'before_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: null,
    insertionOrder: 0,
    ...overrides
  };
}

test('activates lorebook entries from canonical message display text', () => {
  const canonical = userMessageFixture('The radio is warm.', { id: 'msg_u' });
  const result = activateLorebook(book([
    entry({ id: 1, name: 'Radio', keys: ['radio'] }),
    entry({ id: 2, name: 'Missing', keys: ['lantern'] })
  ]), [canonical]);
  assert.deepEqual(result.entries.map(item => item.name), ['Radio']);
});

test('uses display projection so hidden inline tags are not scanned by lorebook keys', () => {
  const raw = 'The <emotion>joy</emotion>radio is warm.';
  const round = roundFixture({
    segments: [textSegment(raw, { id: 'seg_t' })],
    inlineExecutions: [{
      id: 'ie_em',
      name: 'emotion',
      anchor: { start: { segmentId: 'seg_t', offset: 4 }, end: { segmentId: 'seg_t', offset: 26 } },
      stripFromDisplay: true
    }]
  });
  const message = messageFixture({ id: 'msg_a', swipes: [{ rounds: [round] }] });
  const result = activateLorebook(book([
    entry({ id: 1, name: 'Radio', keys: ['radio'] }),
    entry({ id: 2, name: 'Hidden', keys: ['joy'] })
  ]), [message]);
  assert.deepEqual(result.entries.map(item => item.name), ['Radio']);
});

test('skips canonical system messages during lorebook scanning', () => {
  const system = messageFixture({
    id: 'msg_sys',
    role: 'system',
    swipes: [{ rounds: [{ segments: [textSegment('radio', { id: 'seg_sys' })] }] }]
  });
  const result = activateLorebook(book([entry({ name: 'Radio', keys: ['radio'] })]), [system]);
  assert.deepEqual(result.entries, []);
});
