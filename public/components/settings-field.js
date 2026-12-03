export default {
  name: 'SettingsField',
  props: {
    tag: { type: String, default: 'div' },
    headTag: { type: String, default: 'span' },
    label: { type: String, default: '' },
    settingId: { type: String, default: '' },
    pin: { type: Boolean, default: false },
    changed: { type: Boolean, default: false }
  },
  template: `
    <component :is="tag" class="ui-card settings-field" :class="{ 'changed-field': changed }">
      <component v-if="label || pin || $slots.head" :is="headTag" class="settings-field-head">
        <span v-if="label">{{ label }}</span>
        <quick-pin v-if="pin" :setting-id="settingId"></quick-pin>
        <slot name="head"></slot>
      </component>
      <slot></slot>
    </component>
  `
};
