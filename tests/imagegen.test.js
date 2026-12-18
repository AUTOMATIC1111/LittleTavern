import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-imagegen-'));
process.env.TAVERN_STORAGE = root;
const imagegen = await import('../lib/imagegen.js');
const settings = await import('../lib/settings.js');

const user = { handle: 'image-user' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function connectionInput(overrides = {}) {
  return {
    name: 'Local A1111',
    provider: 'a1111',
    config: {
      baseUrl: 'http://a1111.test:8050',
      username: 'user',
      password: 'pass',
      timeoutSeconds: 30
    },
    ...overrides
  };
}

function profileInput(connection = 'Local A1111', overrides = {}) {
  return {
    name: 'Soft portrait',
    connection,
    promptPrefix: 'masterpiece, best quality,',
    promptSuffix: ', highly detailed',
    params: {
      model: '',
      negativePrompt: 'blurry',
      width: 832,
      height: 1216,
      batchSize: 1,
      seed: null,
      steps: 28,
      cfgScale: 7,
      sampler: 'Euler a',
      scheduler: ''
    },
    ...overrides
  };
}

test('lists the image generation provider extension', async () => {
  const providers = await imagegen.listImagegenProviders(user);
  assert.deepEqual(providers.map(provider => provider.id), ['a1111', 'openrouter']);

  const provider = providers.find(item => item.id === 'a1111');
  assert.equal(provider.extensionId, 'imagegen-a1111');
  assert.ok(provider.configFields.some(field => field.name === 'baseUrl'));
  assert.ok(provider.configFields.some(field => field.name === 'password' && field.secret));
  assert.ok(provider.parameters.some(field => field.name === 'steps' && field.type === 'integer'));
  assert.ok(provider.parameters.some(field => field.name === 'negativePrompt' && field.type === 'textarea'));
  assert.deepEqual(provider.resolution, { width: 'width', height: 'height' });

  const openrouter = providers.find(item => item.id === 'openrouter');
  assert.equal(openrouter.extensionId, 'imagegen-openrouter');
  assert.ok(openrouter.configFields.some(field => field.name === 'apiKey' && field.secret));
  assert.ok(openrouter.parameters.some(field => field.name === 'model' && field.type === 'text'));
  assert.ok(openrouter.parameters.some(field => field.name === 'width' && field.type === 'integer'));
  assert.deepEqual(openrouter.resolution, { width: 'width', height: 'height' });
});

test('creates, masks, renames, and deletes connections', async () => {
  const created = await imagegen.createImagegenConnection(user, connectionInput());
  assert.equal(created.name, 'Local A1111');
  assert.equal(created.available, true);
  assert.equal(created.config.baseUrl, 'http://a1111.test:8050');
  assert.equal(created.config.username, 'user');
  assert.equal(created.config.password, undefined);
  assert.deepEqual(created.secrets, ['password']);

  await imagegen.createImagegenProfile(user, profileInput());
  await imagegen.updateImagegenConnection(user, 'Local A1111', {
    config: { baseUrl: 'http://a1111.test:8050', username: 'user', timeoutSeconds: 30 }
  });
  let stored = await settings.loadSettings(user);
  assert.equal(stored.imagegen.connections['Local A1111'].config.password, 'pass');

  const renamed = await imagegen.updateImagegenConnection(user, 'Local A1111', {
    name: 'Remote A1111',
    config: { password: null }
  });
  assert.equal(renamed.name, 'Remote A1111');
  stored = await settings.loadSettings(user);
  assert.equal(stored.imagegen.connections['Local A1111'], undefined);
  assert.equal(stored.imagegen.connections['Remote A1111'].config.password, '');
  assert.equal(stored.imagegen.profiles['Soft portrait'].connection, 'Remote A1111');

  await assert.rejects(
    imagegen.deleteImagegenConnection(user, 'Remote A1111'),
    imagegen.ImagegenInputError
  );
  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  assert.deepEqual(
    await imagegen.deleteImagegenConnection(user, 'Remote A1111'),
    { deleted: 'Remote A1111' }
  );
  assert.equal((await imagegen.listImagegenConnections(user)).length, 0);
});

test('creates, updates, and deletes profiles selecting a connection', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  const created = await imagegen.createImagegenProfile(user, profileInput());
  assert.equal(created.name, 'Soft portrait');
  assert.equal(created.connection, 'Local A1111');
  assert.equal(created.provider, 'a1111');
  assert.equal(created.available, true);
  assert.equal(created.promptPrefix, 'masterpiece, best quality,');
  assert.equal(created.promptSuffix, ', highly detailed');
  assert.equal(created.lockAspectRatio, false);
  assert.equal(created.params.steps, 28);

  await imagegen.updateImagegenProfile(user, 'Soft portrait', { params: { steps: 30 } });
  let stored = await settings.loadSettings(user);
  assert.equal(stored.imagegen.profiles['Soft portrait'].params.steps, 30);
  assert.equal(stored.imagegen.profiles['Soft portrait'].promptPrefix, 'masterpiece, best quality,');
  assert.equal(stored.imagegen.profiles['Soft portrait'].promptSuffix, ', highly detailed');
  assert.equal(stored.imagegen.profiles['Soft portrait'].connection, 'Local A1111');
  assert.equal(stored.imagegen.profiles['Soft portrait'].config, undefined);

  const renamed = await imagegen.updateImagegenProfile(user, 'Soft portrait', { name: 'Painting' });
  assert.equal(renamed.name, 'Painting');
  stored = await settings.loadSettings(user);
  assert.equal(stored.imagegen.profiles['Soft portrait'], undefined);
  assert.equal(stored.imagegen.profiles.Painting.connection, 'Local A1111');

  await imagegen.deleteImagegenProfile(user, 'Painting');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('validates connection and profile input', async () => {
  await assert.rejects(
    imagegen.createImagegenConnection(user, connectionInput({ provider: 'missing' })),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenConnection(user, connectionInput({ config: { baseUrl: 'ftp://a1111.test' } })),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenConnection(user, connectionInput({ name: '__proto__' })),
    imagegen.ImagegenInputError
  );

  await imagegen.createImagegenConnection(user, connectionInput());
  await assert.rejects(
    imagegen.createImagegenConnection(user, connectionInput()),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenProfile(user, profileInput('Missing')),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenProfile(user, profileInput('Local A1111', { params: { steps: 999 } })),
    imagegen.ImagegenInputError
  );

  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('generates images through a profile connection and the a1111 provider', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  await imagegen.createImagegenProfile(user, profileInput());

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({
      images: [png.toString('base64')],
      info: JSON.stringify({ width: 832, height: 1216, seed: 42 })
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const result = await imagegen.generateImage(
    user,
    { profile: 'Soft portrait', prompt: 'a forest spirit' },
    { fetch: fakeFetch }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://a1111.test:8050/sdapi/v1/txt2img');
  assert.equal(calls[0].options.headers.Authorization, `Basic ${Buffer.from('user:pass').toString('base64')}`);
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.prompt, 'masterpiece, best quality, a forest spirit, highly detailed');
  assert.equal(body.negative_prompt, 'blurry');
  assert.equal(body.width, 832);
  assert.equal(body.height, 1216);
  assert.equal(body.steps, 28);
  assert.equal(body.cfg_scale, 7);
  assert.equal(body.sampler_name, 'Euler a');
  assert.equal(body.seed, -1);
  assert.equal(body.batch_size, 1);

  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].base64, png.toString('base64'));
  assert.equal(result.images[0].width, 832);
  assert.equal(result.images[0].height, 1216);
  assert.equal(result.images[0].seed, 42);

  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('overrides the profile seed for a single request', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  await imagegen.createImagegenProfile(user, profileInput());

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({
      images: [png.toString('base64')],
      info: JSON.stringify({ width: 832, height: 1216, seed: 1234 })
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const result = await imagegen.generateImage(
    user,
    { profile: 'Soft portrait', prompt: 'a forest spirit', seed: 1234, batchSize: 3 },
    { fetch: fakeFetch }
  );

  assert.equal(JSON.parse(calls[0].options.body).seed, 1234);
  assert.equal(JSON.parse(calls[0].options.body).batch_size, 3);
  assert.equal(result.images[0].seed, 1234);

  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: 'x', seed: 'nope' }, { fetch: fakeFetch }),
    /Seed must be an integer/
  );
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: 'x', batchSize: 0 }, { fetch: fakeFetch }),
    /Batch size must be a positive integer/
  );
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: 'x', batchSize: 9 }, { fetch: fakeFetch }),
    /Batch size must be at most 8/
  );

  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('fits a requested aspect ratio into the profile resolution', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  await imagegen.createImagegenProfile(user, profileInput());

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({
      images: [png.toString('base64')],
      info: JSON.stringify({ width: 1344, height: 768, seed: 7 })
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const result = await imagegen.generateImage(
    user,
    { profile: 'Soft portrait', prompt: 'a wide forest', aspectRatio: '16:9' },
    { fetch: fakeFetch }
  );

  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.width, 1344);
  assert.equal(body.height, 768);
  assert.equal(body.width % 64, 0);
  assert.equal(body.height % 64, 0);
  assert.equal(result.images[0].width, 1344);
  assert.equal(result.images[0].height, 768);

  await imagegen.generateImage(
    user,
    { profile: 'Soft portrait', prompt: 'a square', aspectRatio: [1, 1] },
    { fetch: fakeFetch }
  );
  const square = JSON.parse(calls[1].options.body);
  assert.equal(square.width, square.height);
  assert.equal(square.width % 64, 0);

  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('fits aspect ratios keeping the alignment of the original resolution', () => {
  assert.deepEqual(imagegen.fitAspectRatio(832, 1216, 16 / 9), { width: 1344, height: 768 });
  assert.deepEqual(imagegen.fitAspectRatio(800, 600, 1), { width: 696, height: 696 });
  assert.deepEqual(imagegen.fitAspectRatio(701, 499, 2), { width: 836, height: 418 });
});

test('rejects invalid and unfittable aspect ratios', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  await imagegen.createImagegenProfile(user, profileInput());

  for (const aspectRatio of ['wide', '0:9', '1:40', [16], 0]) {
    await assert.rejects(
      imagegen.generateImage(user, { profile: 'Soft portrait', prompt: 'x', aspectRatio }),
      imagegen.ImagegenInputError,
      `aspect ratio ${JSON.stringify(aspectRatio)} should be rejected`
    );
  }
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: 'x', aspectRatio: '1:32' }),
    imagegen.ImagegenInputError
  );

  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('locked profiles ignore aspect ratio overrides', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  const created = await imagegen.createImagegenProfile(
    user,
    profileInput('Local A1111', { lockAspectRatio: true })
  );
  assert.equal(created.lockAspectRatio, true);

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({
      images: [png.toString('base64')],
      info: JSON.stringify({ width: 832, height: 1216, seed: 1 })
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  await imagegen.generateImage(
    user,
    { profile: 'Soft portrait', prompt: 'locked ratio', aspectRatio: '16:9' },
    { fetch: fakeFetch }
  );
  const locked = JSON.parse(calls[0].options.body);
  assert.equal(locked.width, 832);
  assert.equal(locked.height, 1216);

  const unlocked = await imagegen.updateImagegenProfile(user, 'Soft portrait', { lockAspectRatio: false });
  assert.equal(unlocked.lockAspectRatio, false);
  await imagegen.generateImage(
    user,
    { profile: 'Soft portrait', prompt: 'unlocked ratio', aspectRatio: '16:9' },
    { fetch: fakeFetch }
  );
  const fitted = JSON.parse(calls[1].options.body);
  assert.equal(fitted.width, 1344);
  assert.equal(fitted.height, 768);

  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('generates OpenRouter images through the provider contract', async () => {
  await imagegen.createImagegenConnection(user, {
    name: 'OpenRouter',
    provider: 'openrouter',
    config: {
      apiKey: 'or-key',
      baseUrl: 'https://openrouter.test/api/v1',
      timeoutSeconds: 30
    }
  });
  await imagegen.createImagegenProfile(user, {
    name: 'OpenRouter image',
    connection: 'OpenRouter',
    params: { model: 'test/model' }
  });

  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, headers: options.headers, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({
      data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }]
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const result = await imagegen.generateImage(user, {
    profile: 'OpenRouter image',
    prompt: 'a cat',
    aspectRatio: '16:9',
    seed: 7,
    batchSize: 2
  }, { fetch: fakeFetch });

  assert.equal(captured.url, 'https://openrouter.test/api/v1/images');
  assert.equal(captured.headers.Authorization, 'Bearer or-key');
  assert.equal(captured.body.aspect_ratio, '16:9');
  assert.equal(captured.body.resolution, '2K');
  assert.equal(captured.body.seed, 7);
  assert.equal(captured.body.n, 2);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].base64, png.toString('base64'));
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].seed, 7);

  await imagegen.deleteImagegenProfile(user, 'OpenRouter image');
  await imagegen.deleteImagegenConnection(user, 'OpenRouter');
});

