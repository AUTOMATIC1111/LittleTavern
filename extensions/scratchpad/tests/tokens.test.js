import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignTokens,
  alternativeCells,
  applyAlternative,
  buildSegments,
  displayToken,
  findTokenAtRects,
  mergeLogprobTokens,
  parseStops,
  probabilityLabel
} from '../tokens.js';

test('parses one stop sequence per line and skips blanks', () => {
  assert.deepEqual(parseStops('END\n\n  STOP  \r\nEND'), ['END', 'STOP']);
  assert.deepEqual(parseStops(null), []);
  assert.deepEqual(parseStops('   '), []);
});

test('aligns generated tokens against the appended text', () => {
  const tokens = [
    { token: ' hello', logprob: -0.2 },
    { token: ' world', logprob: -0.4 }
  ];
  const text = 'Prompt hello world';
  const aligned = alignTokens(tokens, text, 'Prompt'.length);
  assert.equal(aligned.length, 2);
  assert.equal(aligned[0].start, 6);
  assert.equal(aligned[0].end, 12);
  assert.equal(aligned[1].start, 12);
  assert.equal(aligned[1].end, 18);
  assert.equal(aligned[1].token, ' world');
});

test('aligns only the matching token prefix while streaming', () => {
  const tokens = [
    { token: ' a', logprob: -0.1 },
    { token: ' cat', logprob: -0.2 }
  ];
  assert.equal(alignTokens(tokens, 'Once a', 4).length, 1);
  assert.equal(alignTokens(tokens, 'Once a c', 4).length, 1);
  const mismatch = alignTokens([{ token: ' x' }, { token: ' y' }], 'Once ay', 4);
  assert.equal(mismatch.length, 0);
});

test('aligns tokens after omitted generated prefixes', () => {
  const aligned = alignTokens([{ token: ' world', logprob: -0.2 }], 'Hello world', 0);
  assert.equal(aligned.length, 1);
  assert.equal(aligned[0].start, 5);
  assert.equal(aligned[0].end, 11);
});

test('merges incremental and cumulative logprob token events', () => {
  const first = [{ token: ' a' }];
  const second = [{ token: ' cat' }];
  const cumulative = [...first, ...second];
  assert.deepEqual(mergeLogprobTokens(first, second), cumulative);
  assert.equal(mergeLogprobTokens(first, cumulative).length, 2);
  assert.equal(mergeLogprobTokens(cumulative, cumulative), cumulative);
  assert.deepEqual(mergeLogprobTokens(first, first), first);
});

test('builds highlight segments covering the whole text', () => {
  const text = 'Once a cat';
  const tokens = alignTokens([{ token: ' a' }, { token: ' cat' }], text, 4);
  assert.deepEqual(buildSegments(text, tokens), [
    { text: 'Once', tokenIndex: -1 },
    { text: ' a', tokenIndex: 0 },
    { text: ' cat', tokenIndex: 1 }
  ]);
  assert.deepEqual(buildSegments('', []), []);
});

test('builds sorted alternative cells with the chosen token', () => {
  const cells = alternativeCells({
    token: ' a',
    logprob: -0.3,
    alternatives: [
      { token: ' the', logprob: -0.4 },
      { token: ' a', logprob: -0.3 },
      { token: ' cat', logprob: -1.7 }
    ]
  });
  assert.deepEqual(cells.map(cell => cell.token), [' a', ' the', ' cat']);
  assert.equal(cells[0].chosen, true);
  assert.equal(cells[1].chosen, false);
  assert.equal(cells[0].label, '·a');
  assert.equal(cells[0].percent, probabilityLabel(Math.exp(-0.3)));
  assert.equal(displayToken(' line\n'), '·line↵');
  assert.equal(probabilityLabel(null), 'n/a');
  assert.deepEqual(alternativeCells(null), []);
});

test('replaces from a token start and discards what follows', () => {
  const text = 'Once a cat';
  const tokens = alignTokens([{ token: ' a' }, { token: ' cat' }], text, 4);
  assert.equal(applyAlternative(text, tokens[0], ' the'), 'Once the');
  assert.equal(applyAlternative(text, tokens[1], ' dog'), 'Once a dog');
  assert.equal(applyAlternative(text, { start: 99 }, 'x'), text);
});

test('finds hovered token rectangles', () => {
  const items = [
    { index: 0, rects: [{ left: 0, top: 0, right: 10, bottom: 10 }] },
    { index: 1, rects: [{ left: 20, top: 0, right: 30, bottom: 10 }] }
  ];
  assert.equal(findTokenAtRects(items, 25, 5).index, 1);
  assert.equal(findTokenAtRects(items, 12, 5), null);
});
