const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  '[fd00:ec2::254]',
  'fd00:ec2::254'
]);

export function validateHttpUrl(value, label = 'URL', options = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error(`${label} is required`);
  const maxLength = Number.isFinite(options.maxLength) ? options.maxLength : 2048;
  if (raw.length > maxLength) throw new Error(`${label} is too long`);

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use http or https`);
  }
  if (url.username || url.password) throw new Error(`${label} must not contain credentials`);
  if (url.search || url.hash) throw new Error(`${label} must not contain a query or fragment`);
  if (BLOCKED_HOSTS.has(url.hostname.toLowerCase())) throw new Error(`${label} host is not allowed`);

  return raw.replace(/\/+$/, '');
}

export function createTimeoutSignal(signal, timeoutMs) {
  const controller = new AbortController();
  const active = Number.isFinite(timeoutMs) && timeoutMs > 0;
  let timer = null;
  let didTimeout = false;

  const abort = () => controller.abort();
  const arm = () => {
    if (!active) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      didTimeout = true;
      abort();
    }, timeoutMs);
  };

  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  arm();

  return {
    signal: controller.signal,
    timedOut() {
      return didTimeout;
    },
    reset() {
      if (didTimeout || controller.signal.aborted) return;
      arm();
    },
    cleanup() {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  };
}

function errorMessageFromValue(value, depth) {
  if (typeof value === 'string') return upstreamErrorMessage(value, depth + 1);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const base = typeof value.message === 'string' ? value.message.trim() : '';
  if (!base) return '';

  const metadata = value.metadata && typeof value.metadata === 'object' && !Array.isArray(value.metadata)
    ? value.metadata
    : null;
  if (!metadata) return base;

  const raw = typeof metadata.raw === 'string' ? metadata.raw.trim() : '';
  const rawDetail = raw ? upstreamErrorMessage(raw, depth + 1) : '';
  const tags = [];
  if (typeof metadata.provider_name === 'string' && metadata.provider_name.trim()) {
    tags.push(metadata.provider_name.trim());
  }
  if (typeof metadata.provider_error_code === 'string' && metadata.provider_error_code.trim()) {
    tags.push(metadata.provider_error_code.trim());
  }
  const code = Number(value.code);
  if (Number.isFinite(code) && code >= 100 && code <= 599) tags.push(`HTTP ${code}`);
  const retryAfter = Number(metadata.retry_after_seconds ?? metadata.retry_after_seconds_raw);
  if (Number.isFinite(retryAfter) && retryAfter > 0) tags.push(`retry after ${retryAfter}s`);

  const label = tags.length > 0 ? `${base} (${tags.join(', ')})` : base;
  if (rawDetail && rawDetail !== base) return `${label}: ${rawDetail}`;
  return label;
}

export function upstreamErrorMessage(value, depth = 0) {
  if (depth > 5) return '';
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return '';
    try {
      return upstreamErrorMessage(JSON.parse(text), depth + 1);
    } catch {
      return text;
    }
  }
  if (!value || typeof value !== 'object') return '';
  if (!Array.isArray(value)) {
    if (value.error !== undefined && value.error !== null) {
      const nested = errorMessageFromValue(value.error, depth);
      if (nested) return nested;
    }
    const message = errorMessageFromValue(value, depth);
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
