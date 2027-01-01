const SHORT_LABEL = /^[A-Z0-9]{1,7}$/;

export function normalizeShortLabel(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim().toUpperCase();
  return SHORT_LABEL.test(text) ? text : '';
}

export function shortTabLabel(label, declared) {
  const short = normalizeShortLabel(declared);
  if (short) return short;
  return String(label ?? '').trim().slice(0, 5).toUpperCase();
}

export function tabShortClass(label, declared) {
  const text = shortTabLabel(label, declared);
  return text ? `tab-${text.toLowerCase()}` : '';
}
