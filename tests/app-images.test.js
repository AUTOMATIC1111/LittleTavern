import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, jsonResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { on } from '../public/extension-core/events.js';
import { bindApp } from '../public/extension-core/services.js';
import { api } from '../public/api.js';

function imageResponse(id) {
  return {
    image: {
      id,
      path: `/images/${id}`,
      mime: 'image/png',
      width: 4,
      height: 5
    }
  };
}

function imageBytes() {
  return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'image/png' } });
}

test('attaches and removes a message image while updating stored records', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => imageResponse('img-1'));
  env.route('GET', '/api/characters/iris/images/img-1', imageBytes);
  env.route('DELETE', '/api/characters/iris/images/img-1', () => ({ ok: true }));

  const harness = createAppHarness({ environment: env, mount: false });
  const events = [];
  const unsubscribe = on('messagesChanged', event => events.push(event.source));
  try {
    const app = prepareChat(harness);
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Look.', extra: {} }];

    const record = await app.extensionAttachImage(0, {
      base64: 'AAECAw==',
      mime: 'image/png',
      width: 4,
      height: 5,
      prompt: 'A rainy street at night',
      profile: 'noir'
    });

    assert.equal(record.id, 'img-1');
    assert.equal(record.mime, 'image/png');
    assert.equal(record.width, 4);
    assert.equal(record.height, 5);
    assert.equal(record.prompt, 'A rainy street at night');
    assert.equal(record.profile, 'noir');
    assert.equal(app.messages[0].extra.images.length, 1);
    assert.equal(app.messages[0].extra.images[0].id, 'img-1');
    assert.equal(app.messages[0].extra.images[0].path, record.path);
    assert.equal(app.messages[0].extra.images[0].prompt, 'A rainy street at night');
    assert.equal(app.messages[0].extra.images[0].profile, 'noir');
    assert.equal(app.serverImages.has('img-1'), true);
    assert.equal(app.persistedImages.has('img-1'), true);
    assert.match(app.messageImageSrc(record), /^data:image\/png;base64,/);

    const upload = harness.request('POST', '/api/characters/iris/images');
    assert.ok(upload);
    assert.equal(upload.headers['Content-Type'], 'image/png');

    await app.extensionRemoveImage(0, 'img-1');

    assert.equal(app.messages[0].extra.images, undefined);
    assert.equal(app.serverImages.has('img-1'), false);
    assert.equal(app.persistedImages.has('img-1'), false);
    assert.ok(harness.request('DELETE', '/api/characters/iris/images/img-1'));
    assert.match(app.messageImageSrc(record), /^data:image\/png;base64,/);
    assert.deepEqual(events, ['image-add', 'image-remove']);
  } finally {
    unsubscribe();
    await harness.dispose();
  }
});

test('restores a cached image after the chat record loses it', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => imageResponse('img-restore'));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Look.', extra: {} }];
    const record = await app.extensionAttachImage(0, { base64: 'AAECAw==', mime: 'image/png' });

    app.persistedImages = new Map();
    app.serverImages = new Set();
    await app.reconcileChatImages(app.messages);

    const uploads = harness.requests('POST', '/api/characters/iris/images');
    assert.equal(uploads.length, 2);
    assert.equal(uploads[1].headers['X-Image-Id'], record.id);
    assert.equal(app.serverImages.has(record.id), true);
    assert.equal(app.persistedImages.has(record.id), true);
  } finally {
    await harness.dispose();
  }
});

test('rolls back an attached image when saving fails', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env, { save: () => jsonResponse({ error: 'disk full' }, { status: 500 }) });
  env.route('POST', '/api/characters/iris/images', () => imageResponse('img-fail'));
  env.route('DELETE', '/api/characters/iris/images/img-fail', () => ({ ok: true }));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    const original = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Look.', extra: {} }];
    app.messages = original;

    await assert.rejects(
      app.extensionAttachImage(0, { base64: 'AAECAw==', mime: 'image/png' }),
      /disk full/
    );

    assert.deepEqual(app.messages.map(message => message.mes), ['Look.']);
    assert.equal(app.messages[0].extra.images, undefined);
    assert.equal(app.chatRevision, 'r1');
    assert.equal(app.serverImages.has('img-fail'), false);
    assert.ok(harness.request('DELETE', '/api/characters/iris/images/img-fail'));
    const toast = app.activeToasts.find(item => item.type === 'error');
    assert.equal(toast, undefined);
  } finally {
    await harness.dispose();
  }
});

