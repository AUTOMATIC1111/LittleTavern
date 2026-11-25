import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { imagegenStatus, refreshImagegenStatus } from '../public/extension-core/imagegen-status.js';

test('reuses a fresh image generation status and refreshes when forced', async () => {
  const env = createBrowserEnvironment();
  let connections = [{ name: 'first' }];
  env.route('GET', '/api/imagegen/connections', () => ({ connections }));
  env.route('GET', '/api/imagegen/profiles', () => ({ profiles: [{ name: 'profile' }] }));
  const requests = () => env.requests.filter(request => request.path === '/api/imagegen/connections').length;
  try {
    await refreshImagegenStatus();
    assert.equal(requests(), 1);
    assert.equal(imagegenStatus.connections[0].name, 'first');

    await refreshImagegenStatus();
    assert.equal(requests(), 1);

    connections = [{ name: 'second' }];
    await refreshImagegenStatus({ force: true });
    assert.equal(requests(), 2);
    assert.equal(imagegenStatus.connections[0].name, 'second');
  } finally {
    env.restore();
  }
});
