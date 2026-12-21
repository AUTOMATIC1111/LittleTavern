import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveStats as deriveStatsCore } from '../history.js';
import { messageFixture, roundFixture, toolFixture } from '../../../tests/support/message-fixtures.js';

function deriveStats(messages) {
  return deriveStatsCore(messages);
}

function tool(name, args, result, options = {}) {
  return toolFixture({
    callId: options.callId || name,
    name,
    arguments: JSON.stringify(args),
    result,
    display: options.display ?? '',
    error: options.error ?? '',
    ...(options.data ? { data: options.data } : {}),
    ...(options.hidden === true ? { hidden: true } : {})
  });
}

function messageWithTools(tools) {
  return messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [roundFixture({ segments: [], tools })]
    }]
  });
}

test('derives stat snapshots and changes from tool call history', () => {
  const messages = [
    messageWithTools([
      tool('register_stat', { emoji: '❤️', value: '5/5', description: 'HP' }, '❤️ 5/5 registered', { callId: 'reg-hp' }),
      tool('register_stat', { emoji: '⭐', value: '2', description: 'Level' }, '⭐ 2 registered', { callId: 'reg-level' })
    ]),
    messageWithTools([
      tool('set_stat', { emoji: '❤️', value: '2/5' }, '❤️ 2/5', { callId: 'set-hp' }),
      tool('set_stat', { emoji: '⭐', value: '2' }, '⭐ 2', { callId: 'set-level-same' })
    ]),
    messageWithTools([
      tool('register_stat', { emoji: '❤️', value: '9/9', description: 'HP' }, '❤️ 5/5 already registered', { callId: 'reg-hp-again' }),
      tool('set_stat', { emoji: '😶', value: '1' }, 'Error', { callId: 'set-missing', error: 'Unknown stat' })
    ])
  ];

  const derived = deriveStats(messages);
  assert.equal(derived.rows[0].visible, true);
  assert.deepEqual(derived.rows[0].stats.map(stat => [stat.emoji, stat.value]), [['❤️', '5/5'], ['⭐', '2']]);
  assert.equal(derived.rows[1].visible, true);
  assert.deepEqual(derived.rows[1].stats.map(stat => [stat.emoji, stat.value]), [['❤️', '2/5'], ['⭐', '2']]);
  assert.equal(derived.rows[2].visible, false);

  assert.deepEqual(derived.changes['set-hp'], {
    emoji: '❤️',
    previousValue: '5/5',
    value: '2/5',
    description: 'HP',
    svg: ''
  });
  assert.equal(derived.changes['set-level-same'], undefined);
  assert.equal(derived.changes['set-missing'], undefined);
  assert.equal(derived.snapshot.length, 2);
});

test('uses result text for stat values and arguments for descriptions', () => {
  const messages = [
    messageWithTools([
      tool('register_stat', { emoji: '❤️', value: '5/5', description: 'HP', svg: '<svg viewBox="0 0 1 1"></svg>' }, '❤️ 7/7 registered'),
      tool('set_stat', { emoji: '❤️', value: '1/7' }, '❤️ 3/7')
    ])
  ];

  const derived = deriveStats(messages);
  assert.equal(derived.snapshot[0].value, '3/7');
  assert.equal(derived.snapshot[0].description, 'HP');
  assert.match(derived.snapshot[0].svg, /^<svg xmlns=/);
  assert.deepEqual(derived.changes.set_stat, {
    emoji: '❤️',
    previousValue: '7/7',
    value: '3/7',
    description: 'HP',
    svg: derived.snapshot[0].svg
  });
});

test('unregisters stats from later snapshots', () => {
  const messages = [
    messageWithTools([
      tool('register_stat', { emoji: '❤️', value: '5/5', description: 'HP' }, '❤️ 5/5 registered', { callId: 'reg-hp' }),
      tool('register_stat', { emoji: '⭐', value: '2', description: 'Level' }, '⭐ 2 registered', { callId: 'reg-level' })
    ]),
    messageWithTools([
      tool('unregister_stat', { emoji: '⭐' }, '⭐ unregistered', { callId: 'unreg-level' })
    ]),
    messageWithTools([
      tool('unregister_stat', { emoji: '❤️' }, '❤️ not registered', { callId: 'unreg-hp-failed' })
    ]),
    messageWithTools([
      tool('register_stat', { emoji: '⭐', value: '3', description: 'Level' }, '⭐ 3 registered', { callId: 'reg-level-again' })
    ])
  ];

  const derived = deriveStats(messages);
  assert.deepEqual(derived.rows[0].stats.map(stat => stat.emoji), ['❤️', '⭐']);
  assert.equal(derived.rows[1].visible, true);
  assert.deepEqual(derived.rows[1].stats.map(stat => stat.emoji), ['❤️']);
  assert.equal(derived.rows[2].visible, false);
  assert.deepEqual(derived.rows[2].stats.map(stat => stat.emoji), ['❤️']);
  assert.deepEqual(derived.rows[3].stats.map(stat => [stat.emoji, stat.value]), [['❤️', '5/5'], ['⭐', '3']]);
});
