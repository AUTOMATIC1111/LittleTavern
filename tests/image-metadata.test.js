import { textMessageFixture } from './support/message-fixtures.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-image-metadata-'));
process.env.TAVERN_STORAGE = root;
const metadata = await import('../lib/image-metadata.js');

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('collects remote image urls from chat messages', () => {
  const urls = metadata.collectImageUrls([
    textMessageFixture('Look ![one](https://example.com/one.png) and ![two](//example.com/two.png)', {}),
    textMessageFixture('<img src="https://example.com/html.png" style="border-radius: 5px;">', {}),
    textMessageFixture('![three](https://example.com/three.png "Title")', {}),
    textMessageFixture('![local](/image.png) ![unsafe](javascript:alert(1))', {})
  ]);
  assert.deepEqual(urls.sort(), [
    'https://example.com/html.png',
    'https://example.com/one.png',
    'https://example.com/three.png',
    'https://example.com/two.png'
  ]);
});

test('stores image dimensions once and returns them by url', async () => {
  const added = await metadata.rememberImageMetadataBatch([
    { url: 'https://example.com/one.png', width: 640, height: 480 },
    { url: 'https://example.com/one.png', width: 100, height: 100 },
    { url: 'not a url', width: 10, height: 10 }
  ]);
  assert.deepEqual(added, {
    'https://example.com/one.png': { width: 640, height: 480 }
  });

  await metadata.rememberImageMetadata('https://example.com/one.png', { width: 1, height: 1 });
  const found = await metadata.imageMetadataForUrls([
    'https://example.com/one.png',
    '//example.com/two.png'
  ]);
  assert.deepEqual(found, {
    'https://example.com/one.png': { width: 640, height: 480 }
  });
});

test('persists the index and includes it for chat messages', async () => {
  await metadata.rememberImageMetadata('https://example.com/two.png', { width: 320, height: 200 });
  const text = await fs.readFile(path.join(root, 'image-metadata.json'), 'utf8');
  assert.deepEqual(JSON.parse(text), {
    images: {
      'https://example.com/one.png': { width: 640, height: 480 },
      'https://example.com/two.png': { width: 320, height: 200 }
    }
  });

  const found = await metadata.imageMetadataForChat([
    textMessageFixture('![two](https://example.com/two.png)', {})
  ]);
  assert.deepEqual(found, {
    'https://example.com/two.png': { width: 320, height: 200 }
  });
});