test('migrates legacy self-contained profiles into connections', async () => {
  await settings.saveSettings(user, {
    imagegen: {
      profiles: {
        Anime: {
          provider: 'a1111',
          config: {
            baseUrl: 'http://legacy.test:8050',
            username: 'legacy',
            password: 'secret',
            timeoutMs: 30000
          },
          params: { steps: 12 }
        }
      }
    }
  });

  const connections = await imagegen.listImagegenConnections(user);
  assert.equal(connections.length, 1);
  assert.equal(connections[0].name, 'Anime');
  assert.equal(connections[0].config.baseUrl, 'http://legacy.test:8050');
  assert.equal(connections[0].config.password, undefined);

  const profiles = await imagegen.listImagegenProfiles(user);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].connection, 'Anime');
  assert.equal(profiles[0].params.steps, 12);

  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({
      images: [png.toString('base64')],
      info: JSON.stringify({ width: 64, height: 64, seed: 1 })
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const result = await imagegen.generateImage(
    user,
    { profile: 'Anime', prompt: 'legacy prompt' },
    { fetch: fakeFetch }
  );
  assert.equal(calls[0].url, 'http://legacy.test:8050/sdapi/v1/txt2img');
  assert.equal(calls[0].options.headers.Authorization, `Basic ${Buffer.from('legacy:secret').toString('base64')}`);
  assert.equal(result.images.length, 1);

  await settings.saveSettings(user, {});
});