test('keeps a removed image when saving conflicts', async () => {
  const env = createBrowserEnvironment();
  const saved = [];
  chatRoutes(env, {
    save: request => {
      saved.push(request.json);
      return jsonResponse({ error: 'Revision conflict' }, { status: 409 });
    }
  });

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    const record = { id: 'img-conflict', path: '/images/img-conflict' };
    app.messages = [{
      name: 'Iris',
      is_user: false,
      is_system: false,
      mes: 'Look.',
      extra: { images: [record] }
    }];
    app.persistedImages = new Map([[record.id, record]]);
    app.serverImages = new Set([record.id]);

    await assert.rejects(app.extensionRemoveImage(0, record.id), /Revision conflict/);

    assert.ok(app.chatConflict);
    assert.equal(app.messages[0].extra.images, undefined);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].messages[0].extra.images, undefined);
  } finally {
    await harness.dispose();
  }
});

test('caches and deletes an image removed from the chat, even if deletion fails', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/characters/iris/images/img-delete', imageBytes);
  env.route('DELETE', '/api/characters/iris/images/img-delete', () => jsonResponse({ error: 'locked' }, { status: 500 }));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    const record = { id: 'img-delete', path: '/images/img-delete' };
    app.messages = [{ name: 'Iris', is_user: false, is_system: false, mes: 'Gone.', extra: {} }];
    app.persistedImages = new Map([[record.id, record]]);
    app.serverImages = new Set([record.id]);

    const originalError = console.error;
    console.error = () => {};
    try {
      await app.reconcileChatImages(app.messages);
    } finally {
      console.error = originalError;
    }

    assert.ok(harness.request('GET', '/api/characters/iris/images/img-delete'));
    assert.ok(harness.request('DELETE', '/api/characters/iris/images/img-delete'));
    assert.equal(app.persistedImages.has(record.id), false);
    assert.equal(app.serverImages.has(record.id), false);
    assert.match(app.messageImageSrc(record), /^data:image\/png;base64,/);
  } finally {
    await harness.dispose();
  }
});

test('toggles the fullsize and model visibility flags on a message image', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    const record = { id: 'img-size', path: '/images/img-size' };
    app.messages = [{
      name: 'Iris',
      is_user: false,
      is_system: false,
      mes: 'Look.',
      extra: { images: [record] }
    }];

    await app.extensionSetImageFullsize(0, record.id, true, { source: 'image-fullsize' });
    assert.equal(app.messages[0].extra.images[0].fullsize, true);

    await app.extensionSetImageFullsize(0, record.id, false, { source: 'image-fullsize' });
    assert.equal(app.messages[0].extra.images[0].fullsize, undefined);

    await app.extensionSetImageModelVisible(0, record.id, true, { source: 'image-model-visible' });
    assert.equal(app.messages[0].extra.images[0].modelVisible, true);

    await app.extensionSetImageModelVisible(0, record.id, false, { source: 'image-model-visible' });
    assert.equal(app.messages[0].extra.images[0].modelVisible, undefined);
  } finally {
    await harness.dispose();
  }
});

test('rejects an image upload when the character is missing', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = null;
    await assert.rejects(
      app.extensionAttachImage(0, { base64: 'AAECAw==', mime: 'image/png' }),
      /No chat is open/
    );
  } finally {
    await harness.dispose();
  }
});

test('stages a character avatar through the extension API', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    app.characterEditOriginal = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    app.characterEditForm = { name: 'Iris', alternate_greetings: [], persona_fields: [] };
    const url = api.characters.stageAvatar(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    assert.ok(url);
    assert.ok(app.avatarPendingFile);
    assert.equal(app.avatarPendingUrl, url);
    assert.equal(app.characterEditDirty, true);
  } finally {
    await harness.dispose();
  }
});

test('sets a character avatar through the extension API', async () => {
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/characters/iris/avatar', () => ({
    hasAvatar: true,
    avatarUrl: '/api/characters/iris/avatar?v=2'
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    const avatar = await api.characters.setAvatar('iris', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    assert.deepEqual(avatar, { hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=2' });
    assert.equal(app.selectedCharacter.hasAvatar, true);
    assert.equal(app.selectedCharacter.avatarUrl, '/api/characters/iris/avatar?v=2');
    assert.equal(env.requests.at(-1).method, 'PUT');
    assert.equal(env.requests.at(-1).path, '/api/characters/iris/avatar');
  } finally {
    await harness.dispose();
  }
});
