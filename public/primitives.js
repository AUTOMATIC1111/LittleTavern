export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function deepEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function reasoningOf(message) {
  const extra = message?.extra;
  if (!extra) return '';
  if (typeof extra.reasoning === 'string') return extra.reasoning;
  if (typeof extra.reasoning_content === 'string') return extra.reasoning_content;
  const parts = Array.isArray(extra.parts) ? extra.parts : [];
  return parts
    .filter(part => part?.type === 'reasoning' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n\n');
}

export function moveItem(list, from, to) {
  if (!Array.isArray(list) || list.length === 0) return -1;
  let target = to;
  if (target > from) target -= 1;
  target = Math.max(0, Math.min(target, list.length - 1));
  const [item] = list.splice(from, 1);
  list.splice(target, 0, item);
  return target;
}

export function byDeclaredOrder(left, right) {
  const order = (left?.order || 0) - (right?.order || 0);
  if (order !== 0) return order;
  const leftId = String(left?.id ?? '');
  const rightId = String(right?.id ?? '');
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}
