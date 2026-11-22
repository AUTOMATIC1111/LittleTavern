const sources = new Map();

function secretPaths(value) {
  if (!Array.isArray(value)) return [];
  const paths = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const parts = item.split('.').map(part => part.trim());
    if (parts.length > 0 && parts.every(Boolean)) paths.push(parts);
  }
  return paths;
}

function isSecretPath(secrets, segments) {
  return secrets.some(secret => secret.every((part, index) => segments[index] === part));
}

export function setOptionSource(id, values, secret = []) {
  if (typeof id !== 'string' || !id) return;
  sources.set(id, { values, secrets: secretPaths(secret) });
}

export function deleteOptionSource(id) {
  sources.delete(id);
}

export function getOptionValue(key) {
  const path = String(key ?? '').trim();
  if (!path) return undefined;
  const dot = path.indexOf('.');
  if (dot <= 0 || dot === path.length - 1) return undefined;
  const source = sources.get(path.slice(0, dot));
  if (!source) return undefined;
  const segments = path.slice(dot + 1).split('.');
  if (segments.some(part => !part)) return undefined;
  if (isSecretPath(source.secrets, segments)) return undefined;
  let current = source.values;
  for (const part of segments) {
    if (part === '__proto__' || part === 'prototype' || part === 'constructor') return undefined;
    if (current === null || typeof current !== 'object') return undefined;
    if (!Object.prototype.propertyIsEnumerable.call(current, part)) return undefined;
    current = current[part];
  }
  if (current === null || typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean') {
    return current;
  }
  return undefined;
}
