import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { setupExtension } from './support/extension-harness.js';
import { registeredTools } from '../public/extension-core/tools.js';

test('background tool lists available backgrounds and sets one', async () => {
  const env = createBrowserEnvironment();
  const images = [
    {
      name: '_black.jpg',
      source: 'bundled',
      url: '/extensions/backgrounds/backgrounds/_black.jpg?v=1'
    },
    {
      name: 'tavern day.jpg',
      source: 'bundled',
      url: '/extensions/backgrounds/backgrounds/tavern%20day.jpg?v=1'
    }
  ];
  env.route('GET', '/api/extensions/backgrounds/images', () => ({ images }));
  env.route('GET', '/api/imagegen/connections', () => ({ connections: [] }));
  env.route('GET', '/api/imagegen/profiles', () => ({ profiles: [] }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'backgrounds', { name: 'Backgrounds' });

  try {
    const tool = registeredTools.find(item => item.name === 'set_background');
    assert.ok(tool);
    assert.match(tool.description, /available backgrounds by name: Black, Tavern day/i);
    assert.doesNotMatch(tool.description, /\.(?:jpg|jpeg|png|webp|gif|avif)\b/i);
    assert.equal(tool.parameters.properties.background.enum, undefined);
    assert.doesNotMatch(tool.parameters.properties.background.description, /Black|Tavern day/i);

    const result = await tool.execute({ background: 'Tavern day' });
    assert.match(result.content, /Background set to Tavern day/);
    assert.deepEqual(handle.storage.data.background, { source: 'bundled', file: 'tavern day.jpg' });
    assert.equal(
      env.document.documentElement.style['--tavern-background-image'],
      'url("/extensions/backgrounds/backgrounds/tavern%20day.jpg?v=1")'
    );
    assert.equal(env.document.documentElement.classList.contains('tavern-has-background'), true);

    await assert.rejects(tool.execute({ background: 'missing.jpg' }), /Unknown background/);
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
    assert.equal(registeredTools.some(item => item.name === 'set_background'), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
