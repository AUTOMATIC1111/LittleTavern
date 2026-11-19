import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUserRegistry } from '../lib/users.js';

const user = {
  id: 'a7ce96f5-36b8-4d89-8c7c-4a7972b1e1d5',
  handle: 'user',
  name: 'User',
  role: 'admin',
  createdAt: '2026-11-14T08:22:51.802Z'
};

test('accepts a valid user registry', () => {
  const registry = { users: [user] };
  assert.equal(validateUserRegistry(registry), registry);
  assert.equal(validateUserRegistry({ users: [] }).users.length, 0);
});

test('rejects registries without a users array', () => {
  assert.throws(() => validateUserRegistry(null), /expected an object with a users array/);
  assert.throws(() => validateUserRegistry([]), /expected an object with a users array/);
  assert.throws(() => validateUserRegistry({ users: 'bad' }), /expected an object with a users array/);
});

test('rejects malformed user records', () => {
  assert.throws(() => validateUserRegistry({ users: [null] }), /users\[0\] must be an object/);
  assert.throws(() => validateUserRegistry({ users: [{ ...user, id: '' }] }), /users\[0\] is missing an id/);
  assert.throws(() => validateUserRegistry({ users: [{ ...user, handle: 'Bad Handle' }] }), /users\[0\] has an invalid handle/);
  assert.throws(() => validateUserRegistry({ users: [{ ...user, name: ' ' }] }), /users\[0\] is missing a name/);
});

test('rejects duplicate ids and handles', () => {
  assert.throws(
    () => validateUserRegistry({ users: [user, { ...user, handle: 'other' }] }),
    /duplicate user id/
  );
  assert.throws(
    () => validateUserRegistry({ users: [user, { ...user, id: 'other' }] }),
    /duplicate user handle/
  );
});
