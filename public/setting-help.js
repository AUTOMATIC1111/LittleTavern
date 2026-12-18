import { reactive } from 'vue';
import { motionPreferenceState } from './motion-preference.js';
import { coreDefault, isValidCoreSettingValue } from './settings.js';

export const settingHelpState = reactive({
  mode: coreDefault('settingExplanation')
});

export function setSettingExplanation(value) {
  settingHelpState.mode = isValidCoreSettingValue('settingExplanation', value) ? value : coreDefault('settingExplanation');
}

export function splitSettingLabel(label) {
  const text = String(label ?? '');
  const match = text.match(/^(.*\s)(\S+)$/s);
  if (!match) return { head: '', tail: text };
  return { head: match[1], tail: match[2] };
}

export function joinSettingExplanation(...parts) {
  const seen = new Set();
  const lines = [];
  for (const part of parts) {
    const text = typeof part === 'string' ? part.trim() : '';
    if (!text || seen.has(text)) continue;
    seen.add(text);
    lines.push(text);
  }
  return lines.join('\n');
}

export function settingFieldExplanation(field) {
  if (!field) return '';
  return joinSettingExplanation(field.hint || field.description || '', field.tooltip);
}

export function resolveSettingText(value, context = motionPreferenceState) {
  if (typeof value === 'function') {
    try {
      const resolved = value(context);
      return typeof resolved === 'string' ? resolved : String(resolved ?? '');
    } catch {
      return '';
    }
  }
  return typeof value === 'string' ? value : '';
}
