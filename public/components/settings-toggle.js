import { settingsSearchCard } from './settings-search-card.js';
import { settingHelpState, splitSettingLabel } from '../setting-help.js';
import { classForLabel } from '../tab-label.js';

export default {
  name: 'SettingsToggle',
  mixins: [settingsSearchCard],
  props: {
    modelValue: { type: Boolean, default: false },
    label: { type: String, required: true },
    description: { type: String, default: '' },
    settingId: { type: String, default: '' },
    pin: { type: Boolean, default: false },
    changed: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  computed: {
    helpMode() {
      return settingHelpState.mode;
    },
    explanationText() {
      return this.description;
    },
    labelParts() {
      return splitSettingLabel(this.label);
    },
    settingClass() {
      return classForLabel('settings-toggle', this.settingId || this.label);
    }
  },
  template: `
    <label class="option-card settings-option" :class="[settingClass, { 'changed-field': changed, 'is-disabled': disabled, 'settings-search-match': settingsSearchHighlight }]" :title="helpMode === 'tooltip' && explanationText ? explanationText : null">
      <input type="checkbox" :checked="modelValue" :disabled="disabled" :aria-label="label" @change="$emit('update:modelValue', $event.target.checked)">
      <span class="settings-option-text">
        <span class="settings-option-title"><template v-if="explanationText && helpMode === 'question'">{{ labelParts.head }}<span class="setting-help-tail">{{ labelParts.tail }}<setting-help :text="explanationText" :label="label"></setting-help></span></template><template v-else>{{ label }}</template></span>
        <span v-if="explanationText && helpMode === 'below'" class="settings-option-description">{{ explanationText }}</span>
      </span>
      <quick-pin v-if="pin" :setting-id="settingId"></quick-pin>
    </label>
  `
};
