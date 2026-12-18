import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHATBOX_DROPDOWN_ID,
  CORE_ACTION_BUTTONS,
  MESSAGE_DROPDOWN_ID,
  actionButtonEntries,
  actionButtonLayoutFromRows,
  actionButtonPlacementOptions,
  buildActionButtonCatalog
} from '../public/extension-core/buttons.js';

const registered = [
  { id: 'message-editing.edit', label: 'Edit', icon: 'icon-edit', scope: 'message', menu: false, order: 10 },
  { id: 'message-copy.button', label: 'Copy', icon: 'icon-copy', scope: 'message', menu: true, order: 12 },
  { id: 'message-continue.button', label: 'Continue', icon: 'icon-continue', scope: 'last', menu: false, order: 15 },
  { id: 'imagegen-chat.button', label: 'Generate image', icon: 'icon-image', scope: 'last', menu: true, order: 20 }
];

const allButtons = [...CORE_ACTION_BUTTONS, ...registered];

test('builds default placements from scope', () => {
  const catalog = buildActionButtonCatalog(allButtons, { order: [], placements: {} });
  const placements = Object.fromEntries(catalog.map(item => [item.id, item.placement]));
  assert.equal(placements['core.attach-image'], 'chatbox');
  assert.equal(placements['core.regenerate'], 'message');
  assert.equal(placements['message-continue.button'], 'chatbox');
  assert.equal(placements['imagegen-chat.button'], 'chatbox');
  assert.equal(placements['message-editing.edit'], 'message');
  assert.equal(placements['message-copy.button'], 'message');
  assert.equal(placements[CHATBOX_DROPDOWN_ID], 'chatboxMenu');
  assert.equal(placements[MESSAGE_DROPDOWN_ID], 'messageMenu');
  assert.equal(catalog.find(item => item.id === 'core.regenerate').description, 'Generates a new swipe for the last message.');
  assert.equal(catalog.find(item => item.id === 'core.attach-image').description, 'Attaches an image to the next message.');
  assert.match(catalog.find(item => item.id === CHATBOX_DROPDOWN_ID).description, /Holds chatbox/);
});

test('converts declared menu placements to inline placements', () => {
  const catalog = buildActionButtonCatalog([
    { id: 'custom.menu', label: 'Menu', icon: 'icon-image', scope: 'last', menu: true, defaultPlacement: 'chatboxMenu' }
  ], { order: [], placements: {} });
  assert.equal(catalog.find(item => item.id === 'custom.menu').placement, 'chatbox');
});

test('honors an explicit default placement', () => {
  const catalog = buildActionButtonCatalog([
    { id: 'backgrounds.generate', label: 'Generate background', icon: 'icon-image', scope: 'last', menu: false, defaultPlacement: 'hidden' }
  ], { order: [], placements: {} });
  assert.equal(catalog.find(item => item.id === 'backgrounds.generate').placement, 'hidden');
});

test('keeps stored order and applies allowed placements', () => {
  const catalog = buildActionButtonCatalog(allButtons, {
    order: ['imagegen-chat.button', 'message-editing.edit', 'message-continue.button'],
    placements: {
      'imagegen-chat.button': 'message',
      'message-editing.edit': 'chatbox',
      'message-continue.button': 'hidden'
    }
  });
  assert.deepEqual(catalog.slice(0, 3).map(item => item.id), [
    'imagegen-chat.button',
    'message-editing.edit',
    'message-continue.button'
  ]);
  const placements = Object.fromEntries(catalog.map(item => [item.id, item.placement]));
  assert.equal(placements['imagegen-chat.button'], 'message');
  assert.equal(placements['message-editing.edit'], 'message');
  assert.equal(placements['message-continue.button'], 'hidden');
  assert.equal(placements['core.regenerate'], 'message');
});

test('returns the placement options allowed by scope', () => {
  const lastIds = actionButtonPlacementOptions({ scope: 'last' }).map(option => option.id);
  const messageIds = actionButtonPlacementOptions({ scope: 'message' }).map(option => option.id);
  assert.deepEqual(lastIds, ['chatbox', 'message', 'hidden']);
  assert.deepEqual(messageIds, ['message', 'hidden']);
});

