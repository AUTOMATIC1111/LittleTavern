import { byDeclaredOrder } from '../primitives.js';

export const CHATBOX_DROPDOWN_ID = 'core.chatbox-dropdown';
export const MESSAGE_DROPDOWN_ID = 'core.message-dropdown';
export const ACTION_PLACEMENTS = new Set(['chatbox', 'chatboxMenu', 'message', 'messageMenu', 'hidden']);

const CHATBOX_PLACEMENTS = new Set(['chatbox', 'message', 'hidden']);
const MESSAGE_PLACEMENTS = new Set(['message', 'hidden']);

export const ACTION_PLACEMENT_OPTIONS = [
  { id: 'chatbox', icon: 'icon-placement-chatbox', title: 'Chatbox' },
  { id: 'message', icon: 'icon-placement-message', title: 'Message' },
  { id: 'hidden', icon: 'icon-placement-hidden', title: 'Hide' }
];

export const MESSAGE_PLACEMENT_OPTIONS = ACTION_PLACEMENT_OPTIONS.filter(option => (
  option.id === 'message' || option.id === 'hidden'
));

export const CORE_ACTION_BUTTONS = [
  {
    id: 'core.attach-image',
    label: 'Attach image',
    description: 'Attaches an image to the next message.',
    icon: 'icon-attach-image',
    scope: 'last',
    menu: false,
    core: true,
    always: true,
    placements: ['chatbox', 'hidden'],
    defaultPlacement: 'chatbox',
    order: 180
  },
  {
    id: 'core.regenerate',
    label: 'Generate new swipe',
    description: 'Generates a new swipe for the last message.',
    icon: 'icon-regenerate',
    scope: 'last',
    menu: false,
    core: true,
    defaultPlacement: 'message',
    order: 10
  }
];

function isValidButtonId(id) {
  return typeof id === 'string' && id.length > 0;
}

export function normalizeActionButtonLayout(value, isValidId = isValidButtonId) {
  const order = [];
  const placements = {};
  const seen = new Set();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { order, placements };
  if (Array.isArray(value.order)) {
    for (const id of value.order) {
      if (!isValidId(id) || seen.has(id)) continue;
      seen.add(id);
      order.push(id);
    }
  }
  if (value.placements && typeof value.placements === 'object' && !Array.isArray(value.placements)) {
    for (const [id, placement] of Object.entries(value.placements)) {
      if (isValidId(id) && ACTION_PLACEMENTS.has(placement)) placements[id] = placement;
    }
  }
  return { order, placements };
}

function toInlinePlacement(placement) {
  if (placement === 'chatboxMenu') return 'chatbox';
  if (placement === 'messageMenu') return 'message';
  return placement;
}

export function actionButtonDefaultPlacement(item) {
  const fallback = item.scope === 'last' ? 'chatbox' : 'message';
  const allowed = actionButtonAllowedPlacements(item);
  const declared = toInlinePlacement(item.defaultPlacement);
  if (allowed.has(declared)) {
    return declared;
  }
  if (allowed.has(fallback)) return fallback;
  return [...allowed][0];
}

function actionButtonAllowedPlacements(item) {
  if (Array.isArray(item.placements) && item.placements.length > 0) {
    const declared = new Set(item.placements.filter(placement => ACTION_PLACEMENTS.has(placement)));
    if (declared.size > 0) return declared;
  }
  return item.scope === 'last' ? CHATBOX_PLACEMENTS : MESSAGE_PLACEMENTS;
}

export function actionButtonPlacementOptions(item) {
  const allowed = actionButtonAllowedPlacements(item);
  return ACTION_PLACEMENT_OPTIONS.filter(option => allowed.has(option.id));
}

export function actionButtonLayoutFromRows(rows) {
  return {
    order: rows.map(row => row.id),
    placements: Object.fromEntries(rows.map(row => [row.id, row.placement]))
  };
}

function normalizeButton(item) {
  const scope = item.scope === 'last' ? 'last' : 'message';
  const menu = item.menu === true;
  return {
    ...item,
    kind: 'action',
    scope,
    menu,
    label: item.label || item.id,
    description: item.description || '',
    icon: item.icon || 'icon-actions-default',
    defaultPlacement: actionButtonDefaultPlacement({
      scope,
      menu,
      placements: item.placements,
      defaultPlacement: item.defaultPlacement
    }),
    order: Number.isFinite(item.order) ? item.order : 0
  };
}

function resolvePlacement(item, placement) {
  if (item.kind === 'dropdown') return item.placement;
  const inline = toInlinePlacement(placement);
  if (ACTION_PLACEMENTS.has(inline) && actionButtonAllowedPlacements(item).has(inline)) return inline;
  return item.defaultPlacement;
}

export function buildActionButtonCatalog(registered, layout) {
  const normalized = normalizeActionButtonLayout(layout);
  const catalog = [
    ...registered.map(normalizeButton),
    {
      id: CHATBOX_DROPDOWN_ID,
      kind: 'dropdown',
      label: 'Chatbox dropdown',
      description: 'Holds chatbox buttons that do not fit within the button limit.',
      icon: 'icon-actions-dropdown',
      placement: 'chatboxMenu',
      order: 1000
    },
    {
      id: MESSAGE_DROPDOWN_ID,
      kind: 'dropdown',
      label: 'Message dropdown',
      description: 'Holds message buttons that do not fit within the button limit.',
      icon: 'icon-actions-dropdown',
      placement: 'messageMenu',
      order: 1001
    }
  ];
  const byId = new Map(catalog.map(item => [item.id, item]));
  const rows = [];
  const seen = new Set();
  const add = (item, placement) => {
    rows.push({ ...item, placement: resolvePlacement(item, placement) });
  };
  for (const id of normalized.order) {
    const item = byId.get(id);
    if (!item || seen.has(id)) continue;
    seen.add(id);
    add(item, normalized.placements[id]);
  }
  const byOrder = catalog.slice().sort(byDeclaredOrder);
  for (const item of byOrder) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    add(item, normalized.placements[item.id] || item.defaultPlacement);
  }
  return rows;
}

export function actionButtonEntries(catalog, inlinePlacement, menuPlacement, visible, maxButtons = Infinity) {
  const rows = catalog.filter(item => (
    item.kind === 'action'
    && item.placement === inlinePlacement
    && visible(item)
  ));
  const dropdown = catalog.find(item => item.kind === 'dropdown' && item.placement === menuPlacement);
  if (!dropdown) return rows;
  if (!Number.isFinite(maxButtons)) return rows;

  const limit = Math.max(1, Math.floor(maxButtons));
  if (rows.length <= limit) return rows;

  const area = catalog.filter(item => (
    item === dropdown
    || (item.kind === 'action' && item.placement === inlinePlacement && visible(item))
  ));
  const dropdownIndex = area.indexOf(dropdown);
  const inlineSlots = limit - 1;
  const inlineRows = [];
  const menuRows = [];

  if (dropdownIndex <= inlineSlots) {
    inlineRows.push(...rows.slice(0, dropdownIndex));
    inlineRows.push(...rows.slice(dropdownIndex, inlineSlots));
    menuRows.push(...rows.slice(inlineSlots));
  } else {
    inlineRows.push(...rows.slice(0, inlineSlots));
    menuRows.push(...rows.slice(inlineSlots));
  }

  inlineRows.splice(Math.min(dropdownIndex, inlineSlots), 0, { ...dropdown, items: menuRows });
  return inlineRows;
}
