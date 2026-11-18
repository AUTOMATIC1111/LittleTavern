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

function profileInput(overrides = {}) {
  return {
    name: 'Soft portrait',
    provider: 'a1111',
    config: {
      baseUrl: 'http://a1111.test:8050',
      username: 'user',
      password: 'pass',
      timeoutMs: 30000
    },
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
  assert.deepEqual(providers.map(provider => provider.id), ['a1111']);

  const provider = providers[0];
  assert.equal(provider.extensionId, 'imagegen-a1111');
  assert.ok(provider.configFields.some(field => field.name === 'baseUrl'));
  assert.ok(provider.configFields.some(field => field.name === 'password' && field.secret));
  assert.ok(provider.parameters.some(field => field.name === 'steps' && field.type === 'integer'));
  assert.ok(provider.parameters.some(field => field.name === 'negativePrompt' && field.type === 'textarea'));
});

test('creates, masks, updates, and deletes profiles', async () => {
  const created = await imagegen.createImagegenProfile(user, profileInput());
  assert.equal(created.name, 'Soft portrait');
  assert.equal(created.available, true);
  assert.equal(created.config.baseUrl, 'http://a1111.test:8050');
  assert.equal(created.config.username, 'user');
  assert.equal(created.config.password, undefined);
  assert.deepEqual(created.secrets, ['password']);
  assert.equal(created.params.steps, 28);

  const listed = await imagegen.listImagegenProfiles(user);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].config.password, undefined);
  assert.deepEqual(listed[0].secrets, ['password']);

  await imagegen.updateImagegenProfile(user, 'Soft portrait', {
    config: { baseUrl: 'http://a1111.test:8050', username: 'user', timeoutMs: 30000 },
    params: { steps: 30 }
  });
  let stored = await settings.loadSettings(user);
  assert.equal(stored.imagegen.profiles['Soft portrait'].config.password, 'pass');
  assert.equal(stored.imagegen.profiles['Soft portrait'].params.steps, 30);

  const renamed = await imagegen.updateImagegenProfile(user, 'Soft portrait', {
    name: 'Painting',
    config: { password: null }
  });
  assert.equal(renamed.name, 'Painting');
  stored = await settings.loadSettings(user);
  assert.equal(stored.imagegen.profiles['Soft portrait'], undefined);
  assert.equal(stored.imagegen.profiles.Painting.config.password, '');

  const removed = await imagegen.deleteImagegenProfile(user, 'Painting');
  assert.deepEqual(removed, { deleted: 'Painting' });
  assert.equal((await imagegen.listImagegenProfiles(user)).length, 0);
});

test('validates profile input and profile names', async () => {
  await assert.rejects(
    imagegen.createImagegenProfile(user, { ...profileInput(), provider: 'missing' }),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenProfile(user, profileInput({ config: { baseUrl: 'ftp://a1111.test' } })),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenProfile(user, profileInput({ params: { steps: 999 } })),
    imagegen.ImagegenInputError
  );
  await assert.rejects(
    imagegen.createImagegenProfile(user, profileInput({ name: '__proto__' })),
    imagegen.ImagegenInputError
  );

  await imagegen.createImagegenProfile(user, profileInput());
  await assert.rejects(
    imagegen.createImagegenProfile(user, profileInput()),
    imagegen.ImagegenInputError
  );
  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
});

test('generates images through a profile and the a1111 provider', async () => {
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
  assert.equal(body.prompt, 'a forest spirit');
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
});

test('rejects generation for missing profiles and prompts', async () => {
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Missing', prompt: 'x' }),
    imagegen.ImagegenNotFoundError
  );
  await imagegen.createImagegenProfile(user, profileInput());
  await assert.rejects(
    imagegen.generateImage(user, { profile: 'Soft portrait', prompt: '   ' }),
    imagegen.ImagegenInputError
  );
  await imagegen.deleteImagegenProfile(user, 'Soft portrait');
});

test('hides disabled providers and keeps their profiles visible as unavailable', async () => {
  await imagegen.createImagegenProfile(user, profileInput());
  const disabled = await settings.loadSettings(user);
  disabled.extensions = { 'imagegen-a1111': false };
  await settings.saveSettings(user, disabled);

  assert.deepEqual(await imagegen.listImagegenProviders(user), []);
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
});