test('restricts placements declared on the button', () => {
  const attach = CORE_ACTION_BUTTONS.find(item => item.id === 'core.attach-image');
  const options = actionButtonPlacementOptions(attach).map(option => option.id);
  assert.deepEqual(options, ['chatbox', 'hidden']);

  const catalog = buildActionButtonCatalog([
    { ...attach, placements: ['chatbox', 'hidden'], defaultPlacement: 'message' }
  ], { order: [], placements: {} });
  assert.equal(catalog[0].placement, 'chatbox');
});

test('moves buttons above the limit into the dropdown', () => {
  const catalog = buildActionButtonCatalog(allButtons, { order: [], placements: {} });
  const visible = () => true;

  const unlimited = actionButtonEntries(catalog, 'chatbox', 'chatboxMenu', visible);
  assert.deepEqual(unlimited.map(item => item.id), ['message-continue.button', 'imagegen-chat.button', 'core.attach-image']);

  const chatboxEntries = actionButtonEntries(catalog, 'chatbox', 'chatboxMenu', visible, 2);
  assert.deepEqual(chatboxEntries.map(item => item.id), ['message-continue.button', CHATBOX_DROPDOWN_ID]);
  const chatboxMenu = chatboxEntries.find(item => item.id === CHATBOX_DROPDOWN_ID);
  assert.deepEqual(chatboxMenu.items.map(item => item.id), ['imagegen-chat.button', 'core.attach-image']);

  const onlyMenu = actionButtonEntries(catalog, 'chatbox', 'chatboxMenu', visible, 1);
  assert.deepEqual(onlyMenu.map(item => item.id), [CHATBOX_DROPDOWN_ID]);
  assert.deepEqual(onlyMenu[0].items.map(item => item.id), ['message-continue.button', 'imagegen-chat.button', 'core.attach-image']);

  const messageEntries = actionButtonEntries(catalog, 'message', 'messageMenu', visible, 2);
  assert.deepEqual(messageEntries.map(item => item.id), ['core.regenerate', MESSAGE_DROPDOWN_ID]);
  assert.deepEqual(messageEntries[1].items.map(item => item.id), ['message-editing.edit', 'message-copy.button']);
  const messageMenu = actionButtonEntries(catalog, 'message', 'messageMenu', visible, 1);
  assert.deepEqual(messageMenu.map(item => item.id), [MESSAGE_DROPDOWN_ID]);
  assert.deepEqual(messageMenu[0].items.map(item => item.id), ['core.regenerate', 'message-editing.edit', 'message-copy.button']);
});

test('keeps the dropdown row position when it overflows', () => {
  const catalog = buildActionButtonCatalog(allButtons, {
    order: [CHATBOX_DROPDOWN_ID, 'core.regenerate', 'message-continue.button', 'imagegen-chat.button'],
    placements: {}
  });
  const visible = () => true;
  const entries = actionButtonEntries(catalog, 'chatbox', 'chatboxMenu', visible, 2);
  assert.deepEqual(entries.map(item => item.id), [CHATBOX_DROPDOWN_ID, 'message-continue.button']);
  assert.deepEqual(entries[0].items.map(item => item.id), ['imagegen-chat.button', 'core.attach-image']);

  const hiddenMenuCatalog = buildActionButtonCatalog(allButtons, {
    order: [],
    placements: {
      'core.regenerate': 'hidden',
      'message-copy.button': 'hidden',
      'message-editing.edit': 'hidden'
    }
  });
  const hiddenMenuEntries = actionButtonEntries(hiddenMenuCatalog, 'message', 'messageMenu', visible, 1);
  assert.equal(hiddenMenuEntries.length, 0);
});

test('captures a layout from catalog rows', () => {
  const layout = actionButtonLayoutFromRows([
    { id: 'core.regenerate', placement: 'chatbox' },
    { id: 'message-editing.edit', placement: 'hidden' }
  ]);
  assert.deepEqual(layout, {
    order: ['core.regenerate', 'message-editing.edit'],
    placements: {
      'core.regenerate': 'chatbox',
      'message-editing.edit': 'hidden'
    }
  });
});
