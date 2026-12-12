import { reactive } from 'vue';

const FIELD_TYPES = new Set(['boolean', 'number', 'text', 'textarea', 'enum', 'custom']);
const MAX_FIELDS = 100;
const MAX_PATH = 100;
const MAX_LABEL = 120;
const RESERVED_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

export const settingFields = reactive([]);

function pathParts(path) {
  const parts = Array.isArray(path) ? path : (typeof path === 'string' ? path.split('.') : null);
  if (!parts) return null;
  if (parts.some(part => typeof part !== 'string' || !part || RESERVED_SEGMENTS.has(part))) return null;
  return parts;
}

function validExtensionId(extensionId) {
  return typeof extensionId === 'string'
    && extensionId.length > 0
    && extensionId.length <= 100
    && !extensionId.includes(':')
    && !/[\u0000-\u001f\u007f]/.test(extensionId);
}

function componentLike(value) {
  return Boolean(value) && (typeof value === 'object' || typeof value === 'function');
}

function normalizeOptions(options) {
  if (options === undefined) return [];
  if (!Array.isArray(options)) throw new Error('Setting field options must be an array');
  if (options.length > 100) throw new Error('Setting field has too many options');
  const seen = new Set();
  return options.map(option => {
    if (!option || typeof option !== 'object' || Array.isArray(option)) {
      throw new Error('Setting field option must be an object');
    }
    const id = option.id === undefined ? option.value : option.id;
    if (!(typeof id === 'string' || typeof id === 'number') || id === '') {
      throw new Error('Setting field option id is required');
    }
    if (typeof option.label !== 'string' || !option.label.trim()) {
      throw new Error('Setting field option label is required');
    }
    if (seen.has(String(id))) throw new Error(`Duplicate setting field option id: ${id}`);
    seen.add(String(id));
    return Object.freeze({ ...option, id });
  });
}

export function normalizeFieldDescriptors(fields) {
  if (fields === undefined) return [];
  if (!Array.isArray(fields)) throw new Error('Setting fields must be an array');
  if (fields.length > MAX_FIELDS) throw new Error('Too many setting fields');
  const seen = new Set();
  return fields.map(field => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) {
      throw new Error('Setting field must be an object');
    }
    const parts = pathParts(field.path);
    if (!parts || field.path.length > MAX_PATH || /[\u0000-\u001f\u007f]/.test(field.path)) {
      throw new Error('Setting field path is invalid');
    }
    if (seen.has(field.path)) throw new Error(`Duplicate setting field path: ${field.path}`);
    seen.add(field.path);
    if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > MAX_LABEL) {
      throw new Error(`Setting field label is required: ${field.path}`);
    }
    const type = field.type === undefined ? 'text' : field.type;
    if (!FIELD_TYPES.has(type)) throw new Error(`Unknown setting field type: ${type}`);
    const options = normalizeOptions(field.options);
    if (type === 'enum' && options.length === 0) {
      throw new Error(`Setting field options are required for ${field.path}`);
    }
    if (type === 'custom' && !field.panelControl && !field.quickControl) {
      throw new Error(`Setting field custom control is required: ${field.path}`);
    }
    for (const key of ['min', 'max', 'step', 'order', 'rows']) {
      if (field[key] !== undefined && !Number.isFinite(field[key])) {
        throw new Error(`Setting field ${key} must be a number: ${field.path}`);
      }
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      throw new Error(`Setting field range is invalid: ${field.path}`);
    }
    if (field.show !== undefined && typeof field.show !== 'function') {
      throw new Error(`Setting field show must be a function: ${field.path}`);
    }
    if (field.coerce !== undefined && typeof field.coerce !== 'function') {
      throw new Error(`Setting field coerce must be a function: ${field.path}`);
    }
    if (field.loadOptions !== undefined && typeof field.loadOptions !== 'function') {
      throw new Error(`Setting field loadOptions must be a function: ${field.path}`);
    }
    for (const key of ['head', 'panelControl', 'quickControl']) {
      if (field[key] !== undefined && !componentLike(field[key])) {
        throw new Error(`Setting field ${key} must be a component: ${field.path}`);
      }
    }
    for (const key of ['description', 'hint', 'tooltip', 'unit', 'unitTitle', 'keywords', 'emptyLabel', 'emptyText', 'placeholder']) {
      if (field[key] !== undefined && typeof field[key] !== 'string') {
        throw new Error(`Setting field ${key} must be a string: ${field.path}`);
      }
    }
    return Object.freeze({
      ...field,
      type,
      options,
      order: field.order === undefined ? 0 : field.order,
      canPin: field.canPin !== false && field.secret !== true,
      slider: type === 'number' ? field.slider !== false : false
    });
  });
}

export function coerceFieldValue(field, raw) {
  if (!field) return undefined;
  if (typeof field.coerce === 'function') {
    const coerced = field.coerce(raw);
    return coerced;
  }
  if (field.type === 'boolean') return Boolean(raw);
  if (field.type === 'number') {
    if (raw === '' || raw === null || raw === undefined) {
      return Object.prototype.hasOwnProperty.call(field, 'emptyAs') ? field.emptyAs : undefined;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return undefined;
    const rounded = field.integer ? Math.round(parsed) : parsed;
    const min = Number.isFinite(field.min) ? field.min : -Infinity;
    const max = Number.isFinite(field.max) ? field.max : Infinity;
    return Math.min(max, Math.max(min, rounded));
  }
  if (field.type === 'enum') {
    const option = (field.options || []).find(item => String(item.id) === String(raw));
    return option ? option.id : undefined;
  }
  if (field.type === 'text' || field.type === 'textarea') {
    return raw === null || raw === undefined ? '' : String(raw);
  }
  return raw;
}

export function valueAtPath(value, path) {
  if (path === undefined || path === null || path === '') return value;
  if (Array.isArray(path) && path.length === 0) return value;
  const parts = pathParts(path);
  if (!parts) return undefined;
  let current = value;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    const own = Object.prototype.propertyIsEnumerable.call(current, part);
    const next = current[part];
    if (!own) return undefined;
    current = next;
  }
  return current;
}

export function setValueAtPath(target, path, value) {
  const parts = pathParts(path);
  if (!parts || !target || typeof target !== 'object') return false;
  let current = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (!current[part] || typeof current[part] !== 'object' || Array.isArray(current[part])) {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
  return true;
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
