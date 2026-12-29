import { reactive } from 'vue';

const RESERVED_EXPORT_FORMATS = new Set(['png', 'json']);
export const characterExportFormats = reactive([]);

export function declareCharacterExportFormats(extensions) {
  const formats = [];
  const seen = new Set();
  for (const extension of Array.isArray(extensions) ? extensions : []) {
    if (!extension || extension.enabled !== true || !Array.isArray(extension.characterExports)) continue;
    for (const declaration of extension.characterExports) {
      if (!declaration || typeof declaration.id !== 'string' || !declaration.id) continue;
      if (seen.has(declaration.id) || RESERVED_EXPORT_FORMATS.has(declaration.id)) continue;
      seen.add(declaration.id);
      formats.push({
        extensionId: String(extension.id ?? ''),
        id: declaration.id,
        label: typeof declaration.label === 'string' && declaration.label ? declaration.label : declaration.id.toUpperCase(),
        title: typeof declaration.title === 'string' && declaration.title ? declaration.title : `Export as ${declaration.id}`,
        order: Number.isFinite(declaration.order) ? declaration.order : 0
      });
    }
  }
  characterExportFormats.splice(0, characterExportFormats.length, ...formats);
}
