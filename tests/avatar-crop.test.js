import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  avatarCoverScale,
  avatarCropImageStyle,
  avatarCropStyle,
  mapAvatarCrop,
  normalizeAvatarCrop,
  sameAvatarCrop,
  zoomAvatarCrop
} from '../public/avatar-crop.js';

test('normalizes avatar crop zoom and focus position', () => {
  assert.equal(normalizeAvatarCrop(null), null);
  assert.equal(normalizeAvatarCrop({ zoom: 1, x: 0.5, y: 0.5 }), null);
  assert.deepEqual(normalizeAvatarCrop({ zoom: 0.5, x: 0.2, y: 0.8 }), { zoom: 1, x: 0.2, y: 0.8 });
  assert.deepEqual(normalizeAvatarCrop({ zoom: 1, x: 1.5, y: -0.5 }), { zoom: 1, x: 1, y: 0 });
  assert.deepEqual(normalizeAvatarCrop({ zoom: 12 }), { zoom: 8, x: 0.5, y: 0.5 });
  assert.deepEqual(normalizeAvatarCrop({ zoom: 2, x: 5, y: -5 }), { zoom: 2, x: 1, y: 0 });
  assert.deepEqual(normalizeAvatarCrop({ zoom: 1, x: 0.25, y: 0.75 }), { zoom: 1, x: 0.25, y: 0.75 });
  assert.deepEqual(normalizeAvatarCrop({ zoom: 1.23456, x: 0.12345, y: 0.5 }), { zoom: 1.2346, x: 0.1235, y: 0.5 });
});

test('compares crops after normalization', () => {
  assert.equal(sameAvatarCrop(null, { zoom: 1, x: 0.5, y: 0.5 }), true);
  assert.equal(sameAvatarCrop(null, { zoom: 1, x: 0.5, y: 0.5004 }), true);
  assert.equal(sameAvatarCrop(null, { zoom: 1, x: 0.508, y: 0.5 }), true);
  assert.equal(sameAvatarCrop(null, { zoom: 1, x: 0.52, y: 0.5 }), false);
  assert.equal(sameAvatarCrop({ zoom: 2, x: 0.25, y: 0.75 }, { zoom: 2, x: 0.25, y: 0.75 }), true);
  assert.equal(sameAvatarCrop({ zoom: 2, x: 0.25, y: 0.75 }, { zoom: 2, x: 0.25, y: 0.7 }), false);
  assert.equal(sameAvatarCrop(null, { zoom: 2 }), false);
});

test('builds an object position and scale from the crop', () => {
  assert.equal(avatarCropStyle(null), null);
  assert.deepEqual(avatarCropStyle({ zoom: 2, x: 0.25, y: 0.75 }), {
    objectPosition: '25% 75%',
    transform: 'scale(2)',
    transformOrigin: '25% 75%'
  });
  assert.deepEqual(avatarCropStyle({ zoom: 1, x: 0.5, y: 0.25 }), {
    objectPosition: '50% 25%',
    transform: 'scale(1)',
    transformOrigin: '50% 25%'
  });
});

test('applies the crop to the character avatar and extension portraits', () => {
  const character = { avatarUrl: '/api/characters/iris/avatar?v=2', avatarCrop: { zoom: 2, x: 0.25, y: 0.75 } };
  assert.deepEqual(avatarCropImageStyle(character), {
    objectPosition: '25% 75%',
    transform: 'scale(2)',
    transformOrigin: '25% 75%'
  });
  assert.deepEqual(avatarCropImageStyle(character, '/api/characters/iris/emotions/happy.png'), {
    objectPosition: '25% 75%',
    transform: 'scale(2)',
    transformOrigin: '25% 75%'
  });
  assert.equal(avatarCropImageStyle({ avatarUrl: character.avatarUrl, avatarCrop: null }), null);
  assert.equal(avatarCropImageStyle(null), null);
});

test('derives the cover size from the image aspect ratio', () => {
  assert.deepEqual(avatarCoverScale(512, 512), { x: 1, y: 1 });
  assert.deepEqual(avatarCoverScale(1024, 512), { x: 2, y: 1 });
  assert.deepEqual(avatarCoverScale(256, 1024), { x: 1, y: 4 });
  assert.deepEqual(avatarCoverScale(0, 0), { x: 1, y: 1 });
});

test('maps a crop onto a differently shaped image', () => {
  const square = { width: 512, height: 512 };
  const tall = { width: 512, height: 1024 };
  const wide = { width: 1024, height: 512 };

  assert.equal(mapAvatarCrop(null, square, tall), null);
  assert.deepEqual(mapAvatarCrop({ zoom: 2, x: 0.25, y: 0.75 }, square, { width: 128, height: 128 }), { zoom: 2, x: 0.25, y: 0.75 });
  assert.deepEqual(mapAvatarCrop({ zoom: 2, x: 0.25, y: 0.75 }, null, tall), { zoom: 2, x: 0.25, y: 0.75 });
  assert.deepEqual(mapAvatarCrop({ zoom: 2, x: 0.25, y: 0.75 }, { width: 0, height: 0 }, tall), { zoom: 2, x: 0.25, y: 0.75 });

  assert.deepEqual(mapAvatarCrop({ zoom: 2, x: 0.3, y: 0.6 }, square, tall), { zoom: 2, x: 0.3, y: 0.5333 });
  assert.deepEqual(mapAvatarCrop({ zoom: 1, x: 0.2, y: 0.5 }, wide, square), null);
  assert.deepEqual(mapAvatarCrop({ zoom: 2, x: 0.9, y: 0.9 }, wide, square), { zoom: 2, x: 1, y: 0.9 });

  const crop = { zoom: 2, x: 0.3, y: 0.6 };
  const mapped = mapAvatarCrop(crop, square, tall);
  assert.equal(sameAvatarCrop(mapAvatarCrop(mapped, tall, square), crop), true);
});

test('zooms around the cursor and keeps the point in place', () => {
  const square = { x: 1, y: 1 };
  assert.deepEqual(zoomAvatarCrop(null, 2, 0.5, 0.5, square), { zoom: 2, x: 0.5, y: 0.5 });
  assert.deepEqual(zoomAvatarCrop({ zoom: 1, x: 0.5, y: 0.5 }, 2, 0.25, 0.5, square), { zoom: 2, x: 0.25, y: 0.5 });
  assert.deepEqual(zoomAvatarCrop({ zoom: 2, x: 0.5, y: 0.5 }, 4, 0.5, 0.5, square), { zoom: 8, x: 0.5, y: 0.5 });
  assert.equal(zoomAvatarCrop({ zoom: 4, x: 0.5, y: 0.5 }, 0.1, 0.5, 0.5, square), null);

  const portrait = { x: 1, y: 4 };
  assert.deepEqual(zoomAvatarCrop({ zoom: 1, x: 0.5, y: 0.8 }, 2, 0.5, 0.8, portrait), { zoom: 2, x: 0.5, y: 0.8 });

  const squareZoomed = zoomAvatarCrop(null, 2, 0.25, 0.25, square);
  assert.deepEqual(squareZoomed, { zoom: 2, x: 0.25, y: 0.25 });
  assert.equal(zoomAvatarCrop(squareZoomed, 0.5, 0.25, 0.25, square), null);

  const portraitZoomed = zoomAvatarCrop(null, 2, 0.5, 0.8, portrait);
  assert.equal(sameAvatarCrop(zoomAvatarCrop(portraitZoomed, 0.5, 0.5, 0.8, portrait), null), true);
});
