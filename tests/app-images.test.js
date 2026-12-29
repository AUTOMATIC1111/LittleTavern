import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { createBrowserEnvironment, jsonResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { characterFormFromCard, cloneCharacterGreetings } from '../public/forms.js';
import { activeSwipeOf, messageDisplayText, messageIsUser } from '../public/message-view.js';
import { messageFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';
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
    app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Look.')] }] }] })];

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
    const storedImages = activeSwipeOf(app.messages[0]).images;
    assert.equal(storedImages.length, 1);
    assert.equal(storedImages[0].id, 'img-1');
    assert.equal(storedImages[0].path, record.path);
    assert.equal(storedImages[0].prompt, 'A rainy street at night');
    assert.equal(storedImages[0].profile, 'noir');
    assert.equal(app.serverImages.has('img-1'), true);
    assert.equal(app.persistedImages.has('img-1'), true);
    assert.match(app.messageImageSrc(record), /^data:image\/png;base64,/);

    const upload = harness.request('POST', '/api/characters/iris/images');
    assert.ok(upload);
    assert.equal(upload.headers['Content-Type'], 'image/png');

    await app.extensionRemoveImage(0, 'img-1');

    assert.equal(activeSwipeOf(app.messages[0]).images, undefined);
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

test('uploads group chat images under the owner character', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/alice/images', () => imageResponse('img-group'));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.selectedChat = {
      characterId: 'bob',
      characterName: 'Bob',
      name: 'tavern',
      groupSource: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    };

    const record = await app.uploadMessageImage({ base64: 'AAECAw==', mime: 'image/png', width: 4, height: 5 });

    assert.equal(record.id, 'img-group');
    assert.equal(app.chatImageCharacterId(), 'alice');
    const upload = harness.request('POST', '/api/characters/alice/images');
    assert.ok(upload);
    assert.equal(harness.requests('POST', '/api/characters/bob/images').length, 0);
  } finally {
    await harness.dispose();
  }
});

test('configures the image attach button through action button settings', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.messages = [userMessageFixture('Hi.', { name: 'Master' })];

    assert.equal(app.composerActionEntries.some(item => item.id === 'core.attach-image'), true);
    assert.equal(app.composerActionEntries.some(item => item.id === 'core.regenerate'), false);

    const attach = app.settingsActionButtonCatalog.find(item => item.id === 'core.attach-image');
    assert.ok(attach);
    assert.deepEqual(app.actionButtonPlacementOptions(attach).map(option => option.id), ['chatbox', 'hidden']);

    app.uiSettings = {
      ...app.uiSettings,
      actionButtons: { order: ['core.attach-image'], placements: { 'core.attach-image': 'hidden' } }
    };
    assert.equal(app.composerActionEntries.some(item => item.id === 'core.attach-image'), false);
  } finally {
    await harness.dispose();
  }
});

test('attaches composer images to the sent user message', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => imageResponse('img-composer'));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    let replied = false;
    app.generateReply = async () => { replied = true; };
    app.addComposerImages([new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })]);

    assert.equal(app.draftImages.length, 1);
    assert.match(app.draftImages[0].previewUrl, /^blob:/);
    assert.equal(app.messages.length, 0);

    await app.sendMessage();

    assert.equal(replied, true);
    assert.equal(app.draftImages.length, 0);
    assert.equal(app.messages.length, 1);
    assert.equal(messageIsUser(app.messages[0]), true);
    assert.equal(messageDisplayText(app.messages[0]), '');
    assert.equal(app.messages[0].attachments.images.length, 1);
    assert.equal(app.messages[0].attachments.images[0].id, 'img-composer');
    assert.equal(app.messages[0].attachments.images[0].modelVisible, true);
    assert.equal(app.serverImages.has('img-composer'), true);
    assert.equal(harness.requests('POST', '/api/characters/iris/images').length, 1);
  } finally {
    await harness.dispose();
  }
});

test('ignores unsupported composer files and removes image drafts', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.addComposerImages([new File(['plain'], 'notes.txt', { type: 'text/plain' })]);
    assert.equal(app.draftImages.length, 0);
    assert.ok(app.activeToasts.some(toast => toast.title === 'Unsupported file'));

    app.addComposerImages([
      new File([new Uint8Array([1])], 'one.png', { type: 'image/png' }),
      new File([new Uint8Array([2])], 'two.webp', { type: 'image/webp' })
    ]);
    assert.equal(app.draftImages.length, 2);

    app.removeComposerImage(0);
    assert.equal(app.draftImages.length, 1);
    assert.equal(app.draftImages[0].name, 'two.webp');
  } finally {
    await harness.dispose();
  }
});

