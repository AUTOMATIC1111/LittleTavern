export default {
  name: 'MessageImages',
  props: {
    images: { type: Array, required: true },
    messageIndex: { type: Number, default: -1 }
  },
  computed: {
    root() {
      return this.$root;
    },
    disabled() {
      return this.root.isGenerating || this.root.extensionBusy || this.root.chatLoading || this.root.chatConflict;
    }
  },
  methods: {
    src(image) {
      return this.root.messageImageSrc(image);
    },
    openImage(image) {
      this.root.openMessageImage(this.messageIndex, image);
    },
    toggleFullsize(image) {
      this.root.toggleMessageImageFullsize(this.messageIndex, image.id);
    },
    toggleModel(image) {
      this.root.toggleMessageImageModelVisible(this.messageIndex, image.id);
    },
    modelLabel(image) {
      return image.modelVisible ? 'Visible to model; click to hide.' : 'Hidden from model; click to show.';
    },
    removeImage(image) {
      this.root.removeMessageImage(this.messageIndex, image.id);
    }
  },
  template: `
    <div class="message-images">
      <div v-for="image in images" :key="image.id" class="message-image" :class="{ fullsize: image.fullsize }">
        <button type="button" class="message-image-open" title="Open image" aria-label="Open image" @click="openImage(image)">
          <img :src="src(image)" alt="Attached image" loading="lazy">
        </button>
        <button type="button" class="message-image-fullsize" :class="{ active: image.fullsize }" :title="image.fullsize ? 'Show smaller' : 'Show full size'" :aria-label="image.fullsize ? 'Show smaller' : 'Show full size'" :disabled="disabled" @click.stop="toggleFullsize(image)">
          <span class="icon icon-expand" aria-hidden="true"></span>
        </button>
        <button v-if="root.visionSupported" type="button" class="message-image-model" :class="{ active: image.modelVisible }" :title="modelLabel(image)" :aria-label="modelLabel(image)" :disabled="disabled" @click.stop="toggleModel(image)">
          <span class="icon icon-eye" aria-hidden="true"></span>
          <span class="icon icon-eye-closed" aria-hidden="true"></span>
        </button>
        <button type="button" class="message-image-remove" title="Delete image" aria-label="Delete image" :disabled="disabled" @click.stop="removeImage(image)">
          <span class="icon icon-delete" aria-hidden="true"></span>
        </button>
      </div>
    </div>
  `
};
