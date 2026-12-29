const FIELD_TYPES = new Set(['boolean', 'number', 'integer', 'text', 'textarea', 'enum', 'custom']);
const MAX_FIELDS = 100;
const MAX_PATH = 100;
const MAX_LABEL = 120;
const RESERVED_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

function pathParts(path) {
  const parts = Array.isArray(path) ? path : (typeof path === 'string' ? path.split('.') : null);
  if (!parts) return null;
  if (parts.some(part => typeof part !== 'string' || !part || RESERVED_SEGMENTS.has(part))) return null;
  return parts;
}

function componentLike(value) {
  return Boolean(value) && (typeof value === 'object' || typeof value === 'function');
}

function normalizeOptions(options, booleanField = false) {
  if (options === undefined) return [];
  if (!Array.isArray(options)) throw new Error('Setting field options must be an array');
  if (options.length > 100) throw new Error('Setting field has too many options');
  const seen = new Set();
  return options.map(option => {
    if (!option || typeof option !== 'object' || Array.isArray(option)) {
      throw new Error('Setting field option must be an object');
    }
    const id = option.id === undefined ? option.value : option.id;
    const validId = booleanField
      ? typeof id === 'boolean'
      : (typeof id === 'string' || typeof id === 'number') && id !== '';
    if (!validId) {
      throw new Error('Setting field option id is required');
    }
    if (typeof option.label !== 'string' || !option.label.trim()) {
      throw new Error('Setting field option label is required');
    }
    for (const key of ['description', 'title']) {
      if (option[key] !== undefined && typeof option[key] !== 'string' && typeof option[key] !== 'function') {
        throw new Error(`Setting field option ${key} must be a string or function`);
      }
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
    if (field.pinId !== undefined && (typeof field.pinId !== 'string' || !field.pinId.trim() || field.pinId.length > 200)) {
      throw new Error(`Setting field pinId is invalid: ${field.path}`);
    }
    if (field.category !== undefined && (typeof field.category !== 'string' || !field.category.trim())) {
      throw new Error(`Setting field category is invalid: ${field.path}`);
    }
    if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > MAX_LABEL) {
      throw new Error(`Setting field label is required: ${field.path}`);
    }
    const type = field.type === undefined ? 'text' : field.type;
    if (!FIELD_TYPES.has(type)) throw new Error(`Unknown setting field type: ${type}`);
    const options = normalizeOptions(field.options, type === 'boolean');
    if (type === 'enum' && options.length === 0) {
      throw new Error(`Setting field options are required for ${field.path}`);
    }
    if (type === 'boolean' && options.length > 0) {
      if (options.length !== 2
        || !options.some(option => option.id === true)
        || !options.some(option => option.id === false)) {
        throw new Error(`Boolean setting field options must define true and false: ${field.path}`);
      }
      if (field.control !== undefined && field.control !== 'segmented') {
        throw new Error(`Boolean setting field options require segmented control: ${field.path}`);
      }
    }
    if (type === 'boolean' && field.control === 'segmented' && options.length === 0) {
      throw new Error(`Segmented boolean setting field options are required for ${field.path}`);
    }
    if (type === 'custom' && !field.panelControl && !field.quickControl) {
      throw new Error(`Setting field custom control is required for ${field.path}`);
    }
    for (const key of ['min', 'max', 'step', 'order', 'rows', 'multiple']) {
      if (field[key] !== undefined && !Number.isFinite(field[key])) {
        throw new Error(`Setting field ${key} must be a number: ${field.path}`);
      }
    }
    if (field.multiple !== undefined && field.multiple <= 0) {
      throw new Error(`Setting field multiple must be positive: ${field.path}`);
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      throw new Error(`Setting field range is invalid: ${field.path}`);
    }
    if (field.panel !== undefined && typeof field.panel !== 'boolean') {
      throw new Error(`Setting field panel must be a boolean: ${field.path}`);
    }
    if (field.softMax !== undefined && typeof field.softMax !== 'boolean') {
      throw new Error(`Setting field softMax must be a boolean: ${field.path}`);
    }
    if (field.show !== undefined && typeof field.show !== 'function') {
      throw new Error(`Setting field show must be a function: ${field.path}`);
    }
    if (field.disabled !== undefined && typeof field.disabled !== 'function') {
      throw new Error(`Setting field disabled must be a function: ${field.path}`);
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
    const normalized = {
      ...field,
      type,
      options,
      order: field.order === undefined ? 0 : field.order,
      canPin: field.canPin !== false && field.secret !== true,
      slider: type === 'number' || type === 'integer' ? field.slider !== false : false
    };
    if (type === 'boolean' && options.length > 0) normalized.control = 'segmented';
    return Object.freeze(normalized);
  });
}

export function isFieldDisabled(field, values) {
  if (typeof field?.disabled !== 'function') return false;
  try {
    return Boolean(field.disabled(values));
  } catch {
    return false;
  }
}

export function coerceFieldValue(field, raw) {
  if (!field) return undefined;
  if (typeof field.coerce === 'function') {
    const coerced = field.coerce(raw);
    return coerced;
  }
  if (field.type === 'boolean') return Boolean(raw);
  if (field.type === 'number' || field.type === 'integer') {
    if (raw === '' || raw === null || raw === undefined) {
      return Object.prototype.hasOwnProperty.call(field, 'emptyAs') ? field.emptyAs : undefined;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return undefined;
    const rounded = field.type === 'integer' ? Math.round(parsed) : parsed;
    const multiple = Number.isFinite(field.multiple) && field.multiple > 0 ? field.multiple : 0;
    const stepped = multiple ? Math.round(rounded / multiple) * multiple : rounded;
    const min = Number.isFinite(field.min) ? field.min : -Infinity;
    const max = Number.isFinite(field.max) && field.softMax !== true ? field.max : Infinity;
    return Math.min(max, Math.max(min, stepped));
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
