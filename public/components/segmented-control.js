import { resolveSettingText } from '../setting-help.js';

export default {
  name: 'SegmentedControl',
  props: {
    modelValue: { type: [String, Number, Boolean], default: null },
    options: { type: Array, required: true },
    label: { type: String, default: '' },
    title: { type: String, default: '' },
    small: { type: Boolean, default: false },
    iconOnly: { type: Boolean, default: false },
    changed: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    allowUnselect: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  methods: {
    optionTitle(option) {
      return resolveSettingText(option.title) || resolveSettingText(option.description) || this.title || (this.iconOnly ? option.label : null);
    },
    optionLabel(option) {
      if (option.ariaLabel) return option.ariaLabel;
      return this.iconOnly ? (resolveSettingText(option.title) || option.label) : null;
    },
    select(option) {
      if (this.disabled || option.disabled) return;
      if (option.id === this.modelValue) {
        if (this.allowUnselect) this.$emit('update:modelValue', null);
        return;
      }
      this.$emit('update:modelValue', option.id);
    }
  },
  template: `
    <div class="segmented" :class="{ small, 'changed-field': changed }" role="group" :aria-label="label">
      <button
        v-for="option in options"
        :key="option.id"
        type="button"
        class="segmented-btn"
        :class="{ active: option.id === modelValue }"
        :aria-pressed="option.id === modelValue"
        :aria-label="optionLabel(option)"
        :title="optionTitle(option)"
        :disabled="disabled || Boolean(option.disabled)"
        @click="select(option)"
      >
        <span v-if="option.icon" class="icon" :class="option.icon" aria-hidden="true"></span>
        <template v-if="!iconOnly">{{ option.label }}</template>
      </button>
    </div>
  `
};
