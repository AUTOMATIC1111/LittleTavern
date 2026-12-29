import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { characterFormFromCard, cloneCharacterGreetings } from '../public/forms.js';
import { handleAssetImageAction } from '../public/asset-image-actions.js';
import { messageFixture, roundFixture, swipeFixture, textSegment } from './support/message-fixtures.js';

function prepareEditor(app) {
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  app.characterCard = { id: 'iris', name: 'Iris', first_mes: 'Hello.', alternate_greetings: [] };
  const form = characterFormFromCard(app.characterCard);
  app.characterEditForm = {
    ...form,
    greetings: cloneCharacterGreetings(form.greetings),
    persona_fields: [...form.persona_fields]
  };
  app.characterEditOriginal = {
    ...form,
    greetings: cloneCharacterGreetings(form.greetings),
    persona_fields: [...form.persona_fields]
  };
  app.characterGreetingIndex = 0;
}

function greetingRecordFixture(id) {
  return { id, path: `/images/${id}.png`, mime: 'image/png', modelVisible: true };
}

test('stages greeting images with flags and uploads them on character save', async () => {
  const env = createBrowserEnvironment();
  const updates = [];
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-greet', path: '/images/img-greet.png', mime: 'image/png' }
  }));
  env.route('PUT', '/api/characters/iris', request => {
    updates.push(request.json);
    return {
      character: {
        id: 'iris',
        name: 'Iris',
        first_mes: 'Hello.',
        alternate_greetings: [],
        greeting_images: request.json.greeting_images,
        extensions: {}
      }
    };
  });
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'iris', name: 'Iris', hasCard: true, hasAvatar: false, avatarUrl: null }],
    personas: [],
    total: 1,
    allTotal: 1,
    pageCount: 1,
    page: 1
  }));

  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.visionSupported = true;
    app.visionSupportLoaded = true;

    app.addGreetingImages([new File([new Uint8Array([1, 2, 3])], 'greeting.png', { type: 'image/png' })]);
    const staged = app.selectedGreetingImages;
    const stagedId = staged[0].id;
    assert.equal(staged.length, 1);
    assert.equal(staged[0].modelVisible, true);
    assert.match(app.greetingImageSrc(staged[0]), /^blob:/);
    assert.equal(harness.requests('POST', '/api/characters/iris/images').length, 0);

    app.toggleGreetingImageFullsize(0, staged[0].id);
    assert.equal(app.selectedGreetingImages[0].fullsize, true);
    app.toggleGreetingImageModelVisible(0, staged[0].id);
    assert.equal(app.selectedGreetingImages[0].modelVisible, undefined);
    app.toggleGreetingImageModelVisible(0, staged[0].id);
    assert.equal(app.selectedGreetingImages[0].modelVisible, true);

    await app.saveCharacterEditor();
    assert.equal(app.characterEditError, '');
    assert.equal(harness.requests('POST', '/api/characters/iris/images').length, 1);
    assert.equal(updates[0].first_mes, 'Hello.');
    assert.deepEqual(updates[0].alternate_greetings, []);
    assert.equal('greetings' in updates[0], false);
    assert.deepEqual(updates[0].greeting_images, [[{
      id: 'img-greet',
      path: '/images/img-greet.png',
      mime: 'image/png',
      modelVisible: true,
      fullsize: true,
      assetUri: 'embeded://assets/other/image/greeting.png'
    }]]);
    assert.equal(app.greetingImageStaging.previewUrl(stagedId), '');
    assert.equal(app.characterEditForm.greetings[0].images[0].id, 'img-greet');
    assert.equal(app.characterEditForm.greetings[0].images[0].fullsize, true);
  } finally {
    await harness.dispose();
  }
});

test('rolls back uploaded greeting images when character save fails', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  env.route('POST', '/api/characters/iris/images', () => ({
    image: { id: 'img-failed', path: '/images/img-failed.png', mime: 'image/png' }
  }));
  env.route('PUT', '/api/characters/iris', () => env.json({ error: 'disk full' }, { status: 500 }));
  env.route('DELETE', '/api/characters/iris/images/img-failed', () => ({ ok: true }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.visionSupported = true;
    app.visionSupportLoaded = true;
    app.addGreetingImages([new File([new Uint8Array([1, 2, 3])], 'retry.png', { type: 'image/png' })]);
    const stagedId = app.selectedGreetingImages[0].id;

    await app.saveCharacterEditor();
    assert.notEqual(app.characterEditError, '');
    assert.equal(harness.requests('DELETE', '/api/characters/iris/images/img-failed').length, 1);
    assert.match(app.greetingImageStaging.previewUrl(stagedId), /^blob:/);
    assert.equal(app.characterEditForm.greetings[0].images[0].id, stagedId);
  } finally {
    await harness.dispose();
  }
});

