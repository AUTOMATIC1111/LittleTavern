export const NUMERIC_UI_SETTINGS = Object.freeze({
  blurStrength: { min: 0, max: 30 },
  fontScale: { min: 0.8, max: 1.4 },
  toastDuration: { min: 1, max: 30 },
  toastAnimation: { min: 40, max: 1000 },
  characterPageSize: { min: 5, max: 200, integer: true }
});

export function isValidNumericUiSetting(key, value) {
  const bounds = NUMERIC_UI_SETTINGS[key];
  if (!bounds) return false;
  if (!Number.isFinite(value)) return false;
  if (bounds.integer && !Number.isInteger(value)) return false;
  return value >= bounds.min && value <= bounds.max;
}

export function clampNumericUiSetting(key, value) {
  const bounds = NUMERIC_UI_SETTINGS[key];
  if (!bounds || !Number.isFinite(value)) return undefined;
  return Math.min(bounds.max, Math.max(bounds.min, value));
}
