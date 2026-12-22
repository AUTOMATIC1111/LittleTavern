import { byDeclaredOrder } from '../primitives.js';

export const TABS_DROPDOWN_ID = 'core.tabs-dropdown';
export const TAB_PLACEMENTS = new Set(['left', 'right', 'middle', 'dropdown', 'hidden']);

const SIDE_PLACEMENTS = ['left', 'right', 'dropdown', 'hidden'];
const MIDDLE_PLACEMENTS = ['middle', 'dropdown', 'hidden'];
const REQUIRED_MIDDLE_PLACEMENTS = ['middle', 'dropdown'];
const DROPDOWN_PLACEMENTS = ['left', 'right'];

export const TAB_PLACEMENT_OPTIONS = [
  { id: 'left', icon: 'icon-placement-left', title: 'Left' },
  { id: 'right', icon: 'icon-placement-right', title: 'Right' },
  { id: 'middle', icon: 'icon-placement-middle', title: 'Middle' },
  { id: 'dropdown', icon: 'icon-placement-dropdown', title: 'Dropdown' },
  { id: 'hidden', icon: 'icon-placement-hidden', title: 'Hide' }
];

export const CORE_TABS = [
  {
    id: 'chat',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Chat',
    shortLabel: 'CHAT',
    icon: 'icon-tab-chat',
    description: 'Always first and cannot be moved or hidden.',
    defaultPlacement: 'middle',
    placements: ['middle'],
    locked: true,
    core: true
  },
  {
    id: 'character',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Character',
    shortLabel: 'CHAR',
    icon: 'icon-tab-character',
    defaultPlacement: 'middle',
    placements: MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: 'connections',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Connections',
    shortLabel: 'CONN',
    icon: 'icon-tab-connections',
    defaultPlacement: 'middle',
    placements: MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: 'extensions',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Extensions',
    shortLabel: 'EXT',
    icon: 'icon-tab-extensions',
    description: 'Cannot be hidden.',
    defaultPlacement: 'middle',
    placements: REQUIRED_MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: 'tools',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Tools',
    shortLabel: 'TOOLS',
    icon: 'icon-tab-tools',
    defaultPlacement: 'middle',
    placements: MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: 'context-builder',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Context builder',
    shortLabel: 'CNTX',
    icon: 'icon-tab-context',
    defaultPlacement: 'middle',
    placements: MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: 'templates',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Text templates',
    shortLabel: 'TMPL',
    icon: 'icon-tab-template',
    defaultPlacement: 'middle',
    placements: MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: 'chats',
    kind: 'tab',
    origin: 'left',
    area: 'side',
    label: 'Chats',
    shortLabel: 'CHATS',
    icon: 'icon-chats',
    accessibleLabel: 'Toggle chat list',
    defaultPlacement: 'left',
    placements: SIDE_PLACEMENTS,
    core: true
  },
  {
    id: 'quick',
    kind: 'tab',
    origin: 'left',
    area: 'side',
    label: 'Quick settings',
    shortLabel: 'QUICK',
    icon: 'icon-quick',
    accessibleLabel: 'Toggle quick settings',
    defaultPlacement: 'left',
    placements: SIDE_PLACEMENTS,
    core: true
  },
  {
    id: 'toasts',
    kind: 'tab',
    origin: 'right',
    area: 'side',
    label: 'Toasts',
    shortLabel: 'TOAST',
    icon: 'icon-toasts',
    accessibleLabel: 'Toggle toast history',
    defaultPlacement: 'right',
    placements: SIDE_PLACEMENTS,
    core: true
  },
  {
    id: 'characters',
    kind: 'tab',
    origin: 'right',
    area: 'side',
    label: 'Characters',
    shortLabel: 'CHARS',
    icon: 'icon-characters',
    accessibleLabel: 'Toggle character list',
    defaultPlacement: 'right',
    placements: SIDE_PLACEMENTS,
    core: true
  },
  {
    id: 'personas',
    kind: 'tab',
    origin: 'right',
    area: 'side',
    label: 'Personas',
    shortLabel: 'PERS',
    icon: 'icon-persona',
    accessibleLabel: 'Toggle persona list',
    defaultPlacement: 'right',
    placements: SIDE_PLACEMENTS,
    core: true
  },
  {
    id: 'settings',
    kind: 'tab',
    origin: 'main',
    area: 'middle',
    label: 'Settings',
    shortLabel: 'CFG',
    icon: 'icon-tab-settings',
    description: 'Cannot be hidden.',
    defaultPlacement: 'middle',
    placements: REQUIRED_MIDDLE_PLACEMENTS,
    core: true
  },
  {
    id: TABS_DROPDOWN_ID,
    kind: 'dropdown',
    origin: 'dropdown',
    area: 'side',
    label: 'Tabs dropdown',
    shortLabel: 'TABS',
    icon: 'icon-placement-dropdown',
    description: 'Holds tabs placed in the dropdown. Shown only when something is in it.',
    defaultPlacement: 'right',
    placements: DROPDOWN_PLACEMENTS,
    core: true
  }
];

function isValidTabId(id) {
  return typeof id === 'string' && id.length > 0;
}

export function normalizeTabLayout(value, isValidId = isValidTabId) {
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
      if (isValidId(id) && TAB_PLACEMENTS.has(placement)) placements[id] = placement;
    }
  }
  return { order, placements };
}