test('inserts an inline markdown reference and hides the image from the trailing strip', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.visionSupported = true;
    app.visionSupportLoaded = true;
    app.characterEditForm.greetings = [{
      text: 'Before.\n\nAfter.',
      images: [{ ...greetingRecordFixture('abc'), assetUri: 'embeded://assets/other/image/abc.png' }]
    }];
    app.characterGreetingEditing = true;
    app.$refs.greetingEditInput = { selectionStart: 9, selectionEnd: 9 };

    assert.equal(app.selectedTrailingGreetingImages.length, 1);
    app.inlineGreetingImage(0, 'abc');
    assert.equal(app.selectedGreetingText, 'Before.\n\n![](embeded://assets/other/image/abc.png)\n\nAfter.');
    assert.equal(app.selectedTrailingGreetingImages.length, 0);
    assert.equal(app.characterEditForm.greetings[0].images[0].assetUri, 'embeded://assets/other/image/abc.png');
    const html = app.greetingPreviewSegments[0].html;
    assert.match(html, /class="message-image markdown-asset-image-wrap"/);
    assert.match(html, /src="\/api\/characters\/iris\/images\/abc\.png"/);
    assert.match(html, /data-asset-uri="embeded:\/\/assets\/other\/image\/abc\.png"/);
    assert.match(html, /data-asset-action="fullsize"/);
    assert.match(html, /data-asset-action="model"/);
    assert.doesNotMatch(html, /data-asset-action="open"/);
    assert.doesNotMatch(html, /title="Open image"/);

    const message = messageFixture({
      swipes: [swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hi.')] })],
        images: [{ ...greetingRecordFixture('abc'), assetUri: 'embeded://assets/other/image/abc.png' }]
      })]
    });
    assert.equal(app.messageBottomImages(message).length, 1);
    const inlineMessage = messageFixture({
      swipes: [swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hi ![](embeded://assets/other/image/abc.png)')] })],
        images: [{ ...greetingRecordFixture('abc'), assetUri: 'embeded://assets/other/image/abc.png' }]
      })]
    });
    assert.equal(app.messageBottomImages(inlineMessage).length, 0);
  } finally {
    await harness.dispose();
  }
});

test('routes inline greeting image fullsize and model visibility actions', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.visionSupported = true;
    app.visionSupportLoaded = true;
    app.characterEditForm.greetings = [{
      text: 'Hello.',
      images: [{
        ...greetingRecordFixture('abc'),
        assetUri: 'embeded://assets/other/image/abc.png'
      }]
    }];
    app.characterGreetingIndex = 0;
    const greetingHost = { dataset: { greetingIndex: '0' } };
    const button = {
      dataset: { assetAction: 'fullsize', assetUri: 'embeded://assets/other/image/abc.png' },
      closest: selector => (selector === '[data-greeting-index]' ? greetingHost : null)
    };
    const event = {
      target: {
        closest: selector => (selector === '.markdown-asset-image-wrap [data-asset-action]' ? button : null)
      },
      preventDefault() {},
      stopPropagation() {}
    };

    assert.equal(handleAssetImageAction(event, app), true);
    assert.equal(app.characterEditForm.greetings[0].images[0].fullsize, true);

    button.disabled = true;
    assert.equal(handleAssetImageAction(event, app), false);
    button.disabled = false;
    button.dataset.assetAction = 'model';
    assert.equal(handleAssetImageAction(event, app), true);
    assert.equal(app.characterEditForm.greetings[0].images[0].modelVisible, undefined);
    assert.equal(handleAssetImageAction(event, app), true);
    assert.equal(app.characterEditForm.greetings[0].images[0].modelVisible, true);

    button.dataset.assetAction = 'open';
    assert.equal(handleAssetImageAction(event, app), false);
    assert.equal(app.imageDialogOpen, false);

    const messageHost = { dataset: { messageIndex: '0' } };
    const messageButton = {
      dataset: { assetAction: 'open', assetUri: 'embeded://assets/other/image/abc.png' },
      closest: selector => (selector === '[data-message-index]' ? messageHost : null)
    };
    const messageEvent = {
      target: {
        closest: selector => (selector === '.markdown-asset-image-wrap [data-asset-action]' ? messageButton : null)
      },
      preventDefault() {},
      stopPropagation() {}
    };
    app.messages = [messageFixture({
      swipes: [swipeFixture({
        speaker: { name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hi.')] })],
        images: [{ ...greetingRecordFixture('abc'), assetUri: 'embeded://assets/other/image/abc.png' }]
      })]
    })];
    assert.equal(handleAssetImageAction(messageEvent, app), true);
    assert.equal(app.imageDialogOpen, true);
    assert.match(app.imageDialogSrc, /\/api\/characters\/iris\/images\/abc\.png$/);
  } finally {
    await harness.dispose();
  }
});

