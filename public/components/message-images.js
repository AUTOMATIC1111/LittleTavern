export default {
  name: 'MessageImages',
  props: {
    images: { type: Array, required: true },
    disabled: { type: Boolean, default: false },
    srcFor: { type: Function, required: true },
    showModel: { type: Boolean, default: false },
    showInline: { type: Boolean, default: false }
  },
  emits: ['open', 'toggle-fullsize', 'toggle-model', 'remove', 'inline'],
  methods: {
    modelLabel(image) {
      return image.modelVisible ? 'Visible to model; click to hide.' : 'Hidden from model; click to show.';
    }
  },
  template: `
    <div class="message-images">
      <div v-for="image in images" :key="image.id" class="message-image" :class="{ fullsize: image.fullsize }">
        <button type="button" class="message-image-open" title="Open image" aria-label="Open image" @click="$emit('open', image)">
          <img :src="srcFor(image)" alt="Attached image" loading="lazy">
        </button>
        <div class="message-image-actions">
          <button type="button" class="message-image-fullsize" :class="{ active: image.fullsize }" :title="image.fullsize ? 'Show smaller' : 'Show full size'" :aria-label="image.fullsize ? 'Show smaller' : 'Show full size'" :disabled="disabled" @click.stop="$emit('toggle-fullsize', image)">
            <span class="icon icon-expand" aria-hidden="true"></span>
          </button>
          <button type="button" class="message-image-remove" title="Delete image" aria-label="Delete image" :disabled="disabled" @click.stop="$emit('remove', image)">
            <span class="icon icon-delete" aria-hidden="true"></span>
          </button>
        </div>
        <button v-if="showModel" type="button" class="message-image-model" :class="{ active: image.modelVisible }" :title="modelLabel(image)" :aria-label="modelLabel(image)" :disabled="disabled" @click.stop="$emit('toggle-model', image)">
          <span class="icon icon-eye" aria-hidden="true"></span>
          <span class="icon icon-eye-closed" aria-hidden="true"></span>
        </button>
        <button v-if="showInline" type="button" class="message-image-inline" title="Insert inline in greeting text" aria-label="Insert inline in greeting text" :disabled="disabled" @click.stop="$emit('inline', image)">Inline</button>
      </div>
    </div>
  `
};
