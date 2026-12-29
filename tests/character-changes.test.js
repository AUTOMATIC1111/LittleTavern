import { test } from 'node:test';
import assert from 'node:assert/strict';
import { characterFormFromCard } from '../public/forms.js';
import { collectCharacterChanges, diffLines, revertCharacterChange } from '../public/character-changes.js';

function changeContext(form, original, options = {}) {
  return {
    form,
    original,
    lorebook: options.lorebook ?? null,
    lorebookOriginal: options.lorebookOriginal ?? null,
    avatarPendingFile: options.avatarPendingFile ?? null,
    avatarRemovePending: options.avatarRemovePending ?? false,
    avatarCrop: options.avatarCrop ?? null,
    avatarCropOriginal: options.avatarCropOriginal ?? null,
    setLorebook(value) {
      this.lorebook = value;
    },
    setAvatarCrop(value) {
      this.avatarCrop = value;
    }
  };
}

function groupByKey(groups, key) {
  return groups.find(group => group.key === key);
}

function revertGroup(context, group, hunk = null) {
  const changed = revertCharacterChange(group, hunk, context);
  assert.equal(changed, true);
}

test('diff tracks changed line ranges', () => {
  const diff = diffLines('one\ntwo\nthree', 'one\nTWO\nthree\nfour');
  assert.deepEqual(diff.ops.map(op => op.type), ['same', 'del', 'add', 'same', 'add']);
});

