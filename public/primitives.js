export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function reasoningOf(message) {
  const extra = message?.extra;
  if (!extra) return '';
  if (typeof extra.reasoning === 'string') return extra.reasoning;
  if (typeof extra.reasoning_content === 'string') return extra.reasoning_content;
  return '';
}
