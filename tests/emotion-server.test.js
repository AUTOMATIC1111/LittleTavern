import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-emotions-'));
process.env.TAVERN_STORAGE = root;
const { default: handle } = await import('../extensions/emotions/server.js');

const user = { handle: 'reader' };

function context(routePath, method = 'GET', query = new URLSearchParams(), json = null) {
  return {
    user,
    extension: { id: 'emotions' },
    path: routePath,
    method,
    query,
    readJson: async () => json
  };
}

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('stores emotion state and images for a character', async () => {
  const characterDir = path.join(root, 'reader', 'characters', 'alice');
  await fs.mkdir(characterDir, { recursive: true });

  const empty = await handle(context('/state', 'GET', new URLSearchParams({ character: 'alice' })));
  assert.deepEqual(empty, {
    state: { base: null },
    images: []
  });

  const saved = await handle(context('/state', 'PUT', new URLSearchParams(), {
    character: 'alice',
    base: { prompt: 'portrait of a woman', seed: 42, profile: 'Portrait', width: 832, height: 1216 }
  }));
  assert.deepEqual(saved.state.base, {
    prompt: 'portrait of a woman',
    seed: 42,
    profile: 'Portrait',
    width: 832,
    height: 1216,
    createdAt: '',
    url: null
  });

  const base = await handle(context('/base', 'POST', new URLSearchParams(), {
    character: 'alice',
    data: png.toString('base64'),
    mime: 'image/png',
    width: 832,
    height: 1216,
    prompt: 'portrait of a woman',
    seed: 42,
    profile: 'Portrait'
  }));
  assert.match(base.state.base.url, /^\/api\/extensions\/emotions\/base\?character=alice&v=\d+$/);
  assert.ok(await fs.stat(path.join(characterDir, 'emotions', '.base.png')));

  const servedBase = await handle(context('/base', 'GET', new URLSearchParams({ character: 'alice' })));
  assert.equal(servedBase.status, 200);
  assert.equal(servedBase.headers['Content-Type'], 'image/png');
  assert.deepEqual(servedBase.body, png);

  const uploaded = await handle(context('/image', 'POST', new URLSearchParams(), {
    character: 'alice',
    label: 'Joy',
    data: png.toString('base64'),
    mime: 'image/png',
    width: 832,
    height: 1216,
    seed: 42,
    prompt: 'portrait of a woman, joyful smile',
    profile: 'Portrait'
  }));
  assert.equal(uploaded.image.label, 'joy');
  assert.equal(uploaded.image.mime, 'image/png');
  assert.match(uploaded.image.url, /^\/api\/extensions\/emotions\/image\?character=alice&label=joy&v=\d+$/);
  assert.ok(await fs.stat(path.join(characterDir, 'emotions', 'joy.png')));

  const listed = await handle(context('/state', 'GET', new URLSearchParams({ character: 'alice' })));
  assert.equal(listed.images.length, 1);
  assert.equal(listed.images[0].label, 'joy');
  assert.equal(listed.images[0].seed, 42);
  assert.equal(listed.images[0].prompt, 'portrait of a woman, joyful smile');

  const served = await handle(context('/image', 'GET', new URLSearchParams({ character: 'alice', label: 'joy' })));
  assert.equal(served.status, 200);
  assert.equal(served.headers['Content-Type'], 'image/png');
  assert.deepEqual(served.body, png);

  await handle(context('/image', 'DELETE', new URLSearchParams({ character: 'alice', label: 'joy' })));
  await assert.rejects(fs.stat(path.join(characterDir, 'emotions', 'joy.png')));
  const afterDelete = await handle(context('/state', 'GET', new URLSearchParams({ character: 'alice' })));
  assert.deepEqual(afterDelete.images, []);
});

test('does not create emotion state for delete requests on an untouched character', async () => {
  const characterDir = path.join(root, 'reader', 'characters', 'clean');
  await fs.mkdir(characterDir, { recursive: true });
  await handle(context('/image', 'DELETE', new URLSearchParams({ character: 'clean', label: 'joy' })));
  await assert.rejects(fs.stat(path.join(characterDir, 'emotions')));
});

test('rejects invalid labels, missing characters, and non-image uploads', async () => {
  await assert.rejects(
    handle(context('/image', 'POST', new URLSearchParams(), {
      character: 'alice',
      label: '../escape',
      data: png.toString('base64')
    })),
    error => error.status === 400
  );

  await assert.rejects(
    handle(context('/state', 'GET', new URLSearchParams({ character: 'missing' }))),
    error => error.status === 404
  );

  await assert.rejects(
    handle(context('/image', 'POST', new URLSearchParams(), {
      character: 'alice',
      label: 'joy',
      data: Buffer.from('not an image').toString('base64')
    })),
    error => error.status === 400
  );
});