test('rejects generation for missing profiles and prompts', async () => {
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Missing', prompt: 'x' }),
    imagegen.ImagegenNotFoundError
  );
  await imagegen.createImagegenConnection(user, connectionInput());
  await imagegen.createImagegenProfile(user, profileInput());
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: '   ' }),
    imagegen.ImagegenInputError
  );
  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});

test('hides disabled providers and keeps connections and profiles visible as unavailable', async () => {
  await imagegen.createImagegenConnection(user, connectionInput());
  await imagegen.createImagegenProfile(user, profileInput());
  const disabled = await settings.loadSettings(user);
  disabled.extensions = { 'imagegen-a1111': false, 'imagegen-openrouter': false };
  await settings.saveSettings(user, disabled);

  assert.deepEqual(await imagegen.listImagegenProviders(user), []);
  const connections = await imagegen.listImagegenConnections(user);
  assert.equal(connections.length, 1);
  assert.equal(connections[0].available, false);
  const profiles = await imagegen.listImagegenProfiles(user);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].available, false);
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: 'x' }),
    imagegen.ImagegenNotFoundError
  );

  const enabled = await settings.loadSettings(user);
  enabled.extensions = {};
  await settings.saveSettings(user, enabled);
  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
  await imagegen.deleteImagegenConnection(user, 'Local A1111');
});
