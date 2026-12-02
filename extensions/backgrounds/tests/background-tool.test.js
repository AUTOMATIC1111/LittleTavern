import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { registeredTools } from '../../../public/extension-core/tools.js';

test('background tool matches scenes locally and with a semantic request', async () => {
  const env = createBrowserEnvironment();
  const images = [
    {
      name: '_black.jpg',
      source: 'bundled',
      url: '/extensions/backgrounds/backgrounds/_black.jpg?v=1'
    },
    {
      name: 'warm tavern interior with wooden tables and a fireplace.jpg',
      source: 'bundled',
      url: '/extensions/backgrounds/backgrounds/warm%20tavern%20interior%20with%20wooden%20tables%20and%20a%20fireplace.jpg?v=1'
    }
  ];
  env.route('GET', '/api/extensions/backgrounds/images', () => ({ images }));
  env.route('GET', '/api/imagegen/connections', () => ({ connections: [] }));
  env.route('GET', '/api/imagegen/profiles', () => ({ profiles: [] }));
  env.route('POST', '/api/extensions/backgrounds/match', request => {
    if (request.json?.scene === 'a cozy inn at night') {
      return { image: { source: 'bundled', file: 'warm tavern interior with wooden tables and a fireplace.jpg' } };
    }
    return { image: null };
  });

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'backgrounds', { name: 'Backgrounds' });

  try {
    const tool = registeredTools.find(item => item.name === 'background');
    assert.ok(tool);
    assert.equal(tool.inline, true);
    assert.doesNotMatch(tool.description, /Black|warm tavern interior with wooden tables and a fireplace/i);
    assert.equal(tool.parameters.properties.scene.type, 'string');
    assert.equal(tool.parameters.properties.background, undefined);

    await tool.execute({ scene: 'warm tavern interior with wooden tables and a fireplace' });
    assert.deepEqual(handle.storage.data.background, { source: 'bundled', file: 'warm tavern interior with wooden tables and a fireplace.jpg' });
    assert.equal(
      env.document.documentElement.style['--tavern-background-image'],
      'url("/extensions/backgrounds/backgrounds/warm%20tavern%20interior%20with%20wooden%20tables%20and%20a%20fireplace.jpg?v=1")'
    );
    assert.equal(env.document.documentElement.classList.contains('tavern-has-background'), true);

    handle.storage.data.background = null;
    await tool.execute({ scene: 'a cozy inn at night' });
    assert.deepEqual(handle.storage.data.background, { source: 'bundled', file: 'warm tavern interior with wooden tables and a fireplace.jpg' });
    assert.equal(harness.requests('POST', '/api/extensions/backgrounds/match').length, 1);

    handle.storage.data.background = null;
    await tool.execute({ scene: 'the surface of the moon' });
    assert.equal(handle.storage.data.background, null);
    assert.equal(harness.requests('POST', '/api/extensions/backgrounds/match').length, 2);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('background tool is not registered without backgrounds', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/backgrounds/images', () => ({ images: [] }));
  env.route('GET', '/api/imagegen/connections', () => ({ connections: [] }));
  env.route('GET', '/api/imagegen/profiles', () => ({ profiles: [] }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'backgrounds', { name: 'Backgrounds' });

  try {
    assert.equal(registeredTools.some(item => item.name === 'background'), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
