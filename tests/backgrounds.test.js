import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import handle from '../extensions/backgrounds/server.js';
import { encodeModel } from '../extensions/backgrounds/vendor/mini-semantic-search/format.js';

const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

function context(dataDir, routePath, method = 'GET', query = new URLSearchParams(), body = null) {
  return {
    dataDir,
    extension: { id: 'backgrounds' },
    path: routePath,
    method,
    query,
    readBody: async () => body
  };
}

function matchContext(dataDir, modelPath, scene) {
  return {
    dataDir,
    extension: { id: 'backgrounds' },
    path: '/match',
    method: 'POST',
    query: new URLSearchParams(),
    readJson: async () => ({ scene }),
    asset: async name => {
      assert.equal(name, 'embeddings');
      return modelPath;
    }
  };
}

function tinyModel() {
  return encodeModel({
    tokens: ['[UNK]', 'zonk', 'blip'],
    dims: 3,
    vectors: new Float32Array([
      0, 0, 1,
      1, 0, 0,
      0, 1, 0
    ])
  }, { bits: 32 });
}

test('lists bundled backgrounds from the directory', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-'));
  try {
    const result = await handle(context(dataDir, '/images'));
    assert.ok(Array.isArray(result.images));
    const black = result.images.find(image => image.name === '_black.jpg');
    assert.equal(black?.source, 'bundled');
    assert.match(black?.url, /^\/extensions\/backgrounds\/backgrounds\/_black\.jpg\?v=/);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('uploads, serves, and deletes a user background', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-'));
  const body = png;
  try {
    const uploaded = await handle(context(dataDir, '/images', 'POST', new URLSearchParams({ name: 'mine.png' }), body));
    assert.equal(uploaded.image.name, 'mine.png');
    assert.equal(uploaded.image.source, 'user');

    const list = await handle(context(dataDir, '/images'));
    assert.ok(list.images.some(image => image.name === 'mine.png' && image.source === 'user'));

    const served = await handle(context(dataDir, '/images/mine.png'));
    assert.equal(served.status, 200);
    assert.equal(served.headers['Content-Type'], 'image/png');
    assert.deepEqual(served.body, body);

    const deleted = await handle(context(dataDir, '/images/mine.png', 'DELETE'));
    assert.equal(deleted.deleted, 'mine.png');

    await assert.rejects(handle(context(dataDir, '/images/mine.png')), error => error.status === 404);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('rejects unsafe or unsupported background names', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-'));
  try {
    await assert.rejects(
      handle(context(dataDir, '/images', 'POST', new URLSearchParams({ name: '../escape.png' }), Buffer.from('x'))),
      error => error.status === 400
    );
    await assert.rejects(
      handle(context(dataDir, '/images', 'POST', new URLSearchParams({ name: 'notes.txt' }), Buffer.from('x'))),
      error => error.status === 400
    );
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('rejects background uploads whose bytes do not match the extension', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-'));
  try {
    await assert.rejects(
      handle(context(dataDir, '/images', 'POST', new URLSearchParams({ name: 'mine.png' }), Buffer.from('not an image at all'))),
      error => error.status === 400
    );
    await assert.rejects(
      handle(context(dataDir, '/images', 'POST', new URLSearchParams({ name: 'mine.png' }), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))),
      error => error.status === 400
    );
    await assert.rejects(
      handle(context(dataDir, '/images', 'POST', new URLSearchParams({ name: 'mine.gif' }), png)),
      error => error.status === 400
    );
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('matches a scene to a user background with the cached model', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-'));
  const modelPath = path.join(dataDir, 'model.bin');
  const imagesDir = path.join(dataDir, 'backgrounds');
  await fs.mkdir(imagesDir, { recursive: true });
  await fs.writeFile(modelPath, tinyModel());
  await fs.writeFile(path.join(imagesDir, 'zonk.jpg'), png);
  await fs.writeFile(path.join(imagesDir, 'blip.png'), png);

  try {
    const matched = await handle(matchContext(dataDir, modelPath, 'a zonk place'));
    assert.deepEqual(matched.image, { source: 'user', file: 'zonk.jpg' });
    assert.ok(matched.score > 0.9);

    const blip = await handle(matchContext(dataDir, modelPath, 'blip'));
    assert.deepEqual(blip.image, { source: 'user', file: 'blip.png' });

    const missing = await handle(matchContext(dataDir, modelPath, 'unknownword'));
    assert.equal(missing.image, null);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
