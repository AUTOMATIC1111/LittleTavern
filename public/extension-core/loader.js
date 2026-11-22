import { enabledExtensionIds } from './registry.js';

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

  const loaded = [];

  for (const extension of data.extensions || []) {
    if (!extension.enabled || !extension.clientUrl) continue;
    try {
      const url = `${extension.clientUrl}?v=${encodeURIComponent(extension.version || '0')}`;
      const module = await import(url);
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
