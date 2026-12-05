export function categoryKey(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

export function categoryLabel(value) {
  const label = String(value ?? '').trim() || 'Uncategorized';
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

export function formatSoundCatalog(sounds) {
  const lines = [];
  for (const group of groupSounds(sounds, 'catalog')) {
    lines.push(`${categoryLabel(group.label)}:`);
    for (const sound of group.sounds) lines.push(`- ${sound.name}`);
    lines.push('');
  }
  if (lines.length) lines.pop();
  return lines.join('\n');
}

export function groupSounds(sounds, scope = '') {
  const groups = new Map();
  for (const sound of Array.isArray(sounds) ? sounds : []) {
    const label = String(sound?.category ?? '').trim();
    const key = categoryKey(label);
    let group = groups.get(key);
    if (!group) {
      group = {
        id: `${scope}:${key}`,
        key,
        label: label || 'Uncategorized',
        sounds: []
      };
      groups.set(key, group);
    }
    group.sounds.push(sound);
  }
  return [...groups.values()].sort((left, right) => {
    if (!left.key) return 1;
    if (!right.key) return -1;
    return left.key.localeCompare(right.key);
  });
}