test('keeps greeting images aligned across greeting editing and changes tab revert', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.characterEditTab = 'changes';
    const original = () => ({
      ...app.characterEditOriginal,
      greetings: [
        { text: 'First.', images: [greetingRecordFixture('a')] },
        { text: 'Second.', images: [greetingRecordFixture('b')] },
        { text: 'Third.', images: [greetingRecordFixture('c')] }
      ]
    });
    app.characterEditForm = original();
    app.characterEditOriginal = original();

    app.moveGreeting(0, 3);
    assert.deepEqual(app.characterGreetingList, ['Second.', 'Third.', 'First.']);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['b'], ['c'], ['a']]);
    assert.equal(app.characterChanges.some(item => item.key === 'greeting-images'), false);

    app.deleteGreeting(1);
    assert.deepEqual(app.characterGreetingList, ['Second.', 'First.']);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['b'], ['a']]);
    assert.equal(app.characterChanges.some(item => item.key === 'greeting-images'), false);

    app.addGreeting();
    assert.deepEqual(app.characterGreetingList, ['Second.', 'First.', '']);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['b'], ['a'], []]);

    app.characterEditForm = original();
    app.moveGreeting(0, 3);
    app.characterEditTab = 'changes';
    const order = app.characterChanges.find(item => item.key === 'greetings:order');
    assert.ok(order);
    app.revertCharacterChange(order.key);
    assert.deepEqual(app.characterGreetingList, ['First.', 'Second.', 'Third.']);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['a'], ['b'], ['c']]);

    app.characterGreetingIndex = 0;
    app.characterEditForm.greetings[1].images = [greetingRecordFixture('b'), greetingRecordFixture('x')];
    const images = app.characterChanges.find(item => item.key === 'greeting-images');
    assert.ok(images);
    app.revertCharacterChange(images.key);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['a'], ['b'], ['c']]);
    assert.deepEqual(app.characterChanges, []);
  } finally {
    await harness.dispose();
  }
});

test('reverting greeting order keeps image changes attached to their greetings', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.characterEditTab = 'changes';
    const original = () => ({
      ...app.characterEditOriginal,
      greetings: [
        { text: 'First.', images: [greetingRecordFixture('a')] },
        { text: 'Second.', images: [greetingRecordFixture('b')] },
        { text: 'Third.', images: [greetingRecordFixture('c')] }
      ]
    });
    app.characterEditOriginal = original();
    app.characterEditForm = original();
    app.moveGreeting(0, 3);
    app.toggleGreetingImageFullsize(2, 'a');
    const order = app.characterChanges.find(item => item.key === 'greetings:order');
    assert.ok(order);
    app.revertCharacterChange(order.key);
    assert.deepEqual(app.characterGreetingList, ['First.', 'Second.', 'Third.']);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['a'], ['b'], ['c']]);
    assert.equal(app.characterEditForm.greetings[0].images[0].fullsize, true);
    assert.ok(app.characterChanges.some(item => item.key === 'greeting-images'));
  } finally {
    await harness.dispose();
  }
});

test('toggling image flags off and back on leaves no greeting image change', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.visionSupported = true;
    app.visionSupportLoaded = true;
    const record = { id: 'abc', path: '/images/abc.png', mime: 'image/png', modelVisible: true, fullsize: true };
    app.characterEditForm = {
      ...app.characterEditForm,
      greetings: [{ text: 'Hello.', images: [{ ...record }] }]
    };
    app.characterEditOriginal = {
      ...app.characterEditOriginal,
      greetings: [{ text: 'Hello.', images: [{ ...record }] }]
    };
    app.toggleGreetingImageModelVisible(0, 'abc');
    app.toggleGreetingImageModelVisible(0, 'abc');
    assert.deepEqual(Object.keys(app.characterEditForm.greetings[0].images[0]), ['id', 'path', 'mime', 'fullsize', 'modelVisible']);
    assert.deepEqual(app.characterChanges, []);
  } finally {
    await harness.dispose();
  }
});