test('marks changed words inside paired diff lines', () => {
  const card = { name: 'Iris', description: 'She smiled at the old friend.' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.description = 'She smiled at the new friend.';
  const group = groupByKey(collectCharacterChanges(changeContext(form, original)), 'field:description');
  const removed = group.hunks[0].lines.find(line => line.type === 'del');
  const added = group.hunks[0].lines.find(line => line.type === 'add');
  assert.deepEqual(removed.parts, [
    { type: 'same', text: 'She smiled at the ' },
    { type: 'del', text: 'old' },
    { type: 'same', text: ' friend.' }
  ]);
  assert.deepEqual(added.parts, [
    { type: 'same', text: 'She smiled at the ' },
    { type: 'add', text: 'new' },
    { type: 'same', text: ' friend.' }
  ]);
});

test('collects no groups when the draft matches the card', () => {
  const card = { name: 'Iris', description: 'Old.' };
  const form = characterFormFromCard(card);
  const original = characterFormFromCard(card);
  assert.deepEqual(collectCharacterChanges(changeContext(form, original)), []);
});

test('tracks and reverts attached card extension fields', () => {
  const card = { name: 'Iris', extensions: { little_tavern: { persona: false } } };
  const form = characterFormFromCard(card);
  const original = characterFormFromCard(card);
  form.extensions = {
    little_tavern: { persona: false },
    strudel: { sounds: [{ title: 'Bell; music=1', code: 's("bell")' }] }
  };

  const context = changeContext(form, original);
  const group = groupByKey(collectCharacterChanges(context), 'extensions');
  assert.equal(group.label, 'Card extensions');
  assert.equal(group.note, 'Extension fields changed.');

  revertGroup(context, group);
  assert.deepEqual(form.extensions, { little_tavern: { persona: false } });
});

test('reverts one changed section without touching another', () => {
  const card = { name: 'Iris', description: 'First paragraph.\nUnchanged.\nSecond paragraph.' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.description = 'First paragraph changed.\nUnchanged.\nSecond paragraph changed.';

  const context = changeContext(form, original);
  const groups = collectCharacterChanges(context);
  const group = groupByKey(groups, 'field:description');
  assert.equal(group.section, 'Main');
  assert.equal(group.hunks.length, 2);

  revertGroup(context, group, group.hunks[1]);
  assert.equal(form.description, 'First paragraph changed.\nUnchanged.\nSecond paragraph.');

  const nextGroups = collectCharacterChanges(context);
  const nextGroup = groupByKey(nextGroups, 'field:description');
  assert.equal(nextGroup.hunks.length, 1);
  revertGroup(context, nextGroup, nextGroup.hunks[0]);
  assert.equal(form.description, 'First paragraph.\nUnchanged.\nSecond paragraph.');
});

test('reverts added and removed greetings', () => {
  const card = { name: 'Iris', first_mes: 'Hello.', alternate_greetings: ['Second.', 'Third.'] };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.greetings = [
    { text: 'Hello.', images: [] },
    { text: 'Inserted.', images: [] },
    { text: 'Second.', images: [] },
    { text: 'Third.', images: [] }
  ];

  let context = changeContext(form, original);
  let group = groupByKey(collectCharacterChanges(context), 'greeting-added:1');
  assert.equal(group.note, 'Added');
  revertGroup(context, group);
  assert.deepEqual(form.greetings.map(entry => entry.text), ['Hello.', 'Second.', 'Third.']);

  form.greetings = [
    { text: 'Hello.', images: [] },
    { text: 'Third.', images: [] }
  ];
  context = changeContext(form, original);
  group = groupByKey(collectCharacterChanges(context), 'greeting-removed:1');
  assert.equal(group.note, 'Removed');
  revertGroup(context, group);
  assert.deepEqual(form.greetings.map(entry => entry.text), ['Hello.', 'Second.', 'Third.']);
});

test('reverts a modified greeting section', () => {
  const card = { name: 'Iris', first_mes: 'Hello there.\nHow are you?' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.greetings[0].text = 'Hello there.\nHow are you today?';

  const context = changeContext(form, original);
  const group = groupByKey(collectCharacterChanges(context), 'greeting:0');
  assert.equal(group.section, 'Greetings');
  assert.equal(group.hunks.length, 1);
  revertGroup(context, group, group.hunks[0]);
  assert.equal(form.greetings[0].text, 'Hello there.\nHow are you?');
});

test('reverts tags one at a time', () => {
  const card = { name: 'Iris', tags: ['mage', 'scholar'] };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.tags = 'mage, healer, witch';

  const context = changeContext(form, original);
  const groups = collectCharacterChanges(context);
  const group = groupByKey(groups, 'tags');
  assert.deepEqual(group.hunks.map(hunk => hunk.action.type), ['tag-remove', 'tag-add', 'tag-add']);

  const removed = group.hunks.find(hunk => hunk.action.type === 'tag-remove');
  revertGroup(context, group, removed);
  assert.equal(form.tags, 'mage, scholar, healer, witch');

  const added = group.hunks.find(hunk => hunk.action.tag === 'witch');
  revertGroup(context, group, added);
  assert.equal(form.tags, 'mage, scholar, healer');
});

test('reverts persona fields', () => {
  const card = { name: 'Iris' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.persona_fields = ['description', 'scenario'];

  const context = changeContext(form, original);
  const group = groupByKey(collectCharacterChanges(context), 'persona_fields');
  assert.equal(group.hunks.length, 1);
  revertGroup(context, group, group.hunks[0]);
  assert.deepEqual(form.persona_fields, ['description']);
});

test('reverts a lorebook entry section without touching its settings', () => {
  const entry = {
    id: 1,
    name: 'Guild',
    comment: '',
    keysText: 'guild',
    secondaryKeysText: '',
    content: 'First line.\nSecond line.',
    enabled: true,
    constant: false,
    position: 'before_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: null
  };
  const originalBook = { name: 'Book', description: '', scanDepth: null, tokenBudget: null, recursiveScanning: false, enabled: true, entries: [structuredClone(entry)] };
  const lorebook = structuredClone(originalBook);
  const card = { name: 'Iris' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);

  lorebook.entries[0].content = 'First line.\nChanged line.\nSecond line.';
  lorebook.entries[0].name = 'Guild renamed';

  const context = changeContext(form, original, { lorebook, lorebookOriginal: originalBook });
  const groups = collectCharacterChanges(context);
  const contentGroup = groupByKey(groups, 'lorebook-entry:1');
  const settingsGroup = groupByKey(groups, 'lorebook-entry-settings:1');
  assert.ok(contentGroup);
  assert.ok(settingsGroup);
  assert.equal(contentGroup.hunks.length, 1);

  revertGroup(context, contentGroup, contentGroup.hunks[0]);
  assert.equal(lorebook.entries[0].content, 'First line.\nSecond line.');
  assert.equal(lorebook.entries[0].name, 'Guild renamed');

  revertGroup(context, settingsGroup);
  assert.equal(lorebook.entries[0].name, 'Guild');
});

test('reverts an added lorebook and a removed entry', () => {
  const card = { name: 'Iris' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  const book = { name: 'Book', description: '', scanDepth: null, tokenBudget: null, recursiveScanning: false, enabled: true, entries: [{ id: 1, name: 'One', content: 'Text' }] };

  let context = changeContext(form, original, { lorebook: book, lorebookOriginal: null });
  let groups = collectCharacterChanges(context);
  assert.equal(groupByKey(groups, 'lorebook-added').note, 'Added');
  revertGroup(context, groupByKey(groups, 'lorebook-added'));
  assert.equal(context.lorebook, null);

  context = changeContext(form, original, { lorebook: null, lorebookOriginal: book });
  groups = collectCharacterChanges(context);
  assert.equal(groupByKey(groups, 'lorebook-removed').note, 'Removed');
  revertGroup(context, groupByKey(groups, 'lorebook-removed'));
  assert.deepEqual(context.lorebook, book);
});

test('reverts boolean fields and avatar changes', () => {
  const card = { name: 'Iris' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.persona = true;

  const context = changeContext(form, original, { avatarRemovePending: true });
  const groups = collectCharacterChanges(context);
  assert.equal(groupByKey(groups, 'field:persona').lines.length, 2);
  assert.equal(groupByKey(groups, 'avatar').lines[0].text, 'Avatar removed');

  revertGroup(context, groupByKey(groups, 'field:persona'));
  assert.equal(form.persona, false);
});

test('collects and reverts an avatar crop change', () => {
  const card = { name: 'Iris' };
  const form = characterFormFromCard(card);
  const crop = { zoom: 2, x: 0.25, y: 0.5 };
  const context = changeContext(form, form, { avatarCrop: crop, avatarCropOriginal: null });
  const group = groupByKey(collectCharacterChanges(context), 'avatar-crop');
  assert.equal(group.label, 'Avatar crop');
  assert.equal(group.section, 'Avatar');
  assert.deepEqual(group.lines.map(line => line.type), ['del', 'add']);
  assert.equal(group.lines[0].text, 'Centered at 1x');
  assert.equal(group.lines[1].text, '2x at 25% / 50%');

  revertGroup(context, group);
  assert.equal(context.avatarCrop, null);
  assert.equal(groupByKey(collectCharacterChanges(context), 'avatar-crop'), undefined);

  const unchanged = changeContext(form, form, { avatarCrop: crop, avatarCropOriginal: { ...crop } });
  assert.equal(groupByKey(collectCharacterChanges(unchanged), 'avatar-crop'), undefined);
});

test('reverts a removed greeting after an edited one at its original index', () => {
  const card = { name: 'Iris', first_mes: 'A', alternate_greetings: ['B', 'C'] };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.greetings = [
    { text: 'A2', images: [] },
    { text: 'C', images: [] }
  ];

  const context = changeContext(form, original);
  const groups = collectCharacterChanges(context);
  assert.ok(groupByKey(groups, 'greeting:0'));
  const removed = groupByKey(groups, 'greeting-removed:1');
  assert.equal(removed.note, 'Removed');
  revertGroup(context, removed);
  assert.deepEqual(form.greetings.map(entry => entry.text), ['A2', 'B', 'C']);
});

test('reverts removed greetings in order regardless of click order', () => {
  const card = { name: 'Iris', first_mes: 'A', alternate_greetings: ['B', 'C', 'D'] };
  const original = characterFormFromCard(card);
  const changed = () => {
    const form = characterFormFromCard(card);
    form.greetings = [{ text: 'D', images: [] }];
    return form;
  };

  const forward = changed();
  let context = changeContext(forward, original);
  let groups = collectCharacterChanges(context);
  for (const key of ['greeting-removed:0', 'greeting-removed:1', 'greeting-removed:2']) {
    revertGroup(context, groupByKey(groups, key));
  }
  assert.deepEqual(forward.greetings.map(entry => entry.text), ['A', 'B', 'C', 'D']);

  const reversed = changed();
  context = changeContext(reversed, original);
  groups = collectCharacterChanges(context);
  for (const key of ['greeting-removed:2', 'greeting-removed:1', 'greeting-removed:0']) {
    revertGroup(context, groupByKey(groups, key));
  }
  assert.deepEqual(reversed.greetings.map(entry => entry.text), ['A', 'B', 'C', 'D']);
});

test('does not repeat tag changes for duplicate tags', () => {
  const card = { name: 'Iris', tags: ['mage'] };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.tags = 'mage, foo, foo';

  const context = changeContext(form, original);
  const groups = collectCharacterChanges(context);
  const group = groupByKey(groups, 'tags');
  assert.deepEqual(group.hunks.map(hunk => hunk.action.tag), ['foo']);
  assert.equal(new Set(group.hunks.map(hunk => hunk.key)).size, group.hunks.length);
  revertGroup(context, group, group.hunks[0]);
  assert.equal(form.tags, 'mage');
});

test('describes greeting image changes without identical diff lines', () => {
  const card = {
    name: 'Iris',
    first_mes: 'Hello.',
    greeting_images: [[{ id: 'img_one', path: '/images/img_one.png', mime: 'image/png', modelVisible: true }]]
  };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  form.greetings[0].images[0].fullsize = true;

  const context = changeContext(form, original);
  const group = groupByKey(collectCharacterChanges(context), 'greeting-images');
  assert.ok(group);
  assert.equal(group.lines.length, 2);
  assert.notEqual(group.lines[0].text, group.lines[1].text);
  assert.match(group.lines[1].text, /1 full size/);
  revertGroup(context, group);
  assert.deepEqual(form.greetings, original.greetings);

  form.greetings[0].images = [{ id: 'img_two', path: '/images/img_two.png', mime: 'image/png', modelVisible: true }];
  const replaced = groupByKey(collectCharacterChanges(changeContext(form, original)), 'greeting-images');
  assert.equal(replaced.lines.length, 1);
  assert.match(replaced.lines[0].text, /image references changed/);
});

test('aligns greeting images after deleting one greeting and editing another', () => {
  const first = { id: 'img_one', path: '/images/img_one.png', mime: 'image/png', modelVisible: true };
  const second = { id: 'img_two', path: '/images/img_two.png', mime: 'image/png', modelVisible: true };
  const original = {
    greetings: [
      { text: 'A', images: [first] },
      { text: 'B', images: [second] }
    ]
  };
  const unchangedImages = { greetings: [{ text: 'B2', images: [second] }] };
  assert.equal(groupByKey(collectCharacterChanges(changeContext(unchangedImages, original)), 'greeting-images'), undefined);

  const third = { id: 'img_three', path: '/images/img_three.png', mime: 'image/png', modelVisible: true };
  const form = { greetings: [{ text: 'B2', images: [third] }] };
  const context = changeContext(form, original);
  const group = groupByKey(collectCharacterChanges(context), 'greeting-images');
  assert.ok(group);
  assert.equal(group.lines.length, 1);
  assert.equal(group.lines[0].text, 'Greeting 1: image references changed');
  revertGroup(context, group);
  assert.deepEqual(form.greetings[0].images, [second]);
});

test('restores removed lorebook entries at their original positions', () => {
  const card = { name: 'Iris' };
  const original = characterFormFromCard(card);
  const form = characterFormFromCard(card);
  const entries = [1, 2, 3, 4].map(id => ({ id, name: `Entry ${id}`, content: `Text ${id}` }));
  const originalBook = {
    name: 'Book',
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: false,
    enabled: true,
    entries
  };
  const book = { ...originalBook, entries: entries.filter(entry => entry.id === 1 || entry.id === 4) };
  const context = changeContext(form, original, { lorebook: book, lorebookOriginal: originalBook });
  const groups = collectCharacterChanges(context);

  revertGroup(context, groupByKey(groups, 'lorebook-entry-removed:3'));
  assert.deepEqual(context.lorebook.entries.map(entry => entry.id), [1, 3, 4]);
  revertGroup(context, groupByKey(groups, 'lorebook-entry-removed:2'));
  assert.deepEqual(context.lorebook.entries.map(entry => entry.id), [1, 2, 3, 4]);
});
