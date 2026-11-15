import { reactive } from 'vue';

export const anchorItems = reactive([]);
export const messageBodyRenderers = reactive([]);
export const reasoningBodyRenderers = reactive([]);
export const uiTabs = reactive([]);

const RESERVED_TAB_IDS = new Set(['chat', 'character', 'connections', 'extensions', 'settings']);
const ANCHOR_NAME = /^[a-z0-9][a-z0-9.-]{0,99}$/;

function register(list, item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Extension item must be an object');
  }
  if (typeof item.id !== 'string' || !item.id) {
    throw new Error('Extension item id is required');
  }
  if (list.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate extension item id: ${item.id}`);
  }
  const componentType = typeof item.component;
  if ((componentType !== 'object' || !item.component) && componentType !== 'function') {
    throw new Error('Extension item component is required');
  }
  if (item.when !== undefined && typeof item.when !== 'function') {
    throw new Error('Extension item when must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Extension item order must be a number');
  }

  list.push(item);

  return () => {
    const index = list.indexOf(item);
    if (index !== -1) list.splice(index, 1);
  };
}

export function registerAnchor(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Extension item must be an object');
  }
  if (typeof item.anchor !== 'string' || !ANCHOR_NAME.test(item.anchor)) {
    throw new Error('Extension anchor must be a valid anchor name');
  }
  return register(anchorItems, item);
}

export function registerMessageBody(item) {
  return register(messageBodyRenderers, item);
}

export function registerReasoningBody(item) {
  return register(reasoningBodyRenderers, item);
}

export function registerUiTab(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Tab must be an object');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Tab label is required');
  }
  if (RESERVED_TAB_IDS.has(item.id)) {
    throw new Error(`Tab id is reserved: ${item.id}`);
  }
  return register(uiTabs, item);
}
