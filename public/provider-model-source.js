function optionsKey(options) {
  if (!options || typeof options !== 'object') return '';
  return Object.keys(options)
    .sort()
    .filter(key => options[key] !== undefined)
    .map(key => `${key}:${JSON.stringify(options[key])}`)
    .join(',');
}

export function providerModelSourceKey(source = {}) {
  const id = String(source.id || '').trim();
  const type = String(source.type || 'generic').trim() || 'generic';
  const baseUrl = String(source.baseUrl || '').trim().replace(/\/+$/, '');
  const revision = Number(source.keyRevision) || 0;
  const keyState = source.clearKey
    ? 'none'
    : source.keyDirty
      ? `dirty:${revision}`
      : (source.hasKey ? 'stored' : 'none');
  return [id, type, baseUrl, optionsKey(source.options), keyState].join('\n');
}
