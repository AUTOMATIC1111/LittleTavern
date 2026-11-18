import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, formatRollResult, parseRollResult, setup } from '../extensions/tool-roll/client.js';

test('formats rolls as value lists', () => {
  const sequence = values => {
    let index = 0;
    return () => (values[index++] - 0.5) / 20;
  };
  const dice = values => {
    let index = 0;
    return () => (values[index++] - 0.5) / 7;
  };

  const simple = evaluate('3d7+4', dice([3, 5, 1]));
  assert.equal(formatRollResult(simple.terms, simple.total), '3 + 5 + 1 + 4 = 13');

  const single = evaluate('1d20', sequence([15]));
  assert.equal(formatRollResult(single.terms, single.total), '15');

  const singleModifier = evaluate('1d20+1', sequence([15]));
  assert.equal(formatRollResult(singleModifier.terms, singleModifier.total), '15 + 1 = 16');
});

test('parses values together with the input expression', () => {
  assert.deepEqual(parseRollResult('3 + 5 + 1 + 4 = 13', '3d7+4'), {
    expression: '3d7+4',
    total: 13,
    computedTotal: 13,
    dice: [
      { sides: 7, value: 3 },
      { sides: 7, value: 5 },
      { sides: 7, value: 1 }
    ],
    modifier: 4
  });

  assert.deepEqual(parseRollResult('15', '1d20'), {
    expression: '1d20',
    total: 15,
    computedTotal: 15,
    dice: [{ sides: 20, value: 15 }],
    modifier: 0
  });

  assert.deepEqual(parseRollResult('15 + 1', '1d20+1'), {
    expression: '1d20+1',
    total: 16,
    computedTotal: 16,
    dice: [{ sides: 20, value: 15 }],
    modifier: 1
  });
});

test('parses result text without spaces', () => {
  assert.deepEqual(parseRollResult('3+5+1+4=13', '3d7+4'), {
    expression: '3d7+4',
    total: 13,
    computedTotal: 13,
    dice: [
      { sides: 7, value: 3 },
      { sides: 7, value: 5 },
      { sides: 7, value: 1 }
    ],
    modifier: 4
  });

  assert.deepEqual(parseRollResult('15+1=16', '1d20+1'), {
    expression: '1d20+1',
    total: 16,
    computedTotal: 16,
    dice: [{ sides: 20, value: 15 }],
    modifier: 1
  });

  assert.deepEqual(parseRollResult('15 +  1 = 16.', '1d20+1'), {
    expression: '1d20+1',
    total: 16,
    computedTotal: 16,
    dice: [{ sides: 20, value: 15 }],
    modifier: 1
  });
});

test('ignores text that is not a roll result', () => {
  assert.equal(parseRollResult('The lock opens.', '1d20'), null);
  assert.equal(parseRollResult('2 + 9 = 11', '2d6'), null);
  assert.equal(parseRollResult('', '1d20'), null);
});

test('validates edited roll results', () => {
  let tool = null;
  setup({ tools: { register(value) { tool = value; return () => {}; } } });
  assert.equal(typeof tool.validateResult, 'function');
  assert.doesNotThrow(() => tool.validateResult('3 + 5 + 1 + 4 = 13', { roll: '3d7+4' }));
  assert.throws(() => tool.validateResult('3 + 5 + 1 + 4 = 12', { roll: '3d7+4' }), /total/);
  assert.throws(() => tool.validateResult('not a roll', { roll: '3d7+4' }), /rolled values/);
});