test('stages a dropped image as the character avatar', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    const image = new File([new Uint8Array([1, 2, 3])], 'portrait.png', { type: 'image/png' });
    const avatarEvent = { target: { closest: selector => (selector === '.avatar-editor' ? {} : null) } };

    assert.equal(app.handleAvatarImageDrop([image], avatarEvent), true);
    assert.equal(app.avatarPendingFile, image);
    assert.equal(app.avatarPendingUrl.startsWith('blob:'), true);

    const elsewhere = { target: { closest: () => null } };
    assert.equal(app.handleAvatarImageDrop([image], elsewhere), false);
    assert.equal(app.handleAvatarImageDrop([new File(['plain'], 'notes.txt', { type: 'text/plain' })], avatarEvent), false);
  } finally {
    await harness.dispose();
  }
});

test('keeps composer image drafts when uploading fails', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('POST', '/api/characters/iris/images', () => jsonResponse({ error: 'disk full' }, { status: 500 }));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.addComposerImages([new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' })]);
    app.draftMessage = 'Look at this';

    await app.sendMessage();

    assert.equal(app.messages.length, 0);
    assert.equal(app.draftMessage, 'Look at this');
    assert.equal(app.draftImages.length, 1);
    assert.equal(app.chatRequestError.title, 'Image upload failed');
  } finally {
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
    app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Look.')] }] }] })];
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
    const original = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Look.')] }] }] })];
    app.messages = original;

    await assert.rejects(
      app.extensionAttachImage(0, { base64: 'AAECAw==', mime: 'image/png' }),
      /disk full/
    );

    assert.deepEqual(app.messages.map(messageDisplayText), ['Look.']);
    assert.equal(activeSwipeOf(app.messages[0]).images, undefined);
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
    app.messages = [messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('Look.')] }],
        images: [record]
      }]
    })];
    app.persistedImages = new Map([[record.id, record]]);
    app.serverImages = new Set([record.id]);

    await assert.rejects(app.extensionRemoveImage(0, record.id), /Revision conflict/);

    assert.ok(app.chatConflict);
    assert.equal(activeSwipeOf(app.messages[0]).images, undefined);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].messages[0].swipes[0].images, undefined);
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
    app.messages = [messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Gone.')] }] }] })];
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
    app.messages = [messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('Look.')] }],
        images: [record]
      }]
    })];

    await app.extensionSetImageFullsize(0, record.id, true, { source: 'image-fullsize' });
    assert.equal(activeSwipeOf(app.messages[0]).images[0].fullsize, true);

    await app.extensionSetImageFullsize(0, record.id, false, { source: 'image-fullsize' });
    assert.equal(activeSwipeOf(app.messages[0]).images[0].fullsize, undefined);

    await app.extensionSetImageModelVisible(0, record.id, true, { source: 'image-model-visible' });
    assert.equal(activeSwipeOf(app.messages[0]).images[0].modelVisible, true);

    await app.extensionSetImageModelVisible(0, record.id, false, { source: 'image-model-visible' });
    assert.equal(activeSwipeOf(app.messages[0]).images[0].modelVisible, undefined);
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
    app.characterEditOriginal = { name: 'Iris', greetings: [{ text: '', images: [] }], persona_fields: [] };
    app.characterEditForm = { name: 'Iris', greetings: [{ text: '', images: [] }], persona_fields: [] };
    app.characterAvatarCrop = { zoom: 2, x: 0.25, y: 0.5 };
    const url = api.characters.stageAvatar(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    assert.ok(url);
    assert.ok(app.avatarPendingFile);
    assert.equal(app.avatarPendingUrl, url);
    assert.equal(app.characterEditDirty, true);
    assert.equal(app.characterAvatarCrop, null);
  } finally {
    await harness.dispose();
  }
});

test('tracks avatar crop changes as draft edits', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    app.characterEditOriginal = { name: 'Iris', greetings: [{ text: '', images: [] }], persona_fields: [] };
    app.characterEditForm = { name: 'Iris', greetings: [{ text: '', images: [] }], persona_fields: [] };
    app.characterAvatarCropOriginal = null;

    app.setCharacterAvatarCrop({ zoom: 2, x: 0.25, y: 0.5 });
    assert.deepEqual(app.characterAvatarCrop, { zoom: 2, x: 0.25, y: 0.5 });
    assert.equal(app.characterEditDirty, true);
    assert.equal(app.avatarEditorChanged, true);

    app.setCharacterAvatarCrop({ zoom: 1, x: 0.5, y: 0.5 });
    assert.equal(app.characterAvatarCrop, null);
    assert.equal(app.characterEditDirty, false);
    assert.equal(app.avatarEditorChanged, false);
  } finally {
    await harness.dispose();
  }
});

