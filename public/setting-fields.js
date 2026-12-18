import { reactive } from 'vue';
import { coerceFieldValue, normalizeFieldDescriptors, setValueAtPath, valueAtPath } from './field-descriptors.js';

export { coerceFieldValue, normalizeFieldDescriptors, setValueAtPath, valueAtPath };

export const settingFields = reactive([]);

function validExtensionId(extensionId) {
  return typeof extensionId === 'string'
    && extensionId.length > 0
    && extensionId.length <= 100
    && !extensionId.includes(':')
    && !/[\u0000-\u001f\u007f]/.test(extensionId);
}

export function registerSettingFields({ extensionId, fields, settings } = {}) {
  if (!validExtensionId(extensionId)) throw new Error('Setting fields require a valid extension id');
  const normalized = normalizeFieldDescriptors(fields);
  if (normalized.length === 0) return () => {};
  if (!settings || typeof settings !== 'object') {
    throw new Error('Setting fields require a settings controller');
  }
  for (const field of normalized) {
    if (`ext:${extensionId}:${field.path}`.length > 200) {
      throw new Error(`Setting field path is too long for a Quick pin: ${field.path}`);
    }
  }
  for (let index = settingFields.length - 1; index >= 0; index -= 1) {
    if (settingFields[index].extensionId === extensionId) settingFields.splice(index, 1);
  }
  const entry = { extensionId, fields: normalized, settings };
  settingFields.push(entry);
  return () => {
    const index = settingFields.indexOf(entry);
    if (index !== -1) settingFields.splice(index, 1);
  };
}

export function findSettingField(extensionId, path) {
  for (const entry of settingFields) {
    if (entry.extensionId !== extensionId) continue;
    const field = entry.fields.find(item => item.path === path);
    if (field) return { field, settings: entry.settings };
  }
  return null;
}
