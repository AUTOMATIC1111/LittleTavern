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

test('builds default placements from scope and menu flags', () => {
  const catalog = buildActionButtonCatalog(allButtons, { order: [], placements: {} });
  const placements = Object.fromEntries(catalog.map(item => [item.id, item.placement]));
  assert.equal(placements['core.regenerate'], 'chatbox');
  assert.equal(placements['message-continue.button'], 'chatbox');
  assert.equal(placements['imagegen-chat.button'], 'chatboxMenu');
  assert.equal(placements['message-editing.edit'], 'message');
  assert.equal(placements['message-copy.button'], 'messageMenu');
  assert.equal(placements[CHATBOX_DROPDOWN_ID], 'chatboxMenu');
  assert.equal(placements[MESSAGE_DROPDOWN_ID], 'messageMenu');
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
  assert.equal(placements['core.regenerate'], 'chatbox');
});

test('returns the placement options allowed by scope', () => {
  const lastIds = actionButtonPlacementOptions({ scope: 'last' }).map(option => option.id);
  const messageIds = actionButtonPlacementOptions({ scope: 'message' }).map(option => option.id);
  assert.deepEqual(lastIds, ['chatbox', 'chatboxMenu', 'message', 'messageMenu', 'hidden']);
  assert.deepEqual(messageIds, ['message', 'messageMenu', 'hidden']);
});

test('groups menu children and hides empty menus', () => {
  const catalog = buildActionButtonCatalog(allButtons, { order: [], placements: {} });
  const visible = () => true;
  const messageEntries = actionButtonEntries(catalog, 'message', 'messageMenu', visible);
  const messageMenu = messageEntries.find(item => item.id === MESSAGE_DROPDOWN_ID);
  assert.deepEqual(messageMenu.items.map(item => item.id), ['message-copy.button']);
  const chatboxEntries = actionButtonEntries(catalog, 'chatbox', 'chatboxMenu', visible);
  const chatboxMenu = chatboxEntries.find(item => item.id === CHATBOX_DROPDOWN_ID);
  assert.deepEqual(chatboxMenu.items.map(item => item.id), ['imagegen-chat.button']);

  const hiddenMenuCatalog = buildActionButtonCatalog(allButtons, {
    order: [],
    placements: { 'message-copy.button': 'message' }
  });
  const hiddenMenuEntries = actionButtonEntries(hiddenMenuCatalog, 'message', 'messageMenu', visible);
  assert.equal(hiddenMenuEntries.some(item => item.id === MESSAGE_DROPDOWN_ID), false);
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