test('partial greeting revert releases removed pending images', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.characterEditTab = 'changes';
    app.addGreetingImages([new File([new Uint8Array([1, 2, 3])], 'reverted.png', { type: 'image/png' })]);
    const stagedId = app.selectedGreetingImages[0].id;
    assert.match(app.greetingImageStaging.previewUrl(stagedId), /^blob:/);
    const images = app.characterChanges.find(item => item.key === 'greeting-images');
    assert.ok(images);
    app.revertCharacterChange(images.key);
    assert.equal(app.greetingImageStaging.previewUrl(stagedId), '');
    assert.deepEqual(app.characterEditForm.greetings, [{ text: 'Hello.', images: [] }]);
  } finally {
    await harness.dispose();
  }
});

test('deleting a greeting discards its pending image records', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.characterEditForm.greetings = [
      { text: 'Hello.', images: [] },
      { text: 'Second.', images: [] }
    ];
    app.addGreetingImages([new File([new Uint8Array([1, 2, 3])], 'first.png', { type: 'image/png' })]);
    const stagedId = app.selectedGreetingImages[0].id;
    assert.match(app.greetingImageStaging.previewUrl(stagedId), /^blob:/);
    app.deleteGreeting(0);
    assert.equal(app.greetingImageStaging.previewUrl(stagedId), '');
    assert.deepEqual(app.characterEditForm.greetings, [{ text: 'Second.', images: [] }]);
  } finally {
    await harness.dispose();
  }
});

test('opening a chat tracks and checks vision for migrated greeting images', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris', () => ({
    character: {
      id: 'iris',
      name: 'Iris',
      first_mes: 'Hello.',
      alternate_greetings: [],
      greeting_images: [[greetingRecordFixture('abc')]]
    }
  }));
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: [messageFixture({
      id: 'msg_greeting',
      role: 'assistant',
      activeSwipeId: 'sw_greeting_1',
      swipes: [swipeFixture({
        id: 'sw_greeting_1',
        speaker: { id: 'iris', name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Hello.')] })]
      })]
    })],
    imageMetadata: {},
    warnings: []
  }));
  env.route('GET', '/api/vision-support', () => ({ vision: true }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'iris', name: 'Iris', first_mes: 'Hello.', alternate_greetings: [] };
    await app.openChat({ name: 'tavern' });
    await harness.settle();
    assert.equal(app.messages[0].swipes[0].images[0].id, 'abc');
    assert.equal(app.persistedImages.has('abc'), true);
    assert.equal(app.serverImages.has('abc'), true);
    assert.equal(harness.requests('GET', '/api/vision-support').length, 1);
    assert.equal(app.visionSupported, true);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});

test('reverts greeting image changes without disturbing removed greetings', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    prepareEditor(app);
    app.characterEditTab = 'changes';
    const original = () => ({
      ...app.characterEditOriginal,
      greetings: [
        { text: 'First.', images: [greetingRecordFixture('a')] },
        { text: 'Second.', images: [greetingRecordFixture('b')] },
        { text: 'Third.', images: [greetingRecordFixture('c')] }
      ]
    });
    app.characterEditOriginal = original();
    app.characterEditForm = original();
    app.deleteGreeting(1);
    app.characterEditForm.greetings[0].images = [greetingRecordFixture('a'), greetingRecordFixture('x')];

    const images = app.characterChanges.find(item => item.key === 'greeting-images');
    assert.ok(images);
    assert.equal(images.lines.length, 2);
    app.revertCharacterChange(images.key);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['a'], ['c']]);
    assert.equal(app.characterChanges.some(item => item.key === 'greeting-images'), false);

    const removed = app.characterChanges.find(item => item.key === 'greeting-removed:1');
    assert.ok(removed);
    app.revertCharacterChange(removed.key);
    assert.deepEqual(app.characterGreetingList, ['First.', 'Second.', 'Third.']);
    assert.deepEqual(app.characterEditForm.greetings.map(entry => entry.images.map(item => item.id)), [['a'], ['b'], ['c']]);
    assert.deepEqual(app.characterChanges, []);
  } finally {
    await harness.dispose();
  }
});
