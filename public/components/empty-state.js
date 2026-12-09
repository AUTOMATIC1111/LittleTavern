export default {
  name: 'EmptyState',
  props: {
    icon: { type: String, default: 'icon-empty' },
    compact: { type: Boolean, default: false }
  },
  template: `
    <div class="empty-state" :class="{ 'empty-state-compact': compact }">
      <span class="empty-state-watermark" aria-hidden="true">
        <span class="icon" :class="icon"></span>
      </span>
      <div class="empty-state-text">
        <p><slot></slot></p>
        <p v-if="$slots.hint" class="empty-state-hint"><slot name="hint"></slot></p>
      </div>
    </div>
  `
};
