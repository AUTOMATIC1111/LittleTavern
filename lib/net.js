function objectMessage(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.message === 'string') {
    return value.message.trim();
  }
  return '';
}

export function upstreamErrorMessage(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return '';
    try {
      return upstreamErrorMessage(JSON.parse(text));
    } catch {
      return text;
    }
  }
  if (!value || typeof value !== 'object') return '';
  if (!Array.isArray(value)) {
    const message = objectMessage(value.error) || objectMessage(value);
    if (message) return message;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

export function describeFetchError(error) {
  const cause = error?.cause;
  const code = cause?.code || error?.code;
  if (typeof code === 'string' && code) {
    const address = cause?.address
      ? `${cause.address}${cause.port ? `:${cause.port}` : ''}`
      : '';
    return address ? `${code} (${address})` : code;
  }

  return cause?.message || error?.message || 'unknown error';
}
