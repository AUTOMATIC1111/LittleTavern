import { enabledExtensionIds } from './registry.js';
import { primeExtensionData } from './storage.js';

let extensionsLoadPromise = null;

export function startExtensions(api) {
  if (!extensionsLoadPromise) extensionsLoadPromise = loadExtensions(api);
  return extensionsLoadPromise;
}

export function extensionsReady() {
  return extensionsLoadPromise || Promise.resolve([]);
}

export async function loadExtensions(api) {
  let data;

  try {
    const response = await fetch('/api/extensions');
    if (!response.ok) return [];
    data = await response.json();
  } catch (error) {
    console.error('Failed to load extension list', error);
    return [];
  }

  primeExtensionData(data.extensions);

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

  const loaded = [];

  for (const { extension, module } of imported) {
    if (!module) continue;
    try {
      if (typeof module.setup !== 'function') {
        throw new Error('Extension does not export setup');
      }
      const dispose = await module.setup(api, extension);
      enabledExtensionIds.add(extension.id);
      loaded.push({ ...extension, dispose });
    } catch (error) {
      console.error(`Failed to load extension ${extension.id}`, error);
    }
  }

  return loaded;
}
