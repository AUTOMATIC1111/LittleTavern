import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeSoundLists } from '../extensions/strudel/sounds.js';

function userSound(title, id) {
  return { title, code: 'user', id, source: 'user' };
}

function builtInSound(title, id) {
  return { title, code: 'builtin', id, source: 'builtin' };
}

test('a user sound keeps its name and suppresses a shipped sound with the same title', () => {
  const merged = mergeSoundLists(
    [userSound('Bell', 'user:bell')],
    [builtInSound('Bell; music=1', 'builtin:bell#0'), builtInSound('Rain', 'builtin:rain#0')]
  );
  const user = merged.find(sound => sound.source === 'user');
  const [bell, rain] = merged.filter(sound => sound.source === 'builtin');

  assert.equal(user.name, 'Bell');
  assert.equal(user.loop, false);
  assert.equal(bell.name, 'Bell');
  assert.equal(bell.loop, true);
  assert.equal(bell.suppressed, true);
  assert.equal(rain.name, 'Rain');
  assert.equal(rain.suppressed, undefined);
});

test('non-replaced shipped sounds still receive unique names', () => {
  const merged = mergeSoundLists(
    [userSound('Bell', 'user:bell')],
    [builtInSound('Rain', 'builtin:rain#0'), builtInSound('Rain', 'builtin:rain#1')]
  );
  const shipped = merged.filter(sound => sound.source === 'builtin');
  assert.deepEqual(shipped.map(sound => sound.name), ['Rain', 'Rain (2)']);
  assert.equal(shipped.some(sound => sound.suppressed), false);
});
