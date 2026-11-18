import { reactive } from 'vue';

export const anchorItems = reactive([]);
export const actionButtons = reactive([]);
export const settingsPanels = reactive([]);
export const messageBodyRenderers = reactive([]);
export const toolBodyRenderers = reactive([]);
export const reasoningBodyRenderers = reactive([]);
export const promptTransforms = reactive([]);
export const swipeExtraKeys = new Set();
export const uiTabs = reactive([]);
export const sidebarTabs = reactive([]);
export const generationOptions = reactive([]);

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

export function registerActionButton(item) {
  return register(actionButtons, item);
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

export function registerSettingsPanel(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Extension settings panel must be an object');
  }
  if (!item.extension || typeof item.extension !== 'object' || Array.isArray(item.extension)) {
    throw new Error('Extension settings panel extension is required');
  }
  if (typeof item.extension.id !== 'string' || !item.extension.id) {
    throw new Error('Extension settings panel extension id is required');
  }
  if (typeof item.extension.name !== 'string' || !item.extension.name.trim()) {
    throw new Error('Extension settings panel extension name is required');
  }

  return register(settingsPanels, {
    id: `extension:${item.extension.id}`,
    label: item.extension.name.trim(),
    keywords: typeof item.extension.description === 'string' ? item.extension.description : '',
    component: item.component,
    order: item.order
  });
}

export function registerMessageBody(item) {
  return register(messageBodyRenderers, item);
}

export function registerToolBody(item) {
  return register(toolBodyRenderers, item);
}

export function registerReasoningBody(item) {
  return register(reasoningBodyRenderers, item);
}

export function registerPromptTransform(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Prompt transform must be an object');
  }
  if (typeof item.id !== 'string' || !item.id) {
    throw new Error('Prompt transform id is required');
  }
  if (typeof item.apply !== 'function') {
    throw new Error('Prompt transform apply must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Prompt transform order must be a number');
  }
  if (promptTransforms.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate prompt transform id: ${item.id}`);
  }

  promptTransforms.push(item);

  return () => {
    const index = promptTransforms.indexOf(item);
    if (index !== -1) promptTransforms.splice(index, 1);
  };
}

export function registerSwipeExtraKey(key) {
  if (typeof key !== 'string' || !key) throw new Error('Swipe extra key is required');
  swipeExtraKeys.add(key);
  return () => swipeExtraKeys.delete(key);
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

export function registerSidebarTab(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Sidebar tab must be an object');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Sidebar tab label is required');
  }
  return register(sidebarTabs, item);
}

export function registerGenerationOption(provider) {
  if (typeof provider !== 'function') {
    throw new Error('Generation option provider must be a function');
  }
  generationOptions.push(provider);
  return () => {
    const index = generationOptions.indexOf(provider);
    if (index !== -1) generationOptions.splice(index, 1);
  };
}

export function collectGenerationOptions(context) {
  const options = {};
  for (const provider of generationOptions) {
    try {
      const value = provider(context);
      if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(options, value);
    } catch (error) {
      console.error('Generation option provider failed', error);
    }
  }
  return options;
}
