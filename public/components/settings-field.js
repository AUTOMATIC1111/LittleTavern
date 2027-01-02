import { settingsSearchCard } from './settings-search-card.js';
import { settingHelpState, joinSettingExplanation, splitSettingLabel } from '../setting-help.js';
import { classForLabel } from '../tab-label.js';

export default {
  name: 'SettingsField',
  mixins: [settingsSearchCard],
  props: {
    tag: { type: String, default: 'div' },
    headTag: { type: String, default: 'span' },
    label: { type: String, default: '' },
    description: { type: String, default: '' },
    title: { type: String, default: '' },
    settingId: { type: String, default: '' },
    pinLabel: { type: String, default: '' },
    pin: { type: Boolean, default: false },
    changed: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  computed: {
    helpMode() {
      return settingHelpState.mode;
    },
    explanationText() {
      return joinSettingExplanation(this.description, this.title);
    },
    labelParts() {
      return splitSettingLabel(this.label);
    },
    settingClass() {
      return classForLabel('settings-field', this.settingId || this.label);
    }
  },
  template: `
    <component :is="tag" class="ui-card settings-field" :class="[settingClass, { 'changed-field': changed, 'is-disabled': disabled, 'settings-search-match': settingsSearchHighlight }]" :title="helpMode === 'tooltip' && explanationText ? explanationText : null">
      <component v-if="label || pin || $slots.head" :is="headTag" class="settings-field-head">
        <span v-if="label" class="settings-field-title"><template v-if="explanationText && helpMode === 'question'">{{ labelParts.head }}<span class="setting-help-tail">{{ labelParts.tail }}<setting-help :text="explanationText" :label="label"></setting-help></span></template><template v-else>{{ label }}</template></span>
        <span v-if="pin || $slots.head" class="settings-field-tail">
          <slot name="head"></slot>
          <quick-pin v-if="pin" :setting-id="settingId" :label="pinLabel"></quick-pin>
        </span>
      </component>
      <small v-if="explanationText && helpMode === 'below'" class="settings-field-explanation">{{ explanationText }}</small>
      <slot></slot>
    </component>
  `
};
