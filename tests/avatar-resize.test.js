import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inspectAvatarInfo, resizeAvatar, resizeAvatarInfo } from '../lib/avatar-resize.js';

function fakeSharp(metadata, options = {}) {
  const calls = [];
  const pipeline = {
    metadata: async () => {
      if (options.metadataError) throw new Error('metadata failed');
      return metadata;
    },
    rotate() {
      calls.push(['rotate']);
      return pipeline;
    },
    resize(value) {
      calls.push(['resize', value]);
      return pipeline;
    },
    withMetadata(value) {
      calls.push(['withMetadata', value]);
      return pipeline;
    },
    jpeg(value) {
      calls.push(['jpeg', value]);
      return pipeline;
    },
    png(value) {
      calls.push(['png', value]);
      return pipeline;
    },
    webp(value) {
      calls.push(['webp', value]);
      return pipeline;
    },
    async toBuffer(callOptions) {
      if (options.bufferError) throw new Error('encode failed');
      if (callOptions?.resolveWithObject) {
        return {
          data: Buffer.from('resized-avatar'),
          info: callOptions.info || { width: 512, height: 722 }
        };
      }
      return Buffer.from('resized-avatar');
    }
  };
  const implementation = () => pipeline;
  implementation.calls = calls;
  return implementation;
}

test('leaves avatars within the limit untouched', async () => {
  const buffer = Buffer.from('original');
  const sharp = fakeSharp({ width: 400, height: 800, format: 'png' });
  assert.equal(await resizeAvatar(buffer, sharp), buffer);
  assert.deepEqual(sharp.calls, []);
});

test('counts EXIF orientation when checking avatar limits', async () => {
  const buffer = Buffer.from('original');
  const sharp = fakeSharp({ width: 800, height: 400, orientation: 6, format: 'jpeg' });
  assert.equal(await resizeAvatar(buffer, sharp), buffer);
  assert.deepEqual(sharp.calls, []);
});

test('downscales large avatars inside a 512 by 1024 box', async () => {
  const sharp = fakeSharp({ width: 2800, height: 3945, format: 'png' });
  const result = await resizeAvatar(Buffer.from('original'), sharp);
  assert.deepEqual(result, Buffer.from('resized-avatar'));
  assert.deepEqual(sharp.calls, [
    ['rotate'],
    ['resize', { width: 512, height: 1024, fit: 'inside', withoutEnlargement: true }],
    ['withMetadata', { orientation: 1 }],
    ['png', { compressionLevel: 9 }]
  ]);
});

test('reports the dimensions of the resized avatar', async () => {
  const sharp = fakeSharp({ width: 2800, height: 3945, format: 'png' });
  const result = await resizeAvatarInfo(Buffer.from('original'), sharp);
  assert.deepEqual(result, {
    buffer: Buffer.from('resized-avatar'),
    width: 512,
    height: 722,
    originalWidth: 2800,
    originalHeight: 3945,
    resized: true
  });
});

test('reports the view dimensions of an avatar that is left untouched', async () => {
  const buffer = Buffer.from('original');
  const result = await resizeAvatarInfo(buffer, fakeSharp({ width: 800, height: 400, orientation: 6, format: 'jpeg' }));
  assert.deepEqual(result, {
    buffer,
    width: 400,
    height: 800,
    originalWidth: 400,
    originalHeight: 800,
    resized: false
  });
});

test('inspects avatar dimensions without resizing', async () => {
  const buffer = Buffer.from('original');
  const sharp = fakeSharp({ width: 2800, height: 3945, format: 'png' });
  assert.deepEqual(await inspectAvatarInfo(buffer, sharp), {
    buffer,
    width: 2800,
    height: 3945,
    originalWidth: 2800,
    originalHeight: 3945,
    resized: false
  });
  assert.deepEqual(sharp.calls, []);
  assert.deepEqual(await inspectAvatarInfo(buffer, null), {
    buffer,
    width: null,
    height: null,
    originalWidth: null,
    originalHeight: null,
    resized: false
  });
});

test('uses JPEG for unknown avatar formats', async () => {
  const sharp = fakeSharp({ width: 900, height: 1200, format: 'gif' });
  await resizeAvatar(Buffer.from('original'), sharp);
  assert.deepEqual(sharp.calls.at(-1), ['jpeg', { quality: 90 }]);
});

test('keeps the original WebP format', async () => {
  const sharp = fakeSharp({ width: 900, height: 1200, format: 'webp' });
  await resizeAvatar(Buffer.from('original'), sharp);
  assert.deepEqual(sharp.calls.at(-1), ['webp', { quality: 90 }]);
});

test('keeps the original JPEG format', async () => {
  const sharp = fakeSharp({ width: 900, height: 1200, format: 'jpeg' });
  await resizeAvatar(Buffer.from('original'), sharp);
  assert.deepEqual(sharp.calls.at(-1), ['jpeg', { quality: 90 }]);
});

test('returns the original buffer when metadata or encoding fails', async () => {
  const buffer = Buffer.from('original');
  assert.equal(await resizeAvatar(buffer, fakeSharp({ width: 900, height: 1200, format: 'png' }, { metadataError: true })), buffer);
  assert.equal(await resizeAvatar(buffer, fakeSharp({ width: 900, height: 1200, format: 'png' }, { bufferError: true })), buffer);
});

test('returns the original buffer when sharp is unavailable', async () => {
  const buffer = Buffer.from('original');
  assert.equal(await resizeAvatar(buffer, null), buffer);
});
