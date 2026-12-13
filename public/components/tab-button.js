import { shortTabLabel } from '../tab-label.js';

export default {
  name: 'TabButton',
  props: {
    label: { type: String, required: true },
    shortLabel: { type: String, default: '' },
    icon: { type: String, default: '' },
    active: { type: Boolean, default: false },
    title: { type: String, default: '' },
    accessibleLabel: { type: String, default: '' },
    pressed: { type: Boolean, default: false },
    expanded: { type: Boolean, default: null },
    secondary: { type: Boolean, default: false }
  },
  emits: ['select'],
  computed: {
    text() {
      return shortTabLabel(this.label, this.shortLabel);
    },
    resolvedTitle() {
      return this.title || this.label;
    }
  },
  template: `
    <button
      type="button"
      class="selectable tab"
      :class="{ active, 'topbar-secondary-tab': secondary }"
      :role="pressed || expanded !== null ? null : 'tab'"
      :aria-selected="!pressed && expanded === null ? active : null"
      :aria-pressed="pressed ? active : null"
      :aria-expanded="expanded === null ? null : expanded"
      :aria-label="accessibleLabel || null"
      :title="resolvedTitle"
      @click="$emit('select')"
    >
      <span v-if="icon" class="icon tab-icon" :class="icon" aria-hidden="true"></span>
      <span class="tab-label">{{ text }}</span>
    </button>
  `
};
