import fs from 'node:fs/promises';
import { api } from '../../public/api.js';
import { declareExtensionShortcuts, enabledExtensionIds } from '../../public/extension-core/registry.js';
import { attachDeclaredTabs, declareExtensionTabs, scopeExtensionApi } from '../../public/extension-core/loader.js';
import { bindApp } from '../../public/extension-core/services.js';
import { normalizeShortcutDeclarations } from '../../public/shortcuts.js';
import { resetExtensionState } from './reset.js';

let setupSeq = 0;

function awaitTabSlots(promises) {
  if (!promises.length) return Promise.resolve();
  let timer;
  return Promise.race([
    Promise.all(promises),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Extension did not provide a declared tab slot')), 1000);
    })
  ]).finally(() => clearTimeout(timer));
}

async function createExtension(harness, id, options = {}) {
  enabledExtensionIds.add(id);
  bindApp(harness.app);
  const manifest = JSON.parse(
    await fs.readFile(new URL(`../../extensions/${id}/manifest.json`, import.meta.url), 'utf8')
  );
  const data = options.storage || {};
  const extension = {
    id,
    name: options.name || id,
    description: options.description || '',
    version: options.version || '1.0.0',
    enabled: true,
    tabs: manifest.tabs || [],
    shortcuts: normalizeShortcutDeclarations(manifest.shortcuts),
    data
  };
  const storage = { data };

  harness.env.route('GET', `/api/extensions/${id}/data`, () => ({ data: storage.data }));
  harness.env.route('PUT', `/api/extensions/${id}/data`, request => {
    const value = request.json;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      storage.data = value;
      extension.data = value;
    }
    return { data: storage.data };
  });

  const tabsByExtension = declareExtensionTabs(api, [extension]);
  declareExtensionShortcuts([extension]);

  const moduleUrl = new URL(`../../extensions/${id}/client.js`, import.meta.url);
  moduleUrl.search = `?test=${++setupSeq}`;
  const module = await import(moduleUrl.href);
  const tabState = { alive: true };
  const tabPromises = attachDeclaredTabs(module, extension, tabState);
  const scopedApi = scopeExtensionApi(api, extension);
  const dispose = await module.setup(scopedApi, extension);
  await awaitTabSlots(tabPromises);

  const events = Object.freeze({
    ...scopedApi.events,
    emit(name, payload) {
      return scopedApi.events.emit(name, payload);
    }
  });

  return {
    id,
    api: Object.freeze({ ...scopedApi, events }),
    extension,
    module,
    storage,
    async close(options = {}) {
      tabState.alive = false;
      for (const disposeTab of tabsByExtension.get(id) || []) disposeTab();
      await dispose?.();
      if (options.reset !== false) resetExtensionState();
    }
  };
}

export async function setupExtension(harness, id, options = {}) {
  resetExtensionState();
  return createExtension(harness, id, options);
}

export async function setupExtensions(harness, entries) {
  resetExtensionState();
  const handles = [];
  try {
    for (const entry of entries) {
      handles.push(await createExtension(harness, entry.id, entry.options || {}));
    }
  } catch (error) {
    for (const handle of [...handles].reverse()) await handle.close({ reset: false });
    resetExtensionState();
    throw error;
  }
  return {
    handles,
    byId(id) {
      return handles.find(handle => handle.id === id) || null;
    },
    async close() {
      for (const handle of [...handles].reverse()) await handle.close({ reset: false });
      resetExtensionState();
    }
  };
}