function avatarBox() {
  return {
    clientWidth: 128,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 128, height: 128 }),
    querySelector: () => ({ naturalWidth: 512, naturalHeight: 512 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
    releasePointerCapture() {}
  };
}

test('pans and zooms the avatar crop with pointer gestures', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { ...app.selectedCharacter, hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=1' };
    app.characterAvatarCrop = { zoom: 2, x: 0.5, y: 0.5 };
    const box = avatarBox();
    const unloaded = { ...avatarBox(), querySelector: () => ({ naturalWidth: 0, naturalHeight: 0 }) };

    app.avatarCropPointerDown({ pointerId: 9, pointerType: 'mouse', button: 0, clientX: 64, clientY: 64, currentTarget: unloaded, preventDefault() {} });
    assert.equal(app.avatarDrag, null);
    app.avatarCropWheel({ deltaY: -100, deltaMode: 0, clientX: 64, clientY: 64, currentTarget: unloaded, preventDefault() {} });
    assert.deepEqual(app.characterAvatarCrop, { zoom: 2, x: 0.5, y: 0.5 });

    app.avatarCropPointerDown({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 64, clientY: 64, currentTarget: box, preventDefault() {} });
    app.avatarCropPointerMove({ pointerId: 1, clientX: 74, clientY: 64 });
    assert.deepEqual(app.characterAvatarCrop, { zoom: 2, x: 0.4219, y: 0.5 });

    app.avatarCropPointerDrop({ pointerId: 1 });
    assert.equal(app.avatarDrag, null);

    app.avatarCropPointerDown({ pointerId: 2, pointerType: 'mouse', button: 0, clientX: 64, clientY: 64, currentTarget: box, preventDefault() {} });
    app.avatarCropPointerUp({ pointerId: 2, currentTarget: box });
    assert.equal(app.avatarDrag, null);
    assert.equal(app.avatarCropSuppressClick, false);

    app.avatarCropWheel({ deltaY: -100, deltaMode: 0, clientX: 64, clientY: 64, currentTarget: box, preventDefault() {} });
    assert.ok(app.characterAvatarCrop.zoom > 2);
  } finally {
    await harness.dispose();
  }
});

test('pinches the avatar crop with two touch pointers', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { ...app.selectedCharacter, hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=1' };
    app.characterAvatarCrop = { zoom: 2, x: 0.5, y: 0.5 };
    const box = avatarBox();

    app.avatarCropPointerDown({ pointerId: 1, pointerType: 'touch', button: 0, clientX: 40, clientY: 64, currentTarget: box });
    app.avatarCropPointerDown({ pointerId: 2, pointerType: 'touch', button: 0, clientX: 88, clientY: 64, currentTarget: box });
    assert.equal(app.avatarPinch.firstId, 1);
    assert.equal(app.avatarDrag, null);

    app.avatarCropPointerMove({ pointerId: 2, clientX: 104, clientY: 64 });
    assert.equal(app.characterAvatarCrop.zoom, 2.6667);
    assert.equal(app.characterAvatarCrop.x, 0.4625);

    app.avatarCropPointerUp({ pointerId: 2, currentTarget: box });
    assert.equal(app.avatarPinch, null);
    assert.equal(app.avatarDrag.pointerId, 1);
    assert.equal(app.avatarCropSuppressClick, true);

    const before = app.characterAvatarCrop.x;
    app.avatarCropPointerMove({ pointerId: 1, clientX: 30, clientY: 64 });
    assert.ok(app.characterAvatarCrop.x > before);

    app.avatarCropPointerUp({ pointerId: 1, currentTarget: box });
    assert.equal(app.avatarDrag, null);
  } finally {
    await harness.dispose();
  }
});

