export default {
  name: 'SegmentedControl',
  props: {
    modelValue: { type: [String, Number, Boolean], default: null },
    options: { type: Array, required: true },
    label: { type: String, default: '' },
    title: { type: String, default: '' },
    large: { type: Boolean, default: false },
    iconOnly: { type: Boolean, default: false },
    changed: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  methods: {
    optionTitle(option) {
      return option.title || option.description || this.title || (this.iconOnly ? option.label : null);
    },
    optionLabel(option) {
      if (option.ariaLabel) return option.ariaLabel;
      return this.iconOnly ? (option.title || option.label) : null;
    },
    select(option) {
      if (option.id !== this.modelValue) this.$emit('update:modelValue', option.id);
    }
  },
  template: `
    <div class="segmented" :class="{ large, 'changed-field': changed }" role="group" :aria-label="label">
      <button
        v-for="option in options"
        :key="option.id"
        type="button"
        class="segmented-btn"
        :class="{ active: option.id === modelValue }"
        :aria-pressed="option.id === modelValue"
        :aria-label="optionLabel(option)"
        :title="optionTitle(option)"
        :disabled="Boolean(option.disabled)"
        @click="select(option)"
      >
        <span v-if="option.icon" class="icon" :class="option.icon" aria-hidden="true"></span>
        <template v-if="!iconOnly">{{ option.label }}</template>
      </button>
    </div>
  `
};
