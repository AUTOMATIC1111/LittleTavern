import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { begin, cancel, end, registerCancel, reset } from '../public/extension-core/activity.js';

function setup() {
  const env = createBrowserEnvironment();
  reset();
  return env;
}

function hasSlowClass(env) {
  return env.document.body.classList.contains('slow-busy');
}

function hasBusyClass(env) {
  return env.document.body.classList.contains('busy');
}

test('quick activities keep the delayed dim', () => {
  const env = setup();
  begin('notes');
  assert.equal(hasBusyClass(env), true);
  assert.equal(hasSlowClass(env), false);
  end('notes');
  assert.equal(hasBusyClass(env), false);
  assert.equal(hasSlowClass(env), false);
});

test('slow activities dim the disabled ui right away', () => {
  const env = setup();
  begin('generating', { slow: true });
  assert.equal(hasBusyClass(env), true);
  assert.equal(hasSlowClass(env), true);
  end('generating');
  assert.equal(hasBusyClass(env), false);
  assert.equal(hasSlowClass(env), false);
});

test('nested slow and quick starts of one reason keep the slow dim until the last end', () => {
  const env = setup();
  begin('autosuggest', { slow: true });
  begin('autosuggest');
  end('autosuggest');
  assert.equal(hasBusyClass(env), true);
  assert.equal(hasSlowClass(env), true);
  end('autosuggest');
  assert.equal(hasBusyClass(env), false);
  assert.equal(hasSlowClass(env), false);
});

test('ending a slow reason leaves an unrelated quick reason on the delayed dim', () => {
  const env = setup();
  begin('autosuggest', { slow: true });
  begin('notes');
  end('autosuggest');
  assert.equal(hasBusyClass(env), true);
  assert.equal(hasSlowClass(env), false);
  end('notes');
  assert.equal(hasBusyClass(env), false);
});

test('reset clears busy state and the slow dim', () => {
  const env = setup();
  begin('generating', { slow: true });
  reset();
  assert.equal(hasBusyClass(env), false);
  assert.equal(hasSlowClass(env), false);
});

test('cancel runs registered handlers', () => {
  setup();
  const calls = [];
  registerCancel(() => calls.push('first'));
  registerCancel(() => calls.push('second'));
  cancel();
  assert.deepEqual(calls, ['first', 'second']);
  reset();
});
