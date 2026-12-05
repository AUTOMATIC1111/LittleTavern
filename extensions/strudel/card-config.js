const MAX_OVERRIDES = 5000;
const MAX_ID_LENGTH = 500;

export function normalizeCardSoundConfig(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const overrides = {};
  let count = 0;
  if (source.overrides && typeof source.overrides === 'object' && !Array.isArray(source.overrides)) {
    for (const [id, enabled] of Object.entries(source.overrides)) {
      if (typeof id !== 'string' || !id.startsWith('card:') || id.length > MAX_ID_LENGTH) continue;
      if (typeof enabled !== 'boolean') continue;
      overrides[id] = enabled;
      count += 1;
      if (count >= MAX_OVERRIDES) break;
    }
  }
  return {
    defaultEnabled: source.defaultEnabled !== false,
    overrides
  };
}
