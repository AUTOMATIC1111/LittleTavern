import { settingsSearchCard } from './settings-search-card.js';

export default {
  name: 'SettingsToggle',
  mixins: [settingsSearchCard],
  props: {
    modelValue: { type: Boolean, default: false },
    label: { type: String, required: true },
    description: { type: String, default: '' },
    settingId: { type: String, default: '' },
    pin: { type: Boolean, default: false },
    changed: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  template: `
    <label class="option-card settings-option" :class="{ 'changed-field': changed, 'settings-search-match': settingsSearchHighlight }">
      <input type="checkbox" :checked="modelValue" :aria-label="label" @change="$emit('update:modelValue', $event.target.checked)">
      <span class="settings-option-text">
        <span class="settings-option-title">{{ label }}</span>
        <span v-if="description" class="settings-option-description">{{ description }}</span>
      </span>
      <quick-pin v-if="pin" :setting-id="settingId"></quick-pin>
    </label>
  `
};
