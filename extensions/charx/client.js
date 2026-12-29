import { CHARX_SETTING_FIELDS, DEFAULT_CHARX_SETTINGS, normalizeCharxSettings } from './settings.js';

export async function setup(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: DEFAULT_CHARX_SETTINGS,
    normalize: normalizeCharxSettings,
    fields: CHARX_SETTING_FIELDS
  });
  const disposers = [
    api.ui.registerSettingsPanel({
      extension,
      settings,
      label: 'Charx import',
      category: 'card-import',
      order: 10
    }),
    settings.dispose
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}
