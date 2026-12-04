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
    }
  },
  template: `
    <button
      type="button"
      class="selectable edit-tab"
      :class="{ active }"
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
