import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ensureBundledArchives, readBundledImage } from '../bundled.js';
import handle from '../server.js';
import { encodeModel } from '../vendor/mini-semantic-search/format.js';

const previousAssetDownloads = process.env.TAVERN_NO_ASSET_DOWNLOADS;
process.env.TAVERN_NO_ASSET_DOWNLOADS = '1';

after(() => {
  if (previousAssetDownloads === undefined) delete process.env.TAVERN_NO_ASSET_DOWNLOADS;
  else process.env.TAVERN_NO_ASSET_DOWNLOADS = previousAssetDownloads;
});

const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

function context(dataDir, routePath, method = 'GET', query = new URLSearchParams(), body = null, bundledOptions = undefined) {
  return {
    dataDir,
    bundledOptions,
    extension: { id: 'backgrounds' },
    path: routePath,
    method,
    query,
    readBody: async () => body
  };
}

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  CRC_TABLE[index] = value >>> 0;
}

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.data);
    const method = file.deflate ? 8 : 0;
    const compressed = method === 8 ? zlib.deflateRawSync(data) : data;
    const checksum = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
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

test('lists and serves bundled backgrounds from cached archives', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-'));
  const dataDir = path.join(base, 'data');
  const cacheRoot = path.join(base, 'cache');
  const archive = makeZip([
    { name: '_black.jpg', data: png },
    { name: 'one.jpg', data: 'first', deflate: true },
    { name: 'nested/ignored.jpg', data: png },
    { name: 'notes.txt', data: 'ignored' }
  ]);
  const declaration = {
    url: 'https://example.com/backgrounds.zip',
    sha256: createHash('sha256').update(archive).digest('hex'),
    bytes: archive.length,
    prefetch: false
  };
  let calls = 0;
  const options = {
    cacheRoot,
    archives: ['backgrounds.zip'],
    assets: { 'backgrounds.zip': declaration },
    fetch: async () => {
      calls += 1;
      return { ok: true, status: 200, url: declaration.url, body: new Response(archive).body };
    }
  };
  try {
    await ensureBundledArchives(options);
    const result = await handle(context(dataDir, '/images', 'GET', new URLSearchParams(), null, options));
    assert.ok(Array.isArray(result.images));
    assert.equal(result.pending, false);
    const black = result.images.find(image => image.name === '_black.jpg');
    assert.equal(black?.source, 'bundled');
    assert.match(black?.url, /^\/api\/extensions\/backgrounds\/bundled\/_black\.jpg\?v=/);
    assert.equal(result.images.some(image => image.name === 'notes.txt'), false);
    assert.equal(result.images.some(image => image.name === 'nested/ignored.jpg'), false);

    const served = await handle(context(dataDir, '/bundled/_black.jpg', 'GET', new URLSearchParams(), null, options));
    assert.equal(served.status, 200);
    assert.equal(served.headers['Content-Type'], 'image/jpeg');
    assert.deepEqual(served.body, png);

    const decoded = await handle(context(dataDir, '/bundled/one.jpg', 'GET', new URLSearchParams(), null, options));
    assert.equal(decoded.body.toString('utf8'), 'first');
    assert.equal(calls, 1);

    await assert.rejects(
      handle(context(dataDir, '/bundled/missing.jpg', 'GET', new URLSearchParams(), null, options)),
      error => error.status === 404
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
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

test('lists and serves a bundled source-folder background when archives are unavailable', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-local-'));
  const dataDir = path.join(base, 'data');
  const bundledRoot = path.join(base, 'local');
  const cacheRoot = path.join(base, 'cache');
  await fs.mkdir(bundledRoot, { recursive: true });
  await fs.writeFile(path.join(bundledRoot, 'forest treehouse.jpg'), png);
  const options = {
    bundledRoot,
    cacheRoot,
    archives: ['missing-archive.zip'],
    assets: {
      'missing-archive.zip': {
        url: 'https://example.com/missing.zip',
        sha256: '0'.repeat(64),
        bytes: 1,
        prefetch: false
      }
    }
  };
  try {
    const result = await handle(context(dataDir, '/images', 'GET', new URLSearchParams(), null, options));
    const forest = result.images.find(image => image.name === 'forest treehouse.jpg');
    assert.equal(forest?.source, 'bundled');
    assert.match(forest?.url, /^\/api\/extensions\/backgrounds\/bundled\/forest%20treehouse\.jpg\?v=/);
    const served = await handle(context(dataDir, '/bundled/forest%20treehouse.jpg', 'GET', new URLSearchParams(), null, options));
    assert.equal(served.status, 200);
    assert.deepEqual(served.body, png);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('rejects path traversal in bundled source-folder image names', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-safe-'));
  const bundledRoot = path.join(base, 'local');
  const cacheRoot = path.join(base, 'cache');
  await fs.mkdir(bundledRoot, { recursive: true });
  await fs.writeFile(path.join(base, 'secret.png'), png);
  await fs.writeFile(path.join(bundledRoot, 'safe.png'), png);
  const options = { bundledRoot, cacheRoot, archives: [] };
  try {
    assert.equal(await readBundledImage('../secret.png', options), null);
    assert.equal(await readBundledImage('..\\secret.png', options), null);
    assert.equal(await readBundledImage(path.join(base, 'secret.png'), options), null);
    assert.deepEqual(await readBundledImage('safe.png', options), png);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('keeps healthy archive images when another archive fails', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-partial-'));
  const dataDir = path.join(base, 'data');
  const cacheRoot = path.join(base, 'cache');
  const archive = makeZip([{ name: 'healthy.jpg', data: png }]);
  const declaration = {
    url: 'https://example.com/healthy.zip',
    sha256: createHash('sha256').update(archive).digest('hex'),
    bytes: archive.length,
    prefetch: false
  };
  const options = {
    cacheRoot,
    archives: ['broken.zip', 'healthy.zip'],
    assets: {
      'broken.zip': {
        url: 'https://example.com/broken.zip',
        sha256: '1'.repeat(64),
        bytes: 1,
        prefetch: false
      },
      'healthy.zip': declaration
    },
    fetch: async url => {
      if (url === declaration.url) return { ok: true, status: 200, url, body: new Response(archive).body };
      return { ok: false, status: 404, url, body: new Response('').body };
    }
  };
  try {
    await assert.rejects(ensureBundledArchives(options));
    const result = await handle(context(dataDir, '/images', 'GET', new URLSearchParams(), null, options));
    assert.ok(result.images.some(image => image.name === 'healthy.jpg'));
    assert.equal(result.pending, true);
    const served = await handle(context(dataDir, '/bundled/healthy.jpg', 'GET', new URLSearchParams(), null, options));
    assert.equal(served.status, 200);
    assert.deepEqual(served.body, png);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('lists local bundled images without waiting for pending archives', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-backgrounds-pending-'));
  const dataDir = path.join(base, 'data');
  const bundledRoot = path.join(base, 'local');
  const cacheRoot = path.join(base, 'cache');
  await fs.mkdir(bundledRoot, { recursive: true });
  await fs.writeFile(path.join(bundledRoot, 'forest treehouse.jpg'), png);
  let fetchStarted;
  const started = new Promise(resolve => { fetchStarted = resolve; });
  const options = {
    bundledRoot,
    cacheRoot,
    archives: ['slow.zip'],
    assets: {
      'slow.zip': {
        url: 'https://example.com/slow.zip',
        sha256: '2'.repeat(64),
        bytes: 1,
        prefetch: false
      }
    },
    fetch: () => {
      fetchStarted();
      return new Promise((resolve, reject) => setTimeout(() => reject(new Error('offline')), 10));
    }
  };
  try {
    const result = await handle(context(dataDir, '/images', 'GET', new URLSearchParams(), null, options));
    assert.equal(result.pending, true);
    assert.equal(result.images.some(image => image.name === 'forest treehouse.jpg'), true);
    await started;
    await new Promise(resolve => setTimeout(resolve, 30));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
