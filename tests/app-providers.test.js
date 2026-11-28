import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';

function provider(id) {
  return {
    id,
    type: 'generic',
    baseUrl: `http://${id}.test/v1`,
    defaultModel: '',
    defaultParams: {},
    options: {},
    merge: { adjacent: 'merge', system: 'user' },
    hasApiKey: false
  };
}

function providerEnvironment() {
  const env = createBrowserEnvironment();
  let active = 'one';
  env.route('GET', '/api/providers', () => ({
    providers: [provider('one'), provider('two')],
    defaultProvider: active
  }));
  env.route('PUT', /^\/api\/providers\/[^/]+$/, request => {
    if (request.json?.makeDefault === true) active = request.path.split('/').pop();
    return { provider: provider(active) };
  });
  return env;
}

test('selecting a connection makes it active without an explicit activate action', async () => {
  const harness = createAppHarness({ environment: providerEnvironment(), mount: false });
  try {
    const app = harness.app;
    await app.loadProviders();
    assert.equal(app.activeProviderId, 'one');

    await app.selectProviderConnection(app.providers[1]);
    assert.equal(app.providerOriginalId, 'two');
    assert.equal(app.activeProviderId, 'two');
    const activation = harness.request('PUT', '/api/providers/two');
    assert.equal(activation.json.makeDefault, true);

    await app.selectProviderConnection(app.providers[1]);
    assert.equal(harness.requests('PUT', '/api/providers/two').length, 1);

    await app.selectProviderConnection(app.providers[0]);
    assert.equal(app.activeProviderId, 'one');
    assert.equal(harness.requests('PUT', '/api/providers/one').length, 1);
  } finally {
    await harness.dispose();
  }
});
