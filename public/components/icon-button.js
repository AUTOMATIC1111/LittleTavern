export default {
  name: 'IconButton',
  props: {
    icon: { type: String, default: '' },
    label: { type: String, required: true },
    title: { type: String, default: '' }
  },
  template: `
    <button type="button" class="icon-button" :title="title || label" :aria-label="label">
      <slot>
        <span v-if="icon" class="icon" :class="icon" aria-hidden="true"></span>
      </slot>
    </button>
  `
};
