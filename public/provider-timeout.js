export const TIMEOUT_MIN_SECONDS = 5;
export const TIMEOUT_MAX_SECONDS = 60;
export const TIMEOUT_DEFAULT_SECONDS = 30;

export function timeoutSecondsFromMs(value) {
  if (value === 0) return '';
  const seconds = Number.isFinite(value) ? value / 1000 : TIMEOUT_DEFAULT_SECONDS;
  return Math.min(TIMEOUT_MAX_SECONDS, Math.max(TIMEOUT_MIN_SECONDS, seconds));
}

export function timeoutMsFromField(value) {
  if (value === '') return { ok: true, value: 0 };
  const seconds = value === undefined ? TIMEOUT_DEFAULT_SECONDS : Number(value);
  if (!Number.isFinite(seconds) || seconds < TIMEOUT_MIN_SECONDS || seconds > TIMEOUT_MAX_SECONDS) {
    return {
      ok: false,
      error: `Timeout must be between ${TIMEOUT_MIN_SECONDS} and ${TIMEOUT_MAX_SECONDS} seconds.`
    };
  }
  return { ok: true, value: Math.round(seconds * 1000) };
}
