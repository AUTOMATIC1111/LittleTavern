import { declareExtensionShortcuts, enabledExtensionIds, registerContextMode, registerTab, removeTab, resolveTab } from './registry.js';
import { declareCharacterExportFormats } from './exports.js';
import { declareCharacterImportFormats } from './imports.js';
import { primeExtensionData, readChatExtensionData, writeChatExtensionData } from './storage.js';
import { tabConditions } from './tab-conditions.js';

let extensionsLoadPromise = null;
let declaredTabsPromise = null;

export function scopeExtensionApi(api, extension) {
  return Object.freeze({
    ...api,
    chat: Object.freeze({
      ...api.chat,
      data: () => readChatExtensionData(extension.id, api.chat.get()),
      setData: value => writeChatExtensionData(extension.id, api.chat.get(), value)
    }),
    context: Object.freeze({
      ...api.context,
      registerMode: item => registerContextMode({
        ...item,
        id: `${extension.id}.${item?.mode || ''}`,
        owner: extension.id,
        ownerName: extension.name || extension.id
      })
    })
  });
}

export function startExtensions(api) {
  if (extensionsLoadPromise) return extensionsLoadPromise;

  declaredTabsPromise = declareTabsFromExtensions(api);
  extensionsLoadPromise = loadExtensions(api);
  return extensionsLoadPromise;
}

export function extensionsReady() {
  return extensionsLoadPromise || Promise.resolve([]);
}

export function declaredTabsReady() {
  return declaredTabsPromise || Promise.resolve();
}

async function declareTabsFromExtensions(api) {
  let data;

  try {
    const response = await fetch('/api/extensions');
    if (!response.ok) return null;
    data = await response.json();
  } catch (error) {
    console.error('Failed to load extension list', error);
    return null;
  }

  const extensions = data.extensions || [];
  primeExtensionData(extensions);
  declareExtensionShortcuts(extensions);
  declareCharacterImportFormats(extensions);
  declareCharacterExportFormats(extensions);
  return { data, tabs: declareExtensionTabs(api, extensions.filter(extension => extension.clientUrl !== null)) };
}

function optionValue(extension, option) {
  const data = extension.data;
  if (!data || typeof data !== 'object') return undefined;
  return data[option];
}

function tabVisibility(api, condition, extension) {
  if (typeof condition === 'function') return condition;
  if (typeof condition === 'string') {
    const predicate = tabConditions[condition];
    if (!predicate) {
      console.error(`Unknown tab condition: ${condition}`);
      return () => false;
    }
    return () => predicate(api, extension);
  }
  if (condition && typeof condition === 'object' && typeof condition.option === 'string') {
    return () => {
      const value = optionValue(extension, condition.option);
      return value === undefined ? condition.default === true : Boolean(value);
    };
  }
  return undefined;
}

export function declareExtensionTabs(api, extensions) {
  const declared = new Map();
  for (const extension of extensions) {
    if (!extension.enabled || !Array.isArray(extension.tabs)) continue;
    const disposers = declared.get(extension.id) || [];
    for (const tab of extension.tabs) {
      try {
        disposers.push(registerTab(tab.place || 'main', {
          id: tab.id,
          label: tab.label,
          shortLabel: tab.shortLabel,
          icon: tab.icon,
          order: tab.order,
          extension: extension.id,
          when: tabVisibility(api, tab.when, extension)
        }));
      } catch (error) {
        console.error(`Failed to declare tab ${tab.id} of extension ${extension.id}`, error);
      }
    }
    declared.set(extension.id, disposers);
  }
  return declared;
}

function isTabSlot(value) {
  return Boolean(value) && typeof value === 'object'
    && typeof value.provide === 'function'
    && typeof value.promise?.then === 'function';
}

export function attachDeclaredTabs(module, extension, state) {
  const promises = [];
  for (const tab of extension.tabs || []) {
    if (!tab.exportName) continue;
    const placement = tab.place || 'main';
    const slot = module[tab.exportName];
    if (!isTabSlot(slot)) {
      console.error(`Tab export ${tab.exportName} of extension ${extension.id} is not a tab slot`);
      removeTab(placement, tab.id, extension.id);
      continue;
    }
    const promise = slot.promise.then(provided => {
      if (!provided || !state.alive) return;
      try {
        resolveTab(placement, tab.id, provided, extension.id);
      } catch (error) {
        console.error(`Failed to fill tab ${tab.id} of extension ${extension.id}`, error);
      }
    }).catch(error => {
      console.error(`Failed to fill tab ${tab.id} of extension ${extension.id}`, error);
    });
    promises.push(promise);
  }
  return promises;
}

async function loadExtensions(api) {
  const declared = await declaredTabsPromise;
  if (!declared) return [];

  const { data, tabs: tabsByExtension } = declared;
  const targets = (data.extensions || []).filter(extension => extension.enabled && extension.clientUrl);
  const imported = await Promise.all(targets.map(async extension => {
    try {
      const url = `${extension.clientUrl}?v=${encodeURIComponent(extension.version || '0')}`;
      return { extension, module: await import(url) };
    } catch (error) {
      console.error(`Failed to load extension ${extension.id}`, error);
      return { extension, module: null };
    }
  }));

  const prepared = [];
  for (const { extension, module } of imported) {
    const disposeTabs = tabsByExtension.get(extension.id) || [];
    if (!module) {
      for (const disposeTab of disposeTabs) disposeTab();
      continue;
    }
    const tabState = { alive: true };
    attachDeclaredTabs(module, extension, tabState);
    prepared.push({ extension, module, disposeTabs, tabState });
  }

  const loaded = await Promise.all(prepared.map(async ({ extension, module, disposeTabs, tabState }) => {
    try {
      if (typeof module.setup !== 'function') {
        throw new Error('Extension does not export setup');
      }
      const dispose = await module.setup(scopeExtensionApi(api, extension), extension);
      enabledExtensionIds.add(extension.id);
      return {
        ...extension,
        dispose: () => {
          tabState.alive = false;
          for (const disposeTab of disposeTabs) disposeTab();
          if (typeof dispose === 'function') dispose();
        }
      };
    } catch (error) {
      tabState.alive = false;
      for (const disposeTab of disposeTabs) disposeTab();
      console.error(`Failed to load extension ${extension.id}`, error);
      return null;
    }
  }));

  return loaded.filter(Boolean);
}
