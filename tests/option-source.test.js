import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cache from '../public/option-source-cache.js';
import { providerModelSourceKey } from '../public/provider-model-source.js';

test('models share a source key when the form matches the stored provider', () => {
  const stored = {
    id: 'one',
    type: 'generic',
    baseUrl: 'http://models.test/v1/',
    options: { first: true, second: false },
    hasKey: true
  };
  const form = {
    id: 'one',
    type: 'generic',
    baseUrl: 'http://models.test/v1',
    options: { second: false, first: true },
    hasKey: true,
    keyDirty: false,
    clearKey: false
  };

  assert.equal(providerModelSourceKey(stored), providerModelSourceKey(form));
  assert.notEqual(
    providerModelSourceKey(stored),
    providerModelSourceKey({ ...form, baseUrl: 'http://other.test/v1' })
  );
  assert.notEqual(
    providerModelSourceKey(stored),
    providerModelSourceKey({ ...form, keyDirty: true })
  );
  assert.notEqual(
    providerModelSourceKey({ ...form, keyDirty: true, keyRevision: 1 }),
    providerModelSourceKey({ ...form, keyDirty: true, keyRevision: 2 })
  );
  assert.equal(
    providerModelSourceKey(stored),
    providerModelSourceKey({ ...form, keyRevision: 2 })
  );
  assert.notEqual(
    providerModelSourceKey(stored),
    providerModelSourceKey({ ...form, clearKey: true })
  );
  assert.equal(
    providerModelSourceKey({ ...form, clearKey: true }),
    providerModelSourceKey({ ...form, hasKey: false })
  );
  assert.notEqual(
    providerModelSourceKey(stored),
    providerModelSourceKey({ ...form, options: { first: false, second: false } })
  );
  assert.notEqual(
    providerModelSourceKey({ ...form, options: { mode: 'fast' } }),
    providerModelSourceKey({ ...form, options: { mode: 'slow' } })
  );
});

test('option sources dedupe loads and notify every subscriber', async () => {
  cache.clearOptionSources();
  let calls = 0;
  let resolveLoad;
  const loader = () => {
    calls += 1;
    return new Promise(resolve => {
      resolveLoad = resolve;
    });
  };

  const states = [];
  const unsubscribe = cache.subscribeOptionSource('shared', source => {
    states.push({ count: source.options.length, loading: source.loading });
  });

  const first = cache.loadOptionSource('shared', loader);
  const second = cache.loadOptionSource('shared', loader);
  assert.equal(calls, 1);

  resolveLoad([{ value: 'one' }]);
  await Promise.all([first, second]);
  assert.deepEqual(cache.getOptionSource('shared').options, [{ value: 'one' }]);
  assert.equal(cache.getOptionSource('shared').loading, false);
  assert.equal(states.at(-1).loading, false);

  const otherStates = [];
  const otherUnsubscribe = cache.subscribeOptionSource('shared', source => {
    otherStates.push(source.options.length);
  });

  const forced = cache.loadOptionSource('shared', loader, { force: true });
  assert.equal(calls, 2);
  resolveLoad([{ value: 'two' }]);
  await forced;
  assert.deepEqual(cache.getOptionSource('shared').options, [{ value: 'two' }]);
  assert.equal(otherStates.at(-1), 1);

  unsubscribe();
  otherUnsubscribe();
});

test('option source failures stay in the source state', async () => {
  cache.clearOptionSources();
  await assert.rejects(cache.loadOptionSource('broken', async () => {
    throw new Error('no models');
  }));

  const source = cache.getOptionSource('broken');
  assert.equal(source.error, 'no models');
  assert.equal(source.loaded, false);
  assert.equal(source.loading, false);
});

test('unused option sources are forgotten until they have loaded', async () => {
  cache.clearOptionSources();
  const unsubscribeEmpty = cache.subscribeOptionSource('typing', () => {});
  const empty = cache.getOptionSource('typing');
  unsubscribeEmpty();
  assert.notEqual(cache.getOptionSource('typing'), empty);

  await cache.loadOptionSource('loaded', async () => ['one']);
  const unsubscribeLoaded = cache.subscribeOptionSource('loaded', () => {});
  const loaded = cache.getOptionSource('loaded');
  unsubscribeLoaded();
  assert.equal(cache.getOptionSource('loaded'), loaded);
});
