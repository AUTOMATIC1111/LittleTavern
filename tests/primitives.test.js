import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byDeclaredOrder } from '../public/primitives.js';

test('orders by declaration order and breaks ties by id', () => {
  const items = [
    { id: 'b.third', order: 20 },
    { id: 'z.first', order: 10 },
    { id: 'a.second', order: 10 },
    { id: 'c.no-order' }
  ];
  assert.deepEqual(items.slice().sort(byDeclaredOrder).map(item => item.id), [
    'c.no-order',
    'a.second',
    'z.first',
    'b.third'
  ]);
});

test('treats equal ids and missing ids deterministically', () => {
  const same = [{ id: 'a', order: 5 }, { id: 'a', order: 5 }];
  assert.equal(byDeclaredOrder(same[0], same[1]), 0);
  const noOrder = [{ id: 'b' }, { id: 'a' }];
  assert.deepEqual(noOrder.slice().sort(byDeclaredOrder).map(item => item.id), ['a', 'b']);
});
