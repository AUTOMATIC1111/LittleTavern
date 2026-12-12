import { isPlainObject } from './primitives.js';

export function parametersObject(value) {
  return isPlainObject(value) ? value : {};
}

export function extractExtraParameters(params, fields) {
  const known = new Set((Array.isArray(fields) ? fields : []).map(field => field.name));
  const extras = {};
  for (const [key, value] of Object.entries(parametersObject(params))) {
    if (!known.has(key)) extras[key] = value;
  }
  return extras;
}

export function cloneParameters(value) {
  return JSON.parse(JSON.stringify(parametersObject(value)));
}

export function isSliderParameter(field) {
  if (field.type !== 'number' && field.type !== 'integer') return false;
  if (!Number.isFinite(field.min) || !Number.isFinite(field.max)) return false;
  return field.max > field.min && field.max - field.min <= 1000;
}

export function isWideParameter(field) {
  return field.type === 'text' || field.type === 'json' || field.type === 'string-list';
}

export function parameterStep(field) {
  if (Number.isFinite(field.step)) return field.step;
  return field.type === 'integer' ? 1 : 'any';
}

export function parameterPlaceholder(field) {
  if (field.type === 'json') return '{}';
  if (field.type === 'string-list') return 'One value per line';
  if (field.type === 'text') return 'unset';
  return 'unset';
}

export function parameterRows(field) {
  if (field.type === 'json') return 6;
  if (field.type === 'text') return 5;
  if (field.type === 'string-list') return 4;
  return 4;
}

export function parameterValueToEditor(field, value) {
  if (field.type === 'boolean') {
    if (value === true) return 'true';
    if (value === false) return 'false';
    return '';
  }
  if (field.type === 'string-list') {
    if (Array.isArray(value)) return value.map(item => String(item)).join('\n');
    return value === undefined || value === null ? '' : String(value);
  }
  if (field.type === 'json') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return '';
    }
  }
  return value === undefined || value === null ? '' : String(value);
}

export function parameterEditorToValue(field, raw) {
  const label = field.label || field.name;
  if (field.type === 'boolean') {
    if (raw === '' || raw === null || raw === undefined) return { set: false };
    return { set: true, value: raw === 'true' };
  }
  if (field.type === 'number' || field.type === 'integer') {
    if (raw === '' || raw === null || raw === undefined) return { set: false };
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`${label} must be a number.`);
    return { set: true, value };
  }
  if (field.type === 'string-list') {
    if (typeof raw !== 'string' || !raw.trim()) return { set: false };
    return {
      set: true,
      value: raw.split(/\r?\n/).map(item => item.trim()).filter(item => item.length > 0)
    };
  }
  if (field.type === 'json') {
    if (typeof raw !== 'string' || !raw.trim()) return { set: false };
    try {
      return { set: true, value: JSON.parse(raw) };
    } catch {
      throw new Error(`${label} must be valid JSON.`);
    }
  }
  if (field.type === 'enum') {
    if (raw === '' || raw === null || raw === undefined) return { set: false };
    const option = (field.options || []).find(item => String(item.value) === String(raw));
    return { set: true, value: option ? option.value : raw };
  }
  if (raw === '' || raw === null || raw === undefined) return { set: false };
  return { set: true, value: String(raw) };
}

export function formatExtraParameters(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '{}';
  if (Object.keys(value).length === 0) return '{}';
  return JSON.stringify(value, null, 2);
}

export function parseExtraParameters(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: true, value: {}, error: '' };
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, value: null, error: 'Extra parameters must be a JSON object.' };
    }
    return { ok: true, value, error: '' };
  } catch {
    return { ok: false, value: null, error: 'Extra parameters must be valid JSON.' };
  }
}
