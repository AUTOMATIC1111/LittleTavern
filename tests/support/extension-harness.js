import { api } from '../../public/api.js';
import { enabledExtensionIds } from '../../public/extension-core/registry.js';
import { bindApp } from '../../public/extension-core/services.js';
import { resetExtensionState } from './reset.js';

export async function setupExtension(harness, id, options = {}) {
  resetExtensionState();
  enabledExtensionIds.add(id);
  bindApp(harness.app);
  const extension = {
    id,
    name: options.name || id,
    description: options.description || '',
    version: options.version || '1.0.0'
  };
  const storage = { data: options.storage || {} };

  harness.env.route('GET', `/api/extensions/${id}/data`, () => ({ data: storage.data }));
  harness.env.route('PUT', `/api/extensions/${id}/data`, request => {
    const value = request.json;
    if (value && typeof value === 'object' && !Array.isArray(value)) storage.data = value;
    return { data: storage.data };
  });

  const module = await import(new URL(`../../extensions/${id}/client.js`, import.meta.url).href);
  const dispose = await module.setup(api, extension);

  return {
    id,
    api,
    extension,
    module,
    storage,
    async close() {
      await dispose?.();
      resetExtensionState();
    }
  };
}
