import { classForLabel } from '../tab-label.js';

export default {
  name: 'EditTab',
  props: {
    label: { type: String, required: true },
    icon: { type: String, default: '' },
    active: { type: Boolean, default: false },
    title: { type: String, default: '' }
  },
  emits: ['select'],
  computed: {
    resolvedTitle() {
      return this.title || this.label;
    },
    tabClass() {
      return classForLabel('edit-tab', this.label);
    }
  },
  template: `
    <button
      type="button"
      class="selectable edit-tab"
      :class="[tabClass, { active }]"
      role="tab"
      :aria-selected="active"
      :title="resolvedTitle"
      @click="$emit('select')"
    >
      <span v-if="icon" class="icon" :class="icon" aria-hidden="true"></span>
      {{ label }}
    </button>
  `
};
