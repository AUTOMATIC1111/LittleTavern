import { findSettingField } from './setting-fields.js';
import { QUICK_PIN_PREFIX, QUICK_SELECTION_PINS, coreSettingByPinId, parseExtensionPin } from './settings.js';

const CONNECTION_LABELS = Object.freeze({
  [QUICK_PIN_PREFIX.active]: 'Connection',
  [QUICK_PIN_PREFIX.model]: 'Model',
  [QUICK_PIN_PREFIX.timeout]: 'Timeout',
  [QUICK_PIN_PREFIX.adjacent]: 'Adjacent messages from same role',
  [QUICK_PIN_PREFIX.system]: 'System message in the middle of chat',
  [QUICK_PIN_PREFIX.extras]: 'Extra parameters'
});

const SELECTION_LABELS = Object.freeze({
  [QUICK_SELECTION_PINS.context]: 'Context',
  [QUICK_SELECTION_PINS.template]: 'Template'
});

export function quickPinLabel(id, fallback = '') {
  const core = coreSettingByPinId(id);
  if (core) return core.label;
  if (CONNECTION_LABELS[id]) return CONNECTION_LABELS[id];
  if (SELECTION_LABELS[id]) return SELECTION_LABELS[id];
  if (typeof id === 'string' && id.startsWith(QUICK_PIN_PREFIX.param)) {
    return id.slice(QUICK_PIN_PREFIX.param.length);
  }
  const extension = parseExtensionPin(id);
  if (extension) {
    const found = findSettingField(extension.extensionId, extension.path);
    if (found) return found.field.label;
    return fallback || extension.path;
  }
  return fallback || id;
}
