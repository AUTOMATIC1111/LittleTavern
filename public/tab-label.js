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

export function classForLabel(prefix, label) {
  const base = String(prefix ?? '').trim();
  const slug = String(label ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base && slug ? `${base}-${slug}` : '';
}
