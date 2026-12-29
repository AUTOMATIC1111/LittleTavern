import {
  CHARX_EXPORT_SETTING_FIELDS,
  CHARX_IMPORT_SETTING_FIELDS,
  CHARX_SETTING_FIELDS,
  DEFAULT_CHARX_SETTINGS,
  normalizeCharxSettings
} from './settings.js';

export async function setup(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: DEFAULT_CHARX_SETTINGS,
    normalize: normalizeCharxSettings,
    fields: CHARX_SETTING_FIELDS
  });
  const importPaths = new Set(CHARX_IMPORT_SETTING_FIELDS.map(field => field.path));
  const exportPaths = new Set(CHARX_EXPORT_SETTING_FIELDS.map(field => field.path));
  const fields = Array.isArray(settings.fields) ? settings.fields : CHARX_SETTING_FIELDS;
  const importFields = fields.filter(field => importPaths.has(field.path));
  const exportFields = fields.filter(field => exportPaths.has(field.path));
  const disposers = [
    api.ui.registerSettingsPanel({
      extension,
      settings,
      fields: importFields,
      label: 'Charx import',
      category: 'card-import',
      order: 10
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings,
      fields: exportFields,
      label: 'Charx export',
      category: 'card-export',
      order: 10
    }),
    settings.dispose
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}
