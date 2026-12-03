export const CHATBOX_DROPDOWN_ID = 'core.chatbox-dropdown';
export const MESSAGE_DROPDOWN_ID = 'core.message-dropdown';

export const ACTION_PLACEMENTS = new Set(['chatbox', 'chatboxMenu', 'message', 'messageMenu', 'hidden']);

const CHATBOX_PLACEMENTS = new Set(['chatbox', 'chatboxMenu', 'message', 'messageMenu', 'hidden']);
const MESSAGE_PLACEMENTS = new Set(['message', 'messageMenu', 'hidden']);

export const ACTION_PLACEMENT_OPTIONS = [
  { id: 'chatbox', icon: 'icon-placement-chatbox', title: 'Chatbox' },
  { id: 'chatboxMenu', icon: 'icon-actions-dropdown', title: 'Chatbox dropdown' },
  { id: 'message', icon: 'icon-placement-message', title: 'Message' },
  { id: 'messageMenu', icon: 'icon-actions-dropdown', title: 'Message dropdown' },
  { id: 'hidden', icon: 'icon-placement-hidden', title: 'Hide' }
];

export const MESSAGE_PLACEMENT_OPTIONS = ACTION_PLACEMENT_OPTIONS.filter(option => (
  option.id === 'message' || option.id === 'messageMenu' || option.id === 'hidden'
));

export const CORE_ACTION_BUTTONS = [
  {
    id: 'core.regenerate',
    label: 'Generate new swipe',
    icon: 'icon-regenerate',
    scope: 'last',
    menu: false,
    core: true,
    order: -1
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

export function actionButtonDefaultPlacement(item) {
  const fallback = item.scope === 'last'
    ? (item.menu ? 'chatboxMenu' : 'chatbox')
    : (item.menu ? 'messageMenu' : 'message');
  if (ACTION_PLACEMENTS.has(item.defaultPlacement) && actionButtonAllowedPlacements(item).has(item.defaultPlacement)) {
    return item.defaultPlacement;
  }
  return fallback;
}

function actionButtonAllowedPlacements(item) {
  return item.scope === 'last' ? CHATBOX_PLACEMENTS : MESSAGE_PLACEMENTS;
}

export function actionButtonPlacementOptions(item) {
  return item.scope === 'last' ? ACTION_PLACEMENT_OPTIONS : MESSAGE_PLACEMENT_OPTIONS;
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
    icon: item.icon || 'icon-actions-default',
    defaultPlacement: actionButtonDefaultPlacement({ scope, menu, defaultPlacement: item.defaultPlacement }),
    order: Number.isFinite(item.order) ? item.order : 0
  };
}

function resolvePlacement(item, placement) {
  if (item.kind === 'dropdown') return item.placement;
  if (ACTION_PLACEMENTS.has(placement) && actionButtonAllowedPlacements(item).has(placement)) return placement;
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
      icon: 'icon-actions-dropdown',
      placement: 'chatboxMenu',
      order: 1000
    },
    {
      id: MESSAGE_DROPDOWN_ID,
      kind: 'dropdown',
      label: 'Message dropdown',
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
  const byOrder = catalog.slice().sort((left, right) => left.order - right.order);
  for (const item of byOrder) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    add(item, normalized.placements[item.id] || item.defaultPlacement);
  }
  return rows;
}

export function actionButtonEntries(catalog, inlinePlacement, menuPlacement, visible) {
  const rows = [];
  for (const item of catalog) {
    if (item.kind === 'dropdown') {
      if (item.placement !== menuPlacement) continue;
      const items = catalog.filter(child => (
        child.kind === 'action'
        && child.placement === menuPlacement
        && visible(child)
      ));
      if (items.length) rows.push({ ...item, items });
      continue;
    }
    if (item.placement === inlinePlacement && visible(item)) rows.push(item);
  }
  return rows;
}
