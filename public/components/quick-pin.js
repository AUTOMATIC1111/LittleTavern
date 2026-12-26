import { quickPinLabel } from '../settings-client.js';

export default {
  name: 'QuickPin',
  props: {
    settingId: {
      type: String,
      required: true
    },
    label: {
      type: String,
      default: ''
    }
  },
  inject: {
    quickPinController: {
      default: null
    }
  },
  computed: {
    pinned() {
      return this.quickPinController ? this.quickPinController.isPinned(this.settingId) : false;
    },
    resolvedLabel() {
      return this.label || quickPinLabel(this.settingId);
    },
    title() {
      return this.pinned
        ? `Unpin ${this.resolvedLabel} from Quick`
        : `Pin ${this.resolvedLabel} to Quick`;
    }
  },
  methods: {
    toggle() {
      if (this.quickPinController) this.quickPinController.toggle(this.settingId);
    }
  },
  template: `
    <!-- Span with button role: settings fields wrap in labels, so a native button would capture label clicks. -->
    <span
      class="quick-pin"
      role="button"
      tabindex="0"
      :class="{ active: pinned }"
      :aria-pressed="pinned"
      :title="title"
      :aria-label="title"
      @mousedown.prevent.stop
      @click.prevent.stop="toggle"
      @keydown.enter.prevent.stop="toggle"
      @keydown.space.prevent.stop="toggle"
    >
      <span class="icon quick-pin-icon icon-pin" aria-hidden="true"></span>
    </span>
  `
};
