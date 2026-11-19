import { api as httpApi } from '../http.js';

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function hasOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

export function defaultFor(field) {
  if (field.default !== undefined) return clone(field.default);
  if (field.type === 'boolean') return false;
  if (field.type === 'number' || field.type === 'integer') return null;
  if (field.type === 'enum') return field.options?.[0]?.value ?? '';
  return '';
}

export function fieldDefaults(fields) {
  const values = {};
  for (const field of fields) values[field.name] = defaultFor(field);
  return values;
}

export function uniqueName(base, names) {
  const used = new Set(names.map(name => name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let index = 2;
  while (used.has(`${base} ${index}`.toLowerCase())) index += 1;
  return `${base} ${index}`;
}

export async function loadProviders(state) {
  const data = await httpApi.imagegenProviders();
  state.providers = Array.isArray(data?.providers) ? data.providers : [];
}

export async function loadConnections(state) {
  const data = await httpApi.imagegenConnections();
  state.connections = Array.isArray(data?.connections) ? data.connections : [];
}
