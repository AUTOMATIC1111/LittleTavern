import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { characterFormFromCard, cloneCharacterGreetings } from '../public/forms.js';

function loadEditor(app, card) {
  const form = characterFormFromCard(card);
  app.characterEditOriginal = { ...form, greetings: cloneCharacterGreetings(form.greetings), persona_fields: [...form.persona_fields] };
  app.characterEditForm = { ...form, greetings: cloneCharacterGreetings(form.greetings), persona_fields: [...form.persona_fields] };
  app.characterLorebook = null;
  app.characterLorebookOriginal = null;
  app.avatarPendingFile = null;
  app.avatarRemovePending = false;
  app.characterAvatarCrop = null;
  app.characterAvatarCropOriginal = null;
  app.characterEditTab = 'changes';
}

test('changes tab lists draft changes by section', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    loadEditor(harness.app, {
      name: 'Iris',
      description: 'First paragraph.\nUnchanged.\nSecond paragraph.',
      tags: ['scholar']
    });
    assert.deepEqual(harness.app.characterChanges, []);

    harness.app.characterEditForm.description = 'First paragraph changed.\nUnchanged.\nSecond paragraph changed.';
    harness.app.characterEditForm.tags = 'scholar, mage';

    const sections = harness.app.characterChangeSections;
    assert.deepEqual(sections.map(section => section.name), ['Main', 'Metadata']);
    const description = sections[0].groups.find(group => group.key === 'field:description');
    assert.equal(description.hunks.length, 2);
    assert.deepEqual(sections[1].groups[0].hunks.map(hunk => hunk.action.type), ['tag-add']);
  } finally {
    await harness.dispose();
  }
});

test('reverts one hunk without touching the other', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    loadEditor(harness.app, { name: 'Iris', description: 'First.\nMiddle.\nLast.' });
    harness.app.characterEditForm.description = 'First changed.\nMiddle.\nLast changed.';
    const group = harness.app.characterChanges.find(item => item.key === 'field:description');
    const second = group.hunks[1];

    harness.app.revertCharacterChange(group.key, second.key);
    assert.equal(harness.app.characterEditForm.description, 'First changed.\nMiddle.\nLast.');

    const next = harness.app.characterChanges.find(item => item.key === 'field:description');
    assert.equal(next.hunks.length, 1);
    harness.app.revertCharacterChange(next.key, next.hunks[0].key);
    assert.equal(harness.app.characterEditForm.description, 'First.\nMiddle.\nLast.');
    assert.deepEqual(harness.app.characterChanges, []);
  } finally {
    await harness.dispose();
  }
});

test('reverts structural changes and the avatar', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    loadEditor(harness.app, { name: 'Iris', first_mes: 'Hello.', alternate_greetings: ['Second.'] });
    harness.app.characterEditForm.greetings = [
      { text: 'Hello.', images: [] },
      { text: 'Inserted.', images: [] },
      { text: 'Second.', images: [] }
    ];
    harness.app.avatarRemovePending = true;

    const greeting = harness.app.characterChanges.find(item => item.key === 'greeting-added:1');
    assert.equal(greeting.note, 'Added');
    harness.app.revertCharacterChange(greeting.key);
    assert.deepEqual(harness.app.characterGreetingList, ['Hello.', 'Second.']);

    const avatar = harness.app.characterChanges.find(item => item.key === 'avatar');
    harness.app.revertCharacterChange(avatar.key);
    assert.equal(harness.app.avatarRemovePending, false);
    assert.deepEqual(harness.app.characterChanges, []);
  } finally {
    await harness.dispose();
  }
});

test('reverts an avatar crop from the changes tab', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    loadEditor(harness.app, { name: 'Iris', avatarCrop: { zoom: 2, x: 0.25, y: 0.5 } });
    harness.app.characterAvatarCrop = { zoom: 2, x: 0.25, y: 0.5 };
    harness.app.characterAvatarCropOriginal = { zoom: 2, x: 0.25, y: 0.5 };

    harness.app.setCharacterAvatarCrop({ zoom: 3, x: 0.75, y: 0.25 });
    const group = harness.app.characterChanges.find(item => item.key === 'avatar-crop');
    assert.equal(group.lines[1].text, '3x at 75% / 25%');

    harness.app.revertCharacterChange(group.key);
    assert.deepEqual(harness.app.characterAvatarCrop, { zoom: 2, x: 0.25, y: 0.5 });
    assert.deepEqual(harness.app.characterChanges, []);

    harness.app.setCharacterAvatarCrop(null);
    assert.equal(harness.app.characterChanges.find(item => item.key === 'avatar-crop').lines[1].text, 'Centered at 1x');
  } finally {
    await harness.dispose();
  }
});

test('changes tab stays empty until it is selected', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    loadEditor(harness.app, { name: 'Iris', description: 'Old.' });
    harness.app.characterEditForm.description = 'New.';
    harness.app.characterEditTab = 'main';
    assert.deepEqual(harness.app.characterChanges, []);
    harness.app.characterEditTab = 'changes';
    assert.equal(harness.app.characterChanges.length, 1);
  } finally {
    await harness.dispose();
  }
});
