export const GROUP_METADATA_KEY = 'group';

function cleanName(value) {
  return String(value ?? '').trim();
}

export function normalizeGroupCharacters(value) {
  const list = Array.isArray(value?.characters) ? value.characters : [];
  const seen = new Set();
  const characters = [];
  for (const item of list) {
    const id = cleanName(item?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    characters.push({ id, name: cleanName(item?.name) || id });
  }
  return characters;
}

export function groupFromHeader(header) {
  const value = header?.chat_metadata?.[GROUP_METADATA_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const characters = normalizeGroupCharacters(value);
  return characters.length > 1 ? { characters } : null;
}
