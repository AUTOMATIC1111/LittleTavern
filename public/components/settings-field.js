import { settingsSearchCard } from './settings-search-card.js';

export default {
  name: 'SettingsField',
  mixins: [settingsSearchCard],
  props: {
    tag: { type: String, default: 'div' },
    headTag: { type: String, default: 'span' },
    label: { type: String, default: '' },
    settingId: { type: String, default: '' },
    pinLabel: { type: String, default: '' },
    pin: { type: Boolean, default: false },
    changed: { type: Boolean, default: false }
  },
  template: `
    <component :is="tag" class="ui-card settings-field" :class="{ 'changed-field': changed, 'settings-search-match': settingsSearchHighlight }">
      <component v-if="label || pin || $slots.head" :is="headTag" class="settings-field-head">
        <span v-if="label">{{ label }}</span>
        <span v-if="pin || $slots.head" class="settings-field-tail">
          <slot name="head"></slot>
          <quick-pin v-if="pin" :setting-id="settingId" :label="pinLabel"></quick-pin>
        </span>
      </component>
      <slot></slot>
    </component>
  `
};
