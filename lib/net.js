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