test('clears the avatar crop immediately when switching characters', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/bob/chats', () => ({ chats: [] }));
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    app.characterEditId = 'iris';
    app.characterAvatarCrop = { zoom: 3, x: 0.2, y: 0.8 };
    app.characterAvatarCropOriginal = { zoom: 3, x: 0.2, y: 0.8 };
    app.avatarDrag = { pointerId: 1 };
    app.avatarPinch = { firstId: 1 };

    await app.selectCharacter(
      { id: 'bob', name: 'Bob', hasAvatar: true, avatarUrl: '/api/characters/bob/avatar?v=1', avatarCrop: { zoom: 2.5, x: 0.1, y: 0.9 } },
      false,
      { keepEmpty: true }
    );

    assert.equal(app.selectedCharacter.id, 'bob');
    assert.deepEqual(app.characterAvatarCrop, { zoom: 2.5, x: 0.1, y: 0.9 });
    assert.deepEqual(app.characterAvatarCropOriginal, { zoom: 2.5, x: 0.1, y: 0.9 });
    assert.equal(app.avatarDrag, null);
    assert.equal(app.avatarPinch, null);
  } finally {
    await harness.dispose();
  }
});

test('sends the avatar crop with the saved character card', async () => {
  const env = createBrowserEnvironment();
  const bodies = [];
  env.route('PUT', '/api/characters/iris', request => {
    bodies.push(request.json);
    return {
      character: {
        id: 'iris',
        name: 'Iris',
        hasAvatar: true,
        avatarUrl: '/api/characters/iris/avatar?v=1',
        avatarCrop: request.json.avatar_crop
      }
    };
  });
  env.route('DELETE', '/api/characters/iris/avatar', () => ({ hasAvatar: false, avatarUrl: null }));
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=1' }],
    personas: [],
    total: 1,
    allTotal: 1,
    pageCount: 1,
    page: 1
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    app.selectedCharacter = { ...app.selectedCharacter, hasAvatar: true, avatarUrl: '/api/characters/iris/avatar?v=1' };
    const form = characterFormFromCard({ name: 'Iris' });
    app.characterEditOriginal = { ...form, greetings: cloneCharacterGreetings(form.greetings), persona_fields: [...form.persona_fields] };
    app.characterEditForm = { ...form, greetings: cloneCharacterGreetings(form.greetings), persona_fields: [...form.persona_fields] };
    app.characterAvatarCrop = { zoom: 2, x: 0.25, y: 0.5 };
    app.characterAvatarCropOriginal = { zoom: 2, x: 0.25, y: 0.5 };

    await app.saveCharacterEditor();
    assert.deepEqual(bodies[0].avatar_crop, { zoom: 2, x: 0.25, y: 0.5 });
    assert.equal(app.characterEditError, '');

    app.requestAvatarRemoval();
    await app.saveCharacterEditor();
    assert.equal(bodies[1].avatar_crop, null);
  } finally {
    await harness.dispose();
  }
});

test('maps an avatar crop onto a differently shaped avatar override', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  bindApp(harness.app);
  try {
    const app = prepareChat(harness);
    const avatarUrl = '/api/characters/iris/avatar?v=1';
    const spriteUrl = '/api/extensions/emotions/image?character=iris&label=joy&v=3';
    app.imageSizes = {
      [avatarUrl]: { width: 512, height: 512 },
      [spriteUrl]: { width: 512, height: 1024 }
    };
    const entity = { avatarUrl, avatarCrop: { zoom: 2, x: 0.3, y: 0.6 } };

    assert.deepEqual(app.avatarImageStyle(entity), {
      objectPosition: '30% 60%',
      transform: 'scale(2)',
      transformOrigin: '30% 60%'
    });
    assert.deepEqual(app.avatarImageStyle(entity, spriteUrl), {
      objectPosition: '30% 53.33%',
      transform: 'scale(2)',
      transformOrigin: '30% 53.33%'
    });
    assert.equal(app.avatarImageStyle({ avatarUrl, avatarCrop: null }, spriteUrl), null);

    app.rememberImageSize({ currentTarget: { getAttribute: () => '/sprite.png', naturalWidth: 256, naturalHeight: 512 } });
    assert.deepEqual(app.imageSizes['/sprite.png'], { width: 256, height: 512 });

    const resampledAttributes = {
      src: 'blob:resampled',
      'data-image-source': '/sprite.png',
      'data-image-source-width': '1024',
      'data-image-source-height': '2048'
    };
    app.imageSizes = {};
    app.rememberImageSize({
      currentTarget: {
        getAttribute: name => resampledAttributes[name] ?? null,
        naturalWidth: 256,
        naturalHeight: 512
      }
    });
    assert.equal(app.imageSizes['blob:resampled'], undefined);
    assert.deepEqual(app.imageSizes['/sprite.png'], { width: 1024, height: 2048 });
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