function normalizeRegisteredTab(item) {
  const place = item.place === 'left' || item.place === 'right' ? item.place : 'main';
  const origin = place;
  const area = place === 'main' ? 'middle' : 'side';
  return {
    id: item.id,
    kind: 'tab',
    origin,
    area,
    label: item.label || item.id,
    shortLabel: item.shortLabel || '',
    icon: item.icon || '',
    description: item.description || '',
    defaultPlacement: place === 'main' ? 'middle' : place,
    placements: place === 'main' ? MIDDLE_PLACEMENTS : SIDE_PLACEMENTS,
    locked: false,
    core: false,
    when: typeof item.when === 'function' ? item.when : null,
    order: Number.isFinite(item.order) ? item.order : 0,
    extension: item.extension || ''
  };
}

function resolvePlacement(item, placement) {
  if (item.locked) return item.defaultPlacement;
  if (Array.isArray(item.placements) && item.placements.includes(placement)) return placement;
  return item.defaultPlacement;
}

export function tabPlacementOptions(item) {
  const allowed = Array.isArray(item?.placements) ? item.placements : [];
  return TAB_PLACEMENT_OPTIONS.filter(option => allowed.includes(option.id));
}

export function tabLayoutFromRows(rows) {
  return {
    order: rows.map(row => row.id),
    placements: Object.fromEntries(rows.map(row => [row.id, row.placement]))
  };
}

export function buildTabCatalog(registered, layout) {
  const normalized = normalizeTabLayout(layout);
  const extensionTabs = (Array.isArray(registered) ? registered : [])
    .filter(item => item && typeof item.id === 'string' && item.id)
    .map(normalizeRegisteredTab);
  const coreTabs = CORE_TABS.map(item => ({
    ...item,
    placements: [...item.placements],
    locked: item.locked === true
  }));
  const middleCore = coreTabs.filter(item => item.kind === 'tab' && item.origin === 'main' && item.id !== 'settings');
  const settingsCore = coreTabs.filter(item => item.id === 'settings');
  const leftCore = coreTabs.filter(item => item.kind === 'tab' && item.origin === 'left');
  const rightCore = coreTabs.filter(item => item.kind === 'tab' && item.origin === 'right');
  const dropdownCore = coreTabs.filter(item => item.kind === 'dropdown');
  const extensionMain = extensionTabs.filter(item => item.origin === 'main').sort(byDeclaredOrder);
  const extensionLeft = extensionTabs.filter(item => item.origin === 'left').sort(byDeclaredOrder);
  const extensionRight = extensionTabs.filter(item => item.origin === 'right').sort(byDeclaredOrder);
  const defaultCatalog = [
    ...middleCore,
    ...extensionMain,
    ...settingsCore,
    ...leftCore,
    ...extensionLeft,
    ...extensionRight,
    ...rightCore,
    ...dropdownCore
  ];
  const byId = new Map(defaultCatalog.map(item => [item.id, item]));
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
  for (const item of defaultCatalog) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    add(item, normalized.placements[item.id] || item.defaultPlacement);
  }
  const chatIndex = rows.findIndex(row => row.kind === 'tab' && row.id === 'chat');
  if (chatIndex > 0) rows.unshift(rows.splice(chatIndex, 1)[0]);
  return rows;
}

export function resolveTopbarTabs(catalog, options = {}) {
  const smallScreen = options.smallScreen === true;
  const mobileMode = options.mobileMode || 'dropdown';
  const isVisible = typeof options.isVisible === 'function' ? options.isVisible : item => !item.when || item.when();
  const mobileLogout = options.mobileLogout === undefined ? smallScreen : options.mobileLogout === true;
  const compact = smallScreen && mobileMode !== 'follow';
  const primarySideIds = new Set(['chats', 'characters']);
  const visible = item => {
    if (!item) return false;
    try {
      return Boolean(isVisible(item));
    } catch {
      return false;
    }
  };
  const effectivePlacements = new Map();
  for (const item of Array.isArray(catalog) ? catalog : []) {
    if (item.kind === 'dropdown') continue;
    let placement = item.placement;
    if (compact && item.area === 'side' && !primarySideIds.has(item.id) && placement !== 'hidden' && placement !== 'dropdown') {
      placement = 'dropdown';
    }
    effectivePlacements.set(item.id, placement);
  }
  const left = [];
  const right = [];
  const middle = [];
  const dropdownItems = [];
  let dropdownPlacement = 'right';
  let dropdownEntry = null;
  for (const item of Array.isArray(catalog) ? catalog : []) {
    if (item.kind === 'dropdown') {
      dropdownPlacement = item.placement === 'left' ? 'left' : 'right';
      dropdownEntry = { ...item, kind: 'dropdown', items: [] };
      if (dropdownPlacement === 'left') left.push(dropdownEntry);
      else right.push(dropdownEntry);
      continue;
    }
    if (!visible(item)) continue;
    const placement = effectivePlacements.get(item.id) || item.placement;
    if (placement === 'hidden') continue;
    if (placement === 'middle') middle.push(item);
    else if (placement === 'left') left.push(item);
    else if (placement === 'right') right.push(item);
    else if (placement === 'dropdown') dropdownItems.push(item);
  }
  const chatIndex = middle.findIndex(item => item.kind === 'tab' && item.id === 'chat');
  if (chatIndex > 0) middle.unshift(middle.splice(chatIndex, 1)[0]);
  const dropdownVisible = dropdownItems.length > 0 || mobileLogout;
  if (dropdownEntry) {
    dropdownEntry.items = dropdownItems;
    if (!dropdownVisible) {
      const list = dropdownPlacement === 'left' ? left : right;
      const index = list.indexOf(dropdownEntry);
      if (index !== -1) list.splice(index, 1);
    }
  }
  return {
    left,
    right,
    middle,
    dropdown: dropdownItems,
    dropdownPlacement,
    dropdownVisible
  };
}
