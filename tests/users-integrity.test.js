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
  assert.throws(() => validateUserRegistry({ users: [{ ...user, role: 'owner' }] }), /users\[0\] has an invalid role/);
  assert.throws(() => validateUserRegistry({ users: [user], allowNewProfiles: 'no' }), /allowNewProfiles must be a boolean/);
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

test('validates optional password records and session versions', () => {
  assert.throws(
    () => validateUserRegistry({ users: [{ ...user, password: 'plain text' }] }),
    /users\[0\] has an invalid password record/
  );
  assert.throws(
    () => validateUserRegistry({ users: [{ ...user, password: { algorithm: 'plain', salt: 'bad', hash: 'bad' } }] }),
    /users\[0\] has an invalid password record/
  );
  assert.throws(
    () => validateUserRegistry({ users: [{ ...user, sessionVersion: -1 }] }),
    /users\[0\] has an invalid session version/
  );
  assert.throws(
    () => validateUserRegistry({ users: [{ ...user, hiddenFromLogin: 'yes' }] }),
    /users\[0\] has an invalid login visibility/
  );
  assert.throws(
    () => validateUserRegistry({ users: [{ ...user, lastLoginAt: '' }] }),
    /users\[0\] has an invalid last login timestamp/
  );
});

test('hashes passwords with scrypt and compares them safely', async () => {
  const { createPasswordRecord, toPublicUser, verifyUserPassword } = await import('../lib/users.js');
  const record = await createPasswordRecord('correct horse');
  assert.equal(record.algorithm, 'scrypt');
  assert.ok(record.salt);
  assert.ok(record.hash);
  assert.equal(JSON.stringify(record).includes('correct horse'), false);
  assert.equal(await verifyUserPassword({ password: record }, 'correct horse'), true);
  assert.equal(await verifyUserPassword({ password: record }, 'wrong horse'), false);
  assert.equal(await verifyUserPassword({}, 'correct horse'), false);

  const registry = { users: [{ ...user, password: record, sessionVersion: 2 }] };
  assert.equal(validateUserRegistry(registry), registry);

  const visible = toPublicUser({ ...user, password: record });
  assert.equal(visible.hasPassword, true);
  assert.equal(visible.hiddenFromLogin, false);
  assert.equal(visible.lastLoginAt, null);
  assert.equal('password' in visible, false);
  assert.equal('salt' in visible, false);
  assert.equal('hash' in visible, false);
  assert.equal(toPublicUser(user).hasPassword, false);
  assert.equal(toPublicUser({ ...user, role: undefined }).role, 'user');
});

test('accepts the profile creation flag in the user registry', () => {
  assert.equal(validateUserRegistry({ users: [user], allowNewProfiles: false }).allowNewProfiles, false);
  assert.equal(validateUserRegistry({ users: [user], allowNewProfiles: true }).allowNewProfiles, true);
});
