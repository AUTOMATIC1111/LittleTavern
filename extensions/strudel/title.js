const LOOP_KEYS = new Set(['music', 'looping', 'looing']);
const TAG_PATTERN = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*=\s*([^;]*?)\s*$/;

export function parseTitle(value) {
  const segments = String(value ?? '').split(';');
  const kept = [];
  let loop = false;
  let category = '';

  for (const segment of segments) {
    const match = TAG_PATTERN.exec(segment);
    if (!match) {
      kept.push(segment);
      continue;
    }
    const key = match[1].toLowerCase();
    if (key === 'category') {
      category = match[2].trim();
      continue;
    }
    if (LOOP_KEYS.has(key)) {
      loop = match[2].trim() === '1';
      continue;
    }
    kept.push(segment);
  }

  return {
    title: kept.join(';').trim() || 'Untitled',
    loop,
    category
  };
}

export function formatTitle(title, loop = false, category = '') {
  const parts = [String(title ?? '').trim() || 'Untitled'];
  const name = String(category ?? '').trim();
  if (name) parts.push(`category=${name}`);
  if (loop) parts.push('music=1');
  return parts.join('; ');
}
