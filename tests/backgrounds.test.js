import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import handle from '../extensions/backgrounds/server.js';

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
  const body = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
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
