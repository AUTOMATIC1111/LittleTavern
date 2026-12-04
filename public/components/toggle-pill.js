export default {
  name: 'TogglePill',
  props: {
    modelValue: { type: Boolean, default: false },
    titleOn: { type: String, default: '' },
    titleOff: { type: String, default: '' }
  },
  emits: ['update:modelValue'],
  computed: {
    title() {
      return this.modelValue ? (this.titleOn || null) : (this.titleOff || null);
    }
  },
  template: `
    <button
      type="button"
      class="context-toggle"
      :class="{ on: modelValue }"
      :aria-pressed="modelValue"
      :title="title"
      @click="$emit('update:modelValue', !modelValue)"
    >
      {{ modelValue ? 'ON' : 'OFF' }}
    </button>
  `
};
